/**
 * Real Workflow Execution Engine
 * - Persists executions & step logs in SQLite/PostgreSQL
 * - Enforces idempotency_key so re-running the same event NEVER duplicates side effects
 * - Supports dryRun simulation without external side effects
 * - Routes WhatsApp actions strictly via authorized instanceId (never raw Baileys/WAHA)
 */

import { db, uid } from '../db.mjs';
import { defaultProviderManager } from '../whatsapp/provider-manager.mjs';
import { resolveAuthorizedTenant } from './tenancy.mjs';
import { requirePermission } from './rbac.mjs';

db.exec(`
  CREATE TABLE IF NOT EXISTS workflow_executions (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    workflow_id TEXT NOT NULL,
    idempotency_key TEXT,
    dry_run INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'running',
    trigger_payload_json TEXT NOT NULL DEFAULT '{}',
    steps_json TEXT NOT NULL DEFAULT '[]',
    error_message TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    UNIQUE (tenant_id, idempotency_key)
  );
`);

function evaluateCondition(condition = {}, payload = {}) {
  const actual = payload[condition.field];
  const expected = condition.value;
  switch (condition.operator || 'eq') {
    case 'eq':
      return actual === expected;
    case 'neq':
      return actual !== expected;
    case 'contains':
      return String(actual || '').toLowerCase().includes(String(expected || '').toLowerCase());
    case 'gt':
      return Number(actual) > Number(expected);
    case 'lt':
      return Number(actual) < Number(expected);
    default:
      return false;
  }
}

export async function executeWorkflow({
  tenantId,
  workflowId,
  nodes = null,
  triggerPayload = {},
  idempotencyKey = null,
  dryRun = false,
  providerManager = defaultProviderManager,
}) {
  // 1. Idempotency check: reprocessing the same key MUST NOT duplicate side effects!
  if (idempotencyKey) {
    const existing = db
      .prepare('SELECT * FROM workflow_executions WHERE tenant_id = ? AND idempotency_key = ?')
      .get(tenantId, idempotencyKey);
    if (existing) {
      return {
        ok: true,
        idempotentReplay: true,
        executionId: existing.id,
        status: existing.status,
        steps: JSON.parse(existing.steps_json || '[]'),
      };
    }
  }

  let flowNodes = nodes;
  if (!flowNodes) {
    const wf = db.prepare('SELECT * FROM workflows WHERE id = ? AND tenant_id = ?').get(workflowId, tenantId);
    if (!wf) throw Object.assign(new Error('Workflow não encontrado para esta empresa.'), { statusCode: 404 });
    flowNodes = JSON.parse(wf.nodes_json || '[]');
  }

  const executionId = uid('wfx');
  const startedAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO workflow_executions (id, tenant_id, workflow_id, idempotency_key, dry_run, status, trigger_payload_json, steps_json, started_at)
     VALUES (?, ?, ?, ?, ?, 'running', ?, '[]', ?)`
  ).run(executionId, tenantId, workflowId, idempotencyKey, dryRun ? 1 : 0, JSON.stringify(triggerPayload), startedAt);

  const steps = [];
  let status = 'completed';
  let errorMessage = null;

  try {
    for (const node of flowNodes) {
      const nodeType = node.type || node.data?.actionType || 'noop';
      const stepLog = { nodeId: node.id || uid('nd'), type: nodeType, status: 'ok', dryRun, at: new Date().toISOString() };

      if (nodeType === 'condition_if') {
        const passed = evaluateCondition(node.data?.condition || node.condition, triggerPayload);
        stepLog.output = { passed };
        steps.push(stepLog);
        if (!passed) break;
        continue;
      }

      if (nodeType === 'whatsapp_send') {
        const instanceId = node.data?.instanceId || node.instanceId;
        const phone = node.data?.phone || triggerPayload.phone;
        const text = node.data?.text || node.text || '';
        if (dryRun) {
          stepLog.output = { simulated: true, instanceId, phone, text };
        } else {
          const res = await providerManager.sendText({ tenantId, instanceId, phone, text });
          stepLog.output = res;
          if (!res.sent) {
            stepLog.status = 'failed';
            throw new Error(res.reason || 'Falha ao enviar mensagem pelo workflow.');
          }
        }
        steps.push(stepLog);
        continue;
      }

      if (nodeType === 'update_contact_stage') {
        const contactId = node.data?.contactId || triggerPayload.contactId;
        const stage = node.data?.stage;
        if (!dryRun && contactId && stage) {
          db.prepare('UPDATE contacts SET stage = ? WHERE id = ? AND tenant_id = ?').run(stage, contactId, tenantId);
        }
        stepLog.output = { contactId, stage, simulated: dryRun };
        steps.push(stepLog);
        continue;
      }

      steps.push(stepLog);
    }
  } catch (err) {
    status = 'failed';
    errorMessage = err.message;
  }

  const finishedAt = new Date().toISOString();
  db.prepare('UPDATE workflow_executions SET status = ?, steps_json = ?, error_message = ?, finished_at = ? WHERE id = ?').run(
    status,
    JSON.stringify(steps),
    errorMessage,
    finishedAt,
    executionId
  );

  return { ok: status === 'completed', idempotentReplay: false, executionId, status, steps, errorMessage };
}

export function registerWorkflowEngineRoutes(app) {
  const attachTenant = async (req, res, next) => {
    try {
      const requestedTenantId = req.headers['x-tenant-id'] || req.query?.tenantId || null;
      const resolved = await resolveAuthorizedTenant(req.authUser, requestedTenantId);
      if (!resolved.ok) return res.status(resolved.status).json({ error: resolved.error, code: resolved.code });
      req.tenant = resolved.tenant;
      req.tenantMembership = resolved.membership;
      return next();
    } catch (err) {
      return next(err);
    }
  };

  app.post('/api/saas/workflows/:id/execute', attachTenant, requirePermission('workflows.execute'), async (req, res) => {
    try {
      const out = await executeWorkflow({
        tenantId: req.tenant.id,
        workflowId: req.params.id,
        triggerPayload: req.body?.payload || {},
        idempotencyKey: req.body?.idempotencyKey || req.headers['idempotency-key'] || null,
        dryRun: Boolean(req.body?.dryRun),
      });
      res.json(out);
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message });
    }
  });

  app.get('/api/saas/workflows/:id/executions', attachTenant, requirePermission('workflows.read'), (req, res) => {
    const items = db
      .prepare('SELECT * FROM workflow_executions WHERE tenant_id = ? AND workflow_id = ? ORDER BY started_at DESC LIMIT 50')
      .all(req.tenant.id, req.params.id)
      .map((e) => ({ ...e, steps: JSON.parse(e.steps_json || '[]') }));
    res.json({ ok: true, executions: items });
  });
}
