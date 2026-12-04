/**
 * PostgreSQL Multi-Tenant Connection Pool with Strict RLS Context Isolation
 *
 * Every tenant-scoped query runs inside a transaction that executes:
 *   SELECT set_config('app.current_tenant_id', '<tenantId>', true);
 * Because SET LOCAL is transaction-scoped, pooled connections NEVER retain
 * a previous tenant's context after COMMIT or ROLLBACK.
 *
 * Exports:
 *   getPgPool()                       raw `pg` Pool (lazy)
 *   query(sql, params, opts)          rows[] (tenant-aware when opts.tenantId)
 *   queryResult(sql, params, opts)    full pg result
 *   queryOne(sql, params, opts)       first row or null
 *   withTransaction(fn, opts)         retrying transaction (optional tenant/RLS)
 *   withTenantTransaction(id, fn)     transaction with RLS bound to tenant
 *   healthcheck()                     connectivity/latency snapshot
 *   getPoolStats()                    pool counters
 *   pgVectorSearch({...})             pgvector similarity search under RLS
 *   closePgPool()                     graceful shutdown
 */

import { describeDatabaseHost } from './config.mjs';

let poolInstance = null;
let poolConfigSignature = null;

const RETRYABLE_PG_CODES = new Set([
  '40001', // serialization_failure
  '40P01', // deadlock_detected
  '53300', // too_many_connections
  '57P01', // admin_shutdown
  '08000', // connection_exception
  '08003', // connection_does_not_exist
  '08006', // connection_failure
]);

function needsSsl(connStr) {
  return (
    /supabase\.(co|com)|sslmode=require|sslmode=verify/i.test(connStr) ||
    String(process.env.PG_SSL || '').toLowerCase() === 'true'
  );
}

function buildPoolOptions(connStr) {
  return {
    connectionString: connStr,
    ssl: needsSsl(connStr) ? { rejectUnauthorized: false } : undefined,
    max: Math.max(1, Number(process.env.PG_POOL_MAX || 20)),
    idleTimeoutMillis: Number(process.env.PG_IDLE_TIMEOUT_MS || 30_000),
    connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS || 10_000),
    statement_timeout: Number(process.env.PG_STATEMENT_TIMEOUT_MS || 30_000),
    query_timeout: Number(process.env.PG_QUERY_TIMEOUT_MS || 30_000),
    application_name: process.env.PG_APPLICATION_NAME || 'zapflow',
  };
}

/**
 * Lazily creates (and caches) the pool. The cache key includes the connection
 * string + pool settings so environment changes during tests are respected.
 */
export async function getPgPool() {
  if (!process.env.DATABASE_URL) return null;
  const connStr = String(process.env.DATABASE_URL || '');
  const options = buildPoolOptions(connStr);
  const signature = JSON.stringify({ connStr, max: options.max, ssl: Boolean(options.ssl) });
  if (poolInstance && poolConfigSignature === signature) return poolInstance;
  if (poolInstance && poolConfigSignature !== signature) {
    await closePgPool().catch(() => {});
  }
  const pgMod = await import('pg').catch(() => null);
  if (!pgMod) {
    throw new Error("Pacote 'pg' não instalado. Execute `npm install pg` para conectar ao PostgreSQL.");
  }
  const Pool = pgMod.Pool || pgMod.default?.Pool;
  poolInstance = new Pool(options);
  poolConfigSignature = signature;
  // Prevent unhandled 'error' events from crashing the process when an idle
  // client is dropped by the database/proxy.
  poolInstance.on?.('error', (err) => {
    console.error('[pg-pool] erro em cliente ocioso:', err?.message || err);
  });
  return poolInstance;
}

async function requirePool() {
  const pool = await getPgPool();
  if (!pool) {
    throw new Error('DATABASE_URL não configurada para PostgreSQL.');
  }
  return pool;
}

function isRetryablePgError(error) {
  if (!error) return false;
  if (RETRYABLE_PG_CODES.has(String(error.code || ''))) return true;
  const msg = String(error.message || '').toLowerCase();
  return msg.includes('deadlock') || msg.includes('could not serialize') || msg.includes('connection terminated');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs `fn(client)` inside a PostgreSQL transaction, retrying transient failures.
 * When `tenantId` is provided, `app.current_tenant_id` is set transaction-locally
 * so Row-Level Security policies apply to every statement in the transaction.
 *
 * @param {(client: import('pg').PoolClient) => Promise<any>} fn
 * @param {{ tenantId?: string|null, retries?: number, baseDelayMs?: number, isolation?: string|null }} [opts]
 */
export async function withTransaction(fn, opts = {}) {
  const { tenantId = null, retries = 2, baseDelayMs = 50, isolation = null } = opts;
  if (tenantId !== null && (typeof tenantId !== 'string' || !tenantId)) {
    throw new Error('tenantId inválido para transação RLS no PostgreSQL.');
  }
  const maxAttempts = Math.max(1, Number(retries) + 1);
  let lastError;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const pool = await requirePool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (isolation) {
        await client.query(`SET TRANSACTION ISOLATION LEVEL ${isolation}`);
      }
      if (tenantId) {
        await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
      }
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      lastError = err;
      if (attempt < maxAttempts - 1 && isRetryablePgError(err)) {
        const delay = baseDelayMs * 2 ** attempt + Math.floor(Math.random() * baseDelayMs);
        await sleep(delay);
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }
  throw lastError;
}

/**
 * Executes `fn(client)` inside a PostgreSQL transaction with RLS bound to `tenantId`.
 * Guarantees `app.current_tenant_id` is always set and automatically cleared on end.
 */
export async function withTenantTransaction(tenantId, fn, opts = {}) {
  if (!tenantId || typeof tenantId !== 'string') {
    throw new Error('tenantId obrigatório para transação RLS no PostgreSQL.');
  }
  return withTransaction(fn, { ...opts, tenantId });
}

/**
 * Convenience query returning rows only.
 * @returns {Promise<any[]>}
 */
export async function query(sql, params = [], opts = {}) {
  const result = await queryResult(sql, params, opts);
  return result.rows;
}

/** Convenience query returning the full pg result (rows, rowCount, command). */
export async function queryResult(sql, params = [], opts = {}) {
  if (opts && opts.tenantId) {
    return withTenantTransaction(opts.tenantId, (client) => client.query(sql, params), opts);
  }
  const pool = await requirePool();
  return pool.query(sql, params);
}

/** Convenience query returning the first row or null. */
export async function queryOne(sql, params = [], opts = {}) {
  const rows = await query(sql, params, opts);
  return rows[0] || null;
}

/** Connectivity + latency + pool health snapshot. Never contains credentials. */
export async function healthcheck() {
  const startedAt = performance.now();
  try {
    const pool = await requirePool();
    const { rows } = await pool.query(
      `SELECT 1 AS ok, version() AS version, NOW() AS now, current_user AS db_user,
              (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = current_user) AS rls_bypass`
    );
    const rlsBypass = Boolean(rows[0]?.rls_bypass);
    return {
      ok: true,
      latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
      serverVersion: rows[0]?.version || null,
      serverTime: rows[0]?.now || null,
      dbUser: rows[0]?.db_user || null,
      rlsBypass,
      rlsEnforced: !rlsBypass,
      host: describeDatabaseHost(process.env.DATABASE_URL),
      pool: getPoolStats(),
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
      error: String(error?.message || error),
      host: describeDatabaseHost(process.env.DATABASE_URL),
      pool: getPoolStats(),
    };
  }
}

export function getPoolStats() {
  if (!poolInstance) {
    return { total: 0, idle: 0, waiting: 0, configured: Boolean(process.env.DATABASE_URL) };
  }
  return {
    total: Number(poolInstance.totalCount || 0),
    idle: Number(poolInstance.idleCount || 0),
    waiting: Number(poolInstance.waitingCount || 0),
    configured: true,
  };
}

/**
 * Semantic vector search using pgvector (<=> cosine distance) isolated by RLS + tenant_id.
 */
export async function pgVectorSearch({ tenantId, queryEmbedding, limit = 5 }) {
  return withTenantTransaction(tenantId, async (client) => {
    const vecLiteral = `[${queryEmbedding.map((n) => Number(n) || 0).join(',')}]`;
    const { rows } = await client.query(
      `SELECT kc.id, kc.document_id, kd.title as document_title, kc.content,
              1 - (kc.embedding <=> $1::vector) AS similarity
       FROM knowledge_chunks kc
       JOIN knowledge_documents kd ON kd.id = kc.document_id
       WHERE kc.tenant_id = $2
       ORDER BY kc.embedding <=> $1::vector ASC
       LIMIT $3`,
      [vecLiteral, tenantId, Math.max(1, Math.min(20, Number(limit) || 5))]
    );
    return rows;
  });
}

export async function closePgPool() {
  if (poolInstance) {
    const pool = poolInstance;
    poolInstance = null;
    poolConfigSignature = null;
    await pool.end();
  }
}
