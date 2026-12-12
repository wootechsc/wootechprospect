-- ============================================================================
-- WooTech Prospect — módulo de prospecção (PostgreSQL)
--
-- Idempotente: pode ser reaplicado a qualquer momento (CREATE ... IF NOT
-- EXISTS). Registrado em schema_migrations como 004_prospect_schema por
-- scripts/setup-postgres.mjs. As policies de RLS destas tabelas ficam em
-- packages/database/rls.sql (aplicado depois, como nos demais módulos);
-- o isolamento primário é o filtro tenant_id no backend
-- (server/prospect/*), com RLS como defesa em profundidade.
-- ============================================================================

CREATE TABLE IF NOT EXISTS prospect_lists (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  descricao TEXT NOT NULL DEFAULT '',
  origem TEXT NOT NULL DEFAULT 'manual',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS prospect_leads (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lista_id TEXT REFERENCES prospect_lists(id) ON DELETE SET NULL,
  nome TEXT NOT NULL DEFAULT '',
  empresa TEXT NOT NULL DEFAULT '',
  telefone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  cidade TEXT NOT NULL DEFAULT '',
  segmento TEXT NOT NULL DEFAULT '',
  origem TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'novo'
    CHECK (status IN ('novo','contatado','respondeu','qualificado','reuniao','proposta','venda','perdido','opt_out')),
  opt_out SMALLINT NOT NULL DEFAULT 0,
  extras JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS prospect_sequences (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  descricao TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS prospect_sequence_steps (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sequence_id TEXT NOT NULL REFERENCES prospect_sequences(id) ON DELETE CASCADE,
  ordem INTEGER NOT NULL,
  atraso_horas INTEGER NOT NULL DEFAULT 0,
  mensagem TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (sequence_id, ordem)
);

CREATE TABLE IF NOT EXISTS prospect_campaigns (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  lista_id TEXT REFERENCES prospect_lists(id) ON DELETE SET NULL,
  sequence_id TEXT REFERENCES prospect_sequences(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'rascunho'
    CHECK (status IN ('rascunho','ativa','pausada','aguardando_instancia','concluida')),
  limite_diario INTEGER NOT NULL DEFAULT 50,
  instance_id TEXT,
  started_at TIMESTAMPTZ,
  paused_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS prospect_campaign_leads (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES prospect_campaigns(id) ON DELETE CASCADE,
  lead_id TEXT NOT NULL REFERENCES prospect_leads(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pendente'
    CHECK (status IN ('pendente','enviado','respondido','opt_out','erro','sem_telefone')),
  step_atual INTEGER NOT NULL DEFAULT 0,
  proximo_envio_at TIMESTAMPTZ,
  enviado_at TIMESTAMPTZ,
  respondido_at TIMESTAMPTZ,
  erro TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, lead_id)
);

CREATE TABLE IF NOT EXISTS prospect_activities (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id TEXT REFERENCES prospect_leads(id) ON DELETE SET NULL,
  campaign_id TEXT REFERENCES prospect_campaigns(id) ON DELETE SET NULL,
  tipo TEXT NOT NULL,
  descricao TEXT NOT NULL DEFAULT '',
  extras JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_prospect_lists_tenant ON prospect_lists (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_prospect_leads_tenant_status ON prospect_leads (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_prospect_leads_tenant_lista ON prospect_leads (tenant_id, lista_id);
CREATE INDEX IF NOT EXISTS idx_prospect_leads_tenant_telefone ON prospect_leads (tenant_id, telefone);
CREATE INDEX IF NOT EXISTS idx_prospect_leads_tenant_created ON prospect_leads (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_prospect_sequences_tenant ON prospect_sequences (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_prospect_steps_sequence ON prospect_sequence_steps (sequence_id, ordem);
CREATE INDEX IF NOT EXISTS idx_prospect_campaigns_tenant_status ON prospect_campaigns (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_prospect_campaign_leads_campaign_status ON prospect_campaign_leads (campaign_id, status);
CREATE INDEX IF NOT EXISTS idx_prospect_campaign_leads_proximo ON prospect_campaign_leads (tenant_id, proximo_envio_at);
CREATE INDEX IF NOT EXISTS idx_prospect_activities_tenant_created ON prospect_activities (tenant_id, created_at);
