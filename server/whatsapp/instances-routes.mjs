import { db } from '../db.mjs';
import { resolveAuthorizedTenant } from '../saas/tenancy.mjs';
import { requirePermission, requirePlatformRole } from '../saas/rbac.mjs';
import { defaultProviderManager } from './provider-manager.mjs';

export function registerWhatsAppInstancesRoutes(app, { providerManager = defaultProviderManager } = {}) {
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

  // Capabilities of all supported providers (Baileys, WAHA, Meta, Evolution, Z-API, UAZAPI)
  app.get('/api/saas/whatsapp/capabilities', (_req, res) => {
    res.json({ ok: true, capabilities: providerManager.listCapabilities() });
  });

  // List tenant's WhatsApp instances
  app.get('/api/saas/whatsapp/instances', attachTenant, requirePermission('whatsapp.instances.read'), (req, res) => {
    res.json({ ok: true, tenantId: req.tenant.id, instances: providerManager.listInstances(req.tenant.id) });
  });

  // Create new instance (Baileys, WAHA, Meta, Evolution, Z-API, UAZAPI)
  app.post('/api/saas/whatsapp/instances', attachTenant, requirePermission('whatsapp.instances.create'), (req, res) => {
    try {
      const b = req.body || {};
      const instance = providerManager.createInstance({
        tenantId: req.tenant.id,
        name: b.name,
        provider: b.provider || 'baileys',
        departmentId: b.departmentId || null,
        teamId: b.teamId || null,
        nodeId: b.nodeId || null,
        externalSessionId: b.externalSessionId || null,
        credentials: b.credentials || {},
        config: b.config || {},
        allowDraft: Boolean(b.allowDraft),
        actorUserId: req.authUser?.id,
      });
      res.status(201).json({ ok: true, instance });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message, code: err.code });
    }
  });

  // Update / configure existing instance (credentials encrypted, never returned)
  app.patch('/api/saas/whatsapp/instances/:id', attachTenant, requirePermission('whatsapp.instances.manage'), (req, res) => {
    try {
      const instance = providerManager.updateInstanceConfig(req.tenant.id, req.params.id, req.body || {}, req.authUser?.id);
      res.json({ ok: true, instance });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message, code: err.code });
    }
  });

  // Connect / Start instance
  app.post('/api/saas/whatsapp/instances/:id/connect', attachTenant, requirePermission('whatsapp.instances.connect'), async (req, res) => {
    try {
      const instance = await providerManager.connectInstance(req.tenant.id, req.params.id);
      res.json({ ok: true, instance });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message, code: err.code });
    }
  });

  // Reconnect / Restart instance
  app.post('/api/saas/whatsapp/instances/:id/reconnect', attachTenant, requirePermission('whatsapp.instances.connect'), async (req, res) => {
    try {
      const instance = await providerManager.reconnectInstance(req.tenant.id, req.params.id);
      res.json({ ok: true, instance });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message, code: err.code });
    }
  });

  // Live QR Code & Status polling (Baileys & WAHA)
  app.get('/api/saas/whatsapp/instances/:id/qr', attachTenant, requirePermission('whatsapp.instances.read'), async (req, res) => {
    try {
      const out = await providerManager.getInstanceQR(req.tenant.id, req.params.id);
      res.json({ ok: true, ...out });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message });
    }
  });

  // Disconnect / Stop instance
  app.post('/api/saas/whatsapp/instances/:id/disconnect', attachTenant, requirePermission('whatsapp.instances.disconnect'), async (req, res) => {
    try {
      const instance = await providerManager.disconnectInstance(req.tenant.id, req.params.id);
      res.json({ ok: true, instance });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message });
    }
  });

  // Explicit provider migration (preserving CRM history)
  app.post('/api/saas/whatsapp/instances/:id/migrate-provider', attachTenant, requirePermission('whatsapp.instances.manage'), async (req, res) => {
    try {
      const b = req.body || {};
      const out = await providerManager.migrateInstanceProvider({
        tenantId: req.tenant.id,
        instanceId: req.params.id,
        targetProvider: b.targetProvider,
        credentials: b.credentials || {},
        confirmRePairing: Boolean(b.confirmRePairing),
        actorUserId: req.authUser?.id,
      });
      res.json({ ok: true, ...out });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message });
    }
  });

  // Send text through specific instance
  app.post('/api/saas/whatsapp/instances/:id/send', attachTenant, requirePermission('messages.send'), async (req, res) => {
    const out = await providerManager.sendText({
      tenantId: req.tenant.id,
      instanceId: req.params.id,
      phone: req.body?.phone,
      text: req.body?.text,
    });
    res.status(out.sent ? 200 : 400).json(out);
  });

  // Delete instance (isolated: never affects other instances)
  app.delete('/api/saas/whatsapp/instances/:id', attachTenant, requirePermission('whatsapp.instances.manage'), async (req, res) => {
    try {
      const out = await providerManager.deleteInstance(req.tenant.id, req.params.id, req.authUser?.id);
      res.json({ ok: true, ...out });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message });
    }
  });

  // Connection logs for an instance
  app.get('/api/saas/whatsapp/instances/:id/logs', attachTenant, requirePermission('whatsapp.instances.read'), (req, res) => {
    const logs = db
      .prepare('SELECT * FROM whatsapp_connection_logs WHERE tenant_id = ? AND instance_id = ? ORDER BY created_at DESC LIMIT 100')
      .all(req.tenant.id, req.params.id);
    res.json({ ok: true, logs });
  });

  // WAHA Server Registry (tenant admin / platform admin — never exposes apiKey)
  app.get('/api/saas/whatsapp/waha-servers', attachTenant, requirePermission('whatsapp.instances.read'), (_req, res) => {
    res.json({
      ok: true,
      servers: providerManager.listNodes('waha'),
      envConfigured: Boolean(process.env.WAHA_BASE_URL),
    });
  });

  app.post('/api/saas/whatsapp/waha-servers', attachTenant, requirePermission('whatsapp.instances.manage'), (req, res) => {
    try {
      const server = providerManager.registerProviderNode({ ...(req.body || {}), provider: 'waha' });
      res.status(201).json({ ok: true, server });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message });
    }
  });

  app.put('/api/saas/whatsapp/waha-servers/:id', attachTenant, requirePermission('whatsapp.instances.manage'), (req, res) => {
    try {
      const server = providerManager.updateProviderNode(req.params.id, req.body || {});
      res.json({ ok: true, server });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message });
    }
  });

  app.delete('/api/saas/whatsapp/waha-servers/:id', attachTenant, requirePermission('whatsapp.instances.manage'), (req, res) => {
    try {
      const out = providerManager.deleteProviderNode(req.params.id);
      res.json({ ok: true, ...out });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/saas/whatsapp/waha-servers/test', attachTenant, requirePermission('whatsapp.instances.manage'), async (req, res) => {
    try {
      const result = await providerManager.testWahaServer({
        baseUrl: req.body?.baseUrl,
        apiKey: req.body?.apiKey,
      });
      res.json({ ok: true, result });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/saas/whatsapp/waha-servers/:id/test', attachTenant, requirePermission('whatsapp.instances.manage'), async (req, res) => {
    try {
      const result = await providerManager.testWahaServer({ nodeId: req.params.id });
      res.json({ ok: true, result });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message });
    }
  });

  // Mega Admin: WAHA servers & Baileys workers registry
  app.get('/api/saas/mega/whatsapp/nodes', requirePlatformRole('mega_admin'), (req, res) => {
    res.json({ ok: true, nodes: providerManager.listNodes(req.query?.provider || null) });
  });

  app.post('/api/saas/mega/whatsapp/nodes', requirePlatformRole('mega_admin'), (req, res) => {
    try {
      const node = providerManager.registerProviderNode(req.body || {});
      res.status(201).json({ ok: true, node });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  // Per-instance public webhook receiver (resolves tenant strictly from internal registry!)
  app.post('/api/v1/whatsapp/webhooks/:instanceId', async (req, res) => {
    const providedSecret = req.query?.secret || req.headers['x-zapflow-webhook-secret'] || null;
    const out = await providerManager.processInstanceWebhook({
      instanceId: req.params.instanceId,
      body: req.body || {},
      rawBody: req.rawBody || null,
      headers: req.headers,
      providedSecret,
    });
    if (!out.ok) return res.status(out.statusCode || 400).json({ error: out.error });
    return res.json(out);
  });
}
