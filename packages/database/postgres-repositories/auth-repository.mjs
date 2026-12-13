import crypto from 'node:crypto';
import { query, queryOne, withTenantTransaction, withTransaction } from '../pg-pool.mjs';
import { jsonParam, nowIso } from './_helpers.mjs';

function sha256(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex');
}

export async function hasAnyUser() {
  const row = await queryOne('SELECT COUNT(*)::int AS c FROM users');
  return Number(row?.c || 0) > 0;
}

export async function findUserById(userId) {
  return queryOne('SELECT * FROM users WHERE id = $1', [userId]);
}

export async function findUserByEmail(email) {
  return queryOne('SELECT * FROM users WHERE lower(email) = lower($1)', [String(email || '').trim()]);
}

export async function createUser({ id, name, email, passwordHash, platformRole = 'user', resellerId = null, status = 'active' }) {
  const row = await queryOne(
    `INSERT INTO users (id, name, email, password_hash, platform_role, reseller_id, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
     RETURNING *`,
    [id, name, String(email || '').trim().toLowerCase(), passwordHash, platformRole, resellerId, status]
  );
  return row;
}

export async function updateUserPassword(userId, passwordHash) {
  const row = await queryOne(
    'UPDATE users SET password_hash = $2, updated_at = NOW() WHERE id = $1 RETURNING id',
    [userId, passwordHash]
  );
  return Boolean(row);
}

// --- Password reset tokens (uso único, só o hash SHA-256 é gravado) ---

let passwordResetsTableReady = null;
function ensurePasswordResetsTable() {
  if (!passwordResetsTableReady) {
    passwordResetsTableReady = (async () => {
      await query(
        `CREATE TABLE IF NOT EXISTS auth_password_resets (
           id TEXT PRIMARY KEY,
           user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
           token_hash TEXT NOT NULL UNIQUE,
           expires_at TIMESTAMPTZ NOT NULL,
           used_at TIMESTAMPTZ,
           created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
         )`
      );
      // Mesmo padrão das demais tabelas globais de auth em produção:
      // RLS ligado e sem policy pública (só o papel do app, que ignora RLS).
      await query('ALTER TABLE auth_password_resets ENABLE ROW LEVEL SECURITY');
      await query(
        'CREATE INDEX IF NOT EXISTS idx_auth_password_resets_user ON auth_password_resets(user_id)'
      );
    })().catch((err) => {
      passwordResetsTableReady = null;
      throw err;
    });
  }
  return passwordResetsTableReady;
}

export async function createPasswordReset({ userId, tokenHash, expiresAt }) {
  await ensurePasswordResetsTable();
  const id = `rst_${crypto.randomBytes(8).toString('hex')}`;
  await query('DELETE FROM auth_password_resets WHERE user_id = $1 AND used_at IS NULL', [userId]);
  await query(
    'INSERT INTO auth_password_resets (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)',
    [id, userId, tokenHash, expiresAt]
  );
  return id;
}

export async function findPasswordResetByTokenHash(tokenHash) {
  await ensurePasswordResetsTable();
  return queryOne(
    `SELECT r.expires_at, u.id AS user_id, u.email
     FROM auth_password_resets r
     JOIN users u ON u.id = r.user_id
     WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.expires_at > NOW()
       AND u.status = 'active'`,
    [tokenHash]
  );
}

/**
 * Consome o token e troca a senha numa transação só: marca usado, atualiza o
 * hash scrypt e revoga todas as sessões. Retorna null se o token não vale
 * (inexistente, expirado ou já usado) sem tocar na senha.
 */
export async function consumePasswordReset({ tokenHash, passwordHash }) {
  await ensurePasswordResetsTable();
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE auth_password_resets SET used_at = NOW()
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
       RETURNING user_id`,
      [tokenHash]
    );
    if (!rows[0]) return null;
    const userId = rows[0].user_id;
    const updated = await client.query(
      `UPDATE users SET password_hash = $2, updated_at = NOW()
       WHERE id = $1 AND status = 'active' RETURNING id, email`,
      [userId, passwordHash]
    );
    if (!updated.rows[0]) {
      throw new Error('Usuário do reset não está ativo.');
    }
    await client.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
    return { userId, email: updated.rows[0].email };
  });
}

export async function createSession({ userId, tokenHash, ip = null, userAgent = null, expiresAt, activeTenantId = null }) {
  const id = `ses_${crypto.randomBytes(8).toString('hex')}`;
  await query(
    `INSERT INTO sessions (id, user_id, active_tenant_id, token_hash, ip, user_agent, expires_at, created_at, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())`,
    [id, userId, activeTenantId, tokenHash, ip, userAgent, expiresAt]
  );
  await query('DELETE FROM sessions WHERE expires_at < NOW()');
  return id;
}

export async function findSessionUserByToken(rawToken) {
  const tokenHash = sha256(rawToken);
  const row = await queryOne(
    `SELECT s.id AS session_id, s.expires_at, u.id, u.name, u.email,
            u.platform_role, u.reseller_id, u.status, u.mfa_enabled
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.status = 'active'`,
    [tokenHash]
  );
  if (!row) return null;
  await query('UPDATE sessions SET last_seen_at = NOW() WHERE id = $1', [row.session_id]);
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.platform_role === 'mega_admin' ? 'admin' : 'operator',
    platform_role: row.platform_role,
    reseller_id: row.reseller_id || null,
    status: row.status,
    mfa_enabled: Boolean(row.mfa_enabled),
    sessionId: row.session_id,
  };
}

export async function deleteSessionByToken(rawToken) {
  await query('DELETE FROM sessions WHERE token_hash = $1', [sha256(rawToken)]);
}

export async function deleteSessionById(sessionId) {
  await query('DELETE FROM sessions WHERE id = $1', [sessionId]);
}

export async function deleteUserSessions(userId, { exceptSessionId = null } = {}) {
  if (exceptSessionId) {
    await query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [userId, exceptSessionId]);
  } else {
    await query('DELETE FROM sessions WHERE user_id = $1', [userId]);
  }
}

export async function countActiveSessions(userId) {
  const row = await queryOne(
    'SELECT COUNT(*)::int AS c FROM sessions WHERE user_id = $1 AND expires_at > NOW()',
    [userId]
  );
  return Number(row?.c || 0);
}

/**
 * Writes an audit row. Tenant-scoped rows run under RLS (tenant transaction);
 * global rows (tenantId = null) are allowed by the audit RLS policy.
 */
export async function logAudit({ tenantId = null, actorUserId = null, action, resource, resourceId = null, result = 'ok', correlationId = null, ip = null, metadata = {} }) {
  const id = `aud_${crypto.randomBytes(8).toString('hex')}`;
  const params = [
    id,
    tenantId,
    actorUserId,
    String(action || 'unknown').slice(0, 120),
    String(resource || 'unknown').slice(0, 120),
    resourceId ? String(resourceId).slice(0, 120) : null,
    String(result || 'ok').slice(0, 40),
    correlationId || crypto.randomUUID(),
    ip ? String(ip).slice(0, 80) : null,
    jsonParam(metadata),
  ];
  const sql = `INSERT INTO audit_logs
    (id, tenant_id, actor_user_id, action, resource, resource_id, result, correlation_id, ip, metadata_json, created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,NOW())`;
  if (tenantId) {
    await withTenantTransaction(tenantId, (client) => client.query(sql, params));
  } else {
    await query(sql, params);
  }
  return id;
}

export async function listAudit({ tenantId = null, limit = 30 } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 30));
  if (tenantId) {
    return query(
      'SELECT id, tenant_id, action, resource, resource_id, result, ip, created_at FROM audit_logs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2',
      [tenantId, safeLimit],
      { tenantId }
    );
  }
  return query(
    'SELECT id, tenant_id, action, resource, resource_id, result, ip, created_at FROM audit_logs ORDER BY created_at DESC LIMIT $1',
    [safeLimit]
  );
}

// --- Global platform settings / auth audit / legacy API keys / tracking CORS ---

export async function getAppSetting(key, fallback = null) {
  const row = await queryOne('SELECT value_json FROM app_settings WHERE key = $1', [String(key)]);
  return row ? row.value_json : fallback;
}

export async function setAppSetting(key, value) {
  await query(
    `INSERT INTO app_settings (key, value_json, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
    [String(key), jsonParam(value, null)]
  );
}

export async function logAuthAudit({ event, email = null, ip = null, userAgent = null, detail = null }) {
  const id = `aud_${crypto.randomBytes(8).toString('hex')}`;
  await query(
    `INSERT INTO auth_audit_log (id, event, email, ip, user_agent, detail, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
    [
      id,
      String(event || 'unknown').slice(0, 120),
      email ? String(email).toLowerCase().slice(0, 160) : null,
      ip ? String(ip).slice(0, 80) : null,
      userAgent ? String(userAgent).slice(0, 220) : null,
      detail ? String(detail).slice(0, 300) : null,
    ]
  );
  return id;
}

export async function listAuthAudit(limit = 30) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 30));
  return query(
    'SELECT id, event, email, ip, detail, created_at FROM auth_audit_log ORDER BY created_at DESC LIMIT $1',
    [safeLimit]
  );
}

export async function verifyApiKeyHash(keyHash) {
  const row = await queryOne('SELECT id FROM api_keys WHERE key_hash = $1 AND active = TRUE', [String(keyHash)]);
  if (!row) return null;
  await query('UPDATE api_keys SET last_used_at = NOW() WHERE id = $1', [row.id]);
  return row;
}

export async function listTrackingAllowedOrigins() {
  const rows = await query('SELECT allowed_origins FROM tracking_sites WHERE active = TRUE');
  return rows.map((r) => String(r.allowed_origins || ''));
}

export { sha256, nowIso };

export const authRepository = {
  hasAnyUser,
  findUserById,
  findUserByEmail,
  createUser,
  updateUserPassword,
  createPasswordReset,
  findPasswordResetByTokenHash,
  consumePasswordReset,
  createSession,
  findSessionUserByToken,
  deleteSessionByToken,
  deleteSessionById,
  deleteUserSessions,
  countActiveSessions,
  logAudit,
  listAudit,
  getAppSetting,
  setAppSetting,
  logAuthAudit,
  listAuthAudit,
  verifyApiKeyHash,
  listTrackingAllowedOrigins,
  sha256,
};
