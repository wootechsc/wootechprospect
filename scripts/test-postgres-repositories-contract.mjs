import assert from 'node:assert/strict';
import {
  repositories,
  settingsRepository,
  authRepository,
  tenancyRepository,
  contactsRepository,
  messagesRepository,
  conversationsRepository,
  whatsappRepository,
} from '../packages/database/postgres-repositories/index.mjs';
import { withTenantTransaction, withTransaction } from '../packages/database/pg-pool.mjs';

const expected = {
  settings: ['getSetting', 'setSetting', 'deleteSetting', 'getSettings'],
  auth: ['hasAnyUser', 'findUserByEmail', 'createUser', 'createSession', 'findSessionUserByToken', 'logAudit'],
  tenancy: ['getTenantById', 'createTenant', 'resolveAuthorizedTenant', 'getUserMemberships', 'verifyTenantApiKey'],
  contacts: ['getContactById', 'getContactByPhone', 'createContact', 'updateContact', 'upsertContactByPhone'],
  messages: ['insertInboundMessage', 'findByProviderMessageId', 'listMessagesByContact', 'recordSendResult'],
  conversations: ['createConversation', 'ensureOpenConversation', 'listConversations', 'addNote'],
  whatsapp: ['acquireSessionLease', 'releaseSessionLease', 'updateInstanceStatus', 'rememberInstanceJid', 'heartbeatProviderNode'],
};

const groups = { settings: settingsRepository, auth: authRepository, tenancy: tenancyRepository, contacts: contactsRepository, messages: messagesRepository, conversations: conversationsRepository, whatsapp: whatsappRepository };
for (const [group, fns] of Object.entries(expected)) {
  assert.ok(groups[group], `repository group ${group} exported`);
  for (const fn of fns) assert.equal(typeof groups[group][fn], 'function', `${group}.${fn} is a function`);
}
assert.equal(repositories.settings, settingsRepository);

// Tenant binding is mandatory for RLS-scoped transactions.
await assert.rejects(() => withTenantTransaction('', async () => 1), /tenantId obrigatório/);
await assert.rejects(() => withTenantTransaction(null, async () => 1), /tenantId obrigatório/);

// Without DATABASE_URL, transactional helpers fail closed instead of touching SQLite.
if (!process.env.DATABASE_URL) {
  await assert.rejects(() => withTransaction(async () => 1, { retries: 0 }), /DATABASE_URL/);
}

console.log('✅ PostgreSQL repository contract and tenant-binding guards validated.');
