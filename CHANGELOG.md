# Changelog — ZapFlow SaaS 360°

## [2.0.0-saas] — 2026-12-03
### Base
- Evolução incremental a partir do repositório `matheusmongarde/zapflow` (commit `7131279`), preservando licença MIT e todas as funcionalidades legadas.

### Adicionado
- **PostgreSQL + RLS + pgvector:** `packages/database/schema.sql`, `packages/database/rls.sql`, `packages/database/pg-pool.mjs` (`SET LOCAL app.current_tenant_id`).
- **Migrador SQLite → PostgreSQL:** `scripts/migrate-sqlite-to-postgres.mjs` com dry-run, backup, detecção de duplicidades, reconciliação e rollback.
- **Multi-Tenancy, RBAC & MFA:** `server/saas/tenancy.mjs`, `server/saas/rbac.mjs` (5 níveis + papéis customizados, deny-by-default), `server/saas/mfa.mjs` (TOTP RFC 6238).
- **Mega Admin, Planos & Billing:** `server/saas/plans-billing.mjs`, `server/saas/mega-admin-routes.mjs`, `server/saas/payment-gateways.mjs` (Asaas + webhooks idempotentes).
- **Baileys Nativo Multi-Instância:** `server/whatsapp/baileys-session-manager.mjs` e `apps/whatsapp-baileys/worker.mjs` com fencing lock distribuído, isolamento por `(tenantId, instanceId)`, migração legada e independência total do WAHA.
- **WhatsApp Multiprovider:** `server/whatsapp/provider-manager.mjs`, adaptadores independentes (`baileys`, `waha`, `meta`, `evolution`, `zapi`, `uazapi`), `server/whatsapp/instances-routes.mjs`.
- **Inbox Omnichannel, Revendas/White Label, AI Hub/RAG, Workflows, Verticais & Webhooks:** `conversations-inbox.mjs`, `reseller-whitelabel-routes.mjs`, `ai-hub-rag.mjs`, `workflow-engine.mjs`, `verticals-onboarding-notifications.mjs`, `webhooks-marketplace-api.mjs`, `docs/api/openapi.json`.
- **Filas & Scheduler:** `packages/events/queue-manager.mjs` (BullMQ + persistência local + DLQ) e `apps/scheduler/index.mjs`.
- **Frontend SaaS:** `SaasControlCenter.tsx`, `WhatsAppInstancesHub.tsx`, `MegaAdminPanel.tsx`, `ResellerPanel.tsx` integrados em `src/App.tsx`.
- **Docker Swarm / Portainer & Backups:** `infrastructure/swarm/stack-core.yml`, `stack-waha.yml` (opcional), `stack-monitoring.yml`, `infrastructure/backups/backup.sh` e `restore.sh`.
