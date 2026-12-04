import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runSqliteToPostgresMigration, checksumRows } from './migrate-sqlite-to-postgres.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zapflow-migration-'));
const sqlitePath = path.join(dir, 'crm.sqlite');

const db = new DatabaseSync(sqlitePath);
db.exec(`
  CREATE TABLE contacts (id TEXT PRIMARY KEY, name TEXT, phone TEXT, stage TEXT, niche TEXT, deal_value REAL, dossier_json TEXT, last_message_at TEXT, created_at TEXT);
  CREATE TABLE messages (id TEXT PRIMARY KEY, contact_id TEXT, sender TEXT, agent_name TEXT, body TEXT, meta_json TEXT, created_at TEXT);
  CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, role TEXT, niche TEXT, system_prompt TEXT, tools_json TEXT, skills_json TEXT, active INTEGER, created_at TEXT);
  CREATE TABLE workflows (id TEXT PRIMARY KEY, name TEXT, description TEXT, nodes_json TEXT, edges_json TEXT, active INTEGER, updated_at TEXT);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE auth_users (id TEXT PRIMARY KEY, name TEXT, email TEXT, password_hash TEXT, created_at TEXT, updated_at TEXT);
`);
const now = new Date().toISOString();
const insertContact = db.prepare('INSERT INTO contacts (id,name,phone,stage,niche,deal_value,dossier_json,last_message_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)');
insertContact.run('c1', 'Ana', '5511999990001', 'novo', 'geral', 100, '{}', now, now);
insertContact.run('c2', 'Ana duplicada', '(55) 11 99999-0001', 'novo', 'geral', 100, '{}', now, now);
insertContact.run('c3', 'Bruno', '5511999990002', 'novo', 'geral', 250, '{}', now, now);

const insertMessage = db.prepare('INSERT INTO messages (id,contact_id,sender,agent_name,body,meta_json,created_at) VALUES (?,?,?,?,?,?,?)');
insertMessage.run('m1', 'c1', 'client', null, 'oi', JSON.stringify({ waId: 'wa-1', instanceId: 'i1' }), now);
insertMessage.run('m2', 'c3', 'client', null, 'oi de novo', JSON.stringify({ waId: 'wa-1', instanceId: 'i1' }), now);
insertMessage.run('m3', 'missing-contact', 'client', null, 'órfã', '{}', now);
insertMessage.run('m4', 'c3', 'client', null, 'normal', JSON.stringify({ waId: 'wa-2', instanceId: 'i1' }), now);

db.prepare("INSERT INTO settings (key,value) VALUES ('ai_config','{\"provider\":\"openai\"}')").run();
db.prepare("INSERT INTO agents (id,name,role,niche,system_prompt,tools_json,skills_json,active,created_at) VALUES ('a1','Agente','sdr','geral','x','[]','[]',1,?)").run(now);
db.prepare("INSERT INTO auth_users (id,name,email,password_hash,created_at,updated_at) VALUES ('u1','User','USER@Example.com','hash',?,?)").run(now, now);
db.close();

try {
  const { report, migrationSql } = runSqliteToPostgresMigration({ sqlite: sqlitePath, dryRun: true, tenantId: 'ten_test', batchSize: 2 });

  assert.equal(report.counts.contacts.source, 3);
  assert.equal(report.counts.contacts.migrated, 2);
  assert.equal(report.counts.contacts.duplicates, 1);
  assert.equal(report.duplicates.contactsByPhone.length, 1);

  assert.equal(report.orphans.length, 1);
  assert.equal(report.orphans[0].table, 'messages');
  assert.match(report.orphans[0].reason, /orphan contact_id/);

  assert.equal(report.duplicates.messagesByProviderId.length, 1);
  assert.equal(report.duplicates.messagesByProviderId[0].providerMessageId, 'wa-1');

  // 2 migrated + 1 duplicate + 1 orphan = 4 source rows.
  assert.equal(report.counts.messages.source, 4);
  assert.equal(report.counts.messages.migrated, 2);
  assert.equal(report.reconciliation.valid, true);

  assert.match(report.sourceChecksums.contacts.checksum, /^[a-f0-9]{64}$/);
  assert.equal(report.sourceChecksums.contacts.rows, 3);
  assert.equal(report.tables.contacts.batches, 2);

  // SQL is idempotent and tenant-scoped.
  assert.match(migrationSql, /ON CONFLICT \(tenant_id, normalized_phone\) DO NOTHING/);
  assert.match(migrationSql, /BEGIN;/);
  assert.match(migrationSql, /COMMIT;/);

  // Checksums are deterministic and order-independent.
  const a = checksumRows([{ b: 2, a: 1 }, { a: 3 }]);
  const b = checksumRows([{ a: 3 }, { a: 1, b: 2 }]);
  assert.equal(a, b);

  // Re-running produces identical report and SQL (idempotent/deterministic).
  const second = runSqliteToPostgresMigration({ sqlite: sqlitePath, dryRun: true, tenantId: 'ten_test', batchSize: 2 });
  assert.equal(second.migrationSql, migrationSql);
  assert.equal(second.report.sourceChecksums.contacts.checksum, report.sourceChecksums.contacts.checksum);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('✅ Migration report (counts, duplicates, orphans, checksums, idempotency) validated.');
