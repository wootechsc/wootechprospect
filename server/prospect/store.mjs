/**
 * Camada de dados do módulo de prospecção.
 *
 * Produção (STORAGE_BACKEND=postgres): PostgreSQL via pg-pool, sempre dentro
 * de transação com o tenant vinculado (RLS + filtro tenant_id no SQL).
 * Local/teste legado (SQLite): mesmo SQL portável sobre as tabelas-espelho
 * criadas aqui, como os demais módulos ainda não migrados (ver server/db.mjs).
 * O schema oficial de produção é packages/database/schema-prospect.sql,
 * aplicado/registrado por scripts/setup-postgres.mjs (004_prospect_schema);
 * aqui ele também é garantido de forma idempotente na primeira consulta,
 * para o módulo funcionar mesmo se o setup ainda não foi reaplicado.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../db.mjs';
import { isPostgresBackend } from '../../packages/database/config.mjs';
import { getPgPool, withTenantTransaction } from '../../packages/database/pg-pool.mjs';

export const prospectPostgres = () => isPostgresBackend();

export function prospectUid(prefixo) {
  return `${prefixo}_${crypto.randomBytes(8).toString('hex')}`;
}

export function agoraIso() {
  return new Date().toISOString();
}

// --- SQLite legado/teste: tabelas-espelho (sem FK para tenants, que no modo
// legado é criada por server/saas/tenancy.mjs; tenant_id segue obrigatório).
if (!prospectPostgres()) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS prospect_lists (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, nome TEXT NOT NULL,
      descricao TEXT NOT NULL DEFAULT '', origem TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS prospect_leads (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, lista_id TEXT,
      nome TEXT NOT NULL DEFAULT '', empresa TEXT NOT NULL DEFAULT '',
      telefone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
      cidade TEXT NOT NULL DEFAULT '', segmento TEXT NOT NULL DEFAULT '',
      origem TEXT NOT NULL DEFAULT 'manual', status TEXT NOT NULL DEFAULT 'novo',
      opt_out INTEGER NOT NULL DEFAULT 0, extras TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS prospect_sequences (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, nome TEXT NOT NULL,
      descricao TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS prospect_sequence_steps (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sequence_id TEXT NOT NULL,
      ordem INTEGER NOT NULL, atraso_horas INTEGER NOT NULL DEFAULT 0,
      mensagem TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE (sequence_id, ordem)
    );
    CREATE TABLE IF NOT EXISTS prospect_campaigns (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, nome TEXT NOT NULL,
      lista_id TEXT, sequence_id TEXT, status TEXT NOT NULL DEFAULT 'rascunho',
      limite_diario INTEGER NOT NULL DEFAULT 50, instance_id TEXT,
      started_at TEXT, paused_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS prospect_campaign_leads (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, campaign_id TEXT NOT NULL,
      lead_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pendente',
      step_atual INTEGER NOT NULL DEFAULT 0, proximo_envio_at TEXT,
      enviado_at TEXT, respondido_at TEXT, erro TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE (campaign_id, lead_id)
    );
    CREATE TABLE IF NOT EXISTS prospect_activities (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, lead_id TEXT, campaign_id TEXT,
      tipo TEXT NOT NULL, descricao TEXT NOT NULL DEFAULT '',
      extras TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS prospect_places (
      id TEXT PRIMARY KEY, nome TEXT NOT NULL, nome_norm TEXT NOT NULL,
      categoria TEXT NOT NULL DEFAULT '', cidade TEXT NOT NULL DEFAULT '',
      cidade_norm TEXT NOT NULL DEFAULT '', uf TEXT NOT NULL DEFAULT '',
      endereco TEXT NOT NULL DEFAULT '', cep TEXT NOT NULL DEFAULT '',
      telefone TEXT NOT NULL DEFAULT '', telefones TEXT NOT NULL DEFAULT '[]',
      site TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
      socials TEXT NOT NULL DEFAULT '[]', lat REAL, lon REAL, confianca REAL,
      release TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS prospect_whatsapp_checks (
      tenant_id TEXT NOT NULL, telefone TEXT NOT NULL, status TEXT NOT NULL,
      chat_id TEXT NOT NULL DEFAULT '', pushname TEXT NOT NULL DEFAULT '',
      tem_foto INTEGER NOT NULL DEFAULT 0, checked_at TEXT NOT NULL,
      expires_at TEXT NOT NULL, PRIMARY KEY (tenant_id, telefone)
    );
    CREATE INDEX IF NOT EXISTS idx_prospect_places_cidade_categoria
      ON prospect_places (cidade_norm, uf, categoria);
    CREATE INDEX IF NOT EXISTS idx_prospect_leads_tenant_status ON prospect_leads (tenant_id, status);
    CREATE INDEX IF NOT EXISTS idx_prospect_leads_tenant_lista ON prospect_leads (tenant_id, lista_id);
    CREATE INDEX IF NOT EXISTS idx_prospect_activities_tenant_created ON prospect_activities (tenant_id, created_at);
  `);
}

// --- PostgreSQL: garante o schema oficial uma vez por processo.
let schemaPgPromise = null;
async function garantirSchemaPg() {
  if (!schemaPgPromise) {
    schemaPgPromise = (async () => {
      const pool = await getPgPool();
      if (!pool) throw new Error('DATABASE_URL não configurada para PostgreSQL.');
      const sqlPath = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '..',
        '..',
        'packages',
        'database',
        'schema-prospect.sql'
      );
      try {
        await pool.query(fs.readFileSync(sqlPath, 'utf8'));
      } catch (err) {
        // Sem permissão de DDL (role da aplicação) as tabelas precisam já
        // existir via `npm run db:setup`; se não existirem, a consulta
        // seguinte falha com o erro real do banco.
        console.warn('[prospect] não foi possível garantir schema-prospect.sql:', err?.message || err);
      }
    })();
  }
  return schemaPgPromise;
}

function paraPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${(i += 1)}`);
}

function normalizarParams(params) {
  return params.map((p) => (p === undefined ? null : p));
}

/**
 * Executa SQL portável (placeholders '?') sempre escopado ao tenant.
 * No Postgres roda em transação com app.current_tenant_id vinculado (RLS).
 */
export async function prospectQuery(tenantId, sql, params = []) {
  const args = normalizarParams(params);
  if (prospectPostgres()) {
    await garantirSchemaPg();
    return withTenantTransaction(tenantId, async (client) => {
      const { rows } = await client.query(paraPg(sql), args);
      return rows;
    });
  }
  const stmt = db.prepare(sql);
  if (/^\s*(insert|update|delete)/i.test(sql)) {
    stmt.run(...args);
    return [];
  }
  return stmt.all(...args);
}

export async function prospectOne(tenantId, sql, params = []) {
  const rows = await prospectQuery(tenantId, sql, params);
  return rows[0] || null;
}

export async function registrarAtividade(tenantId, { leadId = null, campaignId = null, tipo, descricao = '', extras = {} }) {
  await prospectQuery(
    tenantId,
    `INSERT INTO prospect_activities (id, tenant_id, lead_id, campaign_id, tipo, descricao, extras, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [prospectUid('pact'), tenantId, leadId, campaignId, tipo, descricao, JSON.stringify(extras || {}), agoraIso()]
  );
}

/**
 * Instância de WhatsApp conectada do tenant (status CONNECTED), ou null.
 * Nunca inventa conexão: tabela ausente/erro de leitura = sem instância.
 */
export async function instanciaConectada(tenantId, instanceIdPreferida = null) {
  try {
    if (instanceIdPreferida) {
      const preferida = await prospectOne(
        tenantId,
        `SELECT id, provider, status FROM whatsapp_instances
         WHERE tenant_id = ? AND id = ? AND status = 'CONNECTED' LIMIT 1`,
        [tenantId, instanceIdPreferida]
      );
      if (preferida) return preferida;
    }
    return await prospectOne(
      tenantId,
      `SELECT id, provider, status FROM whatsapp_instances
       WHERE tenant_id = ? AND status = 'CONNECTED' ORDER BY updated_at DESC LIMIT 1`,
      [tenantId]
    );
  } catch {
    return null;
  }
}
