import { query, queryOne, withTenantTransaction } from '../pg-pool.mjs';
import { jsonParam, normalizePhone, parseJson, nowIso } from './_helpers.mjs';

const LEASE_TTL_MS = 60_000;

function mapInstance(row) {
  if (!row) return null;
  return { ...row, config: parseJson(row.config_json, {}), capabilities: parseJson(row.capabilities_json, {}) };
}

// ---------------------------------------------------------------------------
// Instances (tenant-scoped / RLS)
// ---------------------------------------------------------------------------

export async function getInstance(tenantId, instanceId) {
  return mapInstance(
    await queryOne('SELECT * FROM whatsapp_instances WHERE tenant_id = $1 AND id = $2', [tenantId, instanceId], {
      tenantId,
    })
  );
}

export async function listInstances(tenantId, { provider = null } = {}) {
  const rows = provider
    ? await query('SELECT * FROM whatsapp_instances WHERE tenant_id = $1 AND provider = $2 ORDER BY created_at DESC', [tenantId, provider], { tenantId })
    : await query('SELECT * FROM whatsapp_instances WHERE tenant_id = $1 ORDER BY created_at DESC', [tenantId], { tenantId });
  return rows.map(mapInstance);
}

export async function createInstance({
  id,
  tenantId,
  name,
  provider,
  phoneNumber = null,
  externalSessionId = null,
  status = 'CREATED',
  nodeId = null,
  config = {},
  capabilities = {},
}) {
  const row = await queryOne(
    `INSERT INTO whatsapp_instances
       (id, tenant_id, name, provider, phone_number, external_session_id, status, node_id, config_json, capabilities_json, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,NOW(),NOW())
     RETURNING *`,
    [id, tenantId, name, provider, phoneNumber, externalSessionId, status, nodeId, jsonParam(config), jsonParam(capabilities)],
    { tenantId }
  );
  return mapInstance(row);
}

export async function updateInstanceStatus(tenantId, instanceId, { status, rawStatus = null, lastError = null, phoneNumber = null }) {
  const row = await queryOne(
    `UPDATE whatsapp_instances
     SET status = $3,
         raw_status = $4,
         last_error = $5,
         phone_number = COALESCE($6, phone_number),
         last_connected_at = CASE WHEN $3 = 'CONNECTED' THEN NOW() ELSE last_connected_at END,
         updated_at = NOW()
     WHERE tenant_id = $1 AND id = $2
     RETURNING *`,
    [tenantId, instanceId, status, rawStatus || status, lastError || null, phoneNumber || null],
    { tenantId }
  );
  return mapInstance(row);
}

export async function listRestorableBaileysSessions(tenantId, limit = 50) {
  const rows = await query(
    `SELECT id, tenant_id FROM whatsapp_instances
     WHERE tenant_id = $1 AND provider = 'baileys'
       AND status IN ('CONNECTED','RECONNECTING','INITIALIZING')
     ORDER BY updated_at DESC LIMIT $2`,
    [tenantId, Math.max(1, Math.min(500, Number(limit) || 50))],
    { tenantId }
  );
  return rows;
}

export async function logConnection(tenantId, { instanceId, provider, event, status = null, detail = null }) {
  const id = `wcl_${Math.random().toString(16).slice(2)}`;
  await query(
    `INSERT INTO whatsapp_connection_logs (id, tenant_id, instance_id, provider, event, status, detail, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())`,
    [id, tenantId, instanceId, provider, event, status, detail],
    { tenantId }
  );
  return id;
}

// ---------------------------------------------------------------------------
// Distributed session leases (tenant-scoped / RLS)
// ---------------------------------------------------------------------------

/**
 * Atomic fencing lease acquisition. Mirrors the legacy SQLite semantics but is
 * race-safe under PostgreSQL row locking.
 */
export async function acquireSessionLease({ instanceId, tenantId, workerId, ttlMs = LEASE_TTL_MS, nowMs = Date.now() }) {
  const nowIso = new Date(nowMs).toISOString();
  const leasedUntil = new Date(nowMs + ttlMs).toISOString();

  return withTenantTransaction(tenantId, async (client) => {
    const inserted = await client.query(
      `INSERT INTO whatsapp_session_leases (instance_id, tenant_id, worker_id, fencing_token, leased_until, updated_at)
       VALUES ($1,$2,$3,1,$4,$5)
       ON CONFLICT (instance_id) DO NOTHING
       RETURNING *`,
      [instanceId, tenantId, workerId, leasedUntil, nowIso]
    );
    if (inserted.rows[0]) return { acquired: true, workerId, fencingToken: 1, leasedUntil };

    const { rows } = await client.query(
      'SELECT * FROM whatsapp_session_leases WHERE instance_id = $1 FOR UPDATE',
      [instanceId]
    );
    const existing = rows[0];
    if (!existing) {
      // Should not happen within the same transaction, but be defensive.
      return { acquired: false, reason: 'Lease indisponível.' };
    }

    if (existing.worker_id === workerId) {
      await client.query(
        'UPDATE whatsapp_session_leases SET leased_until = $2, updated_at = $3 WHERE instance_id = $1',
        [instanceId, leasedUntil, nowIso]
      );
      return { acquired: true, workerId, fencingToken: Number(existing.fencing_token), leasedUntil };
    }

    if (new Date(existing.leased_until).getTime() > nowMs) {
      return {
        acquired: false,
        ownerWorkerId: existing.worker_id,
        fencingToken: Number(existing.fencing_token),
        leasedUntil: existing.leased_until,
        reason: `Sessão já pertence ao worker ${existing.worker_id} até ${existing.leased_until}.`,
      };
    }

    const nextToken = Number(existing.fencing_token) + 1;
    await client.query(
      `UPDATE whatsapp_session_leases
       SET worker_id = $2, tenant_id = $3, fencing_token = $4, leased_until = $5, updated_at = $6
       WHERE instance_id = $1`,
      [instanceId, workerId, tenantId, nextToken, leasedUntil, nowIso]
    );
    return { acquired: true, workerId, fencingToken: nextToken, leasedUntil };
  });
}

export async function releaseSessionLease({ instanceId, tenantId, workerId }) {
  await withTenantTransaction(tenantId, (client) =>
    client.query('DELETE FROM whatsapp_session_leases WHERE instance_id = $1 AND worker_id = $2', [instanceId, workerId])
  );
  return { released: true };
}

export async function listLeases(tenantId) {
  return query('SELECT * FROM whatsapp_session_leases WHERE tenant_id = $1', [tenantId], { tenantId });
}

// ---------------------------------------------------------------------------
// JID mappings (tenant-scoped / RLS)
// ---------------------------------------------------------------------------

export async function rememberInstanceJid(tenantId, instanceId, phone, jid) {
  const clean = normalizePhone(phone);
  if (!clean || !jid) return;
  await query(
    `INSERT INTO wa_instance_jids (tenant_id, instance_id, phone, jid, updated_at)
     VALUES ($1,$2,$3,$4,NOW())
     ON CONFLICT (tenant_id, instance_id, phone)
     DO UPDATE SET jid = EXCLUDED.jid, updated_at = NOW()`,
    [tenantId, instanceId, clean, jid],
    { tenantId }
  );
}

export async function resolvePhoneFromInstanceJid(tenantId, instanceId, jid) {
  if (!jid) return null;
  const row = await queryOne(
    `SELECT phone FROM wa_instance_jids
     WHERE tenant_id = $1 AND instance_id = $2 AND jid = $3
     ORDER BY updated_at DESC LIMIT 1`,
    [tenantId, instanceId, jid],
    { tenantId }
  );
  const lidDigits = String(jid).replace(/[:@].+$/, '').replace(/\D/g, '');
  if (row?.phone && row.phone !== lidDigits) return row.phone;
  return null;
}

export async function resolveInstanceJid(tenantId, instanceId, phone) {
  const clean = normalizePhone(phone);
  const row = await queryOne(
    'SELECT jid FROM wa_instance_jids WHERE tenant_id = $1 AND instance_id = $2 AND phone = $3',
    [tenantId, instanceId, clean],
    { tenantId }
  );
  return row?.jid || `${clean}@s.whatsapp.net`;
}

// ---------------------------------------------------------------------------
// Provider nodes (platform-global, no tenant RLS)
// ---------------------------------------------------------------------------

export async function heartbeatProviderNode({ id, provider = 'baileys', name, region = 'br-south', maxSessions = 50, activeSessions = 0, status = 'online', priority = 100 }) {
  const row = await queryOne(
    `INSERT INTO whatsapp_provider_nodes
       (id, provider, name, region, max_sessions, active_sessions, priority, status, last_heartbeat_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW(),NOW())
     ON CONFLICT (id) DO UPDATE
       SET provider = EXCLUDED.provider,
           name = EXCLUDED.name,
           region = EXCLUDED.region,
           max_sessions = EXCLUDED.max_sessions,
           active_sessions = EXCLUDED.active_sessions,
           priority = EXCLUDED.priority,
           status = EXCLUDED.status,
           last_heartbeat_at = NOW()
     RETURNING *`,
    [id, provider, name || id, region, Number(maxSessions) || 50, Number(activeSessions) || 0, Number(priority) || 100, status]
  );
  return row;
}

export async function markProviderNodeOffline(id) {
  await query("UPDATE whatsapp_provider_nodes SET status = 'offline', active_sessions = 0 WHERE id = $1", [id]);
}

export async function listProviderNodes({ provider = null } = {}) {
  return provider
    ? query('SELECT * FROM whatsapp_provider_nodes WHERE provider = $1 ORDER BY priority ASC', [provider])
    : query('SELECT * FROM whatsapp_provider_nodes ORDER BY priority ASC');
}

export { nowIso };

export const whatsappRepository = {
  getInstance,
  listInstances,
  createInstance,
  updateInstanceStatus,
  listRestorableBaileysSessions,
  logConnection,
  acquireSessionLease,
  releaseSessionLease,
  listLeases,
  rememberInstanceJid,
  resolvePhoneFromInstanceJid,
  resolveInstanceJid,
  heartbeatProviderNode,
  markProviderNodeOffline,
  listProviderNodes,
};
