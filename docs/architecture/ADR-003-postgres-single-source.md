# ADR-003 — PostgreSQL/Supabase as the Single Source of Truth

- **Status:** Accepted
- **Date:** 2026-12-03

## Context

The CRM, auth, Inbox, WhatsApp/Baileys worker and background queue historically
shared a local `data/crm.sqlite` file through `server/db.mjs`. That model breaks
under multiple services/nodes (CRM + Baileys worker + scheduler) because SQLite
does not provide safe concurrent writers over a shared network volume and has no
row-level security. Supabase PostgreSQL is already provisioned.

## Decision

Adopt PostgreSQL/Supabase as the single source of truth for CRM, authentication,
Inbox, WhatsApp instances, Baileys state, queues, finance and settings.

- `STORAGE_BACKEND=postgres` is **required** when `NODE_ENV=production`.
- SQLite is retained **only** as a legacy/local test backend selected explicitly
  via `STORAGE_BACKEND=sqlite` (the default in development/tests).
- Tenant isolation is enforced by RLS (`packages/database/rls.sql`) plus an
  explicit `tenantId` on every repository call. Repositories run tenant-scoped
  statements inside `withTenantTransaction`, which binds
  `app.current_tenant_id` transaction-locally.
- The Baileys worker and the CRM share the same `DATABASE_URL`; only
  cryptographic session material remains on the worker volume.

## Drivers

- Consistency between CRM and the Baileys worker.
- Multi-instance concurrency (Swarm replicas) with distributed leases.
- Defense-in-depth tenant isolation via RLS.
- Operational persistence and backup/rollback.

## Alternatives considered

- **Keep shared SQLite:** rejected — unsafe multi-writer/Swarm behavior.
- **Partial bridge:** rejected — would keep silent cross-domain inconsistencies.

## Consequences

- Extensive async refactor; SQLite call sites are migrated domain by domain to
  `packages/database/postgres-repositories/`.
- Centralized state, real isolation and reliable operational recovery.

## Follow-ups

1. Point a homologation environment at a Supabase project.
2. Run `scripts/setup-postgres.mjs` then `scripts/migrate-sqlite-to-postgres.mjs`
   with `--apply` and validate the reconciliation report.
3. Finish migrating remaining domains off `db.prepare` and remove the SQLite
   fallback plus the `crm.sqlite` volume mount after validation/backup.
