import assert from 'node:assert/strict';
import {
  resolveStorageBackend,
  tryResolveStorageBackend,
  assertStorageConfig,
  storageConfigSummary,
  redactSecrets,
  describeDatabaseHost,
} from '../packages/database/config.mjs';

// Development defaults to SQLite (legacy local mode).
assert.equal(resolveStorageBackend({ NODE_ENV: 'development' }), 'sqlite');
assert.equal(resolveStorageBackend({ NODE_ENV: 'test' }), 'sqlite');

// Explicit postgres requires DATABASE_URL.
assert.throws(() => resolveStorageBackend({ NODE_ENV: 'test', STORAGE_BACKEND: 'postgres' }), /DATABASE_URL/);
assert.equal(
  resolveStorageBackend({ NODE_ENV: 'test', STORAGE_BACKEND: 'postgres', DATABASE_URL: 'postgres://u:p@h:5432/db' }),
  'postgres'
);

// Production requires postgres, explicitly or by default — never implicit SQLite.
assert.throws(() => resolveStorageBackend({ NODE_ENV: 'production' }), /STORAGE_BACKEND=postgres/);
assert.throws(
  () => resolveStorageBackend({ NODE_ENV: 'production', STORAGE_BACKEND: 'sqlite', DATABASE_URL: 'x' }),
  /apenas STORAGE_BACKEND=postgres/
);
assert.throws(() => resolveStorageBackend({ NODE_ENV: 'production', STORAGE_BACKEND: 'postgres' }), /DATABASE_URL/);
assert.equal(
  resolveStorageBackend({ NODE_ENV: 'production', STORAGE_BACKEND: 'postgres', DATABASE_URL: 'postgres://u:p@h/db' }),
  'postgres'
);

// Invalid backend is rejected.
assert.throws(() => resolveStorageBackend({ NODE_ENV: 'test', STORAGE_BACKEND: 'mysql' }), /inválido/);

// Non-throwing variant returns the error without leaking a throw.
const failed = tryResolveStorageBackend({ NODE_ENV: 'production' });
assert.equal(failed.ok, false);
assert.match(failed.error, /STORAGE_BACKEND=postgres/);

// Summary never contains credentials.
const summary = storageConfigSummary({
  NODE_ENV: 'production',
  STORAGE_BACKEND: 'postgres',
  DATABASE_URL: 'postgres://app:supersecret@db.example.com:5432/zapflow?sslmode=require',
});
assert.equal(summary.storageBackendValid, true);
assert.equal(summary.databaseHost.host, 'db.example.com');
assert.equal(summary.databaseHost.database, 'zapflow');
assert.equal(JSON.stringify(summary).includes('supersecret'), false);

const config = assertStorageConfig({
  NODE_ENV: 'production',
  STORAGE_BACKEND: 'postgres',
  DATABASE_URL: 'postgres://app:supersecret@db.example.com:5432/zapflow',
});
assert.deepEqual({ backend: config.backend, postgres: config.postgres }, { backend: 'postgres', postgres: true });

// Redaction covers connection strings, bearer tokens and known secret values.
const redacted = redactSecrets(
  'connect postgres://app:supersecret@db.example.com:5432/zapflow with Bearer abc.def.ghi and key sk-123456789',
  { DATABASE_URL: 'postgres://app:supersecret@db.example.com:5432/zapflow' }
);
assert.equal(redacted.includes('supersecret'), false);
assert.equal(/Bearer\s+[A-Za-z0-9]/.test(redacted), false);
assert.equal(redacted.includes('sk-123456789'), false);

// Opaque DSNs never expose content.
assert.equal(describeDatabaseHost('host=db user=app password=secret').host, '[opaque-dsn]');

console.log('✅ Storage backend config guard, production policy and secret redaction validated.');
