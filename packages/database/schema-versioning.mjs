/**
 * Idempotent schema version bookkeeping.
 *
 * Each DDL file is checksummed and recorded in `schema_migrations`. Re-running
 * setup re-applies the (idempotent) DDL but only records the migration once.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';

export function computeChecksum(sql) {
  const normalized = String(sql || '').replace(/\r\n/g, '\n').trim();
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

export async function ensureMigrationsTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      description TEXT NOT NULL DEFAULT '',
      checksum TEXT NOT NULL DEFAULT '',
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

export async function getAppliedMigrations(client) {
  await ensureMigrationsTable(client);
  const { rows } = await client.query('SELECT version, description, checksum, applied_at FROM schema_migrations ORDER BY applied_at ASC');
  return rows;
}

/**
 * Applies a SQL file and records it as a migration. The SQL itself must be
 * idempotent (CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS).
 */
export async function applyMigrationFile(client, { version, description = '', filePath, sql = null }) {
  await ensureMigrationsTable(client);
  const content = sql ?? fs.readFileSync(filePath, 'utf8');
  const checksum = computeChecksum(content);
  const existing = await client.query('SELECT checksum FROM schema_migrations WHERE version = $1', [version]);
  await client.query(content);
  if (existing.rows[0]) {
    if (existing.rows[0].checksum !== checksum) {
      await client.query('UPDATE schema_migrations SET checksum = $2, description = $3 WHERE version = $1', [
        version,
        checksum,
        description,
      ]);
      return { version, applied: false, checksumChanged: true, checksum };
    }
    return { version, applied: false, checksumChanged: false, checksum };
  }
  await client.query(
    'INSERT INTO schema_migrations (version, description, checksum, applied_at) VALUES ($1,$2,$3,NOW()) ON CONFLICT (version) DO NOTHING',
    [version, description, checksum]
  );
  return { version, applied: true, checksumChanged: false, checksum };
}

/** Records a migration without re-executing its SQL (used when the DDL was just applied). */
export async function recordMigration(client, { version, description = '', sql }) {
  await ensureMigrationsTable(client);
  const checksum = computeChecksum(sql);
  const existing = await client.query('SELECT checksum FROM schema_migrations WHERE version = $1', [version]);
  if (existing.rows[0]) {
    if (existing.rows[0].checksum !== checksum) {
      await client.query('UPDATE schema_migrations SET checksum = $2, description = $3 WHERE version = $1', [
        version,
        checksum,
        description,
      ]);
      return { version, applied: false, checksumChanged: true, checksum };
    }
    return { version, applied: false, checksumChanged: false, checksum };
  }
  await client.query(
    'INSERT INTO schema_migrations (version, description, checksum, applied_at) VALUES ($1,$2,$3,NOW()) ON CONFLICT (version) DO NOTHING',
    [version, description, checksum]
  );
  return { version, applied: true, checksumChanged: false, checksum };
}

/**
 * Verifies that required tables exist. Returns `{ ok, missing }`.
 */
export async function verifySchema(client, requiredTables = []) {
  if (!requiredTables.length) return { ok: true, missing: [] };
  const { rows } = await client.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
    [requiredTables]
  );
  const present = new Set(rows.map((r) => r.tablename));
  const missing = requiredTables.filter((t) => !present.has(t));
  return { ok: missing.length === 0, missing };
}
