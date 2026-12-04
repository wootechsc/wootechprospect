/**
 * Payment Gateway Adapter Architecture (Asaas Operational + Contracts for Mercado Pago, Efí, Stripe)
 * Documentation: https://docs.asaas.com/
 *
 * Security:
 *  - NEVER stores raw credit card numbers or CVV.
 *  - Clearly distinguishes operational gateways from unconfigured/planned adapters.
 *  - Supports Sandbox and Production environments.
 */

import crypto from 'node:crypto';
import { db } from '../db.mjs';
import { resolveAuthorizedTenant, logSaasAudit } from './tenancy.mjs';
import { requirePermission } from './rbac.mjs';
import { cancelSubscription, createSubscriptionForTenant, getTenantSubscription } from './plans-billing.mjs';

export class AsaasPaymentGateway {
  constructor({
    apiKey = process.env.ASAAS_API_KEY || '',
    webhookToken = process.env.ASAAS_WEBHOOK_TOKEN || '',
    env = process.env.ASAAS_ENV || 'sandbox',
    fetchImpl = fetch,
  } = {}) {
    this.id = 'asaas';
    this.name = 'Asaas';
    this.apiKey = apiKey;
    this.webhookToken = webhookToken;
    this.env = env === 'production' ? 'production' : 'sandbox';
    this.baseUrl = this.env === 'production' ? 'https://api.asaas.com/v3' : 'https://sandbox.asaas.com/api/v3';
    this.fetch = fetchImpl;
  }

  getStatus() {
    return {
      id: this.id,
      name: this.name,
      env: this.env,
      configured: Boolean(this.apiKey),
      status: this.apiKey ? 'operational' : 'available',
      capabilities: { pix: true, card: true, boleto: true, recurring: true, refund: true, webhooks: true },
    };
  }

  _headers() {
    if (!this.apiKey) throw new Error('ASAAS_API_KEY não configurada.');
    return { 'Content-Type': 'application/json', access_token: this.apiKey };
  }

  async createCustomer({ name, email, cpfCnpj, externalReference }) {
    const resp = await this.fetch(`${this.baseUrl}/customers`, {
      method: 'POST',
      headers: this._headers(),
      body: JSON.stringify({ name, email, cpfCnpj, externalReference }),
      signal: AbortSignal.timeout(12_000),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(json?.errors?.[0]?.description || `Asaas createCustomer HTTP ${resp.status}`);
    return json;
  }

  async createCharge({ customerId, billingType = 'PIX', valueCents, dueDate, description, externalReference }) {
    const resp = await this.fetch(`${this.baseUrl}/payments`, {
      method: 'POST',
      headers: this._headers(),
      body: JSON.stringify({
        customer: customerId,
        billingType, // PIX | BOLETO | CREDIT_CARD
        value: Number((Number(valueCents) / 100).toFixed(2)),
        dueDate,
        description,
        externalReference,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(json?.errors?.[0]?.description || `Asaas createCharge HTTP ${resp.status}`);
    return {
      externalPaymentId: json.id,
      status: json.status,
      invoiceUrl: json.invoiceUrl || null,
      bankSlipUrl: json.bankSlipUrl || null,
    };
  }

  async refundPayment(externalPaymentId, valueCents = null) {
    const body = valueCents ? { value: Number((Number(valueCents) / 100).toFixed(2)) } : {};
    const resp = await this.fetch(`${this.baseUrl}/payments/${encodeURIComponent(externalPaymentId)}/refund`, {
      method: 'POST',
      headers: this._headers(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(json?.errors?.[0]?.description || `Asaas refund HTTP ${resp.status}`);
    return { refunded: true, externalPaymentId, status: json.status };
  }

  async getPaymentStatus(externalPaymentId) {
    const resp = await this.fetch(`${this.baseUrl}/payments/${encodeURIComponent(externalPaymentId)}`, {
      method: 'GET',
      headers: this._headers(),
      signal: AbortSignal.timeout(10_000),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(`Asaas getPayment HTTP ${resp.status}`);
    return { externalPaymentId: json.id, status: json.status, value: json.value };
  }

  verifyWebhookToken(providedToken) {
    if (!this.webhookToken || !providedToken) return false;
    const a = Buffer.from(String(providedToken));
    const b = Buffer.from(String(this.webhookToken));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
}

export function listPaymentGatewaysStatus() {
  const asaas = new AsaasPaymentGateway();
  return [
    asaas.getStatus(),
    {
      id: 'mercadopago',
      name: 'Mercado Pago',
      configured: false,
      status: 'unavailable',
      capabilities: { pix: true, card: true, boleto: true, recurring: true },
    },
    {
      id: 'efi',
      name: 'Efí Bank',
      configured: false,
      status: 'unavailable',
      capabilities: { pix: true, boleto: true, recurring: true },
    },
    {
      id: 'stripe',
      name: 'Stripe',
      configured: false,
      status: 'unavailable',
      capabilities: { card: true, recurring: true, refund: true },
    },
  ];
}

export function registerBillingRoutes(app) {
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

  app.get('/api/saas/billing/gateways', (_req, res) => {
    res.json({ ok: true, gateways: listPaymentGatewaysStatus() });
  });

  app.get('/api/saas/billing/plans', (_req, res) => {
    const plans = db
      .prepare('SELECT * FROM saas_plans WHERE active = 1 ORDER BY monthly_price_cents ASC')
      .all()
      .map((p) => ({
        ...p,
        features: JSON.parse(p.features_json || '{}'),
        limits: JSON.parse(p.limits_json || '{}'),
        allowedProviders: JSON.parse(p.allowed_providers_json || '[]'),
      }));
    res.json({ ok: true, plans });
  });

  app.get('/api/saas/billing/subscription', attachTenant, requirePermission('billing.read'), (req, res) => {
    const sub = getTenantSubscription(req.tenant.id);
    const invoices = db
      .prepare('SELECT * FROM saas_invoices WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 24')
      .all(req.tenant.id);
    res.json({ ok: true, subscription: sub || null, invoices });
  });

  app.post('/api/saas/billing/subscribe', attachTenant, requirePermission('billing.manage'), (req, res) => {
    try {
      const { planId, billingCycle = 'monthly', gateway = 'asaas' } = req.body || {};
      const out = createSubscriptionForTenant({
        tenantId: req.tenant.id,
        planId,
        billingCycle,
        gateway,
        status: 'active',
      });
      logSaasAudit({
        tenantId: req.tenant.id,
        actorUserId: req.authUser?.id,
        action: 'billing.subscribe',
        resource: 'subscription',
        resourceId: out.subscriptionId,
        metadata: { planId, billingCycle, gateway },
      });
      res.status(201).json({ ok: true, ...out });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/saas/billing/cancel', attachTenant, requirePermission('billing.manage'), (req, res) => {
    const out = cancelSubscription(req.tenant.id, req.authUser?.id);
    res.json(out);
  });
}
