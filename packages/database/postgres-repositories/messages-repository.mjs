import crypto from 'node:crypto';
import { query, queryOne, withTenantTransaction } from '../pg-pool.mjs';
import { jsonParam, normalizePhone, parseJson, nowIso } from './_helpers.mjs';

function mapMessage(row) {
  if (!row) return null;
  return { ...row, meta: parseJson(row.meta_json, {}), attachments: parseJson(row.attachments_json, []) };
}

export async function findByProviderMessageId(tenantId, { instanceId = null, providerMessageId = null } = {}) {
  if (!providerMessageId) return null;
  const row = await queryOne(
    `SELECT * FROM messages
     WHERE tenant_id = $1 AND provider_message_id = $2
       AND ($3::text IS NULL OR instance_id = $3)
     ORDER BY created_at DESC LIMIT 1`,
    [tenantId, providerMessageId, instanceId],
    { tenantId }
  );
  return mapMessage(row);
}

export async function listMessagesByContact(tenantId, contactId, { limit = 200 } = {}) {
  const safeLimit = Math.max(1, Math.min(2000, Number(limit) || 200));
  const rows = await query(
    `SELECT * FROM messages WHERE tenant_id = $1 AND contact_id = $2
     ORDER BY created_at ASC LIMIT $3`,
    [tenantId, contactId, safeLimit],
    { tenantId }
  );
  return rows.map(mapMessage);
}

export async function listRecentMessages(tenantId, contactId, limit = 20) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 20));
  const rows = await query(
    `SELECT * FROM messages WHERE tenant_id = $1 AND contact_id = $2
     ORDER BY created_at DESC, id DESC LIMIT $3`,
    [tenantId, contactId, safeLimit],
    { tenantId }
  );
  return rows.map(mapMessage);
}

export async function insertMessage(tenantId, data) {
  const id = data.id || `msg_${crypto.randomBytes(6).toString('hex')}`;
  const row = await queryOne(
    `INSERT INTO messages
       (id, tenant_id, conversation_id, contact_id, instance_id, provider, provider_message_id,
        direction, sender, agent_name, message_type, body, attachments_json, meta_json, status, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15,$16)
     ON CONFLICT (tenant_id, instance_id, provider_message_id) WHERE provider_message_id IS NOT NULL DO NOTHING
     RETURNING *`,
    [
      id,
      tenantId,
      data.conversationId || null,
      data.contactId,
      data.instanceId || null,
      data.provider || null,
      data.providerMessageId || null,
      data.direction || 'inbound',
      data.sender || 'client',
      data.agentName || null,
      data.messageType || 'text',
      data.body || '',
      jsonParam(data.attachments ?? data.attachments_json ?? []),
      jsonParam(data.meta ?? data.meta_json ?? {}),
      data.status || 'received',
      data.createdAt || nowIso(),
    ],
    { tenantId }
  );
  return { message: mapMessage(row), duplicate: !row };
}

/**
 * Atomic contact + message write used by the Inbox/Baileys inbound path.
 * Guarantees idempotency on (tenant_id, instance_id, provider_message_id) and
 * never creates a duplicate contact (upsert by normalized phone).
 *
 * @returns {{ contact: object, message: object|null, duplicate: boolean, isNew: boolean }}
 */
export async function insertInboundMessage(tenantId, {
  phone,
  name = null,
  body,
  providerMessageId = null,
  instanceId = null,
  provider = null,
  meta = {},
  messageType = 'text',
  attachments = [],
  conversationId = null,
}) {
  const normalized = normalizePhone(phone);
  if (!normalized) throw new Error('Telefone obrigatório para mensagem inbound.');
  const createdAt = nowIso();

  return withTenantTransaction(tenantId, async (client) => {
    // Idempotency first: a provider message id must never be stored twice, even
    // when the webhook omits instanceId (NULL columns are distinct in indexes).
    if (providerMessageId) {
      const dup = await client.query(
        'SELECT * FROM messages WHERE tenant_id = $1 AND provider_message_id = $2 LIMIT 1',
        [tenantId, providerMessageId]
      );
      if (dup.rows[0]) {
        const existingContact = (
          await client.query('SELECT * FROM contacts WHERE tenant_id = $1 AND normalized_phone = $2', [tenantId, normalized])
        ).rows[0];
        return {
          contact: existingContact
            ? { ...existingContact, dossier: parseJson(existingContact.dossier_json, {}), tags: parseJson(existingContact.tags_json, []) }
            : null,
          message: mapMessage(dup.rows[0]),
          duplicate: true,
          isNew: false,
        };
      }
    }

    let contactRow = (
      await client.query('SELECT * FROM contacts WHERE tenant_id = $1 AND normalized_phone = $2', [tenantId, normalized])
    ).rows[0];
    const isNew = !contactRow;
    if (!contactRow) {
      contactRow = (
        await client.query(
          `INSERT INTO contacts (id, tenant_id, name, phone, normalized_phone, stage, niche, deal_value_cents, dossier_json, tags_json, last_message_at, created_at)
           VALUES ($1,$2,$3,$4,$5,'novo','geral',0,'{}'::jsonb,'[]'::jsonb,$6,NOW())
           ON CONFLICT (tenant_id, normalized_phone) DO UPDATE SET last_message_at = EXCLUDED.last_message_at
           RETURNING *`,
          [`cnt_${crypto.randomBytes(6).toString('hex')}`, tenantId, name || `Lead ${normalized.slice(-4)}`, normalized, normalized, createdAt]
        )
      ).rows[0];
    } else {
      await client.query('UPDATE contacts SET last_message_at = $3 WHERE tenant_id = $1 AND id = $2', [
        tenantId,
        contactRow.id,
        createdAt,
      ]);
    }

    const insert = await client.query(
      `INSERT INTO messages
         (id, tenant_id, conversation_id, contact_id, instance_id, provider, provider_message_id,
          direction, sender, agent_name, message_type, body, attachments_json, meta_json, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'inbound','client',NULL,$8,$9,$10::jsonb,$11::jsonb,'received',$12)
       ON CONFLICT (tenant_id, instance_id, provider_message_id) WHERE provider_message_id IS NOT NULL DO NOTHING
       RETURNING *`,
      [
        `msg_${crypto.randomBytes(6).toString('hex')}`,
        tenantId,
        conversationId,
        contactRow.id,
        instanceId,
        provider,
        providerMessageId,
        messageType,
        body || '',
        jsonParam(attachments),
        jsonParam(meta),
        createdAt,
      ]
    );
    const row = insert.rows[0] || null;
    return { contact: { ...contactRow, dossier: parseJson(contactRow.dossier_json, {}), tags: parseJson(contactRow.tags_json, []) }, message: mapMessage(row), duplicate: !row, isNew };
  });
}

export async function updateMessageMeta(tenantId, messageId, metaPatch = {}) {
  const row = await queryOne(
    `UPDATE messages SET meta_json = COALESCE(meta_json, '{}'::jsonb) || $3::jsonb
     WHERE tenant_id = $1 AND id = $2 RETURNING *`,
    [tenantId, messageId, jsonParam(metaPatch)],
    { tenantId }
  );
  return mapMessage(row);
}

export async function recordSendResult(tenantId, messageId, { sent, reason = null, waId = null } = {}) {
  return updateMessageMeta(tenantId, messageId, {
    sent: Boolean(sent),
    reason: sent ? null : reason || 'Não enviada pelo WhatsApp.',
    waId: waId || null,
  });
}

/** Concatenates the burst of client messages since the last outbound reply. */
export async function pendingClientText(tenantId, contactId, limit = 20) {
  const rows = await listRecentMessages(tenantId, contactId, limit);
  const burst = [];
  for (const row of rows) {
    if (row.sender !== 'client') break;
    const text = String(row.body || '').trim();
    if (text) burst.unshift(text);
  }
  return burst.join('\n');
}

export const messagesRepository = {
  findByProviderMessageId,
  listMessagesByContact,
  listRecentMessages,
  insertMessage,
  insertInboundMessage,
  updateMessageMeta,
  recordSendResult,
  pendingClientText,
};
