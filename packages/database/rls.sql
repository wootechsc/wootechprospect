-- ============================================================================
-- ZapFlow SaaS 360° — PostgreSQL Row-Level Security (RLS) Policies
-- Ensures defense-in-depth tenant isolation at the database engine layer.
-- Application connects as non-superuser role `zapflow_app` (NOBYPASSRLS).
-- Every pooled connection sets `SET LOCAL app.current_tenant_id = '<tenant_id>';`
-- inside each transaction so pooled connections never leak tenant context.
--
-- IMPORTANT: apply this file AFTER schema + data migration. FORCE RLS also
-- applies to the table owner, so running migrations as the owner under RLS
-- would be blocked unless `app.current_tenant_id` is set per tenant.
-- ============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zapflow_app') THEN
    CREATE ROLE zapflow_app NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;

-- The application role needs table/sequence privileges; RLS decides which ROWS
-- it may touch. In production, set a password and use this role in
-- DATABASE_URL (never the `postgres` owner, which has BYPASSRLS):
--   ALTER ROLE zapflow_app LOGIN PASSWORD '<strong-secret>';
GRANT USAGE ON SCHEMA public TO zapflow_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO zapflow_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO zapflow_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO zapflow_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO zapflow_app;

-- Helper function returning current tenant id (sentinel '__DENY__' denies all
-- when the transaction did not bind a tenant).
CREATE OR REPLACE FUNCTION app_current_tenant_id() RETURNS TEXT AS $$
  SELECT COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), '__DENY__');
$$ LANGUAGE SQL STABLE;

-- SECURITY DEFINER helpers for pre-tenant-context lookups (login/RBAC/API keys).
-- These run with the function owner's privileges so they can cross tenant rows
-- in a controlled, read-only way; the application role still cannot bypass RLS
-- for arbitrary table access.
CREATE OR REPLACE FUNCTION app_user_memberships(p_user_id TEXT)
RETURNS TABLE(
  id TEXT, tenant_id TEXT, user_id TEXT, role TEXT, scope TEXT,
  department_id TEXT, team_id TEXT, unit_id TEXT, status TEXT, created_at TIMESTAMPTZ,
  tenant_name TEXT, tenant_slug TEXT, tenant_status TEXT, reseller_id TEXT
)
LANGUAGE SQL SECURITY DEFINER SET search_path = public AS $$
  SELECT m.id, m.tenant_id, m.user_id, m.role, m.scope,
         m.department_id, m.team_id, m.unit_id, m.status, m.created_at,
         t.name, t.slug, t.status, t.reseller_id
  FROM tenant_memberships m
  JOIN tenants t ON t.id = m.tenant_id
  WHERE m.user_id = p_user_id AND m.status = 'active';
$$;

CREATE OR REPLACE FUNCTION app_verify_tenant_api_key(p_key_hash TEXT)
RETURNS TABLE(id TEXT, tenant_id TEXT, key_type TEXT, scopes_json JSONB, expires_at TIMESTAMPTZ)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r RECORD;
BEGIN
  SELECT k.id, k.tenant_id, k.key_type, k.scopes_json, k.expires_at
    INTO r
  FROM tenant_api_keys k
  WHERE k.key_hash = p_key_hash AND k.active = TRUE
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF r.expires_at IS NOT NULL AND r.expires_at < NOW() THEN
    RETURN;
  END IF;

  UPDATE tenant_api_keys SET last_used_at = NOW() WHERE id = r.id;

  RETURN QUERY SELECT r.id, r.tenant_id, r.key_type, r.scopes_json, r.expires_at;
END;
$$;

-- Enable & FORCE RLS on all tenant-scoped tables (strict `tenant_id = current`).
DO $$
DECLARE
  tbl TEXT;
  tables TEXT[] := ARRAY[
    -- tenancy core
    'tenant_settings',
    'tenant_features',
    'tenant_limits',
    'tenant_secrets',
    'tenant_usage',
    'tenant_units',
    'tenant_departments',
    'tenant_teams',
    'tenant_memberships',
    'tenant_invitations',
    -- billing
    'subscriptions',
    'invoices',
    'payments',
    -- whatsapp
    'whatsapp_instances',
    'whatsapp_session_leases',
    'whatsapp_connection_logs',
    'wa_instance_jids',
    -- CRM / inbox
    'contacts',
    'conversations',
    'conversation_notes',
    'messages',
    'agents',
    'workflows',
    'workflow_executions',
    -- knowledge / integrations
    'knowledge_documents',
    'knowledge_chunks',
    'tenant_api_keys',
    'domain_outbox_events',
    -- operational
    'catalog_categories',
    'suppliers',
    'products',
    'proposals',
    'meetings',
    'orders',
    'expenses',
    'custom_tools',
    'document_templates',
    'fin_accounts',
    'fin_categories',
    'fin_entries',
    'campaigns',
    'tracking_events',
    'consult_chats',
    -- prospecção
    'prospect_lists',
    'prospect_leads',
    'prospect_sequences',
    'prospect_sequence_steps',
    'prospect_campaigns',
    'prospect_campaign_leads',
    'prospect_activities',
    'prospect_whatsapp_checks'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON %I;', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%I ON %I USING (tenant_id = app_current_tenant_id()) WITH CHECK (tenant_id = app_current_tenant_id());',
      tbl, tbl
    );
  END LOOP;
END
$$;

-- Audit tables have a nullable tenant_id (platform/global events). A tenant may
-- only see its own rows or global (NULL tenant) rows; cross-tenant rows are denied.
DO $$
DECLARE
  tbl TEXT;
  tables TEXT[] := ARRAY['audit_logs', 'saas_audit_logs'];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON %I;', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%I ON %I USING (tenant_id IS NULL OR tenant_id = app_current_tenant_id()) WITH CHECK (tenant_id IS NULL OR tenant_id = app_current_tenant_id());',
      tbl, tbl
    );
  END LOOP;
END
$$;
