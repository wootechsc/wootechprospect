/**
 * Storage backend selection & configuration guards.
 *
 * Production policy:
 *   - NODE_ENV=production REQUIRES STORAGE_BACKEND=postgres (fail fast, no implicit fallback).
 *   - postgres REQUIRES DATABASE_URL.
 *   - SQLite stays available ONLY when explicitly selected for local/legacy tests.
 *
 * This module never prints or returns the raw DATABASE_URL. Use
 * `storageConfigSummary()` for logs and `redactSecrets()` before logging arbitrary text.
 */

export const STORAGE_BACKEND_SQLITE = 'sqlite';
export const STORAGE_BACKEND_POSTGRES = 'postgres';
export const SUPPORTED_STORAGE_BACKENDS = Object.freeze([STORAGE_BACKEND_SQLITE, STORAGE_BACKEND_POSTGRES]);

const SENSITIVE_ENV_KEYS = [
  'DATABASE_URL',
  'SUPABASE_JWT_SECRET',
  'SUPABASE_SECRET_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_PUBLISHABLE_KEY',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'ZAPFLOW_MASTER_KEY',
  'WAHA_API_KEY',
  'WAHA_KEY',
  'ASAAS_API_KEY',
  'ASAAS_WEBHOOK_TOKEN',
  'OPENAI_API_KEY',
  'JWT_SECRET',
];

/**
 * Resolves the effective storage backend. Throws on invalid or unsafe configuration.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {'sqlite'|'postgres'}
 */
export function resolveStorageBackend(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || 'development').toLowerCase();
  const explicit = String(env.STORAGE_BACKEND || '')
    .trim()
    .toLowerCase();

  if (explicit && !SUPPORTED_STORAGE_BACKENDS.includes(explicit)) {
    throw new Error(
      `STORAGE_BACKEND inválido: "${explicit}". Valores aceitos: ${SUPPORTED_STORAGE_BACKENDS.join(', ')}.`
    );
  }

  if (!explicit && nodeEnv === 'production') {
    throw new Error(
      'STORAGE_BACKEND=postgres é obrigatório quando NODE_ENV=production. ' +
        'SQLite não é suportado em produção; configure DATABASE_URL e STORAGE_BACKEND=postgres.'
    );
  }

  const backend = explicit || STORAGE_BACKEND_SQLITE;

  if (nodeEnv === 'production' && backend !== STORAGE_BACKEND_POSTGRES) {
    throw new Error(
      'Em produção apenas STORAGE_BACKEND=postgres é permitido. ' +
        'SQLite é restrito a testes locais legados; configure DATABASE_URL e STORAGE_BACKEND=postgres.'
    );
  }

  if (backend === STORAGE_BACKEND_POSTGRES && !String(env.DATABASE_URL || '').trim()) {
    throw new Error('DATABASE_URL é obrigatória quando STORAGE_BACKEND=postgres.');
  }

  return backend;
}

/**
 * Non-throwing variant, useful during bootstrap/diagnostics.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function tryResolveStorageBackend(env = process.env) {
  try {
    return { ok: true, backend: resolveStorageBackend(env), error: null };
  } catch (error) {
    return { ok: false, backend: null, error: error instanceof Error ? error.message : String(error) };
  }
}

export function isPostgresBackend(env = process.env) {
  return tryResolveStorageBackend(env).backend === STORAGE_BACKEND_POSTGRES;
}

export function isSqliteBackend(env = process.env) {
  return tryResolveStorageBackend(env).backend === STORAGE_BACKEND_SQLITE;
}

/**
 * Validates configuration at process startup. Returns the resolved backend.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function assertStorageConfig(env = process.env) {
  const backend = resolveStorageBackend(env);
  return {
    backend,
    postgres: backend === STORAGE_BACKEND_POSTGRES,
    databaseUrlConfigured: Boolean(String(env.DATABASE_URL || '').trim()),
    nodeEnv: String(env.NODE_ENV || 'development').toLowerCase(),
  };
}

/** Safe configuration snapshot for logs (never contains credentials). */
export function storageConfigSummary(env = process.env) {
  const resolved = tryResolveStorageBackend(env);
  return {
    nodeEnv: String(env.NODE_ENV || 'development').toLowerCase(),
    storageBackend: resolved.backend || String(env.STORAGE_BACKEND || '').trim() || null,
    storageBackendValid: resolved.ok,
    storageConfigError: resolved.error,
    databaseUrlConfigured: Boolean(String(env.DATABASE_URL || '').trim()),
    databaseHost: describeDatabaseHost(env.DATABASE_URL),
    pgPoolMax: Number(env.PG_POOL_MAX || 20),
    pgSsl: Boolean(
      env.PG_SSL === 'true' || /supabase\.(co|com)|sslmode=require|sslmode=verify/i.test(String(env.DATABASE_URL || ''))
    ),
  };
}

/** Extracts only host/database/ssl from a connection string (never user/password). */
export function describeDatabaseHost(connectionString) {
  const raw = String(connectionString || '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return {
      host: url.hostname || null,
      port: url.port || null,
      database: url.pathname ? url.pathname.replace(/^\//, '') || null : null,
      sslmode: url.searchParams.get('sslmode') || null,
    };
  } catch {
    // Not a URL (e.g. key/value DSN): return only the scheme-ish prefix.
    return { host: '[opaque-dsn]', port: null, database: null, sslmode: null };
  }
}

/**
 * Redacts credentials/tokens from a string before it is logged.
 * @param {unknown} input
 * @param {NodeJS.ProcessEnv} [env]
 */
export function redactSecrets(input, env = process.env) {
  let text = typeof input === 'string' ? input : String(input ?? '');
  // Connection strings (postgres://user:pass@host/db and postgresql://...)
  text = text.replace(/\b(postgres(?:ql)?:\/\/)[^\s"']+/gi, '$1[REDACTED]');
  // Bearer tokens
  text = text.replace(/\b(Bearer\s+)[A-Za-z0-9._\-+/=]+/gi, '$1[REDACTED]');
  // Known secret values present in env
  for (const key of SENSITIVE_ENV_KEYS) {
    const value = String(env[key] || '').trim();
    if (value.length >= 6) {
      text = text.split(value).join('[REDACTED]');
    }
  }
  // Common token shapes
  text = text.replace(/\b(sk-|zfw_|zfm_|zfk_|zwh_|enc:v1:)[A-Za-z0-9._\-+/=]+/g, '$1[REDACTED]');
  return text;
}

/** Redacts a structured object recursively (keys matching token/secret/password). */
export function redactObject(value, depth = 0) {
  if (depth > 6) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => redactObject(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (/(password|secret|token|apikey|api_key|authorization|cookie|private|credential|mfa_secret)/i.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactObject(val, depth + 1);
      }
    }
    return out;
  }
  return value;
}
