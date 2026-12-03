import crypto from 'node:crypto';
import { db, getSetting, setSetting, uid } from '../db.mjs';
import { DEFAULT_TENANT_ID, logSaasAudit } from './tenancy.mjs';

db.exec(`
  CREATE TABLE IF NOT EXISTS saas_plans (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    monthly_price_cents INTEGER NOT NULL DEFAULT 0,
    yearly_price_cents INTEGER NOT NULL DEFAULT 0,
    trial_days INTEGER NOT NULL DEFAULT 14,
    active INTEGER NOT NULL DEFAULT 1,
    features_json TEXT NOT NULL DEFAULT '{}',
    limits_json TEXT NOT NULL DEFAULT '{}',
    allowed_providers_json TEXT NOT NULL DEFAULT '["baileys","waha","meta"]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS saas_subscriptions (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    plan_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    billing_cycle TEXT NOT NULL DEFAULT 'monthly',
    gateway TEXT NOT NULL DEFAULT 'asaas',
    external_subscription_id TEXT,
    current_period_start TEXT NOT NULL,
    current_period_end TEXT NOT NULL,
    grace_until TEXT,
    canceled_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS saas_invoices (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    subscription_id TEXT,
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'BRL',
    status TEXT NOT NULL DEFAULT 'open',
    due_date TEXT NOT NULL,
    paid_at TEXT,
    gateway TEXT,
    external_invoice_id TEXT,
    payment_url TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS saas_payments (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    invoice_id TEXT NOT NULL,
    gateway TEXT NOT NULL,
    external_payment_id TEXT,
    method TEXT NOT NULL DEFAULT 'pix',
    amount_cents INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'confirmed',
    idempotency_key TEXT UNIQUE,
    paid_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS saas_coupons (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    discount_type TEXT NOT NULL DEFAULT 'percent',
    discount_value INTEGER NOT NULL DEFAULT 10,
    max_redemptions INTEGER,
    redemptions_count INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    expires_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS saas_billing_webhooks (
    id TEXT PRIMARY KEY,
    gateway TEXT NOT NULL,
    external_event_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    processed INTEGER NOT NULL DEFAULT 0,
    processed_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (gateway, external_event_id)
  );

  CREATE TABLE IF NOT EXISTS reseller_commissions (
    id TEXT PRIMARY KEY,
    reseller_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    invoice_id TEXT,
    gross_amount_cents INTEGER NOT NULL,
    commission_cents INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_saas_subs_tenant ON saas_subscriptions(tenant_id, status);
  CREATE INDEX IF NOT EXISTS idx_saas_invoices_tenant ON saas_invoices(tenant_id, status);
`);

export const DEFAULT_PROVIDER_POLICY = {
  baileys: { enabled: true, allowNewConnections: true, label: 'Baileys (Nativo)', official: false },
  waha: { enabled: true, allowNewConnections: true, label: 'WAHA (Complementar)', official: false },
  meta: { enabled: true, allowNewConnections: true, label: 'WhatsApp Cloud API (Meta Oficial)', official: true },
  evolution: { enabled: true, allowNewConnections: true, label: 'Evolution API', official: false },
  zapi: { enabled: true, allowNewConnections: true, label: 'Z-API', official: false },
  uazapi: { enabled: true, allowNewConnections: true, label: 'UAZAPI', official: false },
};

export function getPlatformProviderPolicies() {
  const saved = getSetting('saas_provider_policies', {}) || {};
  const merged = {};
  for (const [k, def] of Object.entries(DEFAULT_PROVIDER_POLICY)) {
    merged[k] = { ...def, ...(saved[k] || {}) };
  }
  return merged;
}

export function updatePlatformProviderPolicy(provider, patch = {}) {
  const all = getPlatformProviderPolicies();
  if (!all[provider]) throw new Error(`Provedor desconhecido: ${provider}`);
  all[provider] = {
    ...all[provider],
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : all[provider].enabled,
    allowNewConnections:
      patch.allowNewConnections !== undefined ? Boolean(patch.allowNewConnections) : all[provider].allowNewConnections,
  };
  setSetting('saas_provider_policies', all);
  return all[provider];
}

export function seedDefaultPlans() {
  const count = Number(db.prepare('SELECT COUNT(*) as c FROM saas_plans').get()?.c || 0);
  if (count > 0) return;
  const now = new Date().toISOString();
  const plans = [
    {
      id: 'plan_starter',
      code: 'starter',
      name: 'Starter',
      description: 'Ideal para operações comerciais iniciais.',
      monthly_price_cents: 19900,
      yearly_price_cents: 199000,
      trial_days: 14,
      features: { crm: true, inbox: true, ai_agents: true, workflows: true, white_label: false, api: false },
      limits: {
        max_users: 5,
        max_contacts: 2500,
        max_whatsapp_instances: 2,
        max_baileys_instances: 2,
        max_waha_instances: 1,
        max_meta_instances: 1,
        max_ai_agents: 2,
        max_workflows: 5,
        storage_mb: 1024,
      },
      allowed_providers: ['baileys', 'waha', 'meta'],
    },
    {
      id: 'plan_pro',
      code: 'pro',
      name: 'Pro 360°',
      description: 'CRM, Inbox Omnichannel, Financeiro, Catálogo, IA e Automações.',
      monthly_price_cents: 49900,
      yearly_price_cents: 499000,
      trial_days: 14,
      features: { crm: true, inbox: true, ai_agents: true, workflows: true, finance: true, catalog: true, white_label: true, api: true },
      limits: {
        max_users: 25,
        max_contacts: 25000,
        max_whatsapp_instances: 10,
        max_baileys_instances: 6,
        max_waha_instances: 6,
        max_meta_instances: 4,
        max_ai_agents: 10,
        max_workflows: 30,
        storage_mb: 10240,
      },
      allowed_providers: ['baileys', 'waha', 'meta', 'evolution', 'zapi', 'uazapi'],
    },
    {
      id: 'plan_enterprise',
      code: 'enterprise',
      name: 'Enterprise & Revenda',
      description: 'Operação ilimitada com White Label completo, API, MCP e SLA dedicado.',
      monthly_price_cents: 129900,
      yearly_price_cents: 1299000,
      trial_days: 14,
      features: { crm: true, inbox: true, ai_agents: true, workflows: true, finance: true, catalog: true, white_label: true, api: true, mcp: true, vertical_modules: true },
      limits: {
        max_users: 200,
        max_contacts: 250000,
        max_whatsapp_instances: 50,
        max_baileys_instances: 30,
        max_waha_instances: 30,
        max_meta_instances: 20,
        max_ai_agents: 50,
        max_workflows: 200,
        storage_mb: 102400,
      },
      allowed_providers: ['baileys', 'waha', 'meta', 'evolution', 'zapi', 'uazapi'],
    },
  ];
  const stmt = db.prepare(
    `INSERT INTO saas_plans (id, code, name, description, monthly_price_cents, yearly_price_cents, trial_days, active, features_json, limits_json, allowed_providers_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
  );
  for (const p of plans) {
    stmt.run(
      p.id,
      p.code,
      p.name,
      p.description,
      p.monthly_price_cents,
      p.yearly_price_cents,
      p.trial_days,
      JSON.stringify(p.features),
      JSON.stringify(p.limits),
      JSON.stringify(p.allowed_providers),
      now,
      now
    );
  }
}
seedDefaultPlans();

// Ensure default tenant has an active enterprise subscription
export function ensureDefaultSubscription() {
  const existing = db.prepare('SELECT id FROM saas_subscriptions WHERE tenant_id = ?').get(DEFAULT_TENANT_ID);
  if (existing) return;
  const now = new Date();
  const end = new Date(now.getTime() + 365 * 24 * 3600_000);
  db.prepare(
    `INSERT INTO saas_subscriptions (id, tenant_id, plan_id, status, billing_cycle, gateway, current_period_start, current_period_end, created_at, updated_at)
     VALUES (?, ?, 'plan_enterprise', 'active', 'yearly', 'manual', ?, ?, ?, ?)`
  ).run(uid('sub'), DEFAULT_TENANT_ID, now.toISOString(), end.toISOString(), now.toISOString(), now.toISOString());
}
ensureDefaultSubscription();

// ----------------------------------------------------------------------------
// Entitlement Service (Backend-enforced Plan + Tenant Overrides + Provider Policies)
// ----------------------------------------------------------------------------
export function getTenantSubscription(tenantId) {
  return db
    .prepare(
      `SELECT s.*, p.code as plan_code, p.name as plan_name, p.monthly_price_cents, p.yearly_price_cents,
              p.features_json, p.limits_json, p.allowed_providers_json
       FROM saas_subscriptions s
       JOIN saas_plans p ON p.id = s.plan_id
       WHERE s.tenant_id = ?
       ORDER BY s.created_at DESC
       LIMIT 1`
    )
    .get(tenantId);
}

export function getTenantEntitlements(tenantId) {
  const sub = getTenantSubscription(tenantId);
  const planFeatures = sub ? JSON.parse(sub.features_json || '{}') : {};
  const planLimits = sub ? JSON.parse(sub.limits_json || '{}') : {};
  const planProviders = sub ? JSON.parse(sub.allowed_providers_json || '["baileys","waha","meta"]') : ['baileys', 'waha', 'meta'];

  const featureOverrides = db.prepare('SELECT feature_key, enabled FROM tenant_features WHERE tenant_id = ?').all(tenantId);
  const features = { ...planFeatures };
  for (const row of featureOverrides) {
    features[row.feature_key] = Boolean(row.enabled);
  }

  const limitOverrides = db.prepare('SELECT limit_key, limit_value FROM tenant_limits WHERE tenant_id = ?').all(tenantId);
  const limits = { ...planLimits };
  for (const row of limitOverrides) {
    limits[row.limit_key] = Number(row.limit_value);
  }

  const tenant = db.prepare('SELECT reseller_id, status FROM tenants WHERE id = ?').get(tenantId);
  let resellerProviders = null;
  if (tenant?.reseller_id) {
    const res = db.prepare('SELECT allowed_providers_json FROM resellers WHERE id = ?').get(tenant.reseller_id);
    if (res) resellerProviders = JSON.parse(res.allowed_providers_json || '[]');
  }

  const globalPolicies = getPlatformProviderPolicies();
  const allowedProviders = planProviders.filter((p) => {
    const gp = globalPolicies[p];
    if (!gp || !gp.enabled || !gp.allowNewConnections) return false;
    if (resellerProviders && !resellerProviders.includes(p)) return false;
    return true;
  });

  return {
    tenantId,
    subscriptionStatus: sub?.status || 'active',
    planId: sub?.plan_id || null,
    planCode: sub?.plan_code || null,
    planName: sub?.plan_name || null,
    features,
    limits,
    allowedProviders,
  };
}

export function checkTenantLimit(tenantId, limitKey, currentCount, increment = 1) {
  const ent = getTenantEntitlements(tenantId);
  if (ent.subscriptionStatus === 'suspended' || ent.subscriptionStatus === 'canceled') {
    return { allowed: false, reason: 'Assinatura suspensa ou cancelada.', code: 'SUBSCRIPTION_INACTIVE' };
  }
  const max = ent.limits[limitKey];
  if (max !== undefined && max >= 0 && currentCount + increment > max) {
    return {
      allowed: false,
      reason: `Limite do plano atingido para ${limitKey} (${currentCount}/${max}).`,
      code: 'PLAN_LIMIT_REACHED',
      limit: max,
      current: currentCount,
    };
  }
  return { allowed: true, limit: max ?? -1, current: currentCount };
}

export function cancelSubscription(tenantId, actorUserId = null) {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE saas_subscriptions SET status = 'canceled', canceled_at = ?, updated_at = ?
     WHERE tenant_id = ? AND status != 'canceled'`
  ).run(now, now, tenantId);
  // IMPORTANT: Never delete customer data on cancellation or delinquency!
  logSaasAudit({
    tenantId,
    actorUserId,
    action: 'subscription.canceled',
    resource: 'subscription',
    metadata: { dataPreserved: true },
  });
  return { ok: true, canceledAt: now, dataPreserved: true };
}

// ----------------------------------------------------------------------------
// Payment Gateway Adapter Interface & Idempotent Webhook Processor
// ----------------------------------------------------------------------------
export function createSubscriptionForTenant({ tenantId, planId, billingCycle = 'monthly', gateway = 'asaas', status = 'active' }) {
  const plan = db.prepare('SELECT * FROM saas_plans WHERE id = ? OR code = ?').get(planId, planId);
  if (!plan) throw new Error('Plano não encontrado.');
  const now = new Date();
  const periodDays = billingCycle === 'yearly' ? 365 : 30;
  const end = new Date(now.getTime() + periodDays * 24 * 3600_000);
  const subId = uid('sub');
  db.prepare(
    `INSERT INTO saas_subscriptions (id, tenant_id, plan_id, status, billing_cycle, gateway, current_period_start, current_period_end, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(subId, tenantId, plan.id, status, billingCycle, gateway, now.toISOString(), end.toISOString(), now.toISOString(), now.toISOString());

  const amountCents = billingCycle === 'yearly' ? plan.yearly_price_cents : plan.monthly_price_cents;
  const invId = uid('inv');
  db.prepare(
    `INSERT INTO saas_invoices (id, tenant_id, subscription_id, amount_cents, currency, status, due_date, gateway, created_at)
     VALUES (?, ?, ?, ?, 'BRL', 'open', ?, ?, ?)`
  ).run(invId, tenantId, subId, amountCents, end.toISOString().slice(0, 10), gateway, now.toISOString());

  return { subscriptionId: subId, invoiceId: invId, amountCents, planId: plan.id, status };
}

/**
 * Idempotent billing webhook processor (Asaas / Mercado Pago / Efí / Stripe).
 * Duplicate external_event_id NEVER creates duplicate payments!
 */
export function processBillingWebhook({ gateway, externalEventId, eventType, payload = {} }) {
  if (!gateway || !externalEventId) {
    throw new Error('gateway e externalEventId são obrigatórios.');
  }
  const existing = db
    .prepare('SELECT id, processed FROM saas_billing_webhooks WHERE gateway = ? AND external_event_id = ?')
    .get(gateway, String(externalEventId));
  if (existing) {
    return { ok: true, duplicate: true, eventId: existing.id };
  }

  const now = new Date().toISOString();
  const eventRowId = uid('bwh');
  db.prepare(
    `INSERT INTO saas_billing_webhooks (id, gateway, external_event_id, event_type, payload_json, processed, processed_at, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(eventRowId, gateway, String(externalEventId), String(eventType || 'unknown'), JSON.stringify(payload), now, now);

  let paymentId = null;
  const invoiceId = payload.invoiceId || payload.externalReference || null;
  if (
    ['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED', 'invoice.paid', 'payment.approved'].includes(String(eventType)) &&
    invoiceId
  ) {
    const inv = db.prepare('SELECT * FROM saas_invoices WHERE id = ?').get(invoiceId);
    if (inv) {
      const idemKey = `${gateway}:${externalEventId}`;
      const existingPay = db.prepare('SELECT id FROM saas_payments WHERE idempotency_key = ?').get(idemKey);
      if (!existingPay) {
        paymentId = uid('pay');
        const amountCents = Number(payload.amountCents ?? inv.amount_cents);
        db.prepare(
          `INSERT INTO saas_payments (id, tenant_id, invoice_id, gateway, external_payment_id, method, amount_cents, status, idempotency_key, paid_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?)`
        ).run(
          paymentId,
          inv.tenant_id,
          inv.id,
          gateway,
          payload.externalPaymentId || String(externalEventId),
          payload.method || 'pix',
          amountCents,
          idemKey,
          now,
          now
        );
        db.prepare("UPDATE saas_invoices SET status = 'paid', paid_at = ? WHERE id = ?").run(now, inv.id);
        if (inv.subscription_id) {
          db.prepare("UPDATE saas_subscriptions SET status = 'active', updated_at = ? WHERE id = ?").run(now, inv.subscription_id);
        }
        db.prepare("UPDATE tenants SET status = 'active', updated_at = ? WHERE id = ? AND status IN ('past_due','suspended','trial')").run(
          now,
          inv.tenant_id
        );

        // Compute reseller commission if tenant belongs to a reseller
        const tenant = db.prepare('SELECT reseller_id FROM tenants WHERE id = ?').get(inv.tenant_id);
        if (tenant?.reseller_id) {
          const res = db.prepare('SELECT commission_rate_bps FROM resellers WHERE id = ?').get(tenant.reseller_id);
          const bps = Number(res?.commission_rate_bps || 0);
          if (bps > 0) {
            const commissionCents = Math.round((amountCents * bps) / 10000);
            db.prepare(
              `INSERT INTO reseller_commissions (id, reseller_id, tenant_id, invoice_id, gross_amount_cents, commission_cents, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 'approved', ?)`
            ).run(uid('com'), tenant.reseller_id, inv.tenant_id, inv.id, amountCents, commissionCents, now);
          }
        }
      }
    }
  }

  return { ok: true, duplicate: false, eventId: eventRowId, paymentId };
}

export function verifyAsaasWebhookSignature(req) {
  const configured = process.env.ASAAS_WEBHOOK_TOKEN || getSetting('asaas_webhook_token', '');
  if (!configured) return false;
  const provided = String(req.headers['asaas-access-token'] || '');
  if (provided.length !== configured.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(configured));
}
