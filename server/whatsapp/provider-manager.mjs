/**
 * WhatsApp Multiprovider Manager
 *
 * Orchestrates independent WhatsApp instances across multiple providers simultaneously:
 *   - Native Baileys (preserved, multi-instance, zero WAHA dependency)
 *   - WAHA (complementary, optional, multi-server)
 *   - Meta Cloud API (official)
 *   - Evolution / Z-API / UAZAPI (preserved)
 *
 * Every operation routes strictly: Tenant -> Instance -> Provider -> Adapter.
 * Enforces plan limits per provider and global provider governance.
 */

import crypto from 'node:crypto';
import { db, uid } from '../db.mjs';
import { logSaasAudit } from '../saas/tenancy.mjs';
import { checkTenantLimit, getTenantEntitlements } from '../saas/plans-billing.mjs';
import { decryptJsonSecret, encryptJsonSecret, INSTANCE_STATE_LABELS_PT } from './types.mjs';
import { BaileysProviderAdapter } from './adapters/baileys-adapter.mjs';
import { WahaProviderAdapter, buildWahaSessionName } from './adapters/waha-adapter.mjs';
import { MetaProviderAdapter } from './adapters/meta-adapter.mjs';
import { EvolutionProviderAdapter, UazapiProviderAdapter, ZapiProviderAdapter } from './adapters/legacy-adapters.mjs';

db.exec(`
  CREATE TABLE IF NOT EXISTS whatsapp_provider_nodes (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    name TEXT NOT NULL,
    base_url TEXT,
    credentials_enc TEXT,
    edition TEXT DEFAULT 'core',
    engine TEXT DEFAULT 'WEBJS',
    region TEXT DEFAULT 'br-south',
    max_sessions INTEGER NOT NULL DEFAULT 50,
    active_sessions INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 100,
    status TEXT NOT NULL DEFAULT 'online',
    last_heartbeat_at TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS whatsapp_instances (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    name TEXT NOT NULL,
    provider TEXT NOT NULL,
    phone_number TEXT,
    external_session_id TEXT,
    status TEXT NOT NULL DEFAULT 'CREATED',
    raw_status TEXT,
    department_id TEXT,
    team_id TEXT,
    node_id TEXT,
    credentials_enc TEXT,
    webhook_secret_enc TEXT,
    config_json TEXT NOT NULL DEFAULT '{}',
    capabilities_json TEXT NOT NULL DEFAULT '{}',
    last_connected_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS whatsapp_connection_logs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    instance_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    event TEXT NOT NULL,
    status TEXT,
    detail TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS whatsapp_message_dedup (
    dedup_key TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    instance_id TEXT NOT NULL,
    provider_message_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_wa_instances_tenant ON whatsapp_instances(tenant_id, provider, status);
  CREATE INDEX IF NOT EXISTS idx_wa_logs_instance ON whatsapp_connection_logs(instance_id, created_at);
`);

export class WhatsAppProviderManager {
  constructor(customAdapters = {}) {
    this.adapters = {
      baileys: customAdapters.baileys || new BaileysProviderAdapter(),
      waha: customAdapters.waha || new WahaProviderAdapter(),
      meta: customAdapters.meta || new MetaProviderAdapter(),
      evolution: customAdapters.evolution || new EvolutionProviderAdapter(),
      zapi: customAdapters.zapi || new ZapiProviderAdapter(),
      uazapi: customAdapters.uazapi || new UazapiProviderAdapter(),
    };
    this._ensureEnvWahaNode();
  }

  _ensureEnvWahaNode() {
    if (process.env.NODE_ENV === 'test') return;
    const envUrl = String(process.env.WAHA_BASE_URL || '').trim().replace(/\/+$/, '');
    if (!envUrl) return;
    const envKey = String(process.env.WAHA_API_KEY || '').trim();
    const envEdition = String(process.env.WAHA_EDITION || 'core').trim();
    const now = new Date().toISOString();
    const credsEnc = envKey ? encryptJsonSecret({ apiKey: envKey, baseUrl: envUrl }) : null;
    const existing = db.prepare("SELECT id FROM whatsapp_provider_nodes WHERE id = 'node_waha_stack'").get();
    if (!existing) {
      db.prepare(
        `INSERT INTO whatsapp_provider_nodes (id, provider, name, base_url, credentials_enc, edition, engine, region, max_sessions, active_sessions, priority, status, last_heartbeat_at, created_at)
         VALUES ('node_waha_stack', 'waha', 'WAHA da Stack (Integrado)', ?, ?, ?, 'WEBJS', 'stack', 50, 0, 10, 'online', ?, ?)`
      ).run(envUrl, credsEnc, envEdition, now, now);
    } else {
      db.prepare(
        `UPDATE whatsapp_provider_nodes SET base_url = ?, credentials_enc = COALESCE(?, credentials_enc), status = 'online', last_heartbeat_at = ? WHERE id = 'node_waha_stack'`
      ).run(envUrl, credsEnc, now);
    }
  }

  getAdapter(provider) {
    const adapter = this.adapters[String(provider || '').toLowerCase()];
    if (!adapter) throw new Error(`Provedor WhatsApp não suportado: ${provider}`);
    return adapter;
  }

  listCapabilities() {
    const out = {};
    for (const [k, adapter] of Object.entries(this.adapters)) {
      out[k] = adapter.getCapabilities();
    }
    return out;
  }

  // --- WAHA / Baileys Node Registry ---
  registerProviderNode({
    provider = 'waha',
    name,
    baseUrl = null,
    apiKey = null,
    edition = 'core',
    engine = 'WEBJS',
    region = 'br-south',
    maxSessions = 50,
    priority = 100,
    status = 'online',
  }) {
    const cleanUrl = baseUrl ? String(baseUrl).trim().replace(/\/+$/, '') : null;
    if (provider === 'waha' && !cleanUrl) {
      throw Object.assign(new Error('Informe a URL base do servidor WAHA (ex.: http://waha:3000).'), { statusCode: 400 });
    }
    if (cleanUrl && !/^https?:\/\/.+/i.test(cleanUrl)) {
      throw Object.assign(new Error('A URL base deve começar com http:// ou https://'), { statusCode: 400 });
    }
    const id = uid('node');
    const now = new Date().toISOString();
    const credsEnc = apiKey ? encryptJsonSecret({ apiKey: String(apiKey).trim(), baseUrl: cleanUrl }) : null;
    db.prepare(
      `INSERT INTO whatsapp_provider_nodes (id, provider, name, base_url, credentials_enc, edition, engine, region, max_sessions, active_sessions, priority, status, last_heartbeat_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
    ).run(
      id,
      provider,
      String(name || `${provider}-node`).trim().slice(0, 100),
      cleanUrl,
      credsEnc,
      edition,
      engine,
      region,
      Math.max(1, Number(maxSessions) || 50),
      Number(priority) || 100,
      status === 'offline' ? 'offline' : 'online',
      now,
      now
    );
    return this.getNodeSafe(id);
  }

  updateProviderNode(nodeId, updates = {}) {
    const existing = db.prepare('SELECT * FROM whatsapp_provider_nodes WHERE id = ?').get(nodeId);
    if (!existing) throw Object.assign(new Error('Servidor não encontrado.'), { statusCode: 404 });

    const nextName = updates.name !== undefined ? String(updates.name).trim().slice(0, 100) : existing.name;
    const nextUrl = updates.baseUrl !== undefined ? String(updates.baseUrl || '').trim().replace(/\/+$/, '') : existing.base_url;
    if (existing.provider === 'waha' && !nextUrl) {
      throw Object.assign(new Error('URL base do servidor WAHA é obrigatória.'), { statusCode: 400 });
    }
    if (nextUrl && !/^https?:\/\/.+/i.test(nextUrl)) {
      throw Object.assign(new Error('A URL base deve começar com http:// ou https://'), { statusCode: 400 });
    }
    const nextEdition = updates.edition !== undefined ? String(updates.edition) : existing.edition;
    const nextEngine = updates.engine !== undefined ? String(updates.engine) : existing.engine;
    const nextRegion = updates.region !== undefined ? String(updates.region) : existing.region;
    const nextMax = updates.maxSessions !== undefined ? Math.max(1, Number(updates.maxSessions) || 50) : existing.max_sessions;
    const nextStatus = updates.status !== undefined ? (updates.status === 'offline' ? 'offline' : 'online') : existing.status;

    let nextCredsEnc = existing.credentials_enc;
    if (updates.apiKey !== undefined && String(updates.apiKey).trim() !== '') {
      nextCredsEnc = encryptJsonSecret({ apiKey: String(updates.apiKey).trim(), baseUrl: nextUrl });
    }

    db.prepare(
      `UPDATE whatsapp_provider_nodes
       SET name = ?, base_url = ?, credentials_enc = ?, edition = ?, engine = ?, region = ?, max_sessions = ?, status = ?
       WHERE id = ?`
    ).run(nextName, nextUrl, nextCredsEnc, nextEdition, nextEngine, nextRegion, nextMax, nextStatus, nodeId);

    return this.getNodeSafe(nodeId);
  }

  deleteProviderNode(nodeId) {
    const existing = db.prepare('SELECT * FROM whatsapp_provider_nodes WHERE id = ?').get(nodeId);
    if (!existing) throw Object.assign(new Error('Servidor não encontrado.'), { statusCode: 404 });
    const now = new Date().toISOString();
    // Unlink instances pointing to this node and mark unconfigured if they have no own URL
    db.prepare(
      `UPDATE whatsapp_instances
       SET node_id = NULL,
           status = CASE WHEN provider = 'waha' AND status != 'CONNECTED' THEN 'AWAITING_CONFIG' ELSE status END,
           last_error = CASE WHEN provider = 'waha' THEN 'Servidor WAHA vinculado foi removido. Selecione outro servidor.' ELSE last_error END,
           updated_at = ?
       WHERE node_id = ?`
    ).run(now, nodeId);
    db.prepare('DELETE FROM whatsapp_provider_nodes WHERE id = ?').run(nodeId);
    return { deleted: true, id: nodeId };
  }

  async testWahaServer({ nodeId = null, baseUrl = null, apiKey = null } = {}) {
    let resolvedUrl = baseUrl ? String(baseUrl).trim().replace(/\/+$/, '') : '';
    let resolvedKey = apiKey ? String(apiKey).trim() : '';
    let nodeRow = null;

    if (nodeId) {
      nodeRow = db.prepare('SELECT * FROM whatsapp_provider_nodes WHERE id = ?').get(nodeId);
      if (!nodeRow) throw Object.assign(new Error('Servidor WAHA não encontrado.'), { statusCode: 404 });
      if (!resolvedUrl) resolvedUrl = String(nodeRow.base_url || '').trim().replace(/\/+$/, '');
      if (!resolvedKey) {
        const dec = decryptJsonSecret(nodeRow.credentials_enc);
        resolvedKey = dec?.apiKey || '';
      }
    }

    if (!resolvedUrl) {
      return { ok: false, error: 'URL base do servidor WAHA não informada.' };
    }

    const started = Date.now();
    const adapter = this.getAdapter('waha');
    const health = await adapter.getHealth({ baseUrl: resolvedUrl, apiKey: resolvedKey });
    const latencyMs = Date.now() - started;

    if (nodeRow) {
      const now = new Date().toISOString();
      db.prepare('UPDATE whatsapp_provider_nodes SET status = ?, last_heartbeat_at = ? WHERE id = ?').run(
        health.ok ? 'online' : 'offline',
        now,
        nodeRow.id
      );
    }

    return {
      ok: Boolean(health.ok),
      status: health.status || (health.ok ? 200 : 0),
      latencyMs,
      error: health.ok ? null : health.error || `Servidor WAHA respondeu HTTP ${health.status || 'erro de rede'}`,
    };
  }

  getNodeSafe(nodeId) {
    const row = db.prepare('SELECT * FROM whatsapp_provider_nodes WHERE id = ?').get(nodeId);
    if (!row) return null;
    const { credentials_enc: _hidden, ...safe } = row;
    return { ...safe, hasCredentials: Boolean(_hidden) };
  }

  listNodes(provider = null) {
    const rows = provider
      ? db.prepare('SELECT * FROM whatsapp_provider_nodes WHERE provider = ? ORDER BY priority ASC').all(provider)
      : db.prepare('SELECT * FROM whatsapp_provider_nodes ORDER BY provider ASC, priority ASC').all();
    return rows.map(({ credentials_enc, ...safe }) => ({ ...safe, hasCredentials: Boolean(credentials_enc) }));
  }

  selectAvailableWahaNode() {
    return db
      .prepare(
        `SELECT * FROM whatsapp_provider_nodes
         WHERE provider = 'waha' AND status = 'online' AND active_sessions < max_sessions
         ORDER BY priority ASC, active_sessions ASC
         LIMIT 1`
      )
      .get();
  }

  // --- Instance Lifecycle (Tenant-Scoped + Entitlement Enforced) ---
  _logConnection(tenantId, instanceId, provider, event, status, detail = null) {
    db.prepare(
      `INSERT INTO whatsapp_connection_logs (id, tenant_id, instance_id, provider, event, status, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(uid('wlog'), tenantId, instanceId, provider, event, status, detail ? String(detail).slice(0, 500) : null, new Date().toISOString());
  }

  _hasWahaConfiguration(row) {
    if (!row || row.provider !== 'waha') return true;
    if (row.node_id) {
      const node = db.prepare('SELECT base_url FROM whatsapp_provider_nodes WHERE id = ?').get(row.node_id);
      if (node?.base_url) return true;
    }
    const own = decryptJsonSecret(row.credentials_enc);
    if (own?.baseUrl || own?.url) return true;
    if (process.env.WAHA_BASE_URL) return true;
    return false;
  }

  _checkStuckInitializing(row) {
    if (!row) return row;
    // Detect WAHA instances missing server configuration and normalize to AWAITING_CONFIG
    if (row.provider === 'waha' && !this._hasWahaConfiguration(row) && row.status !== 'CONNECTED' && row.status !== 'AWAITING_CONFIG') {
      const now = new Date().toISOString();
      const msg = 'Instância criada, mas o servidor WAHA ainda não foi configurado.';
      db.prepare("UPDATE whatsapp_instances SET status = 'AWAITING_CONFIG', raw_status = 'awaiting_config', last_error = ?, updated_at = ? WHERE id = ?").run(
        msg,
        now,
        row.id
      );
      return { ...row, status: 'AWAITING_CONFIG', raw_status: 'awaiting_config', last_error: msg, updated_at: now };
    }
    // Prevent instances from staying indefinitely in INITIALIZING (45s timeout)
    if (row.status === 'INITIALIZING' && row.updated_at) {
      const elapsed = Date.now() - Date.parse(row.updated_at);
      if (Number.isFinite(elapsed) && elapsed > 45_000) {
        const now = new Date().toISOString();
        const diag = 'Tempo limite de inicialização excedido. Clique em Conectar para reiniciar a sessão.';
        db.prepare("UPDATE whatsapp_instances SET status = 'DISCONNECTED', raw_status = 'init_timeout', last_error = ?, updated_at = ? WHERE id = ?").run(
          diag,
          now,
          row.id
        );
        this._logConnection(row.tenant_id, row.id, row.provider, 'instance.init_timeout', 'DISCONNECTED', diag);
        return { ...row, status: 'DISCONNECTED', raw_status: 'init_timeout', last_error: diag, updated_at: now };
      }
    }
    return row;
  }

  _sanitizeInstance(row) {
    if (!row) return null;
    const checked = this._checkStuckInitializing(row);
    const { credentials_enc, webhook_secret_enc, ...safe } = checked;
    let nodeName = null;
    let nodeBaseUrl = null;
    if (checked.node_id) {
      const node = db.prepare('SELECT name, base_url FROM whatsapp_provider_nodes WHERE id = ?').get(checked.node_id);
      if (node) {
        nodeName = node.name;
        nodeBaseUrl = node.base_url;
      }
    }
    const isWahaConfigured = this._hasWahaConfiguration(checked);
    return {
      ...safe,
      statusLabel: INSTANCE_STATE_LABELS_PT[checked.status] || checked.status,
      nodeName,
      nodeBaseUrl,
      isWahaConfigured,
      config: JSON.parse(checked.config_json || '{}'),
      capabilities: JSON.parse(checked.capabilities_json || '{}'),
      hasCredentials: Boolean(credentials_enc),
      hasWebhookSecret: Boolean(webhook_secret_enc),
    };
  }

  _resolveInstanceCredentials(row) {
    const own = decryptJsonSecret(row.credentials_enc);
    if (row.provider === 'waha' && row.node_id) {
      const node = db.prepare('SELECT * FROM whatsapp_provider_nodes WHERE id = ?').get(row.node_id);
      if (node) {
        const nodeCreds = decryptJsonSecret(node.credentials_enc);
        return { baseUrl: node.base_url, ...nodeCreds, ...own };
      }
    }
    return own;
  }

  listInstances(tenantId) {
    const rows = db.prepare('SELECT * FROM whatsapp_instances WHERE tenant_id = ? ORDER BY created_at DESC').all(tenantId);
    return rows.map((r) => this._sanitizeInstance(r));
  }

  getInstanceForTenant(tenantId, instanceId) {
    const row = db.prepare('SELECT * FROM whatsapp_instances WHERE id = ? AND tenant_id = ?').get(instanceId, tenantId);
    return this._sanitizeInstance(row);
  }

  createInstance({
    tenantId,
    name,
    provider,
    departmentId = null,
    teamId = null,
    nodeId = null,
    externalSessionId = null,
    credentials = {},
    config = {},
    allowDraft = false,
    actorUserId = null,
  }) {
    const prov = String(provider || 'baileys').toLowerCase();
    const adapter = this.getAdapter(prov);

    // 1. Check entitlements & provider enablement (backend-enforced!)
    const ent = getTenantEntitlements(tenantId);
    if (!ent.allowedProviders.includes(prov)) {
      const err = new Error(`Provedor '${prov}' não está habilitado ou permitido no plano atual.`);
      err.statusCode = 403;
      err.code = 'PROVIDER_NOT_ALLOWED';
      throw err;
    }

    // 2. Enforce total and per-provider instance limits
    const totalCount = Number(
      db.prepare("SELECT COUNT(*) as c FROM whatsapp_instances WHERE tenant_id = ? AND status != 'STOPPED'").get(tenantId)?.c || 0
    );
    const totalCheck = checkTenantLimit(tenantId, 'max_whatsapp_instances', totalCount, 1);
    if (!totalCheck.allowed) {
      const err = new Error(totalCheck.reason);
      err.statusCode = 403;
      err.code = totalCheck.code;
      throw err;
    }

    const provLimitKey = `max_${prov}_instances`;
    const provCount = Number(
      db.prepare("SELECT COUNT(*) as c FROM whatsapp_instances WHERE tenant_id = ? AND provider = ? AND status != 'STOPPED'").get(tenantId, prov)?.c || 0
    );
    const provCheck = checkTenantLimit(tenantId, provLimitKey, provCount, 1);
    if (!provCheck.allowed) {
      const err = new Error(provCheck.reason);
      err.statusCode = 403;
      err.code = provCheck.code;
      throw err;
    }

    // 3. Validate provider-specific required configuration
    let resolvedNodeId = nodeId || null;
    let initialStatus = 'CREATED';
    let initialRawStatus = 'created';
    let initialError = null;

    if (prov === 'waha') {
      if (resolvedNodeId) {
        const chosen = db.prepare("SELECT * FROM whatsapp_provider_nodes WHERE id = ? AND provider = 'waha'").get(resolvedNodeId);
        if (!chosen) {
          throw Object.assign(new Error('Servidor WAHA selecionado não foi encontrado.'), { statusCode: 400, code: 'WAHA_NODE_NOT_FOUND' });
        }
        db.prepare('UPDATE whatsapp_provider_nodes SET active_sessions = active_sessions + 1 WHERE id = ?').run(chosen.id);
      } else if (!credentials.baseUrl && !credentials.url) {
        const node = this.selectAvailableWahaNode();
        if (node) {
          resolvedNodeId = node.id;
          db.prepare('UPDATE whatsapp_provider_nodes SET active_sessions = active_sessions + 1 WHERE id = ?').run(node.id);
        }
      }

      const hasWahaServer = Boolean(resolvedNodeId || credentials.baseUrl || credentials.url || process.env.WAHA_BASE_URL);
      if (!hasWahaServer) {
        if (allowDraft) {
          initialStatus = 'AWAITING_CONFIG';
          initialRawStatus = 'awaiting_config';
          initialError = 'Instância criada como rascunho. Configure um servidor WAHA para conectar.';
        } else {
          const err = new Error(
            'Nenhum servidor WAHA configurado. Cadastre ou selecione um servidor WAHA antes de criar uma instância operacional, ou salve como rascunho.'
          );
          err.statusCode = 422;
          err.code = 'WAHA_SERVER_NOT_CONFIGURED';
          throw err;
        }
      }
    } else if (prov === 'meta') {
      if (!credentials.phoneNumberId || !credentials.token) {
        if (allowDraft) {
          initialStatus = 'AWAITING_CONFIG';
          initialRawStatus = 'awaiting_config';
          initialError = 'Informe Phone Number ID e Token da Meta Cloud API para ativar.';
        } else {
          throw Object.assign(new Error('Meta Cloud API exige Phone Number ID e System User Token.'), {
            statusCode: 422,
            code: 'META_CREDENTIALS_REQUIRED',
          });
        }
      }
    } else if (prov === 'evolution') {
      if (!credentials.baseUrl && !credentials.url && !allowDraft) {
        initialStatus = 'AWAITING_CONFIG';
        initialRawStatus = 'awaiting_config';
        initialError = 'Configure a URL e a API Key do servidor Evolution para conectar.';
      }
    }

    const id = uid('inst');
    const now = new Date().toISOString();
    const webhookSecret = 'whs_' + crypto.randomBytes(20).toString('hex');
    const cleanCustomSession = externalSessionId ? String(externalSessionId).trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
    const finalSessionId =
      cleanCustomSession || (prov === 'waha' ? buildWahaSessionName(tenantId, id) : `${prov}_${tenantId}_${id}`);

    db.prepare(
      `INSERT INTO whatsapp_instances
        (id, tenant_id, name, provider, external_session_id, status, raw_status, department_id, team_id, node_id, credentials_enc, webhook_secret_enc, config_json, capabilities_json, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      tenantId,
      String(name || `WhatsApp ${prov}`).slice(0, 120),
      prov,
      finalSessionId,
      initialStatus,
      initialRawStatus,
      departmentId,
      teamId,
      resolvedNodeId,
      encryptJsonSecret(credentials),
      encryptJsonSecret({ secret: webhookSecret }),
      JSON.stringify(config),
      JSON.stringify(adapter.getCapabilities()),
      initialError,
      now,
      now
    );

    this._logConnection(tenantId, id, prov, 'instance.created', initialStatus, initialError);
    logSaasAudit({
      tenantId,
      actorUserId,
      action: 'whatsapp.instance.create',
      resource: 'whatsapp_instance',
      resourceId: id,
      metadata: { provider: prov, departmentId, status: initialStatus },
    });

    return this.getInstanceForTenant(tenantId, id);
  }

  updateInstanceConfig(tenantId, instanceId, updates = {}, actorUserId = null) {
    const row = db.prepare('SELECT * FROM whatsapp_instances WHERE id = ? AND tenant_id = ?').get(instanceId, tenantId);
    if (!row) throw Object.assign(new Error('Instância não encontrada.'), { statusCode: 404 });

    const existingCreds = decryptJsonSecret(row.credentials_enc);
    const incomingCreds = updates.credentials && typeof updates.credentials === 'object' ? updates.credentials : {};
    const mergedCreds = { ...existingCreds };
    for (const [k, v] of Object.entries(incomingCreds)) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        mergedCreds[k] = typeof v === 'string' ? v.trim() : v;
      }
    }

    const existingConfig = JSON.parse(row.config_json || '{}');
    const mergedConfig = { ...existingConfig, ...(updates.config && typeof updates.config === 'object' ? updates.config : {}) };

    const nextName = updates.name !== undefined ? String(updates.name).trim().slice(0, 120) : row.name;
    const nextDept = updates.departmentId !== undefined ? updates.departmentId || null : row.department_id;
    const nextTeam = updates.teamId !== undefined ? updates.teamId || null : row.team_id;
    const nextNodeId = updates.nodeId !== undefined ? updates.nodeId || null : row.node_id;
    const nextSession =
      updates.externalSessionId !== undefined && String(updates.externalSessionId).trim()
        ? String(updates.externalSessionId).trim().replace(/[^a-zA-Z0-9_-]/g, '')
        : row.external_session_id;

    // Update node active_sessions counters if node changed
    if (nextNodeId !== row.node_id) {
      if (row.node_id) {
        db.prepare('UPDATE whatsapp_provider_nodes SET active_sessions = MAX(0, active_sessions - 1) WHERE id = ?').run(row.node_id);
      }
      if (nextNodeId) {
        const targetNode = db.prepare('SELECT id FROM whatsapp_provider_nodes WHERE id = ?').get(nextNodeId);
        if (!targetNode) throw Object.assign(new Error('Servidor selecionado não encontrado.'), { statusCode: 400 });
        db.prepare('UPDATE whatsapp_provider_nodes SET active_sessions = active_sessions + 1 WHERE id = ?').run(nextNodeId);
      }
    }

    let nextStatus = row.status;
    let nextError = row.last_error;
    if (row.provider === 'waha') {
      const hasServer = Boolean(nextNodeId || mergedCreds.baseUrl || mergedCreds.url || process.env.WAHA_BASE_URL);
      if (hasServer && (row.status === 'AWAITING_CONFIG' || row.status === 'ERROR')) {
        nextStatus = 'CREATED';
        nextError = null;
      } else if (!hasServer && row.status !== 'CONNECTED') {
        nextStatus = 'AWAITING_CONFIG';
        nextError = 'Instância criada, mas o servidor WAHA ainda não foi configurado.';
      }
    } else if (row.provider === 'meta' && mergedCreds.phoneNumberId && mergedCreds.token && row.status === 'AWAITING_CONFIG') {
      nextStatus = 'CREATED';
      nextError = null;
    } else if (row.provider === 'evolution' && (mergedCreds.baseUrl || mergedCreds.url) && row.status === 'AWAITING_CONFIG') {
      nextStatus = 'CREATED';
      nextError = null;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE whatsapp_instances
       SET name = ?, department_id = ?, team_id = ?, node_id = ?, external_session_id = ?,
           credentials_enc = ?, config_json = ?, status = ?, last_error = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).run(
      nextName,
      nextDept,
      nextTeam,
      nextNodeId,
      nextSession,
      encryptJsonSecret(mergedCreds),
      JSON.stringify(mergedConfig),
      nextStatus,
      nextError,
      now,
      instanceId,
      tenantId
    );

    this._logConnection(tenantId, instanceId, row.provider, 'instance.configured', nextStatus);
    logSaasAudit({
      tenantId,
      actorUserId,
      action: 'whatsapp.instance.configure',
      resource: 'whatsapp_instance',
      resourceId: instanceId,
      metadata: { provider: row.provider, nodeId: nextNodeId, status: nextStatus },
    });
    return this.getInstanceForTenant(tenantId, instanceId);
  }

  async connectInstance(tenantId, instanceId, opts = {}) {
    const row = db.prepare('SELECT * FROM whatsapp_instances WHERE id = ? AND tenant_id = ?').get(instanceId, tenantId);
    if (!row) throw Object.assign(new Error('Instância não encontrada.'), { statusCode: 404 });

    if (row.provider === 'waha' && !this._hasWahaConfiguration(row)) {
      const now = new Date().toISOString();
      const msg = 'Servidor WAHA não configurado para esta instância. Cadastre ou selecione um servidor WAHA em Configurar.';
      db.prepare("UPDATE whatsapp_instances SET status = 'AWAITING_CONFIG', raw_status = 'awaiting_config', last_error = ?, updated_at = ? WHERE id = ? AND tenant_id = ?").run(
        msg,
        now,
        instanceId,
        tenantId
      );
      this._logConnection(tenantId, instanceId, row.provider, 'instance.connect_blocked', 'AWAITING_CONFIG', msg);
      throw Object.assign(new Error(msg), { statusCode: 422, code: 'WAHA_SERVER_NOT_CONFIGURED' });
    }

    const adapter = this.getAdapter(row.provider);
    const creds = this._resolveInstanceCredentials(row);
    try {
      let result;
      if (typeof adapter.startInstance === 'function') {
        result = await adapter.startInstance(row, creds, opts);
      } else if (typeof adapter.getStatus === 'function') {
        result = await adapter.getStatus(row, creds);
      } else {
        result = { status: 'CONNECTED', rawStatus: 'ready' };
      }
      const nextStatus = result?.status || 'INITIALIZING';
      const nextSession = result?.externalSessionId || row.external_session_id;
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE whatsapp_instances SET status = ?, raw_status = ?, external_session_id = ?, last_error = ?, last_connected_at = CASE WHEN ? = 'CONNECTED' THEN ? ELSE last_connected_at END, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).run(nextStatus, result?.rawStatus || nextStatus, nextSession, result?.lastError || null, nextStatus, now, now, instanceId, tenantId);
      this._logConnection(tenantId, instanceId, row.provider, 'instance.connect', nextStatus, result?.lastError || null);
      return { ...this.getInstanceForTenant(tenantId, instanceId), qrDataUrl: result?.qrDataUrl || null };
    } catch (err) {
      const now = new Date().toISOString();
      db.prepare("UPDATE whatsapp_instances SET status = 'ERROR', last_error = ?, updated_at = ? WHERE id = ? AND tenant_id = ?").run(
        err.message,
        now,
        instanceId,
        tenantId
      );
      this._logConnection(tenantId, instanceId, row.provider, 'instance.connect_error', 'ERROR', err.message);
      throw err;
    }
  }

  async reconnectInstance(tenantId, instanceId) {
    const row = db.prepare('SELECT * FROM whatsapp_instances WHERE id = ? AND tenant_id = ?').get(instanceId, tenantId);
    if (!row) throw Object.assign(new Error('Instância não encontrada.'), { statusCode: 404 });
    const now = new Date().toISOString();
    db.prepare("UPDATE whatsapp_instances SET status = 'RECONNECTING', raw_status = 'reconnecting', updated_at = ? WHERE id = ? AND tenant_id = ?").run(
      now,
      instanceId,
      tenantId
    );
    this._logConnection(tenantId, instanceId, row.provider, 'instance.reconnect', 'RECONNECTING');
    return this.connectInstance(tenantId, instanceId, { forceRestart: true });
  }

  async getInstanceQR(tenantId, instanceId) {
    const row = db.prepare('SELECT * FROM whatsapp_instances WHERE id = ? AND tenant_id = ?').get(instanceId, tenantId);
    if (!row) throw Object.assign(new Error('Instância não encontrada.'), { statusCode: 404 });
    const adapter = this.getAdapter(row.provider);
    const creds = this._resolveInstanceCredentials(row);
    let st = { status: row.status, rawStatus: row.raw_status, lastError: row.last_error };
    if (typeof adapter.getStatus === 'function') {
      try {
        st = { ...st, ...(await adapter.getStatus(row, creds)) };
      } catch {}
    }
    let qrDataUrl = st.qrDataUrl || null;
    if (!qrDataUrl && st.status !== 'CONNECTED' && typeof adapter.getQRCode === 'function') {
      try {
        const q = await adapter.getQRCode(row, creds);
        qrDataUrl = q?.qrDataUrl || null;
        if (qrDataUrl && st.status === 'INITIALIZING') st.status = 'QR_REQUIRED';
      } catch {}
    }
    if (st.status && st.status !== row.status) {
      db.prepare('UPDATE whatsapp_instances SET status = ?, raw_status = ?, last_error = ?, updated_at = ? WHERE id = ? AND tenant_id = ?').run(
        st.status,
        st.rawStatus || st.status,
        st.lastError || null,
        new Date().toISOString(),
        instanceId,
        tenantId
      );
    }
    return {
      instanceId: row.id,
      provider: row.provider,
      status: st.status || row.status,
      qrDataUrl,
      connectedUser: st.connectedUser || null,
      lastError: st.lastError || null,
    };
  }

  async disconnectInstance(tenantId, instanceId) {
    const row = db.prepare('SELECT * FROM whatsapp_instances WHERE id = ? AND tenant_id = ?').get(instanceId, tenantId);
    if (!row) throw Object.assign(new Error('Instância não encontrada.'), { statusCode: 404 });
    const adapter = this.getAdapter(row.provider);
    const creds = this._resolveInstanceCredentials(row);
    if (typeof adapter.stopInstance === 'function') {
      try {
        await adapter.stopInstance(row, creds);
      } catch {}
    }
    const now = new Date().toISOString();
    db.prepare("UPDATE whatsapp_instances SET status = 'STOPPED', raw_status = 'stopped', updated_at = ? WHERE id = ? AND tenant_id = ?").run(
      now,
      instanceId,
      tenantId
    );
    this._logConnection(tenantId, instanceId, row.provider, 'instance.disconnect', 'STOPPED');
    return this.getInstanceForTenant(tenantId, instanceId);
  }

  async deleteInstance(tenantId, instanceId, actorUserId = null) {
    const row = db.prepare('SELECT * FROM whatsapp_instances WHERE id = ? AND tenant_id = ?').get(instanceId, tenantId);
    if (!row) throw Object.assign(new Error('Instância não encontrada.'), { statusCode: 404 });
    const adapter = this.getAdapter(row.provider);
    const creds = this._resolveInstanceCredentials(row);
    if (typeof adapter.deleteInstance === 'function') {
      try {
        await adapter.deleteInstance(row, creds);
      } catch {}
    }
    if (row.node_id) {
      db.prepare('UPDATE whatsapp_provider_nodes SET active_sessions = MAX(0, active_sessions - 1) WHERE id = ?').run(row.node_id);
    }
    db.prepare('DELETE FROM whatsapp_instances WHERE id = ? AND tenant_id = ?').run(instanceId, tenantId);
    logSaasAudit({
      tenantId,
      actorUserId,
      action: 'whatsapp.instance.delete',
      resource: 'whatsapp_instance',
      resourceId: instanceId,
      metadata: { provider: row.provider },
    });
    return { deleted: true, instanceId };
  }

  /**
   * Explicit provider migration procedure:
   * - Never silently mutates a connected instance!
   * - Disconnects old session, creates/migrates target provider config, preserves all CRM contacts/messages.
   */
  async migrateInstanceProvider({ tenantId, instanceId, targetProvider, credentials = {}, confirmRePairing = false, actorUserId = null }) {
    const row = db.prepare('SELECT * FROM whatsapp_instances WHERE id = ? AND tenant_id = ?').get(instanceId, tenantId);
    if (!row) throw Object.assign(new Error('Instância não encontrada.'), { statusCode: 404 });
    const nextProv = String(targetProvider || '').toLowerCase();
    if (nextProv === row.provider) {
      throw Object.assign(new Error('A instância já utiliza este provedor.'), { statusCode: 400 });
    }
    if (!confirmRePairing) {
      throw Object.assign(
        new Error('Migração de provedor exige confirmação explícita (confirmRePairing=true) pois pode requerer novo pareamento.'),
        { statusCode: 400 }
      );
    }
    const ent = getTenantEntitlements(tenantId);
    if (!ent.allowedProviders.includes(nextProv)) {
      throw Object.assign(new Error(`Provedor destino '${nextProv}' não permitido para este tenant.`), { statusCode: 403 });
    }

    await this.disconnectInstance(tenantId, instanceId);
    const adapter = this.getAdapter(nextProv);
    const now = new Date().toISOString();
    const nextExternalId = nextProv === 'waha' ? buildWahaSessionName(tenantId, instanceId) : `${nextProv}_${tenantId}_${instanceId}`;
    db.prepare(
      `UPDATE whatsapp_instances
       SET provider = ?, external_session_id = ?, status = 'CREATED', raw_status = 'migrated', credentials_enc = ?, capabilities_json = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).run(nextProv, nextExternalId, encryptJsonSecret(credentials), JSON.stringify(adapter.getCapabilities()), now, instanceId, tenantId);

    this._logConnection(tenantId, instanceId, nextProv, 'instance.provider_migrated', 'CREATED', `from=${row.provider} to=${nextProv}`);
    logSaasAudit({
      tenantId,
      actorUserId,
      action: 'whatsapp.instance.migrate_provider',
      resource: 'whatsapp_instance',
      resourceId: instanceId,
      metadata: { from: row.provider, to: nextProv, historyPreserved: true },
    });
    return {
      migrated: true,
      fromProvider: row.provider,
      toProvider: nextProv,
      historyPreserved: true,
      rePairingRequired: nextProv !== 'meta',
      instance: this.getInstanceForTenant(tenantId, instanceId),
    };
  }

  /**
   * Routes outbound text strictly: Tenant -> Instance -> Provider -> Adapter.
   * Never sends via a different tenant's instance or wrong provider.
   */
  async sendText({ tenantId, instanceId, phone, text }) {
    const row = db.prepare('SELECT * FROM whatsapp_instances WHERE id = ? AND tenant_id = ?').get(instanceId, tenantId);
    if (!row) {
      return { sent: false, reason: 'Instância não encontrada ou não pertence a esta empresa.', code: 'INSTANCE_NOT_FOUND' };
    }
    const adapter = this.getAdapter(row.provider);
    const creds = this._resolveInstanceCredentials(row);
    try {
      const result = await adapter.sendText(row, creds, { phone, text });
      return { ...result, instanceId: row.id, tenantId: row.tenant_id, provider: row.provider };
    } catch (err) {
      // Failure in one provider MUST NOT crash other providers or tenants
      this._logConnection(tenantId, instanceId, row.provider, 'message.send_error', 'DEGRADED', err.message);
      return { sent: false, instanceId: row.id, tenantId: row.tenant_id, provider: row.provider, reason: err.message };
    }
  }

  /**
   * Processes an inbound webhook for a specific instanceId.
   * Resolves tenant strictly from internal `whatsapp_instances` table (NEVER trusts external tenant_id!).
   * Deduplicates messages using contextualized key `(tenantId:instanceId:providerMessageId)`.
   */
  async processInstanceWebhook({ instanceId, body, rawBody = null, headers = {}, providedSecret = null }) {
    const row = db.prepare('SELECT * FROM whatsapp_instances WHERE id = ?').get(instanceId);
    if (!row) {
      return { ok: false, statusCode: 404, error: 'Instância desconhecida.' };
    }

    const secretObj = decryptJsonSecret(row.webhook_secret_enc);
    const expectedSecret = secretObj.secret || '';
    if (expectedSecret && providedSecret !== undefined && providedSecret !== null) {
      const a = Buffer.from(String(providedSecret));
      const b = Buffer.from(String(expectedSecret));
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, statusCode: 401, error: 'Assinatura ou segredo de webhook inválido.' };
      }
    }

    const adapter = this.getAdapter(row.provider);
    if (typeof adapter.normalizeWebhook !== 'function') {
      return { ok: true, tenantId: row.tenant_id, instanceId: row.id, messages: [], duplicates: 0 };
    }

    const normalizedList = adapter.normalizeWebhook(body, { tenantId: row.tenant_id, instanceId: row.id });
    const accepted = [];
    let duplicates = 0;

    for (const msg of normalizedList) {
      if (msg.dedupKey) {
        const seen = db.prepare('SELECT 1 FROM whatsapp_message_dedup WHERE dedup_key = ?').get(msg.dedupKey);
        if (seen) {
          duplicates += 1;
          continue;
        }
        db.prepare(
          'INSERT INTO whatsapp_message_dedup (dedup_key, tenant_id, instance_id, provider_message_id, created_at) VALUES (?, ?, ?, ?, ?)'
        ).run(msg.dedupKey, row.tenant_id, row.id, msg.providerMessageId, new Date().toISOString());
      }
      accepted.push(msg);
    }

    return {
      ok: true,
      tenantId: row.tenant_id,
      instanceId: row.id,
      provider: row.provider,
      messages: accepted,
      duplicates,
    };
  }
}

export const defaultProviderManager = new WhatsAppProviderManager();
