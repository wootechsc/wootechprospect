# Guia de Migração — SQLite Legado → PostgreSQL SaaS

Script: [migrate-sqlite-to-postgres.mjs](file:///d:/zapflow/zapflow/scripts/migrate-sqlite-to-postgres.mjs)

## Execução Segura
1. **Dry-run (sem alterações):**
   ```bash
   node scripts/migrate-sqlite-to-postgres.mjs --dry-run --sqlite data/crm.sqlite --tenant-name "Minha Empresa"
   ```
2. **Geração de SQL idempotente + Backup + Rollback:**
   ```bash
   node scripts/migrate-sqlite-to-postgres.mjs --sqlite data/crm.sqlite --tenant-id ten_empresa_01 --out-sql data/migration-out/empresa_01.sql
   ```
3. **Aplicação no PostgreSQL:**
   ```bash
   psql "$DATABASE_URL" -f packages/database/schema.sql
   psql "$DATABASE_URL" -f packages/database/rls.sql
   psql "$DATABASE_URL" -f data/migration-out/empresa_01.sql
   ```
4. **Rollback controlado:** `psql "$DATABASE_URL" -f data/migration-out/empresa_01.rollback.sql`.
5. **Sessões Baileys:** `BaileysSessionManager.migrateLegacySession(tenantId, instanceId)` copia `data/baileys-auth/creds.json` preservando o pareamento.
