import crypto from 'node:crypto';
import { db, uid } from '../db.mjs';
import { createTenant, logSaasAudit, resolveVerifiedDomainBranding } from './tenancy.mjs';
import { createSubscriptionForTenant } from './plans-billing.mjs';
import { requirePlatformRole } from './rbac.mjs';
import { isPostgresBackend } from '../../packages/database/config.mjs';
import { query as pgQuery } from '../../packages/database/pg-pool.mjs';

export const DEFAULT_BRANDING = {
  brandName: 'ZapFlow SaaS 360°',
  logoUrl: '',
  faviconUrl: '/favicon.svg',
  primaryColor: '#EA580C', // Orange primary (no blue!)
  backgroundColor: '#FFFFFF', // Clean white surface
  surfaceColor: '#F8FAFC',
  textColor: '#111827',
  darkModeAvailable: true,
  supportUrl: '',
  termsUrl: '/termos-de-uso.html',
  privacyUrl: '',
  footerText: 'ZapFlow SaaS 360°',
};

export function createReseller({
  name,
  slug,
  billingModel = 'subscription',
  billingMode = 'centralized',
  commissionRateBps = 2000,
  maxTenants = 50,
  maxUsers = 500,
  maxWhatsappInstances = 100,
  allowedProviders = ['baileys', 'waha', 'meta'],
  branding = {},
}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Nome da revenda é obrigatório.');
  const id = uid('res');
  const cleanSlug =
    String(slug || cleanName)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || id;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO resellers (id, name, slug, status, billing_model, billing_mode, commission_rate_bps, max_tenants, max_users, max_whatsapp_instances, allowed_providers_json, branding_json, created_at, updated_at)
     VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    cleanName,
    cleanSlug,
    billingModel,
    billingMode,
    Number(commissionRateBps) || 0,
    Number(maxTenants) || 50,
    Number(maxUsers) || 500,
    Number(maxWhatsappInstances) || 100,
    JSON.stringify(allowedProviders),
    JSON.stringify({ ...DEFAULT_BRANDING, brandName: cleanName, ...branding }),
    now,
    now
  );
  return db.prepare('SELECT * FROM resellers WHERE id = ?').get(id);
}

export function listResellerTenants(resellerId) {
  return db
    .prepare('SELECT * FROM tenants WHERE reseller_id = ? ORDER BY created_at DESC')
    .all(resellerId)
    .map((t) => ({ ...t, branding: JSON.parse(t.branding_json || '{}') }));
}

export async function createTenantUnderReseller({ resellerId, name, slug, segment = 'geral', planId = 'plan_pro', actorUserId = null }) {
  const reseller = db.prepare('SELECT * FROM resellers WHERE id = ? AND status = ?').get(resellerId, 'active');
  if (!reseller) throw Object.assign(new Error('Revenda não encontrada ou inativa.'), { statusCode: 404 });

  const currentCount = Number(
    db.prepare("SELECT COUNT(*) as c FROM tenants WHERE reseller_id = ? AND status != 'canceled'").get(resellerId)?.c || 0
  );
  if (currentCount >= Number(reseller.max_tenants)) {
    throw Object.assign(new Error(`Limite de empresas da revenda atingido (${currentCount}/${reseller.max_tenants}).`), {
      statusCode: 403,
      code: 'RESELLER_PORTFOLIO_LIMIT',
    });
  }

  const tenant = await createTenant({ name, slug, segment, resellerId, status: 'active' });
  const sub = createSubscriptionForTenant({ tenantId: tenant.id, planId, billingCycle: 'monthly', status: 'active' });
  logSaasAudit({
    tenantId: tenant.id,
    actorUserId,
    action: 'reseller.tenant.create',
    resource: 'tenant',
    resourceId: tenant.id,
    metadata: { resellerId, planId },
  });
  return { tenant, subscription: sub };
}

export function registerCustomDomain({ tenantId = null, resellerId = null, domain, domainType = 'tenant' }) {
  const cleanDomain = String(domain || '')
    .toLowerCase()
    .trim()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0];
  if (!cleanDomain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(cleanDomain)) {
    throw new Error('Domínio inválido. Informe um FQDN válido (ex: crm.suaempresa.com.br).');
  }
  const id = uid('dom');
  const verificationToken = 'zapflow-verify=' + crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO tenant_domains (id, tenant_id, reseller_id, domain, domain_type, verification_token, verified, ssl_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 'pending', ?)`
  ).run(id, tenantId, resellerId, cleanDomain, domainType, verificationToken, now);
  return {
    id,
    domain: cleanDomain,
    verified: false,
    verificationToken,
    dnsInstructions: {
      recordType: 'TXT',
      host: `_zapflow-verify.${cleanDomain}`,
      value: verificationToken,
    },
  };
}

export function verifyCustomDomain(domainId, providedToken) {
  const row = db.prepare('SELECT * FROM tenant_domains WHERE id = ?').get(domainId);
  if (!row) throw Object.assign(new Error('Domínio não encontrado.'), { statusCode: 404 });
  if (String(providedToken || '').trim() !== row.verification_token) {
    throw Object.assign(new Error('Token TXT de verificação DNS não confere.'), { statusCode: 400 });
  }
  const now = new Date().toISOString();
  db.prepare("UPDATE tenant_domains SET verified = 1, verified_at = ?, ssl_status = 'active' WHERE id = ?").run(now, domainId);
  return db.prepare('SELECT * FROM tenant_domains WHERE id = ?').get(domainId);
}

export function registerResellerAndWhiteLabelRoutes(app) {
  // Public endpoint: resolves branding ONLY for verified domains (prevents unverified Host spoofing!)
  app.get('/api/saas/branding/resolve', async (req, res) => {
    const host = req.query?.domain || req.headers.host || '';
    const verified = await resolveVerifiedDomainBranding(host);
    if (!verified) {
      return res.json({ ok: true, verified: false, branding: DEFAULT_BRANDING });
    }
    return res.json({
      ok: true,
      verified: true,
      domain: verified.domain,
      domainType: verified.domainType,
      branding: { ...DEFAULT_BRANDING, ...verified.branding },
    });
  });

  // Mega Admin: manage resellers
  app.get('/api/saas/mega/resellers', requirePlatformRole('mega_admin'), async (_req, res, next) => {
    try {
      if (isPostgresBackend()) {
        const rows = await pgQuery('SELECT * FROM resellers ORDER BY created_at DESC');
        return res.json({
          ok: true,
          resellers: rows.map((r) => ({
            ...r,
            allowedProviders: r.allowed_providers || [],
            branding: r.branding_json || {},
          })),
        });
      }
    } catch (err) {
      return next(err);
    }
    const rows = db
      .prepare('SELECT * FROM resellers ORDER BY created_at DESC')
      .all()
      .map((r) => ({
        ...r,
        allowedProviders: JSON.parse(r.allowed_providers_json || '[]'),
        branding: JSON.parse(r.branding_json || '{}'),
      }));
    res.json({ ok: true, resellers: rows });
  });

  app.post('/api/saas/mega/resellers', requirePlatformRole('mega_admin'), (req, res) => {
    try {
      const reseller = createReseller(req.body || {});
      res.status(201).json({ ok: true, reseller });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  // Reseller Super Admin: portfolio (STRICTLY isolated to req.authUser.reseller_id!)
  const onlyReseller = requirePlatformRole('reseller_admin', 'mega_admin');

  app.get('/api/saas/reseller/tenants', onlyReseller, (req, res) => {
    const resellerId = req.authUser.platform_role === 'mega_admin' ? req.query?.resellerId : req.authUser.reseller_id;
    if (!resellerId) return res.status(403).json({ error: 'Revenda não vinculada ao usuário.' });
    res.json({ ok: true, resellerId, tenants: listResellerTenants(resellerId) });
  });

  app.post('/api/saas/reseller/tenants', onlyReseller, async (req, res) => {
    try {
      const resellerId = req.authUser.platform_role === 'mega_admin' ? req.body?.resellerId : req.authUser.reseller_id;
      if (!resellerId) return res.status(403).json({ error: 'Revenda não vinculada ao usuário.' });
      const out = await createTenantUnderReseller({
        resellerId,
        name: req.body?.name,
        slug: req.body?.slug,
        segment: req.body?.segment,
        planId: req.body?.planId || 'plan_pro',
        actorUserId: req.authUser?.id,
      });
      res.status(201).json({ ok: true, ...out });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message, code: err.code });
    }
  });

  app.get('/api/saas/reseller/commissions', onlyReseller, (req, res) => {
    const resellerId = req.authUser.platform_role === 'mega_admin' ? req.query?.resellerId : req.authUser.reseller_id;
    if (!resellerId) return res.status(403).json({ error: 'Revenda não vinculada.' });
    const items = db
      .prepare('SELECT * FROM reseller_commissions WHERE reseller_id = ? ORDER BY created_at DESC LIMIT 100')
      .all(resellerId);
    res.json({ ok: true, commissions: items });
  });

  app.put('/api/saas/reseller/branding', onlyReseller, (req, res) => {
    const resellerId = req.authUser.reseller_id;
    if (!resellerId) return res.status(403).json({ error: 'Revenda não vinculada.' });
    const current = db.prepare('SELECT branding_json FROM resellers WHERE id = ?').get(resellerId);
    const merged = { ...DEFAULT_BRANDING, ...JSON.parse(current?.branding_json || '{}'), ...(req.body || {}) };
    db.prepare('UPDATE resellers SET branding_json = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(merged),
      new Date().toISOString(),
      resellerId
    );
    res.json({ ok: true, branding: merged });
  });

  app.post('/api/saas/domains', onlyReseller, (req, res) => {
    try {
      const domain = registerCustomDomain({
        tenantId: req.body?.tenantId || null,
        resellerId: req.authUser.reseller_id || req.body?.resellerId || null,
        domain: req.body?.domain,
        domainType: req.body?.domainType || 'reseller',
      });
      res.status(201).json({ ok: true, domain });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/saas/domains/:id/verify', onlyReseller, (req, res) => {
    try {
      const verified = verifyCustomDomain(req.params.id, req.body?.token);
      res.json({ ok: true, domain: verified });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message });
    }
  });
}
