/**
 * Live PostgreSQL/Supabase validation. Requires DATABASE_URL; skips cleanly
 * (exit 0) when it is absent so `npm test` stays offline-friendly.
 *
 *   node scripts/test-postgres-live.mjs
 *
 * Validates: connectivity, schema_migrations, FORCE RLS, RLS isolation with a
 * NOBYPASSRLS role, repository CRUD, inbound idempotency and session leases.
 * All created rows (tenant + provider node) are removed afterwards.
 */
import '../server/load-env.mjs';
import assert from 'node:assert/strict';
import { getPgPool, closePgPool, query, healthcheck } from '../packages/database/pg-pool.mjs';
import { getAppliedMigrations, computeChecksum } from '../packages/database/schema-versioning.mjs';
import {
  tenancyRepository,
  settingsRepository,
  messagesRepository,
  conversationsRepository,
  whatsappRepository,
  authRepository,
} from '../packages/database/postgres-repositories/index.mjs';
import fs from 'node:fs';

if (process.env.NODE_ENV === 'test' && process.env.ZAPFLOW_TEST_MEMORY === '1') {
  console.log('⏭  Suite offline (NODE_ENV=test) — validação PostgreSQL ao vivo ignorada. Use npm run db:test:live.');
  process.exit(0);
}
if (!process.env.DATABASE_URL) {
  console.log('⏭  DATABASE_URL ausente — validação PostgreSQL ao vivo ignorada.');
  process.exit(0);
}

const health = await healthcheck();
assert.equal(health.ok, true, `PostgreSQL indisponível: ${health.error || 'unknown'}`);
console.log(`✅ Conexão OK (${health.latencyMs}ms, RLS enforced=${health.rlsEnforced})`);
if (health.rlsEnforced === false) {
  console.warn(`⚠  Role "${health.dbUser}" tem BYPASSRLS; use zapflow_app (NOBYPASSRLS) em produção.`);
}

const pool = await getPgPool();
const client = await pool.connect();
const rlsProof = await client
  .query(
    `SELECT count(*)::int AS c FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
       AND c.relrowsecurity AND c.relforcerowsecurity`
  )
  .then((r) => r.rows[0].c)
  .finally(() => client.release());
assert.ok(rlsProof > 0, 'Nenhuma tabela com FORCE RLS encontrada. Rode scripts/setup-postgres.mjs.');
console.log(`✅ FORCE RLS ativo em ${rlsProof} tabelas`);

const migrationsClient = await pool.connect();
let migrations;
try {
  migrations = await getAppliedMigrations(migrationsClient);
} finally {
  migrationsClient.release();
}
const versions = migrations.map((m) => m.version);
assert.ok(versions.includes('001_core_schema'), 'Migração 001 ausente');
assert.ok(versions.includes('002_operational_schema'), 'Migração 002 ausente');
assert.ok(versions.includes('003_rls_policies'), 'Migração 003 ausente');
for (const m of migrations) {
  const file = {
    '001_core_schema': 'packages/database/schema.sql',
    '002_operational_schema': 'packages/database/schema-operational.sql',
    '003_rls_policies': 'packages/database/rls.sql',
  }[m.version];
  if (!file) continue;
  assert.equal(m.checksum, computeChecksum(fs.readFileSync(file, 'utf8')), `Checksum divergente em ${m.version}`);
}
console.log(`✅ schema_migrations: ${versions.join(', ')} (checksums OK)`);

// RLS isolation proof using a temporary NOBYPASSRLS role inside a rolled-back tx.
const tenantProbe = await query('SELECT id FROM tenants ORDER BY created_at LIMIT 1');
if (tenantProbe[0]?.id) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('CREATE ROLE rls_probe NOINHERIT NOBYPASSRLS');
    await c.query('GRANT rls_probe TO current_user');
    await c.query('GRANT USAGE ON SCHEMA public TO rls_probe');
    await c.query('GRANT SELECT ON contacts TO rls_probe');
    await c.query('SET LOCAL ROLE rls_probe');
    const none = (await c.query('SELECT count(*)::int c FROM contacts')).rows[0].c;
    await c.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantProbe[0].id]);
    const own = (await c.query('SELECT count(*)::int c FROM contacts')).rows[0].c;
    await c.query("SELECT set_config('app.current_tenant_id', 'ten_other_probe', true)");
    const other = (await c.query('SELECT count(*)::int c FROM contacts')).rows[0].c;
    assert.equal(none, 0, 'RLS vazou sem tenant');
    assert.ok(own >= 1, 'RLS não viu o próprio tenant');
    assert.equal(other, 0, 'RLS vazou para outro tenant');
    console.log('✅ RLS isolou tenants (0 / próprio / 0)');
  } finally {
    await c.query('ROLLBACK').catch(() => {});
    c.release();
  }
}

const suf = Date.now().toString(36);
const tenantId = `ten_live_${suf}`;
await tenancyRepository.createTenant({ id: tenantId, name: `Live ${suf}`, slug: `live-${suf}` });
try {
  assert.equal((await tenancyRepository.getTenantById(tenantId))?.id, tenantId);

  await settingsRepository.setSetting(tenantId, 'plain', 'hello');
  await settingsRepository.setSetting(tenantId, 'obj', { a: 1 });
  assert.equal(await settingsRepository.getSetting(tenantId, 'plain'), 'hello');
  assert.deepEqual(await settingsRepository.getSetting(tenantId, 'obj'), { a: 1 });

  const phone = `55118${suf.replace(/[^0-9]/g, '').padStart(8, '0').slice(-8)}`;
  const waId = `wa_live_${suf}`;
  const instanceId = `inst_live_${suf}`;
  const first = await messagesRepository.insertInboundMessage(tenantId, {
    phone,
    name: 'Live',
    body: 'oi',
    providerMessageId: waId,
    instanceId,
    provider: 'baileys',
  });
  assert.equal(first.duplicate, false);
  const second = await messagesRepository.insertInboundMessage(tenantId, {
    phone,
    body: 'repetida',
    providerMessageId: waId,
    instanceId: null,
  });
  assert.equal(second.duplicate, true);
  assert.equal(second.message.id, first.message.id);

  const conv = await conversationsRepository.ensureOpenConversation(tenantId, {
    contactId: first.contact.id,
    instanceId,
  });
  await conversationsRepository.addNote(tenantId, { conversationId: conv.id, authorUserId: null, body: 'nota' });

  await whatsappRepository.createInstance({ id: instanceId, tenantId, name: 'Live', provider: 'baileys' });
  const lease1 = await whatsappRepository.acquireSessionLease({
    tenantId,
    instanceId,
    workerId: 'w1',
    nowMs: 1000,
    ttlMs: 30_000,
  });
  const lease2 = await whatsappRepository.acquireSessionLease({
    tenantId,
    instanceId,
    workerId: 'w2',
    nowMs: 5000,
    ttlMs: 30_000,
  });
  const lease3 = await whatsappRepository.acquireSessionLease({
    tenantId,
    instanceId,
    workerId: 'w2',
    nowMs: 40_000,
    ttlMs: 30_000,
  });
  assert.equal(lease1.acquired, true);
  assert.equal(lease2.acquired, false);
  assert.equal(lease3.fencingToken, 2);
  await whatsappRepository.releaseSessionLease({ tenantId, instanceId, workerId: 'w2' });

  assert.equal(typeof (await authRepository.hasAnyUser()), 'boolean');
  console.log('✅ Repositórios: settings, inbound idempotente, conversas/notas, leases com fencing token');
} finally {
  await query('DELETE FROM tenants WHERE id = $1', [tenantId]);
  await closePgPool();
}

console.log('✅ Validação PostgreSQL ao vivo concluída.');
