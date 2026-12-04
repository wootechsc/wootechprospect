/**
 * Outbound Webhooks Center (HMAC-SHA256 + Anti-Replay + SSRF Guard + DLQ),
 * Integration Marketplace & Public Versioned API (/api/v1/) + OpenAPI Spec
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, uid } from '../db.mjs';
import { resolveAuthorizedTenant, verifyTenantApiKey, createTenantApiKey, logSaasAudit } from './tenancy.mjs';
import { requirePermission } from './rbac.mjs';
import { defaultQueueManager, QUEUES } from '../../packages/events/queue-manager.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

db.exec(`
  CREATE TABLE IF NOT EXISTS saas_webhooks (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    secret TEXT NOT NULL,
    events_json TEXT NOT NULL DEFAULT '["*"]',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS saas_webhook_deliveries (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    webhook_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    status TEXT NOT NULL,
    http_status INTEGER,
    error_message TEXT,
    created_at TEXT NOT NULL
  );
`);

export const WEBHOOK_EVENTS = [
  'contact.created',
  'contact.updated',
  'conversation.created',
  'conversation.closed',
  'message.received',
  'message.sent',
  'message.delivered',
  'message.read',
  'message.failed',
  'whatsapp.instance.connected',
  'whatsapp.instance.disconnected',
  'deal.created',
  'deal.updated',
  'deal.won',
  'deal.lost',
  'payment.confirmed',
  'invoice.overdue',
  'subscription.updated',
  'workflow.completed',
  'workflow.failed',
];

export const MARKETPLACE_INTEGRATIONS = [
  { id: 'baileys', category: 'WhatsApp', name: 'Baileys (Nativo)', status: 'operational', authType: 'qr_session' },
  { id: 'waha', category: 'WhatsApp', name: 'WAHA (Complementar)', status: 'available', authType: 'api_key' },
  { id: 'meta_cloud_api', category: 'WhatsApp', name: 'WhatsApp Cloud API (Meta)', status: 'available', authType: 'oauth_token' },
  { id: 'asaas', category: 'Pagamentos', name: 'Asaas (Pix/Boleto/Cartão)', status: 'available', authType: 'api_key' },
  { id: 'google_calendar', category: 'Agenda', name: 'Google Calendar & Meet', status: 'operational', authType: 'oauth2' },
  { id: 'openai', category: 'Inteligência Artificial', name: 'OpenAI / BYOK', status: 'operational', authType: 'api_key' },
  { id: 'ollama', category: 'Inteligência Artificial', name: 'Ollama (IA Local)', status: 'available', authType: 'url' },
  { id: 'datajud', category: 'Jurídico', name: 'DataJud CNJ', status: 'operational', authType: 'public_api' },
  { id: 'stripe', category: 'Pagamentos', name: 'Stripe', status: 'unavailable', authType: 'api_key' },
  { id: 'mercadopago', category: 'Pagamentos', name: 'Mercado Pago', status: 'unavailable', authType: 'api_key' },
];

// SSRF protection: blocks loopback, private LAN, link-local & cloud metadata IPs
export function isSafeWebhookUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (!['https:', 'http:'].includes(u.protocol)) return false;
    const host = u.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      host === '::1' ||
      host === '0.0.0.0'
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function signWebhookPayload(secret, timestamp, rawBody) {
  const payload = `${timestamp}.${rawBody}`;
  return 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

export function registerOutboundWebhook({ tenantId, name, url, events = ['*'] }) {
  if (!isSafeWebhookUrl(url)) {
    throw Object.assign(new Error('URL de webhook bloqueada por proteção SSRF (destinos internos não permitidos).'), { statusCode: 400 });
  }
  const id = uid('whk');
  const secret = 'whsec_' + crypto.randomBytes(24).toString('hex');
  db.prepare(
    'INSERT INTO saas_webhooks (id, tenant_id, name, url, secret, events_json, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)'
  ).run(id, tenantId, String(name || 'Webhook').slice(0, 120), url, secret, JSON.stringify(events), new Date().toISOString());
  return { id, tenantId, name, url, secret, events };
}

export function enqueueTenantWebhookEvent({ tenantId, eventType, payload = {} }) {
  const hooks = db.prepare('SELECT * FROM saas_webhooks WHERE tenant_id = ? AND active = 1').all(tenantId);
  const queued = [];
  for (const h of hooks) {
    const events = JSON.parse(h.events_json || '["*"]');
    if (!events.includes('*') && !events.includes(eventType)) continue;
    const res = defaultQueueManager.enqueue({
      queueName: QUEUES.WEBHOOKS_OUT,
      tenantId,
      jobName: eventType,
      payload: { webhookId: h.id, url: h.url, secret: h.secret, eventType, data: payload },
    });
    queued.push(res.jobId);
  }
  return queued;
}

export function registerWebhooksMarketplaceAndV1Routes(app) {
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

  // Marketplace catalog
  app.get('/api/saas/marketplace', (_req, res) => {
    res.json({ ok: true, integrations: MARKETPLACE_INTEGRATIONS });
  });

  // Outbound webhooks CRUD
  app.get('/api/saas/webhooks', attachTenant, requirePermission('integrations.manage'), (req, res) => {
    const items = db
      .prepare('SELECT id, tenant_id, name, url, events_json, active, created_at FROM saas_webhooks WHERE tenant_id = ?')
      .all(req.tenant.id)
      .map((w) => ({ ...w, events: JSON.parse(w.events_json || '[]') }));
    res.json({ ok: true, eventsCatalog: WEBHOOK_EVENTS, webhooks: items });
  });

  app.post('/api/saas/webhooks', attachTenant, requirePermission('integrations.manage'), (req, res) => {
    try {
      const hook = registerOutboundWebhook({
        tenantId: req.tenant.id,
        name: req.body?.name,
        url: req.body?.url,
        events: req.body?.events || ['*'],
      });
      res.status(201).json({ ok: true, webhook: hook });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message });
    }
  });

  // Tenant API & MCP Keys management
  app.post('/api/saas/api-keys', attachTenant, requirePermission('integrations.manage'), async (req, res) => {
    const key = await createTenantApiKey({
      tenantId: req.tenant.id,
      name: req.body?.name || 'API Key',
      keyType: req.body?.keyType === 'mcp' ? 'mcp' : 'api',
      scopes: Array.isArray(req.body?.scopes) ? req.body.scopes : ['read'],
      expiresAt: req.body?.expiresAt || null,
    });
    logSaasAudit({
      tenantId: req.tenant.id,
      actorUserId: req.authUser?.id,
      action: 'api_key.created',
      resource: 'tenant_api_key',
      resourceId: key.id,
      metadata: { keyType: key.keyType, scopes: key.scopes },
    });
    res.status(201).json({ ok: true, apiKey: key });
  });

  // OpenAPI 3.1 Spec
  app.get('/api/v1/openapi.json', (_req, res) => {
    const specPath = path.resolve(__dirname, '..', '..', 'docs', 'api', 'openapi.json');
    if (fs.existsSync(specPath)) {
      return res.type('application/json').send(fs.readFileSync(specPath, 'utf8'));
    }
    return res.json({ openapi: '3.1.0', info: { title: 'ZapFlow SaaS 360° Public API', version: '1.0.0' }, paths: {} });
  });

  // Public Versioned API /api/v1/contacts (Tenant-Scoped Bearer API Key)
  app.get('/api/v1/contacts', async (req, res) => {
    const auth = String(req.headers.authorization || '');
    const raw = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const key = await verifyTenantApiKey(raw, 'api');
    const tenantId = key?.tenantId || req.tenant?.id;
    if (!tenantId) return res.status(401).json({ error: 'API Key inválida ou expirada.' });
    const limit = Math.max(1, Math.min(100, Number(req.query?.limit) || 50));
    const offset = Math.max(0, Number(req.query?.offset) || 0);
    const items = db
      .prepare('SELECT id, name, phone, stage, niche, created_at FROM contacts WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(tenantId, limit, offset);
    return res.json({ ok: true, tenantId, pagination: { limit, offset }, items });
  });
}
