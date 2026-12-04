#!/usr/bin/env node
/**
 * Provisions the least-privilege application role `zapflow_app` (NOBYPASSRLS)
 * used by the CRM and the Baileys worker so PostgreSQL RLS is actually enforced.
 *
 * Requires (owner connection):
 *   DATABASE_URL            owner/postgres connection (runs ALTER ROLE + GRANTs)
 *   ZAPFLOW_APP_PASSWORD    password for zapflow_app (min 16 chars)
 *
 *   node scripts/provision-app-role.mjs
 *
 * The password is never printed. After running, point the APPLICATION's
 * DATABASE_URL to zapflow_app (keep the owner URL only for migrations).
 */
import '../server/load-env.mjs';
import { query, closePgPool } from '../packages/database/pg-pool.mjs';
import { describeDatabaseHost } from '../packages/database/config.mjs';

const password = String(process.env.ZAPFLOW_APP_PASSWORD || '');
if (!process.env.DATABASE_URL) {
  console.error('❌ DATABASE_URL (owner) não definida.');
  process.exit(1);
}
if (password.length < 16) {
  console.error('❌ Defina ZAPFLOW_APP_PASSWORD com pelo menos 16 caracteres.');
  process.exit(1);
}

const quotedPassword = password.replace(/'/g, "''");

try {
  const exists = await query("SELECT 1 FROM pg_roles WHERE rolname = 'zapflow_app'");
  if (!exists.length) {
    await query('CREATE ROLE zapflow_app NOBYPASSRLS');
    console.log('✅ Role zapflow_app criado.');
  }
  await query(`ALTER ROLE zapflow_app LOGIN PASSWORD '${quotedPassword}' NOBYPASSRLS`);
  await query('GRANT USAGE ON SCHEMA public TO zapflow_app');
  await query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO zapflow_app');
  await query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO zapflow_app');
  await query(
    'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO zapflow_app'
  );
  await query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO zapflow_app');

  const check = await query(
    `SELECT rolbypassrls, rolsuper, rolcanlogin FROM pg_roles WHERE rolname = 'zapflow_app'`
  );
  const r = check[0];
  if (r.rolbypassrls || r.rolsuper || !r.rolcanlogin) {
    throw new Error('Role zapflow_app não ficou no estado esperado (LOGIN, NOBYPASSRLS, não-superuser).');
  }
  if (!(await query("SELECT has_table_privilege('zapflow_app','contacts','SELECT') AS ok"))[0].ok) {
    throw new Error('zapflow_app sem SELECT em contacts após os GRANTs.');
  }

  const host = describeDatabaseHost(process.env.DATABASE_URL);
  const target = `${host.host || 'HOST'}${host.port ? `:${host.port}` : ''}/${host.database || 'DATABASE'}`;
  console.log('✅ zapflow_app pronto (LOGIN, NOBYPASSRLS) com grants de schema/tabelas/sequências.');
  console.log(`   Aplicação (CRM + worker): postgres://zapflow_app:<ZAPFLOW_APP_PASSWORD>@${target}?sslmode=require`);
  console.log('   Mantenha a URL do owner apenas para scripts/setup-postgres.mjs e migrações.');
} catch (error) {
  console.error('❌ Falha ao provisionar zapflow_app:', error.message);
  process.exitCode = 1;
} finally {
  await closePgPool();
}
