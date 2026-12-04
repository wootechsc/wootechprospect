import crypto from 'node:crypto';
import { query, queryOne, withTenantTransaction } from '../pg-pool.mjs';
import { jsonParam, parseJson, nowIso } from './_helpers.mjs';

export const DEFAULT_TENANT_ID = 'ten_default';

function mapTenant(row) {
  if (!row) return null;
  return { ...row, branding: parseJson(row.branding_json, {}) };
}

export async function getTenantById(tenantId) {
  return mapTenant(await queryOne('SELECT * FROM tenants WHERE id = $1', [tenantId]));
}

export async function listTenants({ status = null, limit = 200 } = {}) {
  const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 200));
  const rows = status
    ? await query('SELECT * FROM tenants WHERE status = $1 ORDER BY created_at DESC LIMIT $2', [status, safeLimit])
    : await query('SELECT * FROM tenants ORDER BY created_at DESC LIMIT $1', [safeLimit]);
  return rows.map(mapTenant);
}

export async function createTenant({
  id = `ten_${crypto.randomBytes(6).toString('hex')}`,
  name,
  slug,
  segment = 'geral',
  resellerId = null,
  status = 'active',
  timezone = 'America/Sao_Paulo',
  branding = {},
}) {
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
  await query(
    `INSERT INTO tenants (id, reseller_id, name, slug, segment, status, timezone, branding_json, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,NOW(),NOW())`,
    [id, resellerId, cleanName, cleanSlug, String(segment || 'geral'), status, timezone, JSON.stringify({ brandName: cleanName, primaryColor: '#EA580C', backgroundColor: '#FFFFFF', ...branding })]
  );
  return getTenantById(id);
}

export async function ensureDefaultTenant() {
  const existing = await getTenantById(DEFAULT_TENANT_ID);
  if (existing) return existing;
  return createTenant({
    id: DEFAULT_TENANT_ID,
    name: 'Minha Empresa',
    slug: 'default',
    branding: { brandName: 'ZapFlow OS', primaryColor: '#EA580C', backgroundColor: '#FFFFFF', darkModeEnabled: true },
  });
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
  const id = `mem_${crypto.randomBytes(6).toString('hex')}`;
  return withTenantTransaction(tenantId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, role, scope, department_id, team_id, unit_id, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
       ON CONFLICT (tenant_id, user_id)
       DO UPDATE SET role = EXCLUDED.role, scope = EXCLUDED.scope, status = EXCLUDED.status
       RETURNING *`,
      [id, tenantId, userId, role, scope, departmentId, teamId, unitId, status]
    );
    return rows[0];
  });
}

/** Cross-tenant lookup executed through a SECURITY DEFINER function (RLS-safe). */
export async function getUserMemberships(userId) {
  return query('SELECT * FROM app_user_memberships($1)', [userId]);
}

export async function hasActiveSupportAccess(actorUserId, targetTenantId) {
  const row = await queryOne(
    `SELECT id FROM support_access_sessions
     WHERE actor_user_id = $1 AND target_tenant_id = $2 AND revoked_at IS NULL AND expires_at > NOW()
     LIMIT 1`,
    [actorUserId, targetTenantId]
  );
  return Boolean(row);
}

/**
 * Async equivalent of the legacy `resolveAuthorizedTenant`. Never trusts a
 * client-supplied tenant id without verifying membership/reseller/support access.
 */
export async function resolveAuthorizedTenant(user, requestedTenantId = null) {
  if (!user) return { ok: false, status: 401, error: 'Autenticação necessária.' };
  if (user.status === 'suspended' || user.status === 'blocked') {
    return { ok: false, status: 403, error: 'Usuário suspenso ou bloqueado.' };
  }

  const memberships = await getUserMemberships(user.id);
  const targetId = requestedTenantId || memberships[0]?.tenant_id || DEFAULT_TENANT_ID;
  const tenant = await getTenantById(targetId);
  if (!tenant) return { ok: false, status: 404, error: 'Empresa não encontrada.' };

  const membership = memberships.find((m) => m.tenant_id === targetId);
  if (membership) {
    if (tenant.status === 'suspended' || tenant.status === 'canceled') {
      return { ok: false, status: 403, error: 'Assinatura da empresa suspensa.', code: 'TENANT_SUSPENDED', tenant };
    }
    return { ok: true, tenant, membership, accessMode: 'member' };
  }

  if (targetId === DEFAULT_TENANT_ID && user.role === 'admin' && memberships.length === 0) {
    return {
      ok: true,
      tenant,
      membership: { tenant_id: DEFAULT_TENANT_ID, user_id: user.id, role: 'tenant_admin', scope: 'tenant', status: 'active' },
      accessMode: 'legacy_admin',
    };
  }

  if (user.platform_role === 'reseller_admin' && user.reseller_id && tenant.reseller_id === user.reseller_id) {
    return {
      ok: true,
      tenant,
      membership: { tenant_id: targetId, user_id: user.id, role: 'reseller_admin', scope: 'reseller', status: 'active' },
      accessMode: 'reseller_portfolio',
    };
  }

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

/** White-label domain resolution: only verified domains are considered. */
export async function resolveVerifiedDomainBranding(rawHost) {
  const host = String(rawHost || '')
    .toLowerCase()
    .split(':')[0]
    .trim();
  if (!host) return null;
  const dom = await queryOne('SELECT * FROM tenant_domains WHERE domain = $1 AND verified = TRUE', [host]);
  if (!dom) return null;
  if (dom.tenant_id) {
    const tenant = await getTenantById(dom.tenant_id);
    if (!tenant || tenant.status === 'canceled') return null;
    return { verified: true, domain: dom.domain, domainType: dom.domain_type, tenantId: tenant.id, resellerId: tenant.reseller_id, branding: tenant.branding };
  }
  if (dom.reseller_id) {
    const res = await queryOne('SELECT * FROM resellers WHERE id = $1 AND status = $2', [dom.reseller_id, 'active']);
    if (!res) return null;
    return { verified: true, domain: dom.domain, domainType: dom.domain_type, tenantId: null, resellerId: res.id, branding: parseJson(res.branding_json, {}) };
  }
  return null;
}

export async function createTenantApiKey({ tenantId, name, keyType = 'api', scopes = ['read'], expiresAt = null }) {
  const prefix = keyType === 'mcp' ? 'zfm_' : 'zfk_';
  const raw = prefix + crypto.randomBytes(24).toString('hex');
  const keyHash = crypto.createHash('sha256').update(raw).digest('hex');
  const id = `key_${crypto.randomBytes(6).toString('hex')}`;
  await withTenantTransaction(tenantId, (client) =>
    client.query(
      `INSERT INTO tenant_api_keys (id, tenant_id, name, key_type, prefix, key_hash, scopes_json, active, expires_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,TRUE,$8,NOW())`,
      [id, tenantId, String(name || 'Chave').slice(0, 120), keyType, raw.slice(0, 10), keyHash, jsonParam(scopes), expiresAt]
    )
  );
  return { id, tenantId, keyType, prefix: raw.slice(0, 10), rawKey: raw, scopes, expiresAt };
}

export async function verifyTenantApiKey(rawKey, expectedType = null) {
  if (!rawKey || typeof rawKey !== 'string') return null;
  const keyHash = crypto.createHash('sha256').update(rawKey.trim()).digest('hex');
  const row = await queryOne('SELECT * FROM app_verify_tenant_api_key($1)', [keyHash]);
  if (!row) return null;
  if (expectedType && row.key_type !== expectedType) return null;
  return { id: row.id, tenantId: row.tenant_id, keyType: row.key_type, scopes: parseJson(row.scopes_json, []) };
}

export async function logSaasAudit({ tenantId = null, actorUserId = null, action, resource, resourceId = null, result = 'ok', correlationId = null, ip = null, metadata = {} }) {
  const id = `saud_${crypto.randomBytes(6).toString('hex')}`;
  const params = [
    id,
    tenantId,
    actorUserId,
    String(action || 'unknown').slice(0, 120),
    String(resource || 'unknown').slice(0, 120),
    resourceId ? String(resourceId).slice(0, 120) : null,
    String(result || 'ok').slice(0, 40),
    correlationId || crypto.randomUUID(),
    ip ? String(ip).slice(0, 80) : null,
    jsonParam(metadata),
  ];
  const sql = `INSERT INTO saas_audit_logs
    (id, tenant_id, actor_user_id, action, resource, resource_id, result, correlation_id, ip, metadata_json, created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,NOW())`;
  if (tenantId) await withTenantTransaction(tenantId, (client) => client.query(sql, params));
  else await query(sql, params);
  return id;
}

export { nowIso };

export const tenancyRepository = {
  DEFAULT_TENANT_ID,
  getTenantById,
  listTenants,
  createTenant,
  ensureDefaultTenant,
  addTenantMembership,
  getUserMemberships,
  hasActiveSupportAccess,
  resolveAuthorizedTenant,
  resolveVerifiedDomainBranding,
  createTenantApiKey,
  verifyTenantApiKey,
  logSaasAudit,
};
