import crypto from 'node:crypto';
import { query, queryOne, withTenantTransaction } from '../pg-pool.mjs';
import { jsonParam, normalizePhone, parseJson, toCents, nowIso } from './_helpers.mjs';

function mapContact(row) {
  if (!row) return null;
  return {
    ...row,
    dossier: parseJson(row.dossier_json, {}),
    tags: parseJson(row.tags_json, []),
  };
}

const WRITABLE_FIELDS = new Set([
  'name',
  'phone',
  'normalized_phone',
  'email',
  'stage',
  'niche',
  'deal_value_cents',
  'dossier_json',
  'tags_json',
  'assigned_user_id',
  'ai_paused_until',
  'last_message_at',
]);

export async function getContactById(tenantId, contactId) {
  return mapContact(
    await queryOne('SELECT * FROM contacts WHERE tenant_id = $1 AND id = $2', [tenantId, contactId], { tenantId })
  );
}

export async function getContactByPhone(tenantId, phone) {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  return mapContact(
    await queryOne(
      'SELECT * FROM contacts WHERE tenant_id = $1 AND normalized_phone = $2',
      [tenantId, normalized],
      { tenantId }
    )
  );
}

export async function listContacts(tenantId, { stage = null, limit = 200 } = {}) {
  const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 200));
  const rows = stage
    ? await query(
        `SELECT * FROM contacts WHERE tenant_id = $1 AND stage = $2
         ORDER BY COALESCE(last_message_at, created_at) DESC LIMIT $3`,
        [tenantId, stage, safeLimit],
        { tenantId }
      )
    : await query(
        `SELECT * FROM contacts WHERE tenant_id = $1
         ORDER BY COALESCE(last_message_at, created_at) DESC LIMIT $2`,
        [tenantId, safeLimit],
        { tenantId }
      );
  return rows.map(mapContact);
}

export async function searchContacts(tenantId, term, limit = 8) {
  const pattern = `%${String(term || '').replace(/[\\%_]/g, '\\$&')}%`;
  const rows = await query(
    `SELECT * FROM contacts
     WHERE tenant_id = $1 AND (name ILIKE $2 ESCAPE '\\' OR phone ILIKE $2 ESCAPE '\\')
     ORDER BY COALESCE(last_message_at, created_at) DESC LIMIT $3`,
    [tenantId, pattern, Math.max(1, Math.min(50, Number(limit) || 8))],
    { tenantId }
  );
  return rows.map(mapContact);
}

/**
 * Inserts a contact; when `client` is passed the insert joins the caller's
 * transaction (used by the inbound contact+message atomic flow).
 */
export async function insertContact(client, tenantId, data) {
  const id = data.id || `cnt_${crypto.randomBytes(6).toString('hex')}`;
  const phone = String(data.phone || '');
  const normalized = normalizePhone(phone) || data.normalized_phone || id;
  const { rows } = await client.query(
    `INSERT INTO contacts (id, tenant_id, name, phone, normalized_phone, email, stage, niche, deal_value_cents, dossier_json, tags_json, last_message_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,NOW())
     RETURNING *`,
    [
      id,
      tenantId,
      data.name || `Lead ${normalized.slice(-4)}`,
      phone || normalized,
      normalized,
      data.email || null,
      data.stage || 'novo',
      data.niche || 'geral',
      Number.isFinite(Number(data.deal_value_cents)) ? Number(data.deal_value_cents) : toCents(data.deal_value),
      jsonParam(data.dossier ?? data.dossier_json ?? {}),
      jsonParam(data.tags ?? data.tags_json ?? []),
      data.last_message_at || nowIso(),
    ]
  );
  return mapContact(rows[0]);
}

export async function createContact(tenantId, data) {
  return withTenantTransaction(tenantId, (client) => insertContact(client, tenantId, data));
}

/**
 * Idempotent upsert by (tenant_id, normalized_phone). Returns the existing row
 * on conflict, only bumping last_message_at when provided.
 */
export async function upsertContactByPhone(client, tenantId, data) {
  const id = data.id || `cnt_${crypto.randomBytes(6).toString('hex')}`;
  const phone = String(data.phone || '');
  const normalized = normalizePhone(phone) || data.normalized_phone || id;
  const { rows } = await client.query(
    `INSERT INTO contacts (id, tenant_id, name, phone, normalized_phone, email, stage, niche, deal_value_cents, dossier_json, tags_json, last_message_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,NOW())
     ON CONFLICT (tenant_id, normalized_phone) DO UPDATE
       SET last_message_at = COALESCE(EXCLUDED.last_message_at, contacts.last_message_at)
     RETURNING *`,
    [
      id,
      tenantId,
      data.name || `Lead ${normalized.slice(-4)}`,
      phone || normalized,
      normalized,
      data.email || null,
      data.stage || 'novo',
      data.niche || 'geral',
      Number.isFinite(Number(data.deal_value_cents)) ? Number(data.deal_value_cents) : toCents(data.deal_value),
      jsonParam(data.dossier ?? data.dossier_json ?? {}),
      jsonParam(data.tags ?? data.tags_json ?? []),
      data.last_message_at || nowIso(),
    ]
  );
  return mapContact(rows[0]);
}

export async function updateContact(tenantId, contactId, patch = {}) {
  const sets = [];
  const params = [tenantId, contactId];
  for (const [key, value] of Object.entries(patch)) {
    if (!WRITABLE_FIELDS.has(key)) continue;
    params.push(key.endsWith('_json') ? jsonParam(value) : value);
    sets.push(`${key} = $${params.length}${key.endsWith('_json') ? '::jsonb' : ''}`);
  }
  if (!sets.length) return getContactById(tenantId, contactId);
  const row = await queryOne(
    `UPDATE contacts SET ${sets.join(', ')} WHERE tenant_id = $1 AND id = $2 RETURNING *`,
    params,
    { tenantId }
  );
  return mapContact(row);
}

export async function setLastMessageAt(tenantId, contactId, at = nowIso()) {
  await query('UPDATE contacts SET last_message_at = $3 WHERE tenant_id = $1 AND id = $2', [tenantId, contactId, at], {
    tenantId,
  });
}

export async function pauseAutomation(tenantId, contactId, until) {
  await query('UPDATE contacts SET ai_paused_until = $3 WHERE tenant_id = $1 AND id = $2', [tenantId, contactId, until], {
    tenantId,
  });
  return until;
}

export async function resumeAutomation(tenantId, contactId) {
  await query('UPDATE contacts SET ai_paused_until = NULL WHERE tenant_id = $1 AND id = $2', [tenantId, contactId], {
    tenantId,
  });
}

export const contactsRepository = {
  getContactById,
  getContactByPhone,
  listContacts,
  searchContacts,
  createContact,
  updateContact,
  setLastMessageAt,
  pauseAutomation,
  resumeAutomation,
  insertContact,
  upsertContactByPhone,
  normalizePhone,
};
