/**
 * Domain-oriented PostgreSQL repositories.
 *
 * All tenant-scoped operations receive an explicit `tenantId` and run inside a
 * transaction that binds `app.current_tenant_id`, so RLS policies are enforced
 * by PostgreSQL in addition to the application-level checks.
 *
 * Usage:
 *   import { settingsRepository } from './postgres-repositories/index.mjs';
 *   const cfg = await settingsRepository.getSetting(tenantId, 'ai_config', {});
 */

export * from './_helpers.mjs';
export * from './settings-repository.mjs';
export * from './auth-repository.mjs';
export * from './tenancy-repository.mjs';
export * from './contacts-repository.mjs';
export * from './messages-repository.mjs';
export * from './conversations-repository.mjs';
export * from './whatsapp-repository.mjs';

import { settingsRepository } from './settings-repository.mjs';
import { authRepository } from './auth-repository.mjs';
import { tenancyRepository } from './tenancy-repository.mjs';
import { contactsRepository } from './contacts-repository.mjs';
import { messagesRepository } from './messages-repository.mjs';
import { conversationsRepository } from './conversations-repository.mjs';
import { whatsappRepository } from './whatsapp-repository.mjs';

export const repositories = Object.freeze({
  settings: settingsRepository,
  auth: authRepository,
  tenancy: tenancyRepository,
  contacts: contactsRepository,
  messages: messagesRepository,
  conversations: conversationsRepository,
  whatsapp: whatsappRepository,
});
