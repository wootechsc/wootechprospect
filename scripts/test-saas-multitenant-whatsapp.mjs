process.env.NODE_ENV = 'test';
process.env.ZAPFLOW_TEST_MEMORY = '1';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const { db, uid } = await import('../server/db.mjs');
const {
  createTenant,
  addTenantMembership,
  resolveAuthorizedTenant,
  resolveVerifiedDomainBranding,
  logSaasAudit,
  createTenantApiKey,
  verifyTenantApiKey,
} = await import('../server/saas/tenancy.mjs');
const { hasPermission } = await import('../server/saas/rbac.mjs');
const { generateTotpSecret, generateTotpCode, verifyTotpCode, buildTotpUri } = await import('../server/saas/mfa.mjs');
const {
  createSubscriptionForTenant,
  processBillingWebhook,
  cancelSubscription,
  updatePlatformProviderPolicy,
} = await import('../server/saas/plans-billing.mjs');
const {
  createReseller,
  createTenantUnderReseller,
  listResellerTenants,
  registerCustomDomain,
  verifyCustomDomain,
} = await import('../server/saas/reseller-whitelabel-routes.mjs');
const { computeMegaAdminDashboard } = await import('../server/saas/mega-admin-routes.mjs');
const {
  BaileysSessionManager,
  acquireSessionLease,
  releaseSessionLease,
} = await import('../server/whatsapp/baileys-session-manager.mjs');
const { WhatsAppProviderManager } = await import('../server/whatsapp/provider-manager.mjs');
const { WahaProviderAdapter } = await import('../server/whatsapp/adapters/waha-adapter.mjs');
const { MetaProviderAdapter } = await import('../server/whatsapp/adapters/meta-adapter.mjs');
const { BaileysProviderAdapter } = await import('../server/whatsapp/adapters/baileys-adapter.mjs');
const { pickAssigneeForDepartment, createConversation, listTenantConversations } = await import('../server/saas/conversations-inbox.mjs');
const { executeWorkflow } = await import('../server/saas/workflow-engine.mjs');
const { runSqliteToPostgresMigration } = await import('../scripts/migrate-sqlite-to-postgres.mjs');
const { indexKnowledgeDocument, searchKnowledgeBase, deleteKnowledgeDocument, executeAgentToolSafely } = await import('../server/saas/ai-hub-rag.mjs');
const { DurableQueueManager } = await import('../packages/events/queue-manager.mjs');
const { acquireSchedulerLock } = await import('../apps/scheduler/index.mjs');
const { isSafeWebhookUrl, signWebhookPayload, registerOutboundWebhook } = await import('../server/saas/webhooks-marketplace-api.mjs');
const { createNotification } = await import('../server/saas/verticals-onboarding-notifications.mjs');
const { AsaasPaymentGateway } = await import('../server/saas/payment-gateways.mjs');

console.log('=== ZapFlow SaaS 360° Multi-Tenant & WhatsApp Multiprovider Tests ===');

// 1. Multi-Tenant Isolation
const tenantA = await createTenant({ name: 'Empresa Alpha', slug: 'alpha-test' });
const tenantB = await createTenant({ name: 'Empresa Beta', slug: 'beta-test' });
createSubscriptionForTenant({ tenantId: tenantA.id, planId: 'plan_pro', status: 'active' });
createSubscriptionForTenant({ tenantId: tenantB.id, planId: 'plan_starter', status: 'active' });

const userA = { id: uid('usr'), email: 'a@alpha.com', role: 'operator', platform_role: 'user', status: 'active' };
const userSuspended = { id: uid('usr'), email: 's@alpha.com', role: 'operator', platform_role: 'user', status: 'suspended' };
await addTenantMembership({ tenantId: tenantA.id, userId: userA.id, role: 'tenant_admin' });
await addTenantMembership({ tenantId: tenantA.id, userId: userSuspended.id, role: 'operator' });

assert.equal((await resolveAuthorizedTenant(userA, tenantA.id)).ok, true, 'User A deve acessar Tenant A');
assert.equal((await resolveAuthorizedTenant(userA, tenantB.id)).ok, false, 'User A NÃO pode acessar Tenant B');
assert.equal((await resolveAuthorizedTenant(userSuspended, tenantA.id)).ok, false, 'Usuário suspenso deve ser bloqueado');
console.log('  ✓ 1. Isolamento Multi-Tenant e bloqueio de usuário suspenso');

// 2. Reseller Isolation & Portfolio Limits
const resA = createReseller({ name: 'Revenda Alpha', slug: 'rev-alpha', maxTenants: 1 });
const resB = createReseller({ name: 'Revenda Beta', slug: 'rev-beta', maxTenants: 5 });
const { tenant: clientA1 } = await createTenantUnderReseller({ resellerId: resA.id, name: 'Cliente A1' });
const { tenant: clientB1 } = await createTenantUnderReseller({ resellerId: resB.id, name: 'Cliente B1' });
assert.equal(listResellerTenants(resA.id).some((t) => t.id === clientB1.id), false, 'Revenda A não vê clientes da Revenda B');
await assert.rejects(
  () => createTenantUnderReseller({ resellerId: resA.id, name: 'Cliente A2 Excedente' }),
  /Limite de empresas da revenda atingido/,
  'Limite de carteira da revenda deve ser respeitado'
);
console.log('  ✓ 2. Isolamento entre revendas e limite de carteira');

// 3. RBAC Deny-by-Default & MFA TOTP
assert.equal(hasPermission('operator', 'contacts.read'), true);
assert.equal(hasPermission('operator', 'tenant.settings.manage'), false, 'Operador não acessa config administrativa');
assert.equal(hasPermission('operator', 'platform.tenants.manage'), false);
assert.equal(hasPermission('unknown_role', 'contacts.read'), false, 'Deny-by-default para papel desconhecido');
assert.equal(hasPermission('mega_admin', 'platform.providers.manage'), true);

const totpSecret = generateTotpSecret();
const code = generateTotpCode(totpSecret);
assert.equal(verifyTotpCode(totpSecret, code), true, 'Código TOTP válido deve passar');
assert.equal(verifyTotpCode(totpSecret, '000000'), false, 'Código TOTP inválido deve falhar');
assert.ok(buildTotpUri({ secret: totpSecret, email: 'mega@zapflow.io' }).startsWith('otpauth://totp/'));
console.log('  ✓ 3. RBAC deny-by-default e MFA TOTP (RFC 6238)');

// 4. Secret Redaction in Audit Logs
const auditId = logSaasAudit({
  tenantId: tenantA.id,
  actorUserId: userA.id,
  action: 'test.secret_check',
  resource: 'credentials',
  metadata: { apiKey: 'sk-super-secret-123', token: 'zfw_secret_abc', safeField: 'visible' },
});
const auditRow = db.prepare('SELECT metadata_json FROM saas_audit_logs WHERE id = ?').get(auditId);
assert.equal(auditRow.metadata_json.includes('sk-super-secret-123'), false, 'apiKey NÃO pode aparecer nos logs');
assert.equal(auditRow.metadata_json.includes('zfw_secret_abc'), false, 'token NÃO pode aparecer nos logs');
assert.equal(auditRow.metadata_json.includes('visible'), true);
console.log('  ✓ 4. Redação automática de credenciais nos logs de auditoria');

// 5. White Label Domain Verification (Anti-Domain-Takeover)
const dom = registerCustomDomain({ tenantId: tenantA.id, domain: 'crm.empresa-alpha.com.br', domainType: 'tenant' });
assert.equal(await resolveVerifiedDomainBranding('crm.empresa-alpha.com.br'), null, 'Domínio não verificado NÃO pode ser usado');
assert.throws(() => verifyCustomDomain(dom.id, 'wrong-token'));
verifyCustomDomain(dom.id, dom.verificationToken);
const resolvedBrand = await resolveVerifiedDomainBranding('crm.empresa-alpha.com.br');
assert.equal(resolvedBrand?.verified, true);
assert.equal(resolvedBrand?.tenantId, tenantA.id);
console.log('  ✓ 5. White Label: bloqueio de domínio não verificado e verificação DNS TXT');

// 6. Billing Idempotency & Data Preservation on Cancellation
const subA = createSubscriptionForTenant({ tenantId: tenantA.id, planId: 'plan_pro', status: 'trialing' });
const wh1 = processBillingWebhook({
  gateway: 'asaas',
  externalEventId: 'evt_asaas_001',
  eventType: 'PAYMENT_CONFIRMED',
  payload: { invoiceId: subA.invoiceId, amountCents: 49900, method: 'pix' },
});
const wh2 = processBillingWebhook({
  gateway: 'asaas',
  externalEventId: 'evt_asaas_001',
  eventType: 'PAYMENT_CONFIRMED',
  payload: { invoiceId: subA.invoiceId, amountCents: 49900, method: 'pix' },
});
assert.equal(wh1.duplicate, false);
assert.equal(wh2.duplicate, true, 'Webhook financeiro duplicado NÃO duplica pagamento');
const payCount = db.prepare('SELECT COUNT(*) as c FROM saas_payments WHERE invoice_id = ?').get(subA.invoiceId).c;
assert.equal(payCount, 1);

// Cancel subscription -> data MUST remain intact
db.prepare("INSERT INTO contacts (id, tenant_id, name, phone, created_at) VALUES (?, ?, 'Lead Preservado', '5511977770099', ?)").run(
  'cnt_keep_1',
  tenantA.id,
  new Date().toISOString()
);
cancelSubscription(tenantA.id, userA.id);
const stillThere = db.prepare('SELECT id FROM contacts WHERE id = ? AND tenant_id = ?').get('cnt_keep_1', tenantA.id);
assert.ok(stillThere, 'Cancelamento de assinatura NUNCA deve apagar dados do cliente');
// Reactivate tenantA for WhatsApp tests
db.prepare("UPDATE saas_subscriptions SET status = 'active' WHERE tenant_id = ?").run(tenantA.id);
console.log('  ✓ 6. Idempotência de webhook financeiro e preservação de dados no cancelamento');

// 7. Tenant-Scoped MCP Token Isolation
const mcpKeyA = await createTenantApiKey({ tenantId: tenantA.id, name: 'MCP Alpha', keyType: 'mcp', scopes: ['read'] });
const verifiedMcp = await verifyTenantApiKey(mcpKeyA.rawKey, 'mcp');
assert.equal(verifiedMcp?.tenantId, tenantA.id);
assert.notEqual(verifiedMcp?.tenantId, tenantB.id);
console.log('  ✓ 7. Isolamento de chave MCP por tenant');

// 8. Baileys Distributed Fencing Lock & Legacy Migration
const lease1 = acquireSessionLease({ instanceId: 'inst_lock_1', tenantId: tenantA.id, workerId: 'worker-A', ttlMs: 30_000, nowMs: 1000 });
const leaseConflict = acquireSessionLease({ instanceId: 'inst_lock_1', tenantId: tenantA.id, workerId: 'worker-B', ttlMs: 30_000, nowMs: 5000 });
assert.equal(lease1.acquired, true);
assert.equal(leaseConflict.acquired, false, 'Dois workers NÃO podem assumir a mesma sessão Baileys simultaneamente');
const leaseTakeover = acquireSessionLease({ instanceId: 'inst_lock_1', tenantId: tenantA.id, workerId: 'worker-B', ttlMs: 30_000, nowMs: 40_000 });
assert.equal(leaseTakeover.acquired, true);
assert.equal(leaseTakeover.fencingToken, 2, 'Fencing token deve incrementar após expiração');
releaseSessionLease({ instanceId: 'inst_lock_1', workerId: 'worker-B' });

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zapflow-baileys-test-'));
const legacyDir = path.join(tmpDir, 'legacy');
fs.mkdirSync(legacyDir, { recursive: true });
fs.writeFileSync(path.join(legacyDir, 'creds.json'), JSON.stringify({ me: { id: '5511999999999@s.whatsapp.net' } }));
const bMgr = new BaileysSessionManager({ workerId: 'test-worker-1', sessionsRoot: path.join(tmpDir, 'sessions') });
const migRes = bMgr.migrateLegacySession(tenantA.id, 'inst_migrated', legacyDir);
assert.equal(migRes.migrated, true);
assert.equal(bMgr.hasSavedSession(tenantA.id, 'inst_migrated'), true);
fs.rmSync(tmpDir, { recursive: true, force: true });
console.log('  ✓ 8. Baileys: fencing lock exclusivo entre workers e migração de sessão legada');

// 9. WhatsApp Multiprovider: Baileys + WAHA + Meta simultaneously in SAME tenant + Independence!
const sentCalls = [];
const mockFetch = async (url, opts) => {
  sentCalls.push({ url: String(url), body: opts?.body ? JSON.parse(opts.body) : null });
  if (String(url).includes('waha-down.local')) throw new Error('ECONNREFUSED WAHA offline');
  return {
    ok: true,
    status: 200,
    json: async () => ({ id: 'ext_msg_123', messages: [{ id: 'wamid.meta.123' }] }),
  };
};

// Mock connected Baileys session in manager (independent of WAHA)
const baileysMgr = new BaileysSessionManager({ workerId: 'baileys-worker-test' });
const pm = new WhatsAppProviderManager({
  baileys: new BaileysProviderAdapter({ manager: baileysMgr }),
  waha: new WahaProviderAdapter({ fetchImpl: mockFetch }),
  meta: new MetaProviderAdapter({ fetchImpl: mockFetch }),
});

const instBaileys = pm.createInstance({ tenantId: tenantA.id, name: 'Comercial Baileys', provider: 'baileys' });
const instWaha = pm.createInstance({
  tenantId: tenantA.id,
  name: 'Suporte WAHA',
  provider: 'waha',
  credentials: { baseUrl: 'http://waha-ok.local:3000', apiKey: 'secret-waha-key' },
});
const instMeta = pm.createInstance({
  tenantId: tenantA.id,
  name: 'Marketing Meta',
  provider: 'meta',
  credentials: { phoneNumberId: '123456789', token: 'EAAG_META_TOKEN' },
});

// Simulate connected Baileys socket for instBaileys
baileysMgr.sessions.set(instBaileys.id, {
  tenantId: tenantA.id,
  instanceId: instBaileys.id,
  status: 'CONNECTED',
  rawStatus: 'open',
  sentIds: new Set(),
  sock: {
    sendMessage: async (jid, content) => {
      sentCalls.push({ url: 'baileys://native', jid, content });
      return { key: { id: 'baileys_msg_1' } };
    },
  },
});

const rBaileys = await pm.sendText({ tenantId: tenantA.id, instanceId: instBaileys.id, phone: '5511988887777', text: 'Olá via Baileys' });
const rWaha = await pm.sendText({ tenantId: tenantA.id, instanceId: instWaha.id, phone: '5511988887777', text: 'Olá via WAHA' });
const rMeta = await pm.sendText({ tenantId: tenantA.id, instanceId: instMeta.id, phone: '5511988887777', text: 'Olá via Meta' });

assert.equal(rBaileys.sent, true);
assert.equal(rBaileys.provider, 'baileys');
assert.equal(rWaha.sent, true);
assert.equal(rWaha.provider, 'waha');
assert.equal(rMeta.sent, true);
assert.equal(rMeta.provider, 'meta');

// Cross-tenant send MUST fail
const rCross = await pm.sendText({ tenantId: tenantB.id, instanceId: instBaileys.id, phone: '5511988887777', text: 'Hack' });
assert.equal(rCross.sent, false, 'Tenant B não pode enviar pela instância do Tenant A');

// WAHA failure does NOT break Baileys
const instWahaDown = pm.createInstance({
  tenantId: tenantA.id,
  name: 'WAHA Offline',
  provider: 'waha',
  credentials: { baseUrl: 'http://waha-down.local:3000' },
});
const rFailWaha = await pm.sendText({ tenantId: tenantA.id, instanceId: instWahaDown.id, phone: '5511988887777', text: 'Teste' });
assert.equal(rFailWaha.sent, false);
const rBaileysStillOk = await pm.sendText({ tenantId: tenantA.id, instanceId: instBaileys.id, phone: '5511988887777', text: 'Baileys firme!' });
assert.equal(rBaileysStillOk.sent, true, 'Falha no WAHA NÃO interrompe Baileys nativo');

// Deleting one instance does NOT affect others
await pm.deleteInstance(tenantA.id, instWahaDown.id);
assert.ok(pm.getInstanceForTenant(tenantA.id, instBaileys.id));
assert.ok(pm.getInstanceForTenant(tenantA.id, instWaha.id));
assert.ok(pm.getInstanceForTenant(tenantA.id, instMeta.id));

// Disabling WAHA for new connections blocks new WAHA instances without deleting existing ones, while Baileys still works!
updatePlatformProviderPolicy('waha', { allowNewConnections: false });
assert.throws(() => pm.createInstance({ tenantId: tenantA.id, name: 'WAHA Bloqueado', provider: 'waha' }), /não está habilitado/);
assert.ok(pm.getInstanceForTenant(tenantA.id, instWaha.id), 'Desabilitar provedor não apaga instâncias existentes');
const instBaileys2 = pm.createInstance({ tenantId: tenantA.id, name: 'Baileys sem WAHA', provider: 'baileys' });
assert.equal(instBaileys2.provider, 'baileys');
updatePlatformProviderPolicy('waha', { allowNewConnections: true });

// Per-instance webhook deduplication & tenant resolution
const whInbound1 = await pm.processInstanceWebhook({
  instanceId: instWaha.id,
  body: { event: 'message', session: instWaha.external_session_id, payload: { id: 'waha_m1', from: '5511912345678@c.us', fromMe: false, body: 'Oi!' } },
});
const whInbound2 = await pm.processInstanceWebhook({
  instanceId: instWaha.id,
  body: { event: 'message', session: instWaha.external_session_id, payload: { id: 'waha_m1', from: '5511912345678@c.us', fromMe: false, body: 'Oi!' } },
});
assert.equal(whInbound1.tenantId, tenantA.id);
assert.equal(whInbound1.messages.length, 1);
assert.equal(whInbound2.messages.length, 0);
assert.equal(whInbound2.duplicates, 1, 'Webhook duplicado NÃO duplica mensagem');

// Explicit provider migration requires confirmation & preserves history
await assert.rejects(
  () => pm.migrateInstanceProvider({ tenantId: tenantA.id, instanceId: instBaileys2.id, targetProvider: 'waha', confirmRePairing: false }),
  /confirmação explícita/
);
const migProv = await pm.migrateInstanceProvider({
  tenantId: tenantA.id,
  instanceId: instBaileys2.id,
  targetProvider: 'waha',
  confirmRePairing: true,
});
assert.equal(migProv.migrated, true);
assert.equal(migProv.historyPreserved, true);
console.log('  ✓ 9. WhatsApp Multiprovider: Baileys + WAHA + Meta simultâneos, independência, webhooks, limites e migração');

// 10. Workflow Engine Idempotency & Instance Routing
const wfRes1 = await executeWorkflow({
  tenantId: tenantA.id,
  workflowId: 'wf_test_1',
  nodes: [{ id: 'n1', type: 'whatsapp_send', data: { instanceId: instBaileys.id, phone: '5511988887777', text: 'Follow-up automático' } }],
  idempotencyKey: 'idem_wf_001',
  providerManager: pm,
});
const wfRes2 = await executeWorkflow({
  tenantId: tenantA.id,
  workflowId: 'wf_test_1',
  nodes: [{ id: 'n1', type: 'whatsapp_send', data: { instanceId: instBaileys.id, phone: '5511988887777', text: 'Follow-up automático' } }],
  idempotencyKey: 'idem_wf_001',
  providerManager: pm,
});
assert.equal(wfRes1.ok, true);
assert.equal(wfRes1.idempotentReplay, false);
assert.equal(wfRes2.idempotentReplay, true, 'Reprocessamento de workflow NÃO duplica efeitos');
console.log('  ✓ 10. Workflow Engine: roteamento por instância autorizada e idempotência');

// 11. Omnichannel Inbox Distribution & SLA
const a1 = pickAssigneeForDepartment({ tenantId: tenantA.id, departmentId: 'dep_sales', mode: 'round_robin', candidateUserIds: ['u1', 'u2'] });
const a2 = pickAssigneeForDepartment({ tenantId: tenantA.id, departmentId: 'dep_sales', mode: 'round_robin', candidateUserIds: ['u1', 'u2'] });
assert.notEqual(a1, a2, 'Round-robin deve alternar atendentes');
createConversation({ tenantId: tenantA.id, contactId: 'cnt_keep_1', instanceId: instBaileys.id, assignedUserId: a1, slaFirstResponseSec: -10 });
const convsA = listTenantConversations(tenantA.id);
const convsB = listTenantConversations(tenantB.id);
assert.equal(convsA.length, 1);
assert.equal(convsA[0].slaBreached, true, 'SLA vencido detectado');
assert.equal(convsB.length, 0, 'Conversas isoladas por tenant');
console.log('  ✓ 11. Inbox Omnichannel: distribuição round-robin, SLA e isolamento por tenant');

// 12. Mega Admin Dashboard Real Metrics
const megaDash = computeMegaAdminDashboard();
assert.ok(megaDash.tenants.total >= 3);
assert.ok(megaDash.whatsapp.baileys >= 1);
assert.ok(megaDash.whatsapp.waha >= 1);
assert.ok(megaDash.whatsapp.meta >= 1);
console.log('  ✓ 12. Mega Admin Dashboard: métricas reais por provedor e assinaturas');

// 13. SQLite -> PostgreSQL Idempotent Migrator Dry-Run
const migTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zapflow-mig-'));
const srcSqlite = path.join(migTmp, 'legacy.sqlite');
const srcDb = new DatabaseSync(srcSqlite);
srcDb.exec(`
  CREATE TABLE contacts (id TEXT PRIMARY KEY, name TEXT, phone TEXT, stage TEXT, niche TEXT, deal_value REAL, dossier_json TEXT, last_message_at TEXT, created_at TEXT);
  CREATE TABLE messages (id TEXT PRIMARY KEY, contact_id TEXT, sender TEXT, agent_name TEXT, body TEXT, meta_json TEXT, created_at TEXT);
  CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, role TEXT, niche TEXT, system_prompt TEXT, tools_json TEXT, skills_json TEXT, active INTEGER, created_at TEXT);
  CREATE TABLE workflows (id TEXT PRIMARY KEY, name TEXT, description TEXT, nodes_json TEXT, edges_json TEXT, active INTEGER, updated_at TEXT);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE auth_users (id TEXT PRIMARY KEY, name TEXT, email TEXT, role TEXT, password_hash TEXT, created_at TEXT, updated_at TEXT);
`);
srcDb.prepare("INSERT INTO contacts VALUES ('c1','Maria','(11) 99999-1111','novo','geral',150.5,'{}',NULL,'2026-01-01T00:00:00Z')").run();
srcDb.prepare("INSERT INTO contacts VALUES ('c2','Maria Dup','11999991111','novo','geral',0,'{}',NULL,'2026-01-01T00:00:00Z')").run();
srcDb.prepare("INSERT INTO messages VALUES ('m1','c1','client',NULL,'Oi','{}','2026-01-01T00:01:00Z')").run();
srcDb.close();

const { report, migrationSql, rollbackSql } = runSqliteToPostgresMigration({ sqlite: srcSqlite, dryRun: true });
assert.equal(report.reconciliation.valid, true);
assert.equal(report.counts.contacts.source, 2);
assert.equal(report.counts.contacts.migrated, 1);
assert.equal(report.duplicates.contactsByPhone.length, 1, 'Migrador detecta duplicidade por telefone normalizado');
assert.ok(migrationSql.includes('ON CONFLICT (tenant_id, normalized_phone) DO NOTHING'));
assert.ok(rollbackSql.includes('DELETE FROM tenants WHERE id ='));
fs.rmSync(migTmp, { recursive: true, force: true });
console.log('  ✓ 13. Migrador SQLite -> PostgreSQL: dry-run, deduplicação, reconciliação e rollback');

// 14. RAG Knowledge Base Tenant Isolation & Deletion Invalidation
const docA = indexKnowledgeDocument({
  tenantId: tenantA.id,
  title: 'Tabela Secreta Alpha',
  content: 'Desconto especial corporativo Alpha de 35% para plano anual.',
});
const docB = indexKnowledgeDocument({
  tenantId: tenantB.id,
  title: 'Política Beta',
  content: 'Frete grátis Beta acima de 200 reais.',
});
const hitsA = searchKnowledgeBase({ tenantId: tenantA.id, query: 'desconto corporativo alpha' });
const crossHitsB = searchKnowledgeBase({ tenantId: tenantB.id, query: 'desconto corporativo alpha' });
assert.equal(hitsA.length, 1);
assert.equal(hitsA[0].documentId, docA.documentId);
assert.equal(crossHitsB.some((h) => h.documentId === docA.documentId), false, 'Empresa B NÃO pode acessar embeddings da Empresa A');
deleteKnowledgeDocument({ tenantId: tenantA.id, documentId: docA.documentId });
assert.equal(searchKnowledgeBase({ tenantId: tenantA.id, query: 'desconto corporativo' }).length, 0, 'Exclusão invalida chunks/embeddings');
assert.ok(docB.documentId);
console.log('  ✓ 14. RAG & Embeddings: isolamento estrito por tenant e invalidação na exclusão');

// 15. Agent Tool Policy Guard (RBAC, Approval & SQL/Shell Blocking)
assert.equal(executeAgentToolSafely({ tenantId: tenantA.id, actorRole: 'operator', toolName: 'exec_sql' }).allowed, false);
assert.equal(executeAgentToolSafely({ tenantId: tenantA.id, actorRole: 'operator', toolName: 'delete_contact' }).code, 'FORBIDDEN_PERMISSION');
assert.equal(executeAgentToolSafely({ tenantId: tenantA.id, actorRole: 'tenant_admin', toolName: 'create_charge', approved: false }).code, 'APPROVAL_REQUIRED');
assert.equal(executeAgentToolSafely({ tenantId: tenantA.id, actorRole: 'tenant_admin', toolName: 'create_charge', approved: true }).allowed, true);
console.log('  ✓ 15. Agent Tool Policy Guard: bloqueio de SQL/shell, RBAC e aprovação para ações sensíveis');

// 16. Durable Queue Persistence, Idempotency & Dead-Letter Queue (DLQ)
const qm = new DurableQueueManager();
let ranCount = 0;
qm.registerHandler('test-q', async (job) => {
  ranCount += 1;
  if (job.payload.shouldFail) throw new Error('falha proposital');
});
const q1 = qm.enqueue({ queueName: 'test-q', tenantId: tenantA.id, jobName: 'send', payload: { ok: true }, idempotencyKey: 'q_idem_1' });
const qDup = qm.enqueue({ queueName: 'test-q', tenantId: tenantA.id, jobName: 'send', payload: { ok: true }, idempotencyKey: 'q_idem_1' });
assert.equal(q1.enqueued, true);
assert.equal(qDup.duplicate, true);
const proc1 = await qm.processPending('test-q');
assert.equal(proc1.succeeded, 1);
assert.equal(ranCount, 1);
qm.enqueue({ queueName: 'test-q', tenantId: tenantA.id, jobName: 'fail', payload: { shouldFail: true }, maxAttempts: 1 });
const procFail = await qm.processPending('test-q');
assert.equal(procFail.failed, 1);
assert.ok(qm.getQueueStats().dlqCount >= 1, 'Job esgotado deve ir para DLQ');
console.log('  ✓ 16. Filas persistentes: sobrevivência em banco, idempotência e Dead-Letter Queue');

// 17. Distributed Scheduler Leader Lock (No Duplicate Cron Execution)
assert.equal(acquireSchedulerLock('cron_billing', 'replica-1', 30_000, 1000), true);
assert.equal(acquireSchedulerLock('cron_billing', 'replica-2', 30_000, 5000), false, 'Segunda réplica NÃO executa tarefa duplicada');
assert.equal(acquireSchedulerLock('cron_billing', 'replica-2', 30_000, 40_000), true, 'Assume após expiração do lease');
console.log('  ✓ 17. Scheduler distribuído: leader lock impedindo duplicação entre réplicas');

// 18. Outbound Webhooks SSRF Guard & HMAC Signature + Notifications Deduplication
assert.equal(isSafeWebhookUrl('http://127.0.0.1:8080/admin'), false, 'SSRF: bloqueia loopback');
assert.equal(isSafeWebhookUrl('http://169.254.169.254/latest/meta-data'), false, 'SSRF: bloqueia metadata cloud');
assert.equal(isSafeWebhookUrl('http://10.0.0.5/internal'), false, 'SSRF: bloqueia rede privada');
assert.equal(isSafeWebhookUrl('https://hooks.cliente.com.br/zapflow'), true);
assert.throws(() => registerOutboundWebhook({ tenantId: tenantA.id, name: 'Bad', url: 'http://localhost:3000/x' }), /SSRF/);
const sig = signWebhookPayload('whsec_test', '1700000000', '{"event":"deal.won"}');
assert.ok(sig.startsWith('sha256='));

const n1 = createNotification({ tenantId: tenantA.id, eventType: 'sla.breached', title: 'SLA vencido', body: 'Conversa #1', dedupKey: 'sla:conv1' });
const n2 = createNotification({ tenantId: tenantA.id, eventType: 'sla.breached', title: 'SLA vencido', body: 'Conversa #1', dedupKey: 'sla:conv1' });
assert.equal(n1.created, true);
assert.equal(n2.duplicate, true, 'Notificação duplicada evitada');
console.log('  ✓ 18. Webhooks Outbound (SSRF + HMAC) e Central de Notificações deduplicada');

// 19. Asaas Payment Gateway Token Validation & Charge Contract
const asaas = new AsaasPaymentGateway({ apiKey: 'test_key', webhookToken: 'asaas_wh_secret', env: 'sandbox', fetchImpl: async () => ({ ok: true, json: async () => ({ id: 'pay_asaas_1', status: 'PENDING', invoiceUrl: 'https://sandbox.asaas.com/i/1' }) }) });
assert.equal(asaas.verifyWebhookToken('asaas_wh_secret'), true);
assert.equal(asaas.verifyWebhookToken('wrong'), false);
const chg = await asaas.createCharge({ customerId: 'cus_1', billingType: 'PIX', valueCents: 19900, dueDate: '2026-12-31', description: 'Plano Starter' });
assert.equal(chg.externalPaymentId, 'pay_asaas_1');
console.log('  ✓ 19. Gateway Asaas: validação de token webhook e criação de cobrança Pix');

console.log('\n✅ TODOS OS 19 GRUPOS DE TESTES SAAS 360° & WHATSAPP MULTIPROVIDER PASSARAM!');
