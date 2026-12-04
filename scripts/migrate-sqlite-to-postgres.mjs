#!/usr/bin/env node
/**
 * Idempotent SQLite -> PostgreSQL migrator for ZapFlow SaaS 360°.
 *
 * Modes:
 *   --dry-run                 Analyze only (default when --apply is absent): counts,
 *                             duplicates, orphan keys, per-table checksums, reconciliation.
 *   --validate-only           Validate only (same as --dry-run, reports counts/duplicates/checksums, does not execute any migration).
 *   --apply                   Generate + execute the idempotent migration against DATABASE_URL.
 *   --apply-schema            With --apply, also apply packages/database/{schema,schema-operational}.sql.
 *   --rollback                Execute the generated rollback SQL (removes the legacy tenant).
 *
 * Options:
 *   --sqlite <path>           Source DB (default: data/crm.sqlite)
 *   --tenant-id <id>          Target tenant id (default: ten_legacy_<hash>)
 *   --tenant-name <name>      Target tenant name (default: "Instalação Legada")
 *   --out-sql <path>          Write migration SQL + <name>.rollback.sql
 *   --report <path>           Write the JSON reconciliation report
 *   --batch-size <n>          Batch label size in report (default 500)
 *   --backup-dir <path>       Backup folder (default: data/migration-backups)
 *
 * Guarantees:
 *   - Source SQLite is backed up before any apply.
 *   - Every INSERT is idempotent (ON CONFLICT ... DO NOTHING/UPDATE).
 *   - Report includes source/target counts, duplicates, orphan keys and checksums.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

function parseArgs(argv) {
  const args = {
    dryRun: null,
    apply: false,
    applySchema: false,
    rollback: false,
    sqlite: path.resolve(process.cwd(), 'data', 'crm.sqlite'),
    tenantId: null,
    tenantName: 'Instalação Legada',
    outSql: null,
    reportPath: null,
    batchSize: 500,
    backupDir: path.resolve(process.cwd(), 'data', 'migration-backups'),
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--validate-only') args.dryRun = true;
    else if (a === '--apply') args.apply = true;
    else if (a === '--apply-schema') args.applySchema = true;
    else if (a === '--rollback') args.rollback = true;
    else if (a === '--sqlite' && argv[i + 1]) args.sqlite = path.resolve(argv[++i]);
    else if (a === '--tenant-id' && argv[i + 1]) args.tenantId = argv[++i];
    else if (a === '--tenant-name' && argv[i + 1]) args.tenantName = argv[++i];
    else if (a === '--out-sql' && argv[i + 1]) args.outSql = path.resolve(argv[++i]);
    else if (a === '--report' && argv[i + 1]) args.reportPath = path.resolve(argv[++i]);
    else if (a === '--batch-size' && argv[i + 1]) args.batchSize = Math.max(1, Number(argv[++i]) || 500);
    else if (a === '--backup-dir' && argv[i + 1]) args.backupDir = path.resolve(argv[++i]);
  }
  if (args.dryRun === null) args.dryRun = !args.apply && !args.rollback;
  return args;
}

function sqlLiteral(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  return `'${String(val).replaceAll("'", "''")}'`;
}

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '');
}

function toCents(amount) {
  const n = Number(amount || 0);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

function safeJsonParse(raw, fallback) {
  if (raw && typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function stableStringify(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
    .join(',')}}`;
}

/** Deterministic checksum of a set of rows (order-independent). */
export function checksumRows(rows) {
  const serialized = rows.map((row) => stableStringify(row)).sort();
  return crypto.createHash('sha256').update(serialized.join('\n')).digest('hex');
}

const SOURCE_TABLES = [
  'resellers',
  'tenants',
  'saas_plans',
  'saas_subscriptions',
  'auth_users',
  'auth_audit_log',
  'api_keys',
  'tracking_sites',
  'whatsapp_provider_nodes',
  'whatsapp_instances',
  'whatsapp_connection_logs',
  'wa_instance_jids',
  'contacts',
  'messages',
  'agents',
  'workflows',
  'settings',
  'catalog_categories',
  'suppliers',
  'products',
  'orders',
  'expenses',
  'proposals',
  'meetings',
  'document_templates',
  'fin_accounts',
  'fin_categories',
  'fin_entries',
  'conversations',
  'conversation_notes',
];

export function runSqliteToPostgresMigration(options = {}) {
  const sqlitePath = options.sqlite || path.resolve(process.cwd(), 'data', 'crm.sqlite');
  const dryRun = options.dryRun !== undefined ? Boolean(options.dryRun) : true;
  const tenantName = options.tenantName || 'Instalação Legada';
  const backupDir = options.backupDir || path.resolve(process.cwd(), 'data', 'migration-backups');
  const batchSize = Math.max(1, Number(options.batchSize) || 500);

  if (!fs.existsSync(sqlitePath)) {
    throw new Error(`Banco SQLite não encontrado em: ${sqlitePath}`);
  }

  const hash = crypto.createHash('sha256').update(sqlitePath).digest('hex').slice(0, 8);
  const tenantId = options.tenantId || `ten_legacy_${hash}`;
  const slug = `legacy-${hash}`;

  // 1. Backup source SQLite (when not dry-run)
  let backupPath = null;
  if (!dryRun) {
    fs.mkdirSync(backupDir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    backupPath = path.join(backupDir, `crm-backup-${ts}.sqlite`);
    fs.copyFileSync(sqlitePath, backupPath);
  }

  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  const existingTables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
  );

  const safeAll = (table) => (existingTables.has(table) ? db.prepare(`SELECT * FROM "${table}"`).all() : []);

  const report = {
    dryRun,
    sqlitePath,
    backupPath,
    tenantId,
    tenantName,
    batchSize,
    generatedAt: new Date().toISOString(),
    counts: {},
    tables: {},
    duplicates: { contactsByPhone: [], messagesByProviderId: [] },
    orphans: [],
    idMap: { contacts: {} },
    failures: [],
    reconciliation: { valid: true, checks: [] },
    sourceChecksums: {},
    targetChecksums: {},
  };

  const sql = [];
  const rollbackSql = [];

  // Source checksums for every table that exists locally.
  for (const table of SOURCE_TABLES) {
    if (!existingTables.has(table)) continue;
    const rows = safeAll(table);
    report.sourceChecksums[table] = { rows: rows.length, checksum: checksumRows(rows) };
  }

  sql.push('-- ZapFlow Idempotent SQLite -> PostgreSQL Migration');
  sql.push('BEGIN;');
  sql.push(
    `INSERT INTO tenants (id, name, slug, status) VALUES (${sqlLiteral(tenantId)}, ${sqlLiteral(tenantName)}, ${sqlLiteral(slug)}, 'active') ON CONFLICT (id) DO NOTHING;`
  );
  rollbackSql.push('BEGIN;');
  rollbackSql.push(`DELETE FROM tenants WHERE id = ${sqlLiteral(tenantId)};`);
  rollbackSql.push('COMMIT;');

  // Contacts with normalized_phone duplicate detection
  const contacts = safeAll('contacts');
  const seenPhones = new Map();
  let migratedContacts = 0;
  for (const c of contacts) {
    const normPhone = normalizePhone(c.phone) || c.id;
    if (seenPhones.has(normPhone)) {
      report.duplicates.contactsByPhone.push({
        keptId: seenPhones.get(normPhone),
        duplicateId: c.id,
        normalizedPhone: normPhone,
      });
      report.idMap.contacts[c.id] = seenPhones.get(normPhone);
      continue;
    }
    seenPhones.set(normPhone, c.id);
    report.idMap.contacts[c.id] = c.id;
    migratedContacts += 1;
    sql.push(
      `INSERT INTO contacts (id, tenant_id, name, phone, normalized_phone, stage, niche, deal_value_cents, dossier_json, last_message_at, created_at) VALUES (${sqlLiteral(c.id)}, ${sqlLiteral(tenantId)}, ${sqlLiteral(c.name || 'Sem nome')}, ${sqlLiteral(c.phone || normPhone)}, ${sqlLiteral(normPhone)}, ${sqlLiteral(c.stage || 'novo')}, ${sqlLiteral(c.niche || 'geral')}, ${toCents(c.deal_value)}, ${sqlLiteral(c.dossier_json || '{}')}::jsonb, ${sqlLiteral(c.last_message_at || null)}, ${sqlLiteral(c.created_at || new Date().toISOString())}) ON CONFLICT (tenant_id, normalized_phone) DO NOTHING;`
    );
  }
  report.counts.contacts = { source: contacts.length, migrated: migratedContacts, duplicates: report.duplicates.contactsByPhone.length };

  // Messages (orphan + provider_id duplicate detection)
  const messages = safeAll('messages');
  const seenProviderIds = new Set();
  let migratedMessages = 0;
  for (const m of messages) {
    const mappedContactId = report.idMap.contacts[m.contact_id];
    if (!mappedContactId) {
      report.orphans.push({ table: 'messages', id: m.id, reason: `orphan contact_id ${m.contact_id}` });
      report.failures.push({ table: 'messages', id: m.id, reason: `orphan contact_id ${m.contact_id}` });
      continue;
    }
    const meta = safeJsonParse(m.meta_json, {});
    const providerId = meta.waId || null;
    if (providerId) {
      const dedupKey = `${meta.instanceId || ''}:${providerId}`;
      if (seenProviderIds.has(dedupKey)) {
        report.duplicates.messagesByProviderId.push({ duplicateId: m.id, providerMessageId: providerId, instanceId: meta.instanceId || null });
        continue;
      }
      seenProviderIds.add(dedupKey);
    }
    const direction = m.sender === 'client' ? 'inbound' : m.sender === 'system' ? 'system' : 'outbound';
    migratedMessages += 1;
    sql.push(
      `INSERT INTO messages (id, tenant_id, contact_id, instance_id, provider, provider_message_id, direction, sender, agent_name, body, meta_json, created_at) VALUES (${sqlLiteral(m.id)}, ${sqlLiteral(tenantId)}, ${sqlLiteral(mappedContactId)}, ${sqlLiteral(meta.instanceId || null)}, ${sqlLiteral(meta.provider || null)}, ${sqlLiteral(providerId)}, ${sqlLiteral(direction)}, ${sqlLiteral(m.sender || 'system')}, ${sqlLiteral(m.agent_name || null)}, ${sqlLiteral(m.body || '')}, ${sqlLiteral(m.meta_json || '{}')}::jsonb, ${sqlLiteral(m.created_at || new Date().toISOString())}) ON CONFLICT (id) DO NOTHING;`
    );
  }
  report.counts.messages = { source: messages.length, migrated: migratedMessages };

  // Agents
  const agents = safeAll('agents');
  for (const a of agents) {
    sql.push(
      `INSERT INTO agents (id, tenant_id, name, role, niche, system_prompt, tools_json, skills_json, active, created_at) VALUES (${sqlLiteral(a.id)}, ${sqlLiteral(tenantId)}, ${sqlLiteral(a.name)}, ${sqlLiteral(a.role)}, ${sqlLiteral(a.niche || 'geral')}, ${sqlLiteral(a.system_prompt || '')}, ${sqlLiteral(a.tools_json || '[]')}::jsonb, ${sqlLiteral(a.skills_json || '[]')}::jsonb, ${Boolean(a.active)}, ${sqlLiteral(a.created_at || new Date().toISOString())}) ON CONFLICT (id) DO NOTHING;`
    );
  }
  report.counts.agents = { source: agents.length, migrated: agents.length };

  // Workflows
  const workflows = safeAll('workflows');
  for (const w of workflows) {
    sql.push(
      `INSERT INTO workflows (id, tenant_id, name, description, nodes_json, edges_json, active, updated_at) VALUES (${sqlLiteral(w.id)}, ${sqlLiteral(tenantId)}, ${sqlLiteral(w.name)}, ${sqlLiteral(w.description || '')}, ${sqlLiteral(w.nodes_json || '[]')}::jsonb, ${sqlLiteral(w.edges_json || '[]')}::jsonb, ${Boolean(w.active)}, ${sqlLiteral(w.updated_at || new Date().toISOString())}) ON CONFLICT (id) DO NOTHING;`
    );
  }
  report.counts.workflows = { source: workflows.length, migrated: workflows.length };

  // Settings -> tenant_settings
  const settings = safeAll('settings');
  for (const s of settings) {
    let valJson = JSON.stringify({ raw: s.value });
    try {
      JSON.parse(s.value);
      valJson = s.value;
    } catch {}
    sql.push(
      `INSERT INTO tenant_settings (tenant_id, key, value_json) VALUES (${sqlLiteral(tenantId)}, ${sqlLiteral(s.key)}, ${sqlLiteral(valJson)}::jsonb) ON CONFLICT (tenant_id, key) DO NOTHING;`
    );
    sql.push(
      `INSERT INTO app_settings (key, value_json, updated_at) VALUES (${sqlLiteral(s.key)}, ${sqlLiteral(valJson)}::jsonb, NOW()) ON CONFLICT (key) DO NOTHING;`
    );
  }
  report.counts.settings = { source: settings.length, migrated: settings.length };

  // Auth Users -> users + tenant_memberships
  const authUsers = safeAll('auth_users');
  for (const u of authUsers) {
    const platformRole = u.role === 'admin' ? 'mega_admin' : 'user';
    sql.push(
      `INSERT INTO users (id, name, email, password_hash, platform_role, status, created_at, updated_at) VALUES (${sqlLiteral(u.id)}, ${sqlLiteral(u.name)}, ${sqlLiteral(String(u.email).toLowerCase())}, ${sqlLiteral(u.password_hash)}, ${sqlLiteral(platformRole)}, 'active', ${sqlLiteral(u.created_at)}, ${sqlLiteral(u.updated_at)}) ON CONFLICT (email) DO UPDATE SET platform_role = EXCLUDED.platform_role;`
    );
    sql.push(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, role, scope, status) VALUES (${sqlLiteral(`mem_${u.id}`)}, ${sqlLiteral(tenantId)}, ${sqlLiteral(u.id)}, 'tenant_admin', 'tenant', 'active') ON CONFLICT (tenant_id, user_id) DO NOTHING;`
    );
  }
  report.counts.users = { source: authUsers.length, migrated: authUsers.length };

  // Global auth audit and legacy API keys
  const authAudit = safeAll('auth_audit_log');
  for (const a of authAudit) {
    sql.push(
      `INSERT INTO auth_audit_log (id, event, email, ip, user_agent, detail, created_at) VALUES (${sqlLiteral(a.id)}, ${sqlLiteral(a.event)}, ${sqlLiteral(a.email || null)}, ${sqlLiteral(a.ip || null)}, ${sqlLiteral(a.user_agent || null)}, ${sqlLiteral(a.detail || null)}, ${sqlLiteral(a.created_at || new Date().toISOString())}) ON CONFLICT (id) DO NOTHING;`
    );
  }
  report.counts.auth_audit_log = { source: authAudit.length, migrated: authAudit.length };

  const apiKeys = safeAll('api_keys');
  for (const k of apiKeys) {
    sql.push(
      `INSERT INTO api_keys (id, name, prefix, key_hash, active, last_used_at, created_at) VALUES (${sqlLiteral(k.id)}, ${sqlLiteral(k.name || 'API key')}, ${sqlLiteral(k.prefix || '')}, ${sqlLiteral(k.key_hash)}, ${k.active ? 'TRUE' : 'FALSE'}, ${sqlLiteral(k.last_used_at || null)}, ${sqlLiteral(k.created_at || new Date().toISOString())}) ON CONFLICT (id) DO NOTHING;`
    );
  }
  report.counts.api_keys = { source: apiKeys.length, migrated: apiKeys.length };

  const trackingSites = safeAll('tracking_sites');
  for (const s of trackingSites) {
    sql.push(
      `INSERT INTO tracking_sites (id, name, domain, public_key, allowed_origins, allowed_forms_json, consent_mode, active, last_event_at, created_at) VALUES (${sqlLiteral(s.id)}, ${sqlLiteral(s.name || s.domain || 'Site')}, ${sqlLiteral(s.domain || '')}, ${sqlLiteral(s.public_key)}, ${sqlLiteral(s.allowed_origins || '*')}, ${sqlLiteral(s.allowed_forms_json || '[]')}::jsonb, ${Number(s.consent_mode || 1)}, ${s.active ? 'TRUE' : 'FALSE'}, ${sqlLiteral(s.last_event_at || null)}, ${sqlLiteral(s.created_at || new Date().toISOString())}) ON CONFLICT (id) DO NOTHING;`
    );
  }
  report.counts.tracking_sites = { source: trackingSites.length, migrated: trackingSites.length };

  // Orphans for other referential tables (reported, not migrated here).
  const orphanChecks = [
    { table: 'proposals', column: 'contact_id' },
    { table: 'meetings', column: 'contact_id' },
    { table: 'orders', column: 'contact_id' },
    { table: 'conversations', column: 'contact_id' },
  ];
  for (const check of orphanChecks) {
    for (const row of safeAll(check.table)) {
      if (row[check.column] && !report.idMap.contacts[row[check.column]]) {
        report.orphans.push({ table: check.table, id: row.id, reason: `orphan ${check.column} ${row[check.column]}` });
      }
    }
  }

  sql.push('COMMIT;');

  // Per-table source summary + batch labels
  for (const table of SOURCE_TABLES) {
    if (!existingTables.has(table)) continue;
    const rows = safeAll(table).length;
    report.tables[table] = {
      sourceRows: report.sourceChecksums[table].rows,
      sourceChecksum: report.sourceChecksums[table].checksum,
      batches: Math.ceil(rows / batchSize),
      migrated: report.counts[table]?.migrated ?? null,
    };
  }
  db.close();

  // Integrity reconciliation checks
  report.reconciliation.checks.push({
    name: 'contacts_plus_duplicates_eq_source',
    passed: migratedContacts + report.duplicates.contactsByPhone.length === contacts.length,
  });
  report.reconciliation.checks.push({
    name: 'messages_plus_duplicates_plus_orphans_eq_source',
    passed:
      migratedMessages +
        report.duplicates.messagesByProviderId.length +
        report.failures.filter((f) => f.table === 'messages').length ===
      messages.length,
  });
  report.reconciliation.valid = report.reconciliation.checks.every((c) => c.passed);

  const migrationSql = sql.join('\n') + '\n';
  const rollbackSqlText = rollbackSql.join('\n') + '\n';

  if (!dryRun && options.outSql) {
    fs.mkdirSync(path.dirname(options.outSql), { recursive: true });
    fs.writeFileSync(options.outSql, migrationSql, 'utf8');
    fs.writeFileSync(options.outSql.replace(/\.sql$/i, '') + '.rollback.sql', rollbackSqlText, 'utf8');
  }

  return { report, migrationSql, rollbackSql: rollbackSqlText };
}

/**
 * Executes the generated migration against DATABASE_URL and computes target
 * counts/checksums for the migrated tenant. Idempotent: safe to run twice.
 */
export async function applyMigrationToPostgres({ migrationSql, rollbackSql = null, tenantId, report, applySchema = false, rollback = false }) {
  const { getPgPool, closePgPool } = await import('../packages/database/pg-pool.mjs');
  const pool = await getPgPool();
  if (!pool) throw new Error('DATABASE_URL não configurada para aplicar a migração.');
  const client = await pool.connect();
  try {
    if (applySchema && !rollback) {
      const root = path.resolve(process.cwd());
      for (const file of ['schema.sql', 'schema-operational.sql']) {
        const ddl = fs.readFileSync(path.join(root, 'packages', 'database', file), 'utf8');
        await client.query(ddl);
      }
    }
    await client.query(rollback ? rollbackSql : migrationSql);
    const targetChecksums = {};
    const targetCounts = {};
    for (const table of Object.keys(report?.sourceChecksums || {})) {
      try {
        const { rows } = await client.query(`SELECT * FROM "${table}" WHERE tenant_id = $1 ORDER BY id`, [tenantId]);
        targetCounts[table] = rows.length;
        targetChecksums[table] = { rows: rows.length, checksum: checksumRows(rows) };
      } catch {
        // Table is not tenant-scoped or does not exist in target; skip.
      }
    }
    return { ok: true, targetChecksums, targetCounts, tenantId };
  } finally {
    client.release();
    await closePgPool();
  }
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.apply || args.rollback) {
    // Ensure .env (DATABASE_URL) is loaded for CLI usage.
    await import('../server/load-env.mjs');
  }
  const result = runSqliteToPostgresMigration({ ...args, dryRun: args.apply || args.rollback ? false : args.dryRun });
  const report = result.report;

  if (args.reportPath) {
    fs.mkdirSync(path.dirname(args.reportPath), { recursive: true });
    fs.writeFileSync(args.reportPath, JSON.stringify(report, null, 2), 'utf8');
  }

  if (args.outSql) {
    fs.mkdirSync(path.dirname(args.outSql), { recursive: true });
    fs.writeFileSync(args.outSql, result.migrationSql, 'utf8');
    fs.writeFileSync(args.outSql.replace(/\.sql$/i, '') + '.rollback.sql', result.rollbackSql, 'utf8');
  }

  if (args.apply || args.rollback) {
    const applied = await applyMigrationToPostgres({
      migrationSql: result.migrationSql,
      rollbackSql: result.rollbackSql,
      tenantId: report.tenantId,
      report,
      applySchema: args.applySchema,
      rollback: args.rollback,
    });
    report.targetChecksums = applied.targetChecksums;
    report.targetCounts = applied.targetCounts;
    report.applied = !args.rollback;
    report.rolledBack = args.rollback;
    if (args.reportPath) {
      fs.writeFileSync(args.reportPath, JSON.stringify(report, null, 2), 'utf8');
    }
  }

  console.log(JSON.stringify(report, null, 2));
  if (!report.reconciliation.valid) process.exitCode = 2;
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('migrate-sqlite-to-postgres.mjs')) {
  main().catch((err) => {
    console.error('Erro na migração SQLite -> PostgreSQL:', err?.message || err);
    process.exit(1);
  });
}
