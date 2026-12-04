/**
 * Omnichannel Inbox: Independent Conversations Entity + Distribution + SLA
 * A single contact can have multiple conversations across channels and WhatsApp instances.
 */

import { db, uid } from '../db.mjs';
import { resolveAuthorizedTenant } from './tenancy.mjs';
import { requirePermission } from './rbac.mjs';

db.exec(`
  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    contact_id TEXT NOT NULL,
    instance_id TEXT,
    channel TEXT NOT NULL DEFAULT 'whatsapp',
    status TEXT NOT NULL DEFAULT 'open',
    priority TEXT NOT NULL DEFAULT 'normal',
    department_id TEXT,
    assigned_user_id TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    first_response_at TEXT,
    resolved_at TEXT,
    sla_due_at TEXT,
    last_message_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS conversation_notes (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    author_user_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_conv_tenant_status ON conversations(tenant_id, status, last_message_at);
  CREATE INDEX IF NOT EXISTS idx_conv_tenant_contact ON conversations(tenant_id, contact_id);
`);

const roundRobinCursor = new Map(); // key = `${tenantId}:${departmentId}` -> index

export function pickAssigneeForDepartment({ tenantId, departmentId = null, mode = 'round_robin', candidateUserIds = [] }) {
  if (!candidateUserIds.length) return null;
  if (mode === 'manual') return null;
  if (mode === 'least_busy') {
    let bestUser = candidateUserIds[0];
    let bestCount = Infinity;
    for (const userId of candidateUserIds) {
      const count = Number(
        db
          .prepare("SELECT COUNT(*) as c FROM conversations WHERE tenant_id = ? AND assigned_user_id = ? AND status IN ('open','pending')")
          .get(tenantId, userId)?.c || 0
      );
      if (count < bestCount) {
        bestCount = count;
        bestUser = userId;
      }
    }
    return bestUser;
  }
  // round_robin
  const key = `${tenantId}:${departmentId || 'all'}`;
  const idx = roundRobinCursor.get(key) || 0;
  const chosen = candidateUserIds[idx % candidateUserIds.length];
  roundRobinCursor.set(key, (idx + 1) % candidateUserIds.length);
  return chosen;
}

export function createConversation({
  tenantId,
  contactId,
  instanceId = null,
  channel = 'whatsapp',
  departmentId = null,
  assignedUserId = null,
  priority = 'normal',
  slaFirstResponseSec = 300,
}) {
  const existing = db.prepare(
    `SELECT * FROM conversations WHERE tenant_id = ? AND contact_id = ? AND (instance_id IS NULL OR instance_id = ?) ORDER BY created_at DESC LIMIT 1`
  ).get(tenantId, contactId, instanceId);
  if (existing) return existing;
  const id = uid('conv');
  const now = new Date();
  const slaDueAt = new Date(now.getTime() + Number(slaFirstResponseSec || 300) * 1000).toISOString();
  db.prepare(
    `INSERT INTO conversations (id, tenant_id, contact_id, instance_id, channel, status, priority, department_id, assigned_user_id, tags_json, sla_due_at, last_message_at, created_at)
     VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, '[]', ?, ?, ?)`
  ).run(id, tenantId, contactId, instanceId, channel, priority, departmentId, assignedUserId, slaDueAt, now.toISOString(), now.toISOString());
  return db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
}

export function listTenantConversations(tenantId, { status = null, assignedUserId = null, departmentId = null } = {}) {
  const where = ['tenant_id = ?'];
  const params = [tenantId];
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (assignedUserId) {
    where.push('assigned_user_id = ?');
    params.push(assignedUserId);
  }
  if (departmentId) {
    where.push('department_id = ?');
    params.push(departmentId);
  }
  const now = Date.now();
  return db
    .prepare(`SELECT * FROM conversations WHERE ${where.join(' AND ')} ORDER BY last_message_at DESC LIMIT 200`)
    .all(...params)
    .map((c) => ({
      ...c,
      tags: JSON.parse(c.tags_json || '[]'),
      slaBreached: Boolean(c.status !== 'resolved' && !c.first_response_at && c.sla_due_at && Date.parse(c.sla_due_at) < now),
    }));
}

export function registerOmnichannelInboxRoutes(app) {
  const attachTenant = (req, res, next) => {
    const requestedTenantId = req.headers['x-tenant-id'] || req.query?.tenantId || null;
    const resolved = resolveAuthorizedTenant(req.authUser, requestedTenantId);
    if (!resolved.ok) return res.status(resolved.status).json({ error: resolved.error, code: resolved.code });
    req.tenant = resolved.tenant;
    req.tenantMembership = resolved.membership;
    return next();
  };

  app.get('/api/saas/conversations', attachTenant, requirePermission('conversations.read'), (req, res) => {
    const items = listTenantConversations(req.tenant.id, {
      status: req.query?.status || null,
      assignedUserId: req.query?.assignedUserId || null,
      departmentId: req.query?.departmentId || null,
    });
    res.json({ ok: true, conversations: items });
  });

  app.post('/api/saas/conversations', attachTenant, requirePermission('conversations.read'), (req, res) => {
    const b = req.body || {};
    if (!b.contactId) return res.status(400).json({ error: 'contactId é obrigatório.' });
    const conv = createConversation({
      tenantId: req.tenant.id,
      contactId: b.contactId,
      instanceId: b.instanceId || null,
      channel: b.channel || 'whatsapp',
      departmentId: b.departmentId || null,
      assignedUserId: b.assignedUserId || null,
      priority: b.priority || 'normal',
    });
    res.status(201).json({ ok: true, conversation: conv });
  });

  app.post('/api/saas/conversations/:id/assign', attachTenant, requirePermission('conversations.assign'), (req, res) => {
    const conv = db.prepare('SELECT * FROM conversations WHERE id = ? AND tenant_id = ?').get(req.params.id, req.tenant.id);
    if (!conv) return res.status(404).json({ error: 'Conversa não encontrada.' });
    db.prepare('UPDATE conversations SET assigned_user_id = ?, department_id = COALESCE(?, department_id) WHERE id = ? AND tenant_id = ?').run(
      req.body?.userId || null,
      req.body?.departmentId || null,
      conv.id,
      req.tenant.id
    );
    res.json({ ok: true, conversation: db.prepare('SELECT * FROM conversations WHERE id = ?').get(conv.id) });
  });

  app.post('/api/saas/conversations/:id/notes', attachTenant, requirePermission('conversations.read'), (req, res) => {
    const conv = db.prepare('SELECT id FROM conversations WHERE id = ? AND tenant_id = ?').get(req.params.id, req.tenant.id);
    if (!conv) return res.status(404).json({ error: 'Conversa não encontrada.' });
    const body = String(req.body?.body || '').trim();
    if (!body) return res.status(400).json({ error: 'Conteúdo da nota vazio.' });
    const id = uid('note');
    db.prepare('INSERT INTO conversation_notes (id, tenant_id, conversation_id, author_user_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      id,
      req.tenant.id,
      conv.id,
      req.authUser.id,
      body.slice(0, 2000),
      new Date().toISOString()
    );
    res.status(201).json({ ok: true, id });
  });
}
