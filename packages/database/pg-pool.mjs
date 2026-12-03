/**
 * PostgreSQL Multi-Tenant Connection Pool with Strict RLS Context Isolation
 *
 * Every tenant-scoped query runs inside a transaction that executes:
 *   SET LOCAL app.current_tenant_id = '<tenantId>';
 * Because SET LOCAL is transaction-scoped, pooled connections NEVER retain
 * a previous tenant's context after COMMIT or ROLLBACK.
 */

let poolInstance = null;

export async function getPgPool() {
  if (!process.env.DATABASE_URL) return null;
  if (poolInstance) return poolInstance;
  const pgMod = await import('pg').catch(() => null);
  if (!pgMod) {
    throw new Error("Pacote 'pg' não instalado. Execute `npm install pg` para conectar ao PostgreSQL.");
  }
  const Pool = pgMod.Pool || pgMod.default?.Pool;
  const connStr = String(process.env.DATABASE_URL || '');
  const needsSsl =
    /supabase\.(co|com)|sslmode=require|sslmode=verify/i.test(connStr) || process.env.PG_SSL === 'true';
  poolInstance = new Pool({
    connectionString: connStr,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    max: Number(process.env.PG_POOL_MAX || 20),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  return poolInstance;
}

/**
 * Executes `fn(client)` inside a PostgreSQL transaction with RLS bound to `tenantId`.
 * Guarantees `SET LOCAL app.current_tenant_id` is always set and automatically cleared on end.
 */
export async function withTenantTransaction(tenantId, fn) {
  if (!tenantId || typeof tenantId !== 'string') {
    throw new Error('tenantId obrigatório para transação RLS no PostgreSQL.');
  }
  const pool = await getPgPool();
  if (!pool) {
    throw new Error('DATABASE_URL não configurada para PostgreSQL.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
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
    await poolInstance.end();
    poolInstance = null;
  }
}
