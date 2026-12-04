# Ralph Context Snapshot

## Task statement
Execute all phases of the Supabase-complete migration, validate everything, and push the finished changes to Git.

## Desired outcome
Production code uses Supabase PostgreSQL as the sole source of truth; Inbox and Baileys worker share PostgreSQL state; migrations, tests, stack, documentation, and Git publication are complete.

## Known facts/evidence
- server/db.mjs uses synchronous 
ode:sqlite and data/crm.sqlite.
- Approximately 960 direct SQLite calls exist across server/apps/packages.
- PostgreSQL pool exists at packages/database/pg-pool.mjs.
- Schemas/RLS exist under packages/database/.
- scripts/setup-postgres.mjs and scripts/migrate-sqlite-to-postgres.mjs exist.
- Baileys worker and Inbox delivery code exist but are not fully PostgreSQL-backed.

## Constraints
- Do not delete production data.
- Migration must be idempotent, tenant-isolated, and rollback-aware.
- Do not publish until tests/build/typecheck and deployment checks pass.
- User explicitly authorized Git publication after completion.

## Unknowns/open questions
- Availability and permissions of the target Supabase project at execution time.
- Remote Git URL and push authentication.
- Whether production currently contains data only in SQLite volume or already in Supabase.

## Likely touchpoints
- server/db.mjs and all modules importing it.
- packages/database/*.
- server/inbound.mjs, server/saas/conversations-inbox.mjs.
- server/whatsapp/*, pps/whatsapp-baileys/worker.mjs.
- infrastructure/swarm/stack-wooprospect-portainer-with-keys.yml.
