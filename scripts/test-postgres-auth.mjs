import '../server/load-env.mjs';
import assert from 'node:assert/strict';

if (process.env.NODE_ENV === 'test' && process.env.ZAPFLOW_TEST_MEMORY === '1') {
  console.log('Suite offline (NODE_ENV=test); teste PostgreSQL de auth ignorado.');
  process.exit(0);
}
if (!process.env.DATABASE_URL) {
  console.log('DATABASE_URL ausente; teste PostgreSQL de auth ignorado.');
  process.exit(0);
}

process.env.STORAGE_BACKEND = 'postgres';

const { query, healthcheck, closePgPool } = await import('../packages/database/pg-pool.mjs');
const {
  hashPassword,
  verifyPassword,
  hasAnyUser,
  createUser,
  findUserById,
  findUserByEmail,
  updateUserPassword,
  createSession,
  findSessionUserByToken,
  deleteUserSessions,
  countActiveSessions,
  getAppSetting,
  setAppSetting,
  logAuthAudit,
  listAuthAudit,
} = await import('../server/auth-store.mjs');

const health = await healthcheck();
assert.equal(health.ok, true, `PostgreSQL indisponivel: ${health.error || 'unknown'}`);

const email = `pg-auth-${Date.now()}@example.test`;
const password = 'Str0ng!Passw0rd#2026';
const newPassword = 'N3w!Passw0rd#2026';
const testSettingKey = `__pg_auth_test_${Date.now()}`;

try {
  assert.equal(await hasAnyUser(), true, 'users existentes devem ser encontrados');

  const created = await createUser({ name: 'PG Auth Test', email, passwordHash: hashPassword(password), role: 'admin' });
  assert.ok(created?.id, 'createUser deve retornar id');
  assert.equal(created.role, 'admin');
  assert.equal(created.platform_role, 'mega_admin');

  const byEmail = await findUserByEmail(email);
  assert.equal(byEmail?.id, created.id);
  assert.equal(verifyPassword(password, byEmail.password_hash), true);
  assert.equal(verifyPassword('errada', byEmail.password_hash), false);

  const byId = await findUserById(created.id);
  assert.equal(byId?.email, email);

  const session = await createSession({ userId: created.id, ip: '127.0.0.1', userAgent: 'pg-auth-test' });
  assert.ok(session.rawToken);
  const sessionUser = await findSessionUserByToken(session.rawToken);
  assert.equal(sessionUser?.id, created.id);
  assert.equal(sessionUser?.sessionId, session.sessionId);
  assert.equal(await countActiveSessions(created.id), 1);

  assert.equal(await updateUserPassword(created.id, hashPassword(newPassword)), true);
  const reloaded = await findUserByEmail(email);
  assert.equal(verifyPassword(newPassword, reloaded.password_hash), true);

  await setAppSetting(testSettingKey, { ok: true, n: 1 });
  assert.deepEqual(await getAppSetting(testSettingKey), { ok: true, n: 1 });

  await logAuthAudit({ event: 'pg_auth_test', email, ip: '127.0.0.1', userAgent: 'pg-auth-test', detail: 'teste' });
  const audits = await listAuthAudit(50);
  assert.equal(audits.some((row) => row.event === 'pg_auth_test' && row.email === email), true);

  await deleteUserSessions(created.id);
  assert.equal(await countActiveSessions(created.id), 0);
  assert.equal(await findSessionUserByToken(session.rawToken), null);

  console.log('Auth PostgreSQL ao vivo: usuario, sessao, senha, settings e auditoria OK.');
} finally {
  await query('DELETE FROM auth_audit_log WHERE email = $1', [email]).catch(() => {});
  await query('DELETE FROM app_settings WHERE key = $1', [testSettingKey]).catch(() => {});
  await query('DELETE FROM users WHERE email = $1', [email]).catch(() => {});
  await closePgPool();
}
