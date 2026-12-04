# Banco de Dados — PostgreSQL + RLS + pgvector

- **Config/guard de backend:** [config.mjs](file:///d:/zapflow/zapflow/packages/database/config.mjs)
- **Schema DDL:** [schema.sql](file:///d:/zapflow/zapflow/packages/database/schema.sql)
- **Schema operacional:** [schema-operational.sql](file:///d:/zapflow/zapflow/packages/database/schema-operational.sql)
- **Políticas RLS:** [rls.sql](file:///d:/zapflow/zapflow/packages/database/rls.sql)
- **Pool transacional + healthcheck:** [pg-pool.mjs](file:///d:/zapflow/zapflow/packages/database/pg-pool.mjs)
- **Versionamento de schema:** [schema-versioning.mjs](file:///d:/zapflow/zapflow/packages/database/schema-versioning.mjs)
- **Repositórios por domínio:** `packages/database/postgres-repositories/`
- **ADR:** [ADR-003 — PostgreSQL como fonte única](file:///d:/zapflow/zapflow/docs/architecture/ADR-003-postgres-single-source.md)

## Seleção de backend

| Ambiente | Padrão | Regra |
| --- | --- | --- |
| `NODE_ENV=production` | — | `STORAGE_BACKEND=postgres` **obrigatório** + `DATABASE_URL`. SQLite é rejeitado. |
| `NODE_ENV=development/test` | `sqlite` | Use `STORAGE_BACKEND=postgres` para exercitar o PostgreSQL. |

`storageConfigSummary()` e `redactSecrets()` nunca expõem `DATABASE_URL`, JWT
secret, service key, master key ou WAHA key.

### Papéis (importante para RLS)

- **Migrações/setup:** `DATABASE_URL` do owner (`postgres` no Supabase).
- **Aplicação CRM/worker:** `DATABASE_URL` do role `zapflow_app` (`NOBYPASSRLS`),
  com `LOGIN` habilitado:
  `ALTER ROLE zapflow_app LOGIN PASSWORD '<segredo-forte>';`
- Usar o owner na aplicação **desativa o RLS** (owner tem `BYPASSRLS`).
- `rls.sql` concede `USAGE`/DML ao `zapflow_app`; mesmo assim o RLS limita as
  linhas por `app.current_tenant_id`.

## Repositórios

Todos os métodos de domínio recebem `tenantId` explícito e, quando a tabela é
tenant-scoped, executam dentro de `withTenantTransaction`, que roda
`SELECT set_config('app.current_tenant_id', $1, true)`. Assim o RLS é aplicado
pelo próprio PostgreSQL, além das checagens na aplicação.

| Domínio | Módulo | Principais operações |
| --- | --- | --- |
| Settings | `settings-repository.mjs` | get/set/delete/list (`tenant_settings`) |
| Auth | `auth-repository.mjs` | usuários, sessões, `app_settings`, auditoria, API keys e origens de tracking |
| Tenancy | `tenancy-repository.mjs` | tenants, memberships, domínios, API keys, RBAC resolve |
| CRM | `contacts-repository.mjs` | contatos, busca, upsert por telefone normalizado |
| Inbox | `messages-repository.mjs` / `conversations-repository.mjs` | inbound idempotente, conversas, notas, SLA |
| WhatsApp/Baileys | `whatsapp-repository.mjs` | instâncias, leases com fencing token, JIDs, nodes |

### Idempotência do inbound

`messagesRepository.insertInboundMessage` grava contato + mensagem na mesma
transação e usa o índice único parcial
`(tenant_id, instance_id, provider_message_id)`; reentregas retornam
`{ duplicate: true }` sem duplicar a mensagem nem disparar automações.

## Padrões obrigatórios

- `tenant_id NOT NULL` em todas as tabelas operacionais.
- Unicidades contextualizadas: `UNIQUE(tenant_id, normalized_phone)`,
  `UNIQUE(tenant_id, instance_id, provider_message_id)`.
- Valores monetários em centavos (`BIGINT`) ou `NUMERIC(14,2)`.
- Role `zapflow_app` com `NOBYPASSRLS` para garantir aplicação real do RLS.
- Funções `SECURITY DEFINER` apenas para lookups pré-contexto de tenant
  (memberships e API keys), nunca para dados operacionais.

## Healthcheck e validação

`GET /api/health/db` retorna `{ ok, storageBackend, latencyMs, dbUser, rlsEnforced, host, pool }`
sem credenciais. Em `STORAGE_BACKEND=sqlite` retorna o modo legado explicitamente.
Se o role conectado tiver `BYPASSRLS`, `rlsEnforced=false` e o startup emite um
aviso forte (o RLS não isolaria tenants).

- `npm run db:test:live` valida conexão, `schema_migrations`/checksums, `FORCE RLS`,
  isolamento com role sem bypass e CRUD dos repositórios contra o banco real.
- `npm run db:test:auth` valida usuários, sessões, troca de senha, `app_settings`
  e auditoria de auth no PostgreSQL real.
- `npm run db:provision-role` cria `zapflow_app` com `LOGIN`/`NOBYPASSRLS` e grants.
