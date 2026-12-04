import crypto from 'node:crypto';
import { query, queryOne, withTenantTransaction } from '../pg-pool.mjs';
import { parseJson, nowIso } from './_helpers.mjs';

const roundRobinCursor = new Map(); // `${tenantId}:${departmentId}` -> index

function mapConversation(row) {
  if (!row) return null;
  return { ...row, tags: parseJson(row.tags_json, []) };
}

function withSla(row) {
  const conv = mapConversation(row);
  if (!conv) return conv;
  return {
    ...conv,
    slaBreached: Boolean(
      conv.status !== 'resolved' && !conv.first_response_at && conv.sla_due_at && Date.parse(conv.sla_due_at) < Date.now()
    ),
  };
}

export async function getConversation(tenantId, conversationId) {
  return mapConversation(
    await queryOne('SELECT * FROM conversations WHERE tenant_id = $1 AND id = $2', [tenantId, conversationId], {
      tenantId,
    })
  );
}

export async function createConversation({
  tenantId,
  contactId,
  instanceId = null,
  channel = 'whatsapp',
  departmentId = null,
  assignedUserId = null,
  priority = 'normal',
  slaFirstResponseSec = 300,
}) {
  const id = `conv_${crypto.randomBytes(6).toString('hex')}`;
  const slaDueAt = new Date(Date.now() + Number(slaFirstResponseSec || 300) * 1000).toISOString();
  const row = await queryOne(
    `INSERT INTO conversations
       (id, tenant_id, contact_id, instance_id, channel, status, priority, department_id, assigned_user_id,
        tags_json, sla_due_at, last_message_at, created_at)
     VALUES ($1,$2,$3,$4,$5,'open',$6,$7,$8,'[]'::jsonb,$9,NOW(),NOW())
     RETURNING *`,
    [id, tenantId, contactId, instanceId, channel, priority, departmentId, assignedUserId, slaDueAt],
    { tenantId }
  );
  return mapConversation(row);
}

/** Returns the latest open conversation for contact/instance, creating one if absent. */
export async function ensureOpenConversation(tenantId, {
  contactId,
  instanceId = null,
  channel = 'whatsapp',
  departmentId = null,
  assignedUserId = null,
  priority = 'normal',
  slaFirstResponseSec = 300,
}) {
  return withTenantTransaction(tenantId, async (client) => {
    const existing = await client.query(
      `SELECT * FROM conversations
       WHERE tenant_id = $1 AND contact_id = $2 AND status <> 'resolved'
         AND ($3::text IS NULL OR instance_id = $3)
       ORDER BY COALESCE(last_message_at, created_at) DESC LIMIT 1`,
      [tenantId, contactId, instanceId]
    );
    if (existing.rows[0]) return mapConversation(existing.rows[0]);

    const id = `conv_${crypto.randomBytes(6).toString('hex')}`;
    const slaDueAt = new Date(Date.now() + Number(slaFirstResponseSec || 300) * 1000).toISOString();
    const created = await client.query(
      `INSERT INTO conversations
         (id, tenant_id, contact_id, instance_id, channel, status, priority, department_id, assigned_user_id,
          tags_json, sla_due_at, last_message_at, created_at)
       VALUES ($1,$2,$3,$4,$5,'open',$6,$7,$8,'[]'::jsonb,$9,NOW(),NOW())
       RETURNING *`,
      [id, tenantId, contactId, instanceId, channel, priority, departmentId, assignedUserId, slaDueAt]
    );
    return mapConversation(created.rows[0]);
  });
}

export async function listConversations(tenantId, { status = null, assignedUserId = null, departmentId = null, limit = 200 } = {}) {
  const clauses = ['tenant_id = $1'];
  const params = [tenantId];
  if (status) {
    params.push(status);
    clauses.push(`status = $${params.length}`);
  }
  if (assignedUserId) {
    params.push(assignedUserId);
    clauses.push(`assigned_user_id = $${params.length}`);
  }
  if (departmentId) {
    params.push(departmentId);
    clauses.push(`department_id = $${params.length}`);
  }
  params.push(Math.max(1, Math.min(1000, Number(limit) || 200)));
  const rows = await query(
    `SELECT * FROM conversations WHERE ${clauses.join(' AND ')}
     ORDER BY COALESCE(last_message_at, created_at) DESC LIMIT $${params.length}`,
    params,
    { tenantId }
  );
  return rows.map(withSla);
}

export async function assignConversation(tenantId, conversationId, { userId = null, departmentId = undefined }) {
  const row = await queryOne(
    `UPDATE conversations
     SET assigned_user_id = $3, department_id = COALESCE($4, department_id)
     WHERE tenant_id = $1 AND id = $2 RETURNING *`,
    [tenantId, conversationId, userId, departmentId === undefined ? null : departmentId],
    { tenantId }
  );
  return mapConversation(row);
}

export async function touchConversation(tenantId, conversationId, at = nowIso()) {
  await query('UPDATE conversations SET last_message_at = $3 WHERE tenant_id = $1 AND id = $2', [tenantId, conversationId, at], {
    tenantId,
  });
}

export async function markFirstResponse(tenantId, conversationId) {
  await query(
    `UPDATE conversations SET first_response_at = COALESCE(first_response_at, NOW()) WHERE tenant_id = $1 AND id = $2`,
    [tenantId, conversationId],
    { tenantId }
  );
}

export async function resolveConversation(tenantId, conversationId) {
  const row = await queryOne(
    `UPDATE conversations SET status = 'resolved', resolved_at = NOW()
     WHERE tenant_id = $1 AND id = $2 RETURNING *`,
    [tenantId, conversationId],
    { tenantId }
  );
  return mapConversation(row);
}

export async function addNote(tenantId, { conversationId, authorUserId, body }) {
  const id = `note_${crypto.randomBytes(6).toString('hex')}`;
  const row = await queryOne(
    `INSERT INTO conversation_notes (id, tenant_id, conversation_id, author_user_id, body, created_at)
     VALUES ($1,$2,$3,$4,$5,NOW()) RETURNING *`,
    [id, tenantId, conversationId, authorUserId, String(body || '').slice(0, 2000)],
    { tenantId }
  );
  return row;
}

export async function listNotes(tenantId, conversationId, limit = 100) {
  return query(
    `SELECT * FROM conversation_notes WHERE tenant_id = $1 AND conversation_id = $2
     ORDER BY created_at DESC LIMIT $3`,
    [tenantId, conversationId, Math.max(1, Math.min(500, Number(limit) || 100))],
    { tenantId }
  );
}

export async function pickAssigneeForDepartment({ tenantId, departmentId = null, mode = 'round_robin', candidateUserIds = [] }) {
  if (!candidateUserIds.length) return null;
  if (mode === 'manual') return null;
  if (mode === 'least_busy') {
    let bestUser = candidateUserIds[0];
    let bestCount = Infinity;
    for (const userId of candidateUserIds) {
      const row = await queryOne(
        `SELECT COUNT(*)::int AS c FROM conversations
         WHERE tenant_id = $1 AND assigned_user_id = $2 AND status IN ('open','pending')`,
        [tenantId, userId],
        { tenantId }
      );
      const count = Number(row?.c || 0);
      if (count < bestCount) {
        bestCount = count;
        bestUser = userId;
      }
    }
    return bestUser;
  }
  const key = `${tenantId}:${departmentId || 'all'}`;
  const idx = roundRobinCursor.get(key) || 0;
  const chosen = candidateUserIds[idx % candidateUserIds.length];
  roundRobinCursor.set(key, (idx + 1) % candidateUserIds.length);
  return chosen;
}

export const conversationsRepository = {
  getConversation,
  createConversation,
  ensureOpenConversation,
  listConversations,
  assignConversation,
  touchConversation,
  markFirstResponse,
  resolveConversation,
  addNote,
  listNotes,
  pickAssigneeForDepartment,
};
