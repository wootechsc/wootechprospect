import crypto from 'node:crypto';
import { db, getSetting, setSetting, uid } from './db.mjs';
import { isPostgresBackend } from '../packages/database/config.mjs';
import {
  hasAnyUser as pgHasAnyUser,
  findUserById as pgFindUserById,
  findUserByEmail as pgFindUserByEmail,
  createUser as pgCreateUser,
  updateUserPassword as pgUpdateUserPassword,
  createPasswordReset as pgCreatePasswordReset,
  findPasswordResetByTokenHash as pgFindPasswordResetByTokenHash,
  consumePasswordReset as pgConsumePasswordReset,
  createSession as pgCreateSession,
  findSessionUserByToken as pgFindSessionUserByToken,
  deleteSessionByToken as pgDeleteSessionByToken,
  deleteSessionById as pgDeleteSessionById,
  deleteUserSessions as pgDeleteUserSessions,
  countActiveSessions as pgCountActiveSessions,
  getAppSetting as pgGetAppSetting,
  setAppSetting as pgSetAppSetting,
  logAuthAudit as pgLogAuthAudit,
  listAuthAudit as pgListAuthAudit,
  verifyApiKeyHash as pgVerifyApiKeyHash,
  listTrackingAllowedOrigins as pgListTrackingAllowedOrigins,
} from '../packages/database/postgres-repositories/auth-repository.mjs';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function sha256(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex');
}

function normalizeUser(row) {
  if (!row) return null;
  const platformRole = row.platform_role || (row.role === 'admin' ? 'mega_admin' : 'user');
  const role = row.role || (platformRole === 'mega_admin' ? 'admin' : 'operator');
  return {
    ...row,
    role,
    platform_role: platformRole,
    reseller_id: row.reseller_id || null,
    status: row.status || 'active',
    mfa_enabled: Boolean(row.mfa_enabled),
  };
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  try {
    const expected = Buffer.from(hex, 'hex');
    const actual = crypto.scryptSync(String(password), salt, expected.length, { N: 16384, r: 8, p: 1 });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export async function hasAnyUser() {
  if (isPostgresBackend()) return pgHasAnyUser();
  const row = db.prepare('SELECT COUNT(*) as c FROM auth_users').get();
  return Number(row?.c || 0) > 0;
}

export async function findUserById(userId) {
  if (isPostgresBackend()) return normalizeUser(await pgFindUserById(userId));
  return normalizeUser(db.prepare('SELECT * FROM auth_users WHERE id = ?').get(userId));
}

export async function findUserByEmail(email) {
  if (isPostgresBackend()) return normalizeUser(await pgFindUserByEmail(email));
  return normalizeUser(db.prepare('SELECT * FROM auth_users WHERE email = ?').get(String(email || '').trim().toLowerCase()));
}

export async function createUser({ id = uid('usr'), name, email, passwordHash, role = 'admin' }) {
  const cleanName = String(name || '').slice(0, 120);
  const cleanEmail = String(email || '').trim().toLowerCase().slice(0, 160);
  if (isPostgresBackend()) {
    const platformRole = role === 'admin' ? 'mega_admin' : 'user';
    return normalizeUser(await pgCreateUser({ id, name: cleanName, email: cleanEmail, passwordHash, platformRole }));
  }
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO auth_users (id, name, email, role, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(id, cleanName, cleanEmail, role, passwordHash, now, now);
  return normalizeUser({ id, name: cleanName, email: cleanEmail, role, password_hash: passwordHash, created_at: now, updated_at: now });
}

export async function updateUserPassword(userId, passwordHash) {
  if (isPostgresBackend()) return pgUpdateUserPassword(userId, passwordHash);
  db.prepare('UPDATE auth_users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
    passwordHash,
    new Date().toISOString(),
    userId
  );
  return true;
}

export async function createPasswordReset({ userId, tokenHash, expiresAt }) {
  if (isPostgresBackend()) return pgCreatePasswordReset({ userId, tokenHash, expiresAt });
  db.prepare('DELETE FROM auth_password_resets WHERE user_id = ? AND used_at IS NULL').run(userId);
  const id = uid('rst');
  db.prepare(
    'INSERT INTO auth_password_resets (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, userId, tokenHash, expiresAt, new Date().toISOString());
  return id;
}

export async function findPasswordResetByTokenHash(tokenHash) {
  if (isPostgresBackend()) return pgFindPasswordResetByTokenHash(tokenHash);
  const row = db
    .prepare(
      `SELECT r.expires_at, u.id AS user_id, u.email
       FROM auth_password_resets r
       JOIN auth_users u ON u.id = r.user_id
       WHERE r.token_hash = ? AND r.used_at IS NULL AND r.expires_at > ?`
    )
    .get(tokenHash, new Date().toISOString());
  return row || null;
}

export async function consumePasswordReset({ tokenHash, passwordHash }) {
  if (isPostgresBackend()) return pgConsumePasswordReset({ tokenHash, passwordHash });
  const nowIso = new Date().toISOString();
  db.exec('BEGIN');
  try {
    const row = db
      .prepare(
        'SELECT user_id FROM auth_password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?'
      )
      .get(tokenHash, nowIso);
    if (!row) {
      db.exec('ROLLBACK');
      return null;
    }
    db.prepare('UPDATE auth_password_resets SET used_at = ? WHERE token_hash = ?').run(nowIso, tokenHash);
    db.prepare('UPDATE auth_users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      passwordHash,
      nowIso,
      row.user_id
    );
    db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(row.user_id);
    const user = db.prepare('SELECT email FROM auth_users WHERE id = ?').get(row.user_id);
    db.exec('COMMIT');
    return { userId: row.user_id, email: user?.email || null };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

export async function createSession({ userId, ip = null, userAgent = null, activeTenantId = null }) {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  if (isPostgresBackend()) {
    const sessionId = await pgCreateSession({ userId, tokenHash, ip, userAgent, expiresAt, activeTenantId });
    return { rawToken, sessionId };
  }
  const sessionId = uid('ses');
  db.prepare(
    'INSERT INTO auth_sessions (id, user_id, token_hash, ip, user_agent, expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(sessionId, userId, tokenHash, ip ? String(ip).slice(0, 80) : null, userAgent ? String(userAgent).slice(0, 220) : null, expiresAt, now.toISOString(), now.toISOString());
  db.prepare('DELETE FROM auth_sessions WHERE expires_at < ?').run(now.toISOString());
  return { rawToken, sessionId };
}

export async function findSessionUserByToken(rawToken) {
  if (!rawToken) return null;
  if (isPostgresBackend()) return normalizeUser(await pgFindSessionUserByToken(rawToken));
  const nowIso = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT s.id as session_id, s.expires_at, u.id, u.name, u.email, u.role,
              COALESCE(u.platform_role, CASE WHEN u.role = 'admin' THEN 'mega_admin' ELSE 'user' END) as platform_role,
              u.reseller_id,
              COALESCE(u.status, 'active') as status,
              COALESCE(u.mfa_enabled, 0) as mfa_enabled
       FROM auth_sessions s
       JOIN auth_users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`
    )
    .get(sha256(rawToken), nowIso);
  if (!row) return null;
  db.prepare('UPDATE auth_sessions SET last_seen_at = ? WHERE id = ?').run(nowIso, row.session_id);
  return normalizeUser({ ...row, sessionId: row.session_id });
}

export async function deleteSessionByToken(rawToken) {
  if (isPostgresBackend()) return pgDeleteSessionByToken(rawToken);
  db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(sha256(rawToken));
}

export async function deleteSessionById(sessionId) {
  if (isPostgresBackend()) return pgDeleteSessionById(sessionId);
  db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(sessionId);
}

export async function deleteUserSessions(userId, { exceptSessionId = null } = {}) {
  if (isPostgresBackend()) return pgDeleteUserSessions(userId, { exceptSessionId });
  if (exceptSessionId) {
    db.prepare('DELETE FROM auth_sessions WHERE user_id = ? AND id != ?').run(userId, exceptSessionId);
  } else {
    db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(userId);
  }
}

export async function countActiveSessions(userId) {
  if (isPostgresBackend()) return pgCountActiveSessions(userId);
  const row = db
    .prepare('SELECT COUNT(*) as c FROM auth_sessions WHERE user_id = ? AND expires_at > ?')
    .get(userId, new Date().toISOString());
  return Number(row?.c || 0);
}

export async function getAppSetting(key, fallback = null) {
  if (isPostgresBackend()) return pgGetAppSetting(key, fallback);
  return getSetting(key, fallback);
}

export async function setAppSetting(key, value) {
  if (isPostgresBackend()) return pgSetAppSetting(key, value);
  setSetting(key, value);
}

export async function logAuthAudit({ event, email = null, ip = null, userAgent = null, detail = null }) {
  if (isPostgresBackend()) return pgLogAuthAudit({ event, email, ip, userAgent, detail });
  db.prepare(
    'INSERT INTO auth_audit_log (id, event, email, ip, user_agent, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(
    uid('aud'),
    String(event || 'unknown').slice(0, 120),
    email ? String(email).toLowerCase().slice(0, 160) : null,
    ip ? String(ip).slice(0, 80) : null,
    userAgent ? String(userAgent).slice(0, 220) : null,
    detail ? String(detail).slice(0, 300) : null,
    new Date().toISOString()
  );
}

export async function listAuthAudit(limit = 30) {
  if (isPostgresBackend()) return pgListAuthAudit(limit);
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 30));
  return db
    .prepare('SELECT id, event, email, ip, detail, created_at FROM auth_audit_log ORDER BY created_at DESC LIMIT ?')
    .all(safeLimit);
}

export async function verifyApiKeyHash(keyHash) {
  if (isPostgresBackend()) return pgVerifyApiKeyHash(keyHash);
  const row = db.prepare('SELECT id FROM api_keys WHERE key_hash = ? AND active = 1').get(String(keyHash));
  if (!row) return null;
  db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
  return row;
}

export async function listTrackingAllowedOrigins() {
  if (isPostgresBackend()) return pgListTrackingAllowedOrigins();
  try {
    return db
      .prepare('SELECT allowed_origins FROM tracking_sites WHERE active = 1')
      .all()
      .map((r) => String(r.allowed_origins || ''));
  } catch {
    return [];
  }
}

export { sha256 };
