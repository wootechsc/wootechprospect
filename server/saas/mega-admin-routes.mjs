import { db, uid } from '../db.mjs';
import { isPostgresBackend } from '../../packages/database/config.mjs';
import { query as pgQuery } from '../../packages/database/pg-pool.mjs';
import { createTenant, getTenantById, logSaasAudit } from './tenancy.mjs';
import { requirePlatformRole } from './rbac.mjs';
import {
  createSubscriptionForTenant,
  getPlatformProviderPolicies,
  processBillingWebhook,
  updatePlatformProviderPolicy,
} from './plans-billing.mjs';

export function computeMegaAdminDashboard() {
  const tenantsByStatus = db.prepare('SELECT status, COUNT(*) as c FROM tenants GROUP BY status').all();
  const statusMap = Object.fromEntries(tenantsByStatus.map((r) => [r.status, Number(r.c)]));

  const activeSubs = db
    .prepare(
      `SELECT s.billing_cycle, p.monthly_price_cents, p.yearly_price_cents
       FROM saas_subscriptions s
       JOIN saas_plans p ON p.id = s.plan_id
       WHERE s.status = 'active'`
    )
    .all();

  let mrrCents = 0;
  for (const s of activeSubs) {
    mrrCents += s.billing_cycle === 'yearly' ? Math.round(Number(s.yearly_price_cents || 0) / 12) : Number(s.monthly_price_cents || 0);
  }
  const arrCents = mrrCents * 12;

  const receivedCents = Number(
    db.prepare("SELECT COALESCE(SUM(amount_cents), 0) as s FROM saas_payments WHERE status = 'confirmed'").get()?.s || 0
  );
  const openCents = Number(
    db.prepare("SELECT COALESCE(SUM(amount_cents), 0) as s FROM saas_invoices WHERE status IN ('open', 'overdue')").get()?.s || 0
  );
  const resellersActive = Number(db.prepare("SELECT COUNT(*) as c FROM resellers WHERE status = 'active'").get()?.c || 0);
  let usersActive = 0;
  try {
    usersActive = Number(db.prepare("SELECT COUNT(*) as c FROM auth_users WHERE COALESCE(status, 'active') = 'active'").get()?.c || 0);
  } catch {}
  const messagesTotal = Number(db.prepare('SELECT COUNT(*) as c FROM messages').get()?.c || 0);

  let instancesByProvider = {};
  try {
    const rows = db.prepare('SELECT provider, status, COUNT(*) as c FROM whatsapp_instances GROUP BY provider, status').all();
    for (const r of rows) {
      if (!instancesByProvider[r.provider]) instancesByProvider[r.provider] = { total: 0, connected: 0 };
      instancesByProvider[r.provider].total += Number(r.c);
      if (r.status === 'CONNECTED') instancesByProvider[r.provider].connected += Number(r.c);
    }
  } catch {}

  const totalInstances = Object.values(instancesByProvider).reduce((acc, v) => acc + v.total, 0);

  return {
    mrrCents,
    arrCents,
    receivedCents,
    openCents,
    tenants: {
      total: Object.values(statusMap).reduce((a, b) => a + b, 0),
      active: statusMap.active || 0,
      trial: statusMap.trial || 0,
      suspended: statusMap.suspended || 0,
      canceled: statusMap.canceled || 0,
    },
    resellersActive,
    usersActive,
    messagesTotal,
    whatsapp: {
      totalInstances,
      byProvider: instancesByProvider,
      baileys: instancesByProvider.baileys?.total || 0,
      waha: instancesByProvider.waha?.total || 0,
      meta: instancesByProvider.meta?.total || 0,
    },
    providers: getPlatformProviderPolicies(),
  };
}

// Leituras do Mega Admin em Postgres (producao): as tabelas de plataforma
// vivem no PG; o SQLite legado nao as tem nesse modo. Tabelas com FORCE RLS
// (subscriptions/payments/invoices/messages/whatsapp_instances) retornam 0
// sem contexto de tenant — limitacao conhecida, sem policy permissiva.
async function computeMegaAdminDashboardPg() {
  const one = async (sql) => (await pgQuery(sql))[0] || {};
  const tenantsByStatus = await pgQuery('SELECT status, COUNT(*)::int AS c FROM tenants GROUP BY status');
  const statusMap = Object.fromEntries(tenantsByStatus.map((r) => [r.status, Number(r.c)]));
  const activeSubs = await pgQuery(
    `SELECT s.billing_cycle, p.monthly_price_cents, p.yearly_price_cents
     FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.status = 'active'`
  );
  let mrrCents = 0;
  for (const s of activeSubs) {
    mrrCents += s.billing_cycle === 'yearly' ? Math.round(Number(s.yearly_price_cents || 0) / 12) : Number(s.monthly_price_cents || 0);
  }
  const receivedCents = Number((await one("SELECT COALESCE(SUM(amount_cents),0)::bigint AS s FROM payments WHERE status = 'confirmed'")).s || 0);
  const openCents = Number((await one("SELECT COALESCE(SUM(amount_cents),0)::bigint AS s FROM invoices WHERE status IN ('open','overdue')")).s || 0);
  const resellersActive = Number((await one("SELECT COUNT(*)::int AS c FROM resellers WHERE status = 'active'")).c || 0);
  const usersActive = Number((await one("SELECT COUNT(*)::int AS c FROM users WHERE COALESCE(status,'active') = 'active'")).c || 0);
  const messagesTotal = Number((await one('SELECT COUNT(*)::int AS c FROM messages')).c || 0);
  const instRows = await pgQuery('SELECT provider, status, COUNT(*)::int AS c FROM whatsapp_instances GROUP BY provider, status');
  const instancesByProvider = {};
  for (const r of instRows) {
    if (!instancesByProvider[r.provider]) instancesByProvider[r.provider] = { total: 0, connected: 0 };
    instancesByProvider[r.provider].total += Number(r.c);
    if (r.status === 'CONNECTED') instancesByProvider[r.provider].connected += Number(r.c);
  }
  const totalInstances = Object.values(instancesByProvider).reduce((acc, v) => acc + v.total, 0);
  return {
    mrrCents,
    arrCents: mrrCents * 12,
    receivedCents,
    openCents,
    tenants: {
      total: Object.values(statusMap).reduce((a, b) => a + b, 0),
      active: statusMap.active || 0,
      trial: statusMap.trial || 0,
      suspended: statusMap.suspended || 0,
      canceled: statusMap.canceled || 0,
    },
    resellersActive,
    usersActive,
    messagesTotal,
    whatsapp: {
      totalInstances,
      byProvider: instancesByProvider,
      baileys: instancesByProvider.baileys?.total || 0,
      waha: instancesByProvider.waha?.total || 0,
      meta: instancesByProvider.meta?.total || 0,
    },
    providers: getPlatformProviderPolicies(),
  };
}

export function registerMegaAdminRoutes(app) {
  const onlyMega = requirePlatformRole('mega_admin');

  app.get('/api/saas/mega/dashboard', onlyMega, async (_req, res, next) => {
    try {
      const dashboard = isPostgresBackend() ? await computeMegaAdminDashboardPg() : computeMegaAdminDashboard();
      res.json({ ok: true, dashboard });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/saas/mega/tenants', onlyMega, async (_req, res, next) => {
    try {
      if (isPostgresBackend()) {
        const rows = await pgQuery(
          `SELECT t.*, s.status AS subscription_status, p.name AS plan_name, p.code AS plan_code
           FROM tenants t
           LEFT JOIN subscriptions s ON s.tenant_id = t.id
           LEFT JOIN plans p ON p.id = s.plan_id
           ORDER BY t.created_at DESC`
        );
        return res.json({
          ok: true,
          tenants: rows.map((t) => ({ ...t, branding: t.branding_json || {} })),
        });
      }
      const rows = db
        .prepare(
          `SELECT t.*, s.status as subscription_status, p.name as plan_name, p.code as plan_code
           FROM tenants t
           LEFT JOIN saas_subscriptions s ON s.tenant_id = t.id
           LEFT JOIN saas_plans p ON p.id = s.plan_id
           ORDER BY t.created_at DESC`
        )
        .all()
        .map((t) => ({ ...t, branding: JSON.parse(t.branding_json || '{}') }));
      return res.json({ ok: true, tenants: rows });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/saas/mega/tenants', onlyMega, async (req, res) => {
    try {
      const { name, slug, segment, resellerId, planId = 'plan_pro', billingCycle = 'monthly' } = req.body || {};
      const tenant = await createTenant({ name, slug, segment, resellerId: resellerId || null, status: 'active' });
      const sub = createSubscriptionForTenant({ tenantId: tenant.id, planId, billingCycle, status: 'active' });
      logSaasAudit({
        tenantId: tenant.id,
        actorUserId: req.authUser?.id,
        action: 'mega.tenant.create',
        resource: 'tenant',
        resourceId: tenant.id,
        ip: req.ip,
        metadata: { planId, resellerId },
      });
      res.status(201).json({ ok: true, tenant, subscription: sub });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/saas/mega/tenants/:id/suspend', onlyMega, async (req, res) => {
    const tenant = await getTenantById(req.params.id);
    if (!tenant) return res.status(404).json({ error: 'Empresa não encontrada.' });
    const now = new Date().toISOString();
    db.prepare("UPDATE tenants SET status = 'suspended', updated_at = ? WHERE id = ?").run(now, tenant.id);
    db.prepare("UPDATE saas_subscriptions SET status = 'suspended', updated_at = ? WHERE tenant_id = ?").run(now, tenant.id);
    logSaasAudit({
      tenantId: tenant.id,
      actorUserId: req.authUser?.id,
      action: 'mega.tenant.suspend',
      resource: 'tenant',
      resourceId: tenant.id,
      ip: req.ip,
      metadata: { reason: req.body?.reason || 'Suspensão administrativa' },
    });
    res.json({ ok: true, tenant: await getTenantById(tenant.id) });
  });

  app.post('/api/saas/mega/tenants/:id/reactivate', onlyMega, async (req, res) => {
    const tenant = await getTenantById(req.params.id);
    if (!tenant) return res.status(404).json({ error: 'Empresa não encontrada.' });
    const now = new Date().toISOString();
    db.prepare("UPDATE tenants SET status = 'active', updated_at = ? WHERE id = ?").run(now, tenant.id);
    db.prepare("UPDATE saas_subscriptions SET status = 'active', updated_at = ? WHERE tenant_id = ?").run(now, tenant.id);
    logSaasAudit({
      tenantId: tenant.id,
      actorUserId: req.authUser?.id,
      action: 'mega.tenant.reactivate',
      resource: 'tenant',
      resourceId: tenant.id,
      ip: req.ip,
    });
    res.json({ ok: true, tenant: await getTenantById(tenant.id) });
  });

  app.put('/api/saas/mega/tenants/:id/limits', onlyMega, async (req, res) => {
    const tenant = await getTenantById(req.params.id);
    if (!tenant) return res.status(404).json({ error: 'Empresa não encontrada.' });
    const limits = req.body?.limits || {};
    const now = new Date().toISOString();
    const stmt = db.prepare(
      'INSERT INTO tenant_limits (tenant_id, limit_key, limit_value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(tenant_id, limit_key) DO UPDATE SET limit_value = excluded.limit_value, updated_at = excluded.updated_at'
    );
    for (const [k, v] of Object.entries(limits)) {
      stmt.run(tenant.id, k, Number(v), now);
    }
    logSaasAudit({
      tenantId: tenant.id,
      actorUserId: req.authUser?.id,
      action: 'mega.tenant.limits.update',
      resource: 'tenant_limits',
      resourceId: tenant.id,
      metadata: { limits },
    });
    res.json({ ok: true });
  });

  app.get('/api/saas/mega/plans', onlyMega, async (_req, res, next) => {
    try {
      if (isPostgresBackend()) {
        const rows = await pgQuery('SELECT * FROM plans ORDER BY monthly_price_cents ASC');
        return res.json({
          ok: true,
          plans: rows.map((p) => ({
            ...p,
            features: p.features_json || {},
            limits: p.limits_json || {},
            allowedProviders: p.allowed_providers || [],
          })),
        });
      }
    } catch (err) {
      return next(err);
    }
    const plans = db
      .prepare('SELECT * FROM saas_plans ORDER BY monthly_price_cents ASC')
      .all()
      .map((p) => ({
        ...p,
        features: JSON.parse(p.features_json || '{}'),
        limits: JSON.parse(p.limits_json || '{}'),
        allowedProviders: JSON.parse(p.allowed_providers_json || '[]'),
      }));
    res.json({ ok: true, plans });
  });

  app.post('/api/saas/mega/plans', onlyMega, (req, res) => {
    try {
      const b = req.body || {};
      const id = uid('plan');
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO saas_plans (id, code, name, description, monthly_price_cents, yearly_price_cents, trial_days, active, features_json, limits_json, allowed_providers_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
      ).run(
        id,
        String(b.code || id).toLowerCase(),
        String(b.name || 'Novo Plano'),
        String(b.description || ''),
        Number(b.monthlyPriceCents || 0),
        Number(b.yearlyPriceCents || 0),
        Number(b.trialDays || 14),
        JSON.stringify(b.features || {}),
        JSON.stringify(b.limits || {}),
        JSON.stringify(b.allowedProviders || ['baileys', 'waha', 'meta']),
        now,
        now
      );
      res.status(201).json({ ok: true, id });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.get('/api/saas/mega/providers', onlyMega, (_req, res) => {
    res.json({ ok: true, providers: getPlatformProviderPolicies() });
  });

  app.put('/api/saas/mega/providers/:provider', onlyMega, (req, res) => {
    try {
      // Disabling new connections NEVER deletes existing sessions!
      const updated = updatePlatformProviderPolicy(req.params.provider, req.body || {});
      logSaasAudit({
        actorUserId: req.authUser?.id,
        action: 'mega.provider.update',
        resource: 'whatsapp_provider',
        resourceId: req.params.provider,
        metadata: updated,
      });
      res.json({ ok: true, provider: req.params.provider, policy: updated });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  // Temporary audited administrative support access (never silent/unrestricted)
  app.post('/api/saas/mega/support-access', onlyMega, async (req, res) => {
    const { targetTenantId, justification, durationMinutes = 30 } = req.body || {};
    if (!targetTenantId || !String(justification || '').trim()) {
      return res.status(400).json({ error: 'targetTenantId e justificativa são obrigatórios.' });
    }
    const tenant = await getTenantById(targetTenantId);
    if (!tenant) return res.status(404).json({ error: 'Empresa não encontrada.' });
    const ttlMin = Math.max(5, Math.min(120, Number(durationMinutes) || 30));
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMin * 60_000).toISOString();
    const id = uid('sup');
    db.prepare(
      `INSERT INTO support_access_sessions (id, actor_user_id, target_tenant_id, justification, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(id, req.authUser.id, tenant.id, String(justification).trim().slice(0, 500), expiresAt, now.toISOString());

    logSaasAudit({
      tenantId: tenant.id,
      actorUserId: req.authUser.id,
      action: 'mega.support_access.granted',
      resource: 'support_access_session',
      resourceId: id,
      ip: req.ip,
      metadata: { justification, expiresAt },
    });
    res.status(201).json({ ok: true, sessionId: id, targetTenantId: tenant.id, expiresAt });
  });

  app.get('/api/saas/mega/audit', onlyMega, async (req, res, next) => {
    const limit = Math.max(1, Math.min(200, Number(req.query?.limit) || 50));
    try {
      if (isPostgresBackend()) {
        const rows = await pgQuery('SELECT * FROM saas_audit_logs ORDER BY created_at DESC LIMIT $1', [limit]);
        return res.json({
          ok: true,
          items: rows.map((r) => ({ ...r, metadata: r.metadata_json || {} })),
        });
      }
    } catch (err) {
      return next(err);
    }
    const items = db
      .prepare('SELECT * FROM saas_audit_logs ORDER BY created_at DESC LIMIT ?')
      .all(limit)
      .map((r) => ({ ...r, metadata: JSON.parse(r.metadata_json || '{}') }));
    res.json({ ok: true, items });
  });

  // Idempotent Billing Webhook receiver (Asaas / Mercado Pago / Efí / Stripe)
  app.post('/api/saas/billing/webhooks/:gateway', (req, res) => {
    try {
      const gateway = String(req.params.gateway || '').toLowerCase();
      const body = req.body || {};
      const externalEventId = body.id || body.eventId || req.headers['x-idempotency-key'];
      if (!externalEventId) {
        return res.status(400).json({ error: 'Identificador do evento de billing ausente.' });
      }
      const result = processBillingWebhook({
        gateway,
        externalEventId: String(externalEventId),
        eventType: body.event || body.type || 'unknown',
        payload: body.payload || body,
      });
      return res.json(result);
    } catch (err) {
      return res.status(400).json({ ok: false, error: err.message });
    }
  });
}
