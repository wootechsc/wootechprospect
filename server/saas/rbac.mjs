/**
 * RBAC Deny-by-Default Authorization Engine
 * 5 main tiers: mega_admin, reseller_admin, tenant_admin, supervisor, operator
 * + custom operational roles: finance, commercial, marketing, legal, support, inventory, auditor, unit_manager, integrator
 */

export const PERMISSIONS = [
  'contacts.read',
  'contacts.create',
  'contacts.update',
  'contacts.delete',
  'conversations.read',
  'conversations.assign',
  'conversations.transfer',
  'conversations.close',
  'messages.send',
  'messages.export',
  'whatsapp.instances.read',
  'whatsapp.instances.create',
  'whatsapp.instances.connect',
  'whatsapp.instances.disconnect',
  'whatsapp.instances.manage',
  'agents.read',
  'agents.create',
  'agents.update',
  'agents.publish',
  'workflows.read',
  'workflows.create',
  'workflows.execute',
  'workflows.publish',
  'finance.read',
  'finance.manage',
  'catalog.read',
  'catalog.manage',
  'billing.read',
  'billing.manage',
  'integrations.manage',
  'tenant.settings.manage',
  'tenant.users.manage',
  'reseller.tenants.manage',
  'reseller.whitelabel.manage',
  'reseller.commissions.read',
  'platform.tenants.manage',
  'platform.resellers.manage',
  'platform.plans.manage',
  'platform.providers.manage',
  'platform.support.impersonate',
  'platform.audit.read',
];

const OPERATOR_PERMS = [
  'contacts.read',
  'contacts.create',
  'contacts.update',
  'conversations.read',
  'conversations.close',
  'messages.send',
  'whatsapp.instances.read',
  'agents.read',
  'catalog.read',
];

const SUPERVISOR_PERMS = [
  ...OPERATOR_PERMS,
  'conversations.assign',
  'conversations.transfer',
  'messages.export',
  'workflows.read',
  'workflows.execute',
];

const TENANT_ADMIN_PERMS = [
  ...SUPERVISOR_PERMS,
  'contacts.delete',
  'whatsapp.instances.create',
  'whatsapp.instances.connect',
  'whatsapp.instances.disconnect',
  'whatsapp.instances.manage',
  'agents.create',
  'agents.update',
  'agents.publish',
  'workflows.create',
  'workflows.publish',
  'finance.read',
  'finance.manage',
  'catalog.manage',
  'billing.read',
  'billing.manage',
  'integrations.manage',
  'tenant.settings.manage',
  'tenant.users.manage',
];

const RESELLER_ADMIN_PERMS = [
  ...TENANT_ADMIN_PERMS,
  'reseller.tenants.manage',
  'reseller.whitelabel.manage',
  'reseller.commissions.read',
];

const ROLE_PERMISSION_MAP = {
  mega_admin: new Set(PERMISSIONS),
  reseller_admin: new Set(RESELLER_ADMIN_PERMS),
  tenant_admin: new Set(TENANT_ADMIN_PERMS),
  admin: new Set(TENANT_ADMIN_PERMS), // legacy compatibility
  supervisor: new Set(SUPERVISOR_PERMS),
  operator: new Set(OPERATOR_PERMS),
  // Custom specialized roles
  finance: new Set(['contacts.read', 'finance.read', 'finance.manage', 'billing.read']),
  commercial: new Set([...OPERATOR_PERMS, 'conversations.transfer']),
  marketing: new Set(['contacts.read', 'contacts.create', 'workflows.read', 'workflows.create', 'workflows.execute']),
  legal: new Set(['contacts.read', 'conversations.read']),
  support: new Set([...OPERATOR_PERMS, 'conversations.transfer']),
  inventory: new Set(['catalog.read', 'catalog.manage']),
  auditor: new Set(['contacts.read', 'conversations.read', 'finance.read', 'catalog.read', 'billing.read']),
  unit_manager: new Set([...SUPERVISOR_PERMS, 'finance.read', 'catalog.manage']),
  integrator: new Set(['integrations.manage', 'workflows.read', 'workflows.create', 'whatsapp.instances.read']),
};

/**
 * Deny-by-default permission check.
 * Unknown roles or unknown permissions ALWAYS return false.
 */
export function hasPermission(role, permission) {
  if (!role || !permission) return false;
  const set = ROLE_PERMISSION_MAP[String(role).toLowerCase()];
  if (!set) return false;
  return set.has(permission);
}

export function getRolePermissions(role) {
  const set = ROLE_PERMISSION_MAP[String(role || '').toLowerCase()];
  return set ? Array.from(set) : [];
}

export function requirePermission(permission) {
  return (req, res, next) => {
    const user = req.authUser;
    if (!user) {
      return res.status(401).json({ error: 'Autenticação necessária.', code: 'AUTH_REQUIRED' });
    }
    if (user.status === 'suspended' || user.status === 'blocked') {
      return res.status(403).json({ error: 'Usuário suspenso ou bloqueado.', code: 'USER_SUSPENDED' });
    }

    const effectiveRole =
      user.platform_role === 'mega_admin'
        ? 'mega_admin'
        : req.tenantMembership?.role || user.platform_role || user.role;

    if (!hasPermission(effectiveRole, permission)) {
      return res.status(403).json({
        error: `Permissão negada: ${permission}`,
        code: 'FORBIDDEN_PERMISSION',
        requiredPermission: permission,
      });
    }
    return next();
  };
}

export function requirePlatformRole(...allowedRoles) {
  const allowed = new Set(allowedRoles);
  return (req, res, next) => {
    const user = req.authUser;
    if (!user) {
      return res.status(401).json({ error: 'Autenticação necessária.', code: 'AUTH_REQUIRED' });
    }
    if (user.status === 'suspended' || user.status === 'blocked') {
      return res.status(403).json({ error: 'Usuário suspenso ou bloqueado.', code: 'USER_SUSPENDED' });
    }
    if (!allowed.has(user.platform_role)) {
      return res.status(403).json({
        error: 'Acesso restrito a administradores autorizados da plataforma.',
        code: 'FORBIDDEN_PLATFORM_ROLE',
      });
    }
    return next();
  };
}
