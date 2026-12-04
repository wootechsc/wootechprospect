# Guia de Migração — SQLite Legado → PostgreSQL/Supabase

Scripts:

- [setup-postgres.mjs](file:///d:/zapflow/zapflow/scripts/setup-postgres.mjs) — aplica schema, migra dados e RLS (idempotente)
- [migrate-sqlite-to-postgres.mjs](file:///d:/zapflow/zapflow/scripts/migrate-sqlite-to-postgres.mjs) — análise, SQL idempotente, rollback e apply

## 1. Dry-run (sem alterações)

```bash
node scripts/migrate-sqlite-to-postgres.mjs --dry-run \
  --sqlite data/crm.sqlite --tenant-name "Minha Empresa" \
  --report data/migration-out/report.json
```

O relatório inclui:

- contagens por tabela (`source` / `migrated`)
- duplicidades (`contactsByPhone`, `messagesByProviderId`)
- chaves órfãs (`orphans`)
- checksums determinísticos por tabela (`sourceChecksums`)
- reconciliação (`reconciliation.valid`); exit code `2` quando inválida
- lotes (`tables.<t>.batches`) conforme `--batch-size`

## 2. Gerar SQL idempotente + rollback

```bash
node scripts/migrate-sqlite-to-postgres.mjs \
  --sqlite data/crm.sqlite --tenant-id ten_empresa_01 \
  --out-sql data/migration-out/empresa_01.sql \
  --report data/migration-out/report.json
```

Gera `empresa_01.sql` e `empresa_01.rollback.sql`. Todo `INSERT` usa
`ON CONFLICT ... DO NOTHING/UPDATE`; rodar de novo não duplica contatos,
mensagens, instâncias, agentes, workflows ou configurações.

## 3. Aplicar no PostgreSQL

Opção A — script completo (schema + dados + RLS + versionamento):

```bash
node scripts/setup-postgres.mjs
```

Opção B — aplicar um SQL já gerado:

```bash
node scripts/migrate-sqlite-to-postgres.mjs --apply \
  --sqlite data/crm.sqlite --tenant-id ten_empresa_01 \
  --apply-schema --report data/migration-out/report.json
```

O `--apply` faz backup do SQLite, executa a migração e preenche
`targetCounts`/`targetChecksums` no relatório.

## 4. Rollback operacional

```bash
node scripts/migrate-sqlite-to-postgres.mjs --rollback \
  --sqlite data/crm.sqlite --tenant-id ten_empresa_01
```

Remove apenas o tenant migrado (`DELETE FROM tenants WHERE id = ...`); o
`ON DELETE CASCADE` limpa os dados tenant-scoped.

## 5. Backfill e ativação

1. Rode o dry-run e valide `reconciliation.valid === true`.
2. Rode `setup-postgres.mjs` (aplica RLS **depois** da migração).
3. Valide `GET /api/health/db`.
4. Defina `STORAGE_BACKEND=postgres` e reinicie CRM + worker Baileys com o mesmo
   `DATABASE_URL`.
5. Só remova o volume `crm.sqlite` após validação e backup.

## 6. Atalhos npm

```bash
npm run db:setup          # schema + migração + RLS + schema_migrations
npm run db:migrate:check  # dry-run com relatório de reconciliação
npm run db:migrate:apply  # aplica a migração idempotente
npm run db:provision-role # cria zapflow_app (LOGIN, NOBYPASSRLS) e grants
npm run db:test:live      # valida RLS/migrações/repositórios no PG real
npm run db:test:auth      # valida usuários, sessões, settings e auditoria no PG real
```

`db:provision-role` exige `ZAPFLOW_APP_PASSWORD` (>= 16 chars) e usa o
`DATABASE_URL` do owner. A senha nunca é impressa; o script mostra apenas o
template da URL da aplicação.

## 7. Validação executada (Supabase real)

- `npm run db:setup`: 63 tabelas, migrações `001/002/003`, checksums conferindo.
- RLS: 45 tabelas com `FORCE ROW LEVEL SECURITY`; role sem bypass viu
  `0 / próprio / 0` (sem tenant / tenant correto / outro tenant).
- Repositórios: settings (string/objeto/delete), inbound idempotente por
  `providerMessageId`, conversas/notas, instância/JID, leases com fencing token.
- Auth/tenancy: `npm run db:test:auth` valida usuários, sessões, troca de
  senha, `app_settings` e auditoria; setup migra `auth_users` (admin →
  `mega_admin`), `app_settings`, `auth_audit_log`, `api_keys` e
  `tracking_sites` de forma idempotente.
- `npm test`: 51/51 arquivos verdes.

## 8. Sessões Baileys

`BaileysSessionManager.migrateLegacySession(tenantId, instanceId)` copia
`data/baileys-auth/creds.json` preservando o pareamento. Apenas material
criptográfico permanece no volume do worker; estado operacional (instâncias,
leases, JIDs) fica no PostgreSQL.
