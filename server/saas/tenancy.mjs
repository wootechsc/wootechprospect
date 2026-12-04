import crypto from 'node:crypto';
import { db, uid } from '../db.mjs';
import { isPostgresBackend } from '../../packages/database/config.mjs';
import {
  DEFAULT_TENANT_ID as PG_DEFAULT_TENANT_ID,
  ensureDefaultTenant as pgEnsureDefaultTenant,
  logSaasAudit as pgLogSaasAudit,
  createTenant as pgCreateTenant,
  getTenantById as pgGetTenantById,
  addTenantMembership as pgAddTenantMembership,
  getUserMemberships as pgGetUserMemberships,
  hasActiveSupportAccess as pgHasActiveSupportAccess,
  resolveAuthorizedTenant as pgResolveAuthorizedTenant,
  resolveVerifiedDomainBranding as pgResolveVerifiedDomainBranding,
  createTenantApiKey as pgCreateTenantApiKey,
  verifyTenantApiKey as pgVerifyTenantApiKey,
} from '../../packages/database/postgres-repositories/tenancy-repository.mjs';

export const DEFAULT_TENANT_ID = isPostgresBackend() ? PG_DEFAULT_TENANT_ID : 'ten_default';

// ----------------------------------------------------------------------------
// Initialize SaaS Multi-Tenant Schema in Runtime DB (idempotent & safe)
// ----------------------------------------------------------------------------
if (!isPostgresBackend()) db.exec(`
  CREATE TABLE IF NOT EXISTS resellers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active',
    billing_model TEXT NOT NULL DEFAULT 'subscription',
    billing_mode TEXT NOT NULL DEFAULT 'centralized',
    commission_rate_bps INTEGER NOT NULL DEFAULT 2000,
    max_tenants INTEGER NOT NULL DEFAULT 50,
    max_users INTEGER NOT NULL DEFAULT 500,
    max_whatsapp_instances INTEGER NOT NULL DEFAULT 100,
    allowed_providers_json TEXT NOT NULL DEFAULT '["baileys","waha","meta"]',
    branding_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY,
    reseller_id TEXT,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    segment TEXT NOT NULL DEFAULT 'geral',
    status TEXT NOT NULL DEFAULT 'active',
    timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
    branding_json TEXT NOT NULL DEFAULT '{}',
    scheduled_deletion_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tenant_settings (
    tenant_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, key)
  );

  CREATE TABLE IF NOT EXISTS tenant_memberships (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'operator',
    scope TEXT NOT NULL DEFAULT 'tenant',
    department_id TEXT,
    team_id TEXT,
    unit_id TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    UNIQUE (tenant_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS tenant_domains (
    id TEXT PRIMARY KEY,
    tenant_id TEXT,
    reseller_id TEXT,
    domain TEXT NOT NULL UNIQUE,
    domain_type TEXT NOT NULL DEFAULT 'tenant',
    verification_token TEXT NOT NULL,
    verified INTEGER NOT NULL DEFAULT 0,
    verified_at TEXT,
    ssl_status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tenant_features (
    tenant_id TEXT NOT NULL,
    feature_key TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    config_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, feature_key)
  );

  CREATE TABLE IF NOT EXISTS tenant_limits (
    tenant_id TEXT NOT NULL,
    limit_key TEXT NOT NULL,
    limit_value INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, limit_key)
  );

  CREATE TABLE IF NOT EXISTS tenant_secrets (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    secret_key TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    key_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (tenant_id, secret_key)
  );

  CREATE TABLE IF NOT EXISTS tenant_usage (
    tenant_id TEXT NOT NULL,
    period_ym TEXT NOT NULL,
    metric_key TEXT NOT NULL,
    value_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, period_ym, metric_key)
  );

  CREATE TABLE IF NOT EXISTS tenant_units (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    name TEXT NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tenant_departments (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    unit_id TEXT,
    name TEXT NOT NULL,
    distribution_mode TEXT NOT NULL DEFAULT 'round_robin',
    sla_first_response_sec INTEGER NOT NULL DEFAULT 300,
    sla_resolution_sec INTEGER NOT NULL DEFAULT 3600,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tenant_teams (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    department_id TEXT,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tenant_invitations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    email TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'operator',
    token_hash TEXT NOT NULL UNIQUE,
    invited_by TEXT,
    expires_at TEXT NOT NULL,
    accepted_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS support_access_sessions (
    id TEXT PRIMARY KEY,
    actor_user_id TEXT NOT NULL,
    target_tenant_id TEXT NOT NULL,
    justification TEXT NOT NULL,
    approved_by_tenant_user_id TEXT,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS saas_audit_logs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT,
    actor_user_id TEXT,
    action TEXT NOT NULL,
    resource TEXT NOT NULL,
    resource_id TEXT,
    result TEXT NOT NULL DEFAULT 'ok',
    correlation_id TEXT,
    ip TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tenant_api_keys (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    name TEXT NOT NULL,
    key_type TEXT NOT NULL DEFAULT 'api',
    prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    scopes_json TEXT NOT NULL DEFAULT '["read"]',
    active INTEGER NOT NULL DEFAULT 1,
    expires_at TEXT,
    last_used_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_memberships_user ON tenant_memberships(user_id, status);
  CREATE INDEX IF NOT EXISTS idx_memberships_tenant ON tenant_memberships(tenant_id, status);
  CREATE INDEX IF NOT EXISTS idx_saas_audit_tenant ON saas_audit_logs(tenant_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_tenant_api_keys_tenant ON tenant_api_keys(tenant_id, active);
`);

// Safe additive columns on legacy tables for backwards-compatible multi-tenancy
const LEGACY_TENANT_TABLES = [
  'contacts',
  'messages',
  'agents',
  'workflows',
  'products',
  'proposals',
  'meetings',
  'orders',
  'expenses',
];
if (!isPostgresBackend()) for (const tbl of LEGACY_TENANT_TABLES) {
  try {
    db.exec(`ALTER TABLE ${tbl} ADD COLUMN tenant_id TEXT NOT NULL DEFAULT '${DEFAULT_TENANT_ID}'`);
  } catch {}
}

// Add SaaS role/status/MFA columns to auth_users safely
if (!isPostgresBackend()) for (const ddl of [
  "ALTER TABLE auth_users ADD COLUMN platform_role TEXT NOT NULL DEFAULT 'user'",
  'ALTER TABLE auth_users ADD COLUMN reseller_id TEXT',
  "ALTER TABLE auth_users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'",
  'ALTER TABLE auth_users ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE auth_users ADD COLUMN mfa_secret_enc TEXT',
]) {
  try {
    db.exec(ddl);
  } catch {}
}

// Seed default legacy tenant
export async function ensureDefaultTenant() {
  if (isPostgresBackend()) return pgEnsureDefaultTenant();
  const existing = db.prepare('SELECT id FROM tenants WHERE id = ?').get(DEFAULT_TENANT_ID);
  if (!existing) {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO tenants (id, name, slug, segment, status, timezone, branding_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      DEFAULT_TENANT_ID,
      'Minha Empresa',
      'default',
      'geral',
      'active',
      'America/Sao_Paulo',
      JSON.stringify({
        brandName: 'ZapFlow OS',
        primaryColor: '#EA580C',
        backgroundColor: '#FFFFFF',
        darkModeEnabled: true,
      }),
      now,
      now
    );
  }
}
if (!isPostgresBackend()) ensureDefaultTenant();

// ----------------------------------------------------------------------------
// Secret Redaction for Audit Logs (NEVER leak credentials into logs)
// ----------------------------------------------------------------------------
const SENSITIVE_KEY_RE = /(password|secret|token|apikey|api_key|authorization|cookie|private|credential|mfa_secret|signal_key)/i;

export function redactSensitiveData(value, depth = 0) {
  if (depth > 6) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    // Redact Bearer / zfw_ / zwh_ / sk- / enc:v1 tokens if accidentally embedded
    if (/^(Bearer\s+|zfw_|zwh_|sk-|enc:v1:)/i.test(value)) return '[REDACTED]';
    return value.slice(0, 500);
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactSensitiveData(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveData(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function logSaasAudit({
  tenantId = null,
  actorUserId = null,
  action,
  resource,
  resourceId = null,
  result = 'ok',
  correlationId = null,
  ip = null,
  metadata = {},
}) {
  if (isPostgresBackend()) {
    pgLogSaasAudit({ tenantId, actorUserId, action, resource, resourceId, result, correlationId, ip, metadata }).catch(() => {});
    return undefined;
  }
  const safeMeta = redactSensitiveData(metadata);
  const id = uid('saud');
  db.prepare(
    `INSERT INTO saas_audit_logs
      (id, tenant_id, actor_user_id, action, resource, resource_id, result, correlation_id, ip, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    tenantId,
    actorUserId,
    String(action || 'unknown').slice(0, 120),
    String(resource || 'unknown').slice(0, 120),
    resourceId ? String(resourceId).slice(0, 120) : null,
    String(result || 'ok').slice(0, 40),
    correlationId || crypto.randomUUID(),
    ip ? String(ip).slice(0, 80) : null,
    JSON.stringify(safeMeta),
    new Date().toISOString()
  );
  return id;
}

// ----------------------------------------------------------------------------
// Tenant Management Helpers
// ----------------------------------------------------------------------------
export async function createTenant({
  id = uid('ten'),
  name,
  slug,
  segment = 'geral',
  resellerId = null,
  status = 'active',
  timezone = 'America/Sao_Paulo',
  branding = {},
}) {
  if (isPostgresBackend()) return pgCreateTenant({ id, name, slug, segment, resellerId, status, timezone, branding });
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Nome da empresa é obrigatório.');
  const cleanSlug =
    String(slug || cleanName)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || id;

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO tenants (id, reseller_id, name, slug, segment, status, timezone, branding_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    resellerId,
    cleanName,
    cleanSlug,
    String(segment || 'geral'),
    status,
    timezone,
    JSON.stringify({
      brandName: cleanName,
      primaryColor: '#EA580C',
      backgroundColor: '#FFFFFF',
      ...branding,
    }),
    now,
    now
  );
  return getTenantById(id);
}

export async function getTenantById(tenantId) {
  if (isPostgresBackend()) return pgGetTenantById(tenantId);
  const row = db.prepare('SELECT * FROM tenants WHERE id = ?').get(tenantId);
  if (!row) return null;
  return {
    ...row,
    branding: JSON.parse(row.branding_json || '{}'),
  };
}

export async function addTenantMembership({
  tenantId,
  userId,
  role = 'operator',
  scope = 'tenant',
  departmentId = null,
  teamId = null,
  unitId = null,
  status = 'active',
}) {
  if (isPostgresBackend()) {
    return pgAddTenantMembership({ tenantId, userId, role, scope, departmentId, teamId, unitId, status });
  }
  const id = uid('mem');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO tenant_memberships (id, tenant_id, user_id, role, scope, department_id, team_id, unit_id, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tenant_id, user_id) DO UPDATE SET role = excluded.role, scope = excluded.scope, status = excluded.status`
  ).run(id, tenantId, userId, role, scope, departmentId, teamId, unitId, status, now);
  return db.prepare('SELECT * FROM tenant_memberships WHERE tenant_id = ? AND user_id = ?').get(tenantId, userId);
}

export async function getUserMemberships(userId) {
  if (isPostgresBackend()) return pgGetUserMemberships(userId);
  return db
    .prepare(
      `SELECT m.*, t.name as tenant_name, t.slug as tenant_slug, t.status as tenant_status, t.reseller_id
       FROM tenant_memberships m
       JOIN tenants t ON t.id = m.tenant_id
       WHERE m.user_id = ? AND m.status = 'active'`
    )
    .all(userId);
}

export async function hasActiveSupportAccess(actorUserId, targetTenantId) {
  if (isPostgresBackend()) return pgHasActiveSupportAccess(actorUserId, targetTenantId);
  const now = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT id FROM support_access_sessions
       WHERE actor_user_id = ? AND target_tenant_id = ? AND revoked_at IS NULL AND expires_at > ?
       LIMIT 1`
    )
    .get(actorUserId, targetTenantId, now);
  return Boolean(row);
}

/**
 * Resolves and validates whether `user` is authorized to act in `requestedTenantId`.
 * NEVER trusts a client-supplied tenant_id without verifying membership, reseller ownership,
 * or active audited support access.
 */
export async function resolveAuthorizedTenant(user, requestedTenantId = null) {
  if (isPostgresBackend()) return pgResolveAuthorizedTenant(user, requestedTenantId);
  if (!user) return { ok: false, status: 401, error: 'Autenticação necessária.' };
  if (user.status === 'suspended' || user.status === 'blocked') {
    return { ok: false, status: 403, error: 'Usuário suspenso ou bloqueado.' };
  }

  const memberships = await getUserMemberships(user.id);
  const targetId = requestedTenantId || memberships[0]?.tenant_id || DEFAULT_TENANT_ID;
  const tenant = await getTenantById(targetId);
  if (!tenant) {
    return { ok: false, status: 404, error: 'Empresa não encontrada.' };
  }

  // Check explicit membership first
  const membership = memberships.find((m) => m.tenant_id === targetId);
  if (membership) {
    if (tenant.status === 'suspended' || tenant.status === 'canceled') {
      return { ok: false, status: 403, error: 'Assinatura da empresa suspensa.', code: 'TENANT_SUSPENDED', tenant };
    }
    return { ok: true, tenant, membership, accessMode: 'member' };
  }

  // Legacy admin compatibility: single-tenant admin user before memberships existed -> default tenant only
  if (targetId === DEFAULT_TENANT_ID && user.role === 'admin' && memberships.length === 0) {
    return {
      ok: true,
      tenant,
      membership: { tenant_id: DEFAULT_TENANT_ID, user_id: user.id, role: 'tenant_admin', scope: 'tenant', status: 'active' },
      accessMode: 'legacy_admin',
    };
  }

  // Reseller Super Admin can access tenants strictly within their own portfolio
  if (user.platform_role === 'reseller_admin' && user.reseller_id && tenant.reseller_id === user.reseller_id) {
    return {
      ok: true,
      tenant,
      membership: { tenant_id: targetId, user_id: user.id, role: 'reseller_admin', scope: 'reseller', status: 'active' },
      accessMode: 'reseller_portfolio',
    };
  }

  // Mega Admin requires explicit audited support_access_session to enter a client tenant's operational data
  if (user.platform_role === 'mega_admin' && (await hasActiveSupportAccess(user.id, targetId))) {
    return {
      ok: true,
      tenant,
      membership: { tenant_id: targetId, user_id: user.id, role: 'mega_admin', scope: 'platform', status: 'active' },
      accessMode: 'audited_support',
    };
  }

  return { ok: false, status: 403, error: 'Acesso negado à empresa solicitada.', code: 'TENANT_ACCESS_DENIED' };
}

/**
 * White Label domain resolution: ONLY returns branding for verified domains!
 * Prevents domain takeover and unverified Host header spoofing.
 */
export async function resolveVerifiedDomainBranding(rawHost) {
  if (isPostgresBackend()) return pgResolveVerifiedDomainBranding(rawHost);
  const host = String(rawHost || '')
    .toLowerCase()
    .split(':')[0]
    .trim();
  if (!host) return null;

  const dom = db.prepare('SELECT * FROM tenant_domains WHERE domain = ? AND verified = 1').get(host);
  if (!dom) return null;

  if (dom.tenant_id) {
    const tenant = await getTenantById(dom.tenant_id);
    if (!tenant || tenant.status === 'canceled') return null;
    return {
      verified: true,
      domain: dom.domain,
      domainType: dom.domain_type,
      tenantId: tenant.id,
      resellerId: tenant.reseller_id,
      branding: tenant.branding,
    };
  }

  if (dom.reseller_id) {
    const res = db.prepare('SELECT * FROM resellers WHERE id = ? AND status = ?').get(dom.reseller_id, 'active');
    if (!res) return null;
    return {
      verified: true,
      domain: dom.domain,
      domainType: dom.domain_type,
      tenantId: null,
      resellerId: res.id,
      branding: JSON.parse(res.branding_json || '{}'),
    };
  }

  return null;
}

export async function createTenantApiKey({ tenantId, name, keyType = 'api', scopes = ['read'], expiresAt = null }) {
  if (isPostgresBackend()) return pgCreateTenantApiKey({ tenantId, name, keyType, scopes, expiresAt });
  const prefix = keyType === 'mcp' ? 'zfm_' : 'zfk_';
  const raw = prefix + crypto.randomBytes(24).toString('hex');
  const keyHash = crypto.createHash('sha256').update(raw).digest('hex');
  const id = uid('key');
  db.prepare(
    `INSERT INTO tenant_api_keys (id, tenant_id, name, key_type, prefix, key_hash, scopes_json, active, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(id, tenantId, String(name || 'Chave').slice(0, 120), keyType, raw.slice(0, 10), keyHash, JSON.stringify(scopes), expiresAt, new Date().toISOString());
  return { id, tenantId, keyType, prefix: raw.slice(0, 10), rawKey: raw, scopes, expiresAt };
}

export async function verifyTenantApiKey(rawKey, expectedType = null) {
  if (isPostgresBackend()) return pgVerifyTenantApiKey(rawKey, expectedType);
  if (!rawKey || typeof rawKey !== 'string') return null;
  const keyHash = crypto.createHash('sha256').update(rawKey.trim()).digest('hex');
  const row = db.prepare('SELECT * FROM tenant_api_keys WHERE key_hash = ? AND active = 1').get(keyHash);
  if (!row) return null;
  if (expectedType && row.key_type !== expectedType) return null;
  if (row.expires_at && Date.parse(row.expires_at) < Date.now()) return null;
  db.prepare('UPDATE tenant_api_keys SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
  return {
    id: row.id,
    tenantId: row.tenant_id,
    keyType: row.key_type,
    scopes: JSON.parse(row.scopes_json || '[]'),
  };
}
