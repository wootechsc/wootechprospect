#!/usr/bin/env node
/**
 * Complete PostgreSQL / Supabase Setup & SQLite Sync Script for Wootech CRM
 *
 * 1. Applies packages/database/schema.sql (SaaS Multi-Tenant, Auth, RBAC, WhatsApp, RAG, Outbox)
 * 2. Applies packages/database/schema-operational.sql (Catalog, Proposals, Agenda, Orders, Finance, Tracking)
 * 2b. Applies packages/database/schema-prospect.sql (Prospecção: listas, leads, campanhas)
 * 3. Applies packages/database/rls.sql (Row-Level Security policies)
 * 4. Migrates all existing local data from data/crm.sqlite idempotently into PostgreSQL
 * 5. Reports created tables and row counts
 */

import '../server/load-env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { getPgPool, closePgPool, healthcheck } from '../packages/database/pg-pool.mjs';
import { recordMigration, verifySchema, getAppliedMigrations } from '../packages/database/schema-versioning.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SQLITE_PATH = path.resolve(ROOT, 'data', 'crm.sqlite');

function toCents(amount) {
  const n = Number(amount || 0);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '');
}

function safeJsonParse(raw, fallback) {
  if (raw && typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function run() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL não definida no .env.');
  }

  const pool = await getPgPool();
  const client = await pool.connect();

  try {
    console.log('1/5 Aplicando schema principal (packages/database/schema.sql)...');
    const schemaSql = fs.readFileSync(path.join(ROOT, 'packages', 'database', 'schema.sql'), 'utf8');
    await client.query(schemaSql);

    console.log('2/5 Aplicando schema operacional (packages/database/schema-operational.sql)...');
    const opSchemaSql = fs.readFileSync(path.join(ROOT, 'packages', 'database', 'schema-operational.sql'), 'utf8');
    await client.query(opSchemaSql);

    console.log('2b/5 Aplicando schema de prospecção (packages/database/schema-prospect.sql)...');
    const prospectSchemaSql = fs.readFileSync(path.join(ROOT, 'packages', 'database', 'schema-prospect.sql'), 'utf8');
    await client.query(prospectSchemaSql);

    // RLS is applied AFTER the data migration: FORCE RLS also applies to the
    // table owner, so inserting legacy rows under RLS would be denied unless a
    // tenant context is bound for every row. Applying it last keeps migration
    // deterministic and idempotent.
    const rlsSql = fs.readFileSync(path.join(ROOT, 'packages', 'database', 'rls.sql'), 'utf8');

    if (fs.existsSync(SQLITE_PATH)) {
      console.log('3/5 Migrando dados locais de data/crm.sqlite para Supabase PostgreSQL...');
      const sqlite = new DatabaseSync(SQLITE_PATH, { readOnly: true });
      const existingTables = new Set(
        sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
      );
      const safeAll = (tbl) => (existingTables.has(tbl) ? sqlite.prepare(`SELECT * FROM "${tbl}"`).all() : []);

      await client.query('BEGIN');

      // Resellers
      for (const r of safeAll('resellers')) {
        await client.query(
          `INSERT INTO resellers (id, name, slug, status, billing_model, billing_mode, commission_rate_bps, max_tenants, max_users, max_whatsapp_instances, allowed_providers, branding_json, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14)
           ON CONFLICT (id) DO NOTHING`,
          [
            r.id,
            r.name,
            r.slug || r.id,
            r.status || 'active',
            r.billing_model || 'subscription',
            r.billing_mode || 'centralized',
            Number(r.commission_rate_bps ?? 2000),
            Number(r.max_tenants ?? 50),
            Number(r.max_users ?? 500),
            Number(r.max_whatsapp_instances ?? 100),
            JSON.stringify(safeJsonParse(r.allowed_providers_json, ['baileys', 'waha', 'meta'])),
            JSON.stringify(safeJsonParse(r.branding_json, {})),
            r.created_at || new Date().toISOString(),
            r.updated_at || r.created_at || new Date().toISOString(),
          ]
        );
      }

      // Tenants
      const tenants = safeAll('tenants');
      let defaultTenantId = tenants[0]?.id || 'ten_default';
      if (tenants.length === 0) {
        await client.query(
          `INSERT INTO tenants (id, name, slug, status) VALUES ('ten_default', 'Operação Principal', 'default', 'active') ON CONFLICT (id) DO NOTHING`
        );
      } else {
        for (const t of tenants) {
          await client.query(
            `INSERT INTO tenants (id, reseller_id, name, slug, segment, status, timezone, branding_json, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)
             ON CONFLICT (id) DO NOTHING`,
            [
              t.id,
              t.reseller_id || null,
              t.name || 'Operação Principal',
              t.slug || t.id,
              t.segment || 'geral',
              t.status || 'active',
              t.timezone || 'America/Sao_Paulo',
              JSON.stringify(safeJsonParse(t.branding_json, {})),
              t.created_at || new Date().toISOString(),
              t.updated_at || t.created_at || new Date().toISOString(),
            ]
          );
        }
      }

      // Plans (saas_plans -> plans)
      for (const p of safeAll('saas_plans')) {
        await client.query(
          `INSERT INTO plans (id, code, name, description, monthly_price_cents, yearly_price_cents, trial_days, active, features_json, limits_json, allowed_providers, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12)
           ON CONFLICT (id) DO NOTHING`,
          [
            p.id,
            p.code || p.id,
            p.name,
            p.description || '',
            Number(p.monthly_price_cents ?? 0),
            Number(p.yearly_price_cents ?? 0),
            Number(p.trial_days ?? 14),
            p.active !== 0,
            JSON.stringify(safeJsonParse(p.features_json, {})),
            JSON.stringify(safeJsonParse(p.limits_json, {})),
            JSON.stringify(safeJsonParse(p.features_json, {})?.allowed_providers || ['baileys', 'waha', 'meta']),
            p.created_at || new Date().toISOString(),
          ]
        );
      }

      // Subscriptions (saas_subscriptions -> subscriptions)
      for (const s of safeAll('saas_subscriptions')) {
        await client.query(
          `INSERT INTO subscriptions (id, tenant_id, plan_id, status, billing_cycle, gateway, external_subscription_id, current_period_start, current_period_end, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (id) DO NOTHING`,
          [
            s.id,
            s.tenant_id || defaultTenantId,
            s.plan_id,
            s.status || 'active',
            s.billing_cycle || 'monthly',
            s.gateway || 'asaas',
            s.external_subscription_id || null,
            s.current_period_start || new Date().toISOString(),
            s.current_period_end || new Date(Date.now() + 30 * 86400_000).toISOString(),
            s.created_at || new Date().toISOString(),
            s.updated_at || s.created_at || new Date().toISOString(),
          ]
        );
      }

      // Users (auth_users -> users + tenant_memberships)
      for (const u of safeAll('auth_users')) {
        const rawRole = u.platform_role || u.role;
        const pRole = ['mega_admin', 'reseller_admin', 'user'].includes(rawRole)
          ? rawRole
          : rawRole === 'admin'
            ? 'mega_admin'
            : 'user';
        await client.query(
          `INSERT INTO users (id, name, email, password_hash, platform_role, reseller_id, status, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8)
           ON CONFLICT (email) DO UPDATE SET platform_role = EXCLUDED.platform_role`,
          [
            u.id,
            u.name,
            String(u.email).toLowerCase(),
            u.password_hash,
            pRole,
            u.reseller_id || null,
            u.created_at || new Date().toISOString(),
            u.updated_at || u.created_at || new Date().toISOString(),
          ]
        );
        await client.query(
          `INSERT INTO tenant_memberships (id, tenant_id, user_id, role, scope, status)
           VALUES ($1,$2,$3,$4,'tenant','active')
           ON CONFLICT (tenant_id, user_id) DO NOTHING`,
          [`mem_${u.id}`, defaultTenantId, u.id, u.role || 'tenant_admin']
        );
      }

      // WhatsApp Provider Nodes (WAHA servers)
      for (const n of safeAll('whatsapp_provider_nodes')) {
        await client.query(
          `INSERT INTO whatsapp_provider_nodes (id, provider, name, base_url, credentials_enc, edition, engine, region, max_sessions, active_sessions, priority, status, last_heartbeat_at, metadata_json, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15)
           ON CONFLICT (id) DO NOTHING`,
          [
            n.id,
            n.provider,
            n.name,
            n.base_url || null,
            n.credentials_enc || null,
            n.edition || 'core',
            n.engine || 'WEBJS',
            n.region || 'br-south',
            Number(n.max_sessions ?? 50),
            Number(n.active_sessions ?? 0),
            Number(n.priority ?? 100),
            n.status || 'online',
            n.last_heartbeat_at || null,
            JSON.stringify(safeJsonParse(n.metadata_json, {})),
            n.created_at || new Date().toISOString(),
          ]
        );
      }

      // WhatsApp Instances
      for (const i of safeAll('whatsapp_instances')) {
        await client.query(
          `INSERT INTO whatsapp_instances (id, tenant_id, name, provider, phone_number, external_session_id, status, raw_status, department_id, team_id, node_id, credentials_enc, webhook_secret_enc, config_json, capabilities_json, last_connected_at, last_error, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16,$17,$18,$19)
           ON CONFLICT (id) DO UPDATE SET
             status = EXCLUDED.status,
             phone_number = COALESCE(EXCLUDED.phone_number, whatsapp_instances.phone_number),
             node_id = EXCLUDED.node_id,
             last_error = EXCLUDED.last_error,
             updated_at = EXCLUDED.updated_at`,
          [
            i.id,
            i.tenant_id || defaultTenantId,
            i.name,
            i.provider,
            i.phone_number || null,
            i.external_session_id || null,
            i.status || 'CREATED',
            i.raw_status || null,
            i.department_id || null,
            i.team_id || null,
            i.node_id || null,
            i.credentials_enc || null,
            i.webhook_secret_enc || null,
            JSON.stringify(safeJsonParse(i.config_json, {})),
            JSON.stringify(safeJsonParse(i.capabilities_json, {})),
            i.last_connected_at || null,
            i.last_error || null,
            i.created_at || new Date().toISOString(),
            i.updated_at || i.created_at || new Date().toISOString(),
          ]
        );
      }

      // Contacts
      const contactIdMap = new Map();
      const seenPhones = new Set();
      for (const c of safeAll('contacts')) {
        const norm = normalizePhone(c.phone) || c.id;
        if (seenPhones.has(norm)) continue;
        seenPhones.add(norm);
        contactIdMap.set(c.id, c.id);
        await client.query(
          `INSERT INTO contacts (id, tenant_id, name, phone, normalized_phone, stage, niche, deal_value_cents, dossier_json, last_message_at, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)
           ON CONFLICT (tenant_id, normalized_phone) DO NOTHING`,
          [
            c.id,
            defaultTenantId,
            c.name || 'Sem nome',
            c.phone || norm,
            norm,
            c.stage || 'novo',
            c.niche || 'geral',
            toCents(c.deal_value),
            JSON.stringify(safeJsonParse(c.dossier_json, {})),
            c.last_message_at || null,
            c.created_at || new Date().toISOString(),
          ]
        );
      }

      // Messages
      for (const m of safeAll('messages')) {
        if (!contactIdMap.has(m.contact_id)) continue;
        const meta = safeJsonParse(m.meta_json, {});
        const direction = m.sender === 'client' ? 'inbound' : m.sender === 'system' ? 'system' : 'outbound';
        await client.query(
          `INSERT INTO messages (id, tenant_id, contact_id, instance_id, provider, provider_message_id, direction, sender, agent_name, body, meta_json, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
           ON CONFLICT (id) DO NOTHING`,
          [
            m.id,
            defaultTenantId,
            m.contact_id,
            meta.instanceId || null,
            meta.provider || null,
            meta.waId || null,
            direction,
            m.sender || 'system',
            m.agent_name || null,
            m.body || '',
            JSON.stringify(meta),
            m.created_at || new Date().toISOString(),
          ]
        );
      }

      // Agents
      for (const a of safeAll('agents')) {
        await client.query(
          `INSERT INTO agents (id, tenant_id, name, role, niche, system_prompt, tools_json, skills_json, active, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)
           ON CONFLICT (id) DO NOTHING`,
          [
            a.id,
            defaultTenantId,
            a.name,
            a.role,
            a.niche || 'geral',
            a.system_prompt || '',
            JSON.stringify(safeJsonParse(a.tools_json, [])),
            JSON.stringify(safeJsonParse(a.skills_json, [])),
            a.active !== 0,
            a.created_at || new Date().toISOString(),
          ]
        );
      }

      // Workflows
      for (const w of safeAll('workflows')) {
        await client.query(
          `INSERT INTO workflows (id, tenant_id, name, description, nodes_json, edges_json, active, updated_at)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8)
           ON CONFLICT (id) DO NOTHING`,
          [
            w.id,
            defaultTenantId,
            w.name,
            w.description || '',
            JSON.stringify(safeJsonParse(w.nodes_json, [])),
            JSON.stringify(safeJsonParse(w.edges_json, [])),
            w.active !== 0,
            w.updated_at || new Date().toISOString(),
          ]
        );
      }

      // Settings -> tenant_settings + global app_settings (auth/platform)
      for (const s of safeAll('settings')) {
        const val = safeJsonParse(s.value, { raw: s.value });
        await client.query(
          `INSERT INTO tenant_settings (tenant_id, key, value_json)
           VALUES ($1,$2,$3::jsonb)
           ON CONFLICT (tenant_id, key) DO NOTHING`,
          [defaultTenantId, s.key, JSON.stringify(val)]
        );
        await client.query(
          `INSERT INTO app_settings (key, value_json, updated_at)
           VALUES ($1,$2::jsonb,NOW())
           ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
          [s.key, JSON.stringify(val)]
        );
      }

      // Global auth audit, legacy API keys and tracking sites (used before tenant context)
      for (const a of safeAll('auth_audit_log')) {
        await client.query(
          `INSERT INTO auth_audit_log (id, event, email, ip, user_agent, detail, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
          [a.id, a.event, a.email || null, a.ip || null, a.user_agent || null, a.detail || null, a.created_at || new Date().toISOString()]
        );
      }
      for (const k of safeAll('api_keys')) {
        await client.query(
          `INSERT INTO api_keys (id, name, prefix, key_hash, active, last_used_at, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
          [k.id, k.name || 'API key', k.prefix || '', k.key_hash, k.active !== 0, k.last_used_at || null, k.created_at || new Date().toISOString()]
        );
      }
      for (const s of safeAll('tracking_sites')) {
        const allowedForms = safeJsonParse(s.allowed_forms_json, []);
        await client.query(
          `INSERT INTO tracking_sites (id, name, domain, public_key, allowed_origins, allowed_forms_json, consent_mode, active, last_event_at, created_at)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10) ON CONFLICT (id) DO NOTHING`,
          [
            s.id,
            s.name || s.domain || 'Site',
            s.domain || '',
            s.public_key,
            s.allowed_origins || '*',
            JSON.stringify(allowedForms),
            Number(s.consent_mode || 1),
            s.active !== 0,
            s.last_event_at || null,
            s.created_at || new Date().toISOString(),
          ]
        );
      }

      // Suppliers & Products & Categories
      for (const c of safeAll('catalog_categories')) {
        await client.query(
          `INSERT INTO catalog_categories (id, tenant_id, name, description, color, created_at)
           VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
          [c.id, defaultTenantId, c.name, c.description || '', c.color || '#FF7900', c.created_at || new Date().toISOString()]
        );
      }
      for (const sup of safeAll('suppliers')) {
        await client.query(
          `INSERT INTO suppliers (id, tenant_id, name, phone, category, notes, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
          [sup.id, defaultTenantId, sup.name, sup.phone || '', sup.category || 'Insumos', sup.notes || '', sup.created_at || new Date().toISOString()]
        );
      }
      for (const pr of safeAll('products')) {
        await client.query(
          `INSERT INTO products (id, tenant_id, name, category, price, stock, min_stock, supplier_id, description, pitch, active, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (id) DO NOTHING`,
          [
            pr.id,
            defaultTenantId,
            pr.name,
            pr.category || 'Serviço',
            Number(pr.price || 0),
            Number(pr.stock ?? -1),
            Number(pr.min_stock ?? 5),
            pr.supplier_id || null,
            pr.description || '',
            pr.pitch || '',
            pr.active !== 0,
            pr.created_at || new Date().toISOString(),
          ]
        );
      }

      // Orders & Expenses & Proposals & Meetings
      for (const o of safeAll('orders')) {
        await client.query(
          `INSERT INTO orders (id, tenant_id, contact_id, customer_name, product_id, item_name, quantity, total_amount, op_stage, notes, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
          [
            o.id,
            defaultTenantId,
            o.contact_id || null,
            o.customer_name,
            o.product_id || null,
            o.item_name,
            Number(o.quantity ?? 1),
            Number(o.total_amount ?? 0),
            o.op_stage || 'recebido',
            o.notes || '',
            o.created_at || new Date().toISOString(),
          ]
        );
      }
      for (const ex of safeAll('expenses')) {
        await client.query(
          `INSERT INTO expenses (id, tenant_id, title, category, amount, created_at)
           VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
          [ex.id, defaultTenantId, ex.title, ex.category || 'Operacional', Number(ex.amount ?? 0), ex.created_at || new Date().toISOString()]
        );
      }
      for (const p of safeAll('proposals')) {
        await client.query(
          `INSERT INTO proposals (id, tenant_id, contact_id, product_id, title, doc_type, amount, content_md, status, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (id) DO NOTHING`,
          [p.id, defaultTenantId, p.contact_id, p.product_id || null, p.title, p.doc_type || 'proposta', Number(p.amount ?? 0), p.content_md || '', p.status || 'draft', p.created_at || new Date().toISOString()]
        );
      }
      for (const mt of safeAll('meetings')) {
        await client.query(
          `INSERT INTO meetings (id, tenant_id, contact_id, title, scheduled_at, meet_url, notes, status, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
          [mt.id, defaultTenantId, mt.contact_id, mt.title, mt.scheduled_at, mt.meet_url || '', mt.notes || '', mt.status || 'scheduled', mt.created_at || new Date().toISOString()]
        );
      }

      // Document Templates & Finance Accounts/Categories/Entries
      for (const dt of safeAll('document_templates')) {
        await client.query(
          `INSERT INTO document_templates (id, tenant_id, name, doc_type, content_md, theme_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
          [
            dt.id,
            defaultTenantId,
            dt.name,
            dt.doc_type || 'proposta',
            dt.content_md || '',
            dt.theme_id || null,
            dt.created_at || new Date().toISOString(),
            dt.updated_at || dt.created_at || new Date().toISOString(),
          ]
        );
      }
      for (const fa of safeAll('fin_accounts')) {
        await client.query(
          `INSERT INTO fin_accounts (id, tenant_id, name, account_type, initial_balance_cents, active, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
          [fa.id, defaultTenantId, fa.name, fa.type || fa.account_type || 'bank', toCents(fa.initial_balance), fa.active !== 0, fa.created_at || new Date().toISOString()]
        );
      }
      for (const fc of safeAll('fin_categories')) {
        await client.query(
          `INSERT INTO fin_categories (id, tenant_id, name, kind, color, created_at)
           VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
          [fc.id, defaultTenantId, fc.name, fc.kind || 'expense', fc.color || null, fc.created_at || new Date().toISOString()]
        );
      }
      for (const fe of safeAll('fin_entries')) {
        await client.query(
          `INSERT INTO fin_entries (id, tenant_id, kind, title, amount_cents, status, due_date, paid_at, account_id, category_id, contact_id, order_id, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (id) DO NOTHING`,
          [
            fe.id,
            defaultTenantId,
            fe.kind || 'receivable',
            fe.title || fe.description || 'Lançamento',
            toCents(fe.amount),
            fe.status || 'open',
            fe.due_date || null,
            fe.paid_at || null,
            fe.account_id || null,
            fe.category_id || null,
            fe.contact_id || null,
            fe.order_id || null,
            fe.created_at || new Date().toISOString(),
          ]
        );
      }

      // WhatsApp connection logs & instance JIDs
      for (const l of safeAll('whatsapp_connection_logs')) {
        await client.query(
          `INSERT INTO whatsapp_connection_logs (id, tenant_id, instance_id, provider, event, status, detail, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
          [l.id, l.tenant_id || defaultTenantId, l.instance_id, l.provider, l.event, l.status || null, l.detail || null, l.created_at || new Date().toISOString()]
        );
      }
      for (const j of safeAll('wa_instance_jids')) {
        await client.query(
          `INSERT INTO wa_instance_jids (tenant_id, instance_id, phone, jid, updated_at)
           VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id, instance_id, phone) DO NOTHING`,
          [j.tenant_id || defaultTenantId, j.instance_id, j.phone, j.jid, j.updated_at || new Date().toISOString()]
        );
      }

      await client.query('COMMIT');
      sqlite.close();
    } else {
      console.log('3/5 Banco SQLite local não encontrado; apenas schemas criados no PostgreSQL.');
    }

    // Counts must be captured BEFORE RLS is enforced: tenant-scoped tables return
    // nothing without app.current_tenant_id, so a post-RLS count would be wrong.
    const tblRes = await client.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`
    );
    const counts = {};
    for (const checkTbl of ['tenants', 'users', 'plans', 'subscriptions', 'whatsapp_instances', 'contacts', 'messages', 'agents', 'products', 'orders', 'fin_accounts', 'fin_entries']) {
      const r = await client.query(`SELECT COUNT(*)::int AS c FROM "${checkTbl}"`);
      counts[checkTbl] = r.rows[0].c;
    }

    console.log('4/5 Aplicando Row-Level Security (packages/database/rls.sql)...');
    try {
      await client.query(rlsSql);
    } catch (err) {
      console.warn('Aviso ao aplicar rls.sql completo:', err.message);
    }

    console.log('5/5 Registrando versões de schema (schema_migrations)...');
    await recordMigration(client, {
      version: '001_core_schema',
      description: 'SaaS core schema (tenancy, auth, billing, whatsapp, CRM, RAG)',
      sql: schemaSql,
    });
    await recordMigration(client, {
      version: '002_operational_schema',
      description: 'Operational CRM, catalog, finance, tracking',
      sql: opSchemaSql,
    });
    await recordMigration(client, {
      version: '003_rls_policies',
      description: 'Row-level security policies and helpers',
      sql: rlsSql,
    });
    await recordMigration(client, {
      version: '004_prospect_schema',
      description: 'Prospecção: listas, leads, sequências, campanhas e atividades',
      sql: prospectSchemaSql,
    });

    const requiredTables = [
      'tenants',
      'users',
      'sessions',
      'app_settings',
      'auth_audit_log',
      'api_keys',
      'tracking_sites',
      'tenant_memberships',
      'tenant_settings',
      'whatsapp_instances',
      'whatsapp_session_leases',
      'contacts',
      'conversations',
      'conversation_notes',
      'messages',
      'products',
      'fin_entries',
      'prospect_lists',
      'prospect_leads',
      'prospect_sequences',
      'prospect_sequence_steps',
      'prospect_campaigns',
      'prospect_campaign_leads',
      'prospect_activities',
      'schema_migrations',
    ];
    const schemaCheck = await verifySchema(client, requiredTables);
    if (!schemaCheck.ok) {
      throw new Error(`Schema incompleto. Tabelas ausentes: ${schemaCheck.missing.join(', ')}`);
    }
    const appliedMigrations = await getAppliedMigrations(client);
    const health = await healthcheck();

    console.log('\n✅ Banco de dados completo aplicado no Supabase PostgreSQL!');
    console.log(`Total de tabelas no schema public: ${tblRes.rows.length}`);
    console.log(`Migrações registradas: ${appliedMigrations.map((m) => m.version).join(', ')}`);
    console.log(`Healthcheck PostgreSQL: ${health.ok ? 'OK' : 'FALHOU'} (${health.latencyMs}ms)`);
    console.log('Contagem de registros sincronizados:', JSON.stringify(counts, null, 2));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await closePgPool();
  }
}

run().catch((err) => {
  console.error('❌ Erro ao configurar PostgreSQL:', err);
  process.exit(1);
});
