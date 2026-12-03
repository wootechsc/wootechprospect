-- ============================================================================
-- ZapFlow SaaS 360° — PostgreSQL Row-Level Security (RLS) Policies
-- Ensures defense-in-depth tenant isolation at the database engine layer.
-- Application connects as non-superuser role `zapflow_app` (NOBYPASSRLS).
-- Every pooled connection sets `SET LOCAL app.current_tenant_id = '<tenant_id>';`
-- inside each transaction so pooled connections never leak tenant context.
-- ============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zapflow_app') THEN
    CREATE ROLE zapflow_app NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;

-- Helper function returning current tenant id (empty string if unset -> denies all)
CREATE OR REPLACE FUNCTION app_current_tenant_id() RETURNS TEXT AS $$
  SELECT COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), '__DENY__');
$$ LANGUAGE SQL STABLE;

-- Enable & FORCE RLS on all tenant-scoped tables
DO $$
DECLARE
  tbl TEXT;
  tables TEXT[] := ARRAY[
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
    'subscriptions',
    'invoices',
    'payments',
    'whatsapp_instances',
    'whatsapp_session_leases',
    'whatsapp_connection_logs',
    'contacts',
    'conversations',
    'messages',
    'agents',
    'workflows',
    'workflow_executions',
    'knowledge_documents',
    'knowledge_chunks',
    'tenant_api_keys',
    'domain_outbox_events'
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
