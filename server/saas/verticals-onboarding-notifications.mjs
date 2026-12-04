/**
 * Vertical Segment Modules (7 Segments), Self-Service SaaS Onboarding & Notification Center
 */

import { db, uid } from '../db.mjs';
import { resolveAuthorizedTenant, logSaasAudit } from './tenancy.mjs';
import { requirePermission } from './rbac.mjs';

db.exec(`
  CREATE TABLE IF NOT EXISTS saas_vertical_records (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    vertical_key TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    contact_id TEXT,
    title TEXT NOT NULL,
    data_json TEXT NOT NULL DEFAULT '{}',
    sensitive_data INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS saas_onboarding_progress (
    tenant_id TEXT PRIMARY KEY,
    current_step INTEGER NOT NULL DEFAULT 1,
    completed_steps_json TEXT NOT NULL DEFAULT '[]',
    segment TEXT DEFAULT 'geral',
    selected_whatsapp_provider TEXT DEFAULT 'baileys',
    skipped_whatsapp INTEGER NOT NULL DEFAULT 0,
    completed INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS saas_notifications (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    user_id TEXT,
    channel TEXT NOT NULL DEFAULT 'in_app',
    event_type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    dedup_key TEXT,
    read_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (tenant_id, dedup_key)
  );

  CREATE INDEX IF NOT EXISTS idx_vertical_tenant ON saas_vertical_records(tenant_id, vertical_key, entity_type);
  CREATE INDEX IF NOT EXISTS idx_notif_tenant_user ON saas_notifications(tenant_id, user_id, created_at);
`);

export const VERTICAL_CATALOG = [
  {
    key: 'clinicas',
    name: 'Clínicas & Saúde',
    entities: ['profissionais', 'especialidades', 'procedimentos', 'convenios', 'retornos'],
    sensitiveDataNotice: 'Dados de saúde são sensíveis (LGPD Art. 11). Este módulo apoia operação comercial/agendamento e não substitui prontuário eletrônico CFM.',
  },
  {
    key: 'clinicas_vet',
    name: 'Clínicas Veterinárias',
    entities: ['tutores', 'animais', 'vacinas', 'consultas', 'retornos'],
    sensitiveDataNotice: 'Organiza tutores, pets, histórico de vacinas e retornos integrado ao CRM.',
  },
  {
    key: 'advocacia',
    name: 'Escritórios de Advocacia',
    entities: ['areas_juridicas', 'triagem', 'honorarios', 'consultas_processuais'],
    sensitiveDataNotice: 'Apoia triagem comercial e acompanhamento autorizado (DataJud). Não substitui sistema processual judicial oficial.',
  },
  {
    key: 'imobiliarias',
    name: 'Imobiliárias',
    entities: ['imoveis', 'proprietarios', 'visitas', 'propostas'],
    sensitiveDataNotice: 'Centraliza captação, imóveis, visitas e propostas no funil comercial.',
  },
  {
    key: 'home_care',
    name: 'Home Care',
    entities: ['pacientes', 'profissionais', 'escalas', 'plantoes'],
    sensitiveDataNotice: 'Dados de pacientes são sensíveis (LGPD). Uso administrativo e de escalas.',
  },
  {
    key: 'servicos',
    name: 'Prestadores de Serviços',
    entities: ['orcamentos', 'ordens_servico', 'equipes', 'recorrencias'],
    sensitiveDataNotice: 'Gerencia orçamentos, ordens de serviço e cobranças recorrentes.',
  },
  {
    key: 'comercio',
    name: 'Comércio & Varejo',
    entities: ['catalogo', 'pedidos', 'estoque', 'pos_venda'],
    sensitiveDataNotice: 'Integra catálogo, pedidos, estoque por unidade e pós-venda.',
  },
];

export const ONBOARDING_STEPS = [
  { step: 1, key: 'signup', label: 'Cadastro' },
  { step: 2, key: 'verify_email', label: 'Verificação de e-mail' },
  { step: 3, key: 'create_company', label: 'Criação da empresa' },
  { step: 4, key: 'select_segment', label: 'Seleção de segmento' },
  { step: 5, key: 'select_plan', label: 'Seleção de plano' },
  { step: 6, key: 'initial_config', label: 'Configuração inicial' },
  { step: 7, key: 'invite_team', label: 'Convite de equipe' },
  { step: 8, key: 'select_whatsapp_provider', label: 'Seleção de provedor WhatsApp (Baileys / WAHA / Meta / Pular)' },
  { step: 9, key: 'connect_whatsapp', label: 'Conexão WhatsApp (opcional)' },
  { step: 10, key: 'configure_ai', label: 'Configuração de IA' },
  { step: 11, key: 'import_contacts', label: 'Importação de contatos' },
  { step: 12, key: 'configure_pipeline', label: 'Configuração de funil' },
  { step: 13, key: 'activate_modules', label: 'Ativação dos módulos' },
];

export function createNotification({ tenantId, userId = null, channel = 'in_app', eventType, title, body, dedupKey = null }) {
  if (dedupKey) {
    const exists = db.prepare('SELECT id FROM saas_notifications WHERE tenant_id = ? AND dedup_key = ?').get(tenantId, dedupKey);
    if (exists) return { created: false, duplicate: true, id: exists.id };
  }
  const id = uid('ntf');
  db.prepare(
    `INSERT INTO saas_notifications (id, tenant_id, user_id, channel, event_type, title, body, dedup_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, tenantId, userId, channel, eventType, String(title).slice(0, 180), String(body).slice(0, 1000), dedupKey, new Date().toISOString());
  return { created: true, duplicate: false, id };
}

export function registerVerticalsOnboardingNotificationRoutes(app) {
  const attachTenant = async (req, res, next) => {
    try {
      const requestedTenantId = req.headers['x-tenant-id'] || req.query?.tenantId || null;
      const resolved = await resolveAuthorizedTenant(req.authUser, requestedTenantId);
      if (!resolved.ok) return res.status(resolved.status).json({ error: resolved.error, code: resolved.code });
      req.tenant = resolved.tenant;
      req.tenantMembership = resolved.membership;
      return next();
    } catch (err) {
      return next(err);
    }
  };

  // Verticals catalog & records
  app.get('/api/saas/verticals/catalog', (_req, res) => {
    res.json({ ok: true, verticals: VERTICAL_CATALOG });
  });

  app.get('/api/saas/verticals/:key/records', attachTenant, requirePermission('contacts.read'), (req, res) => {
    const items = db
      .prepare('SELECT * FROM saas_vertical_records WHERE tenant_id = ? AND vertical_key = ? ORDER BY created_at DESC LIMIT 100')
      .all(req.tenant.id, req.params.key)
      .map((r) => ({ ...r, data: JSON.parse(r.data_json || '{}') }));
    res.json({ ok: true, vertical: req.params.key, records: items });
  });

  app.post('/api/saas/verticals/:key/records', attachTenant, requirePermission('contacts.create'), (req, res) => {
    const b = req.body || {};
    const vDef = VERTICAL_CATALOG.find((v) => v.key === req.params.key);
    if (!vDef) return res.status(404).json({ error: 'Módulo vertical não encontrado.' });
    const id = uid('vrec');
    const now = new Date().toISOString();
    const sensitive = ['clinicas', 'home_care'].includes(vDef.key) ? 1 : 0;
    db.prepare(
      `INSERT INTO saas_vertical_records (id, tenant_id, vertical_key, entity_type, contact_id, title, data_json, sensitive_data, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, req.tenant.id, vDef.key, String(b.entityType || vDef.entities[0]), b.contactId || null, String(b.title || 'Registro'), JSON.stringify(b.data || {}), sensitive, now, now);
    logSaasAudit({
      tenantId: req.tenant.id,
      actorUserId: req.authUser?.id,
      action: 'vertical.record.create',
      resource: `vertical:${vDef.key}`,
      resourceId: id,
    });
    res.status(201).json({ ok: true, id });
  });

  // Self-Service Onboarding
  app.get('/api/saas/onboarding', attachTenant, (req, res) => {
    const row = db.prepare('SELECT * FROM saas_onboarding_progress WHERE tenant_id = ?').get(req.tenant.id);
    res.json({
      ok: true,
      steps: ONBOARDING_STEPS,
      progress: row
        ? { ...row, completedSteps: JSON.parse(row.completed_steps_json || '[]') }
        : { tenant_id: req.tenant.id, current_step: 1, completedSteps: [], segment: 'geral', selected_whatsapp_provider: 'baileys', skipped_whatsapp: 0, completed: 0 },
    });
  });

  app.put('/api/saas/onboarding', attachTenant, (req, res) => {
    const b = req.body || {};
    const now = new Date().toISOString();
    const completedSteps = Array.isArray(b.completedSteps) ? b.completedSteps : [];
    db.prepare(
      `INSERT INTO saas_onboarding_progress (tenant_id, current_step, completed_steps_json, segment, selected_whatsapp_provider, skipped_whatsapp, completed, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tenant_id) DO UPDATE SET
         current_step = excluded.current_step,
         completed_steps_json = excluded.completed_steps_json,
         segment = excluded.segment,
         selected_whatsapp_provider = excluded.selected_whatsapp_provider,
         skipped_whatsapp = excluded.skipped_whatsapp,
         completed = excluded.completed,
         updated_at = excluded.updated_at`
    ).run(
      req.tenant.id,
      Number(b.currentStep || 1),
      JSON.stringify(completedSteps),
      String(b.segment || 'geral'),
      String(b.selectedWhatsappProvider || 'baileys'),
      b.skippedWhatsapp ? 1 : 0,
      b.completed ? 1 : 0,
      now
    );
    res.json({ ok: true });
  });

  // Notifications Center
  app.get('/api/saas/notifications', attachTenant, (req, res) => {
    const items = db
      .prepare('SELECT * FROM saas_notifications WHERE tenant_id = ? AND (user_id IS NULL OR user_id = ?) ORDER BY created_at DESC LIMIT 50')
      .all(req.tenant.id, req.authUser?.id || '');
    res.json({ ok: true, notifications: items });
  });

  app.post('/api/saas/notifications/:id/read', attachTenant, (req, res) => {
    db.prepare('UPDATE saas_notifications SET read_at = ? WHERE id = ? AND tenant_id = ?').run(
      new Date().toISOString(),
      req.params.id,
      req.tenant.id
    );
    res.json({ ok: true });
  });
}
