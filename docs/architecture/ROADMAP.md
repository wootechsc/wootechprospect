# Roadmap Incremental — ZapFlow SaaS 360° Multi-Tenant & White Label

## Fase 0 — Auditoria & Documentação ✅
- Repositório auditado no commit base `7131279`.
- Mapeamento completo de ~58 tabelas SQLite, rotas Express, provedores WhatsApp, agentes de IA, testes existentes e riscos de segurança.
- ADRs e documentação arquitetural criada.

## Fase 1 — Fundação SaaS (PostgreSQL + Multi-Tenancy + Auth + RBAC + Auditoria)
- Schema PostgreSQL completo (`packages/database/schema.sql`) com `tenant_id`, constraints compostas, `JSONB`, valores monetários inteiros/decimais, `pgvector` e políticas RLS (`packages/database/rls.sql`).
- Migrador idempotente SQLite → PostgreSQL (`scripts/migrate-sqlite-to-postgres.mjs`) com `--dry-run`, backup, relatório de reconciliação e rollback.
- Runtime Multi-Tenant (`server/saas/tenancy.mjs`), RBAC 5 níveis + papéis customizados (`server/saas/rbac.mjs`), MFA TOTP (`server/saas/mfa.mjs`) e trilha de auditoria sem vazamento de segredos.

## Fase 2 — Mega Admin & Planos/Entitlements
- Painel Mega Admin (backend + UI) com métricas reais (MRR, ARR, empresas ativas/suspensas/trial, instâncias por provedor).
- Gestão de empresas, planos configuráveis sem alterar código, limites por provedor WhatsApp, acesso temporário de suporte auditado.

## Fase 3 — Baileys Nativo Multi-Instância
- `BaileysSessionManager` multi-instância (`server/whatsapp/baileys-session-manager.mjs`), removendo dependência de socket único global.
- Persistência isolada por `(tenant_id, instance_id)`, migração de sessão legada `data/baileys-auth`, locks distribuídos com fencing token, backoff exponencial + jitter, independência total do WAHA.

## Fase 4 — WhatsApp Multiprovider + WAHA + Meta + Central de Instâncias + Inbox Omnichannel
- `WhatsAppProviderManager` com interface `WhatsAppProviderAdapter`.
- Adaptadores independentes: Baileys, WAHA (multi-servidor, opcional), Meta Cloud API, Evolution, Z-API, UAZAPI.
- `NormalizedMessage`, deduplicação contextualizada, roteamento por instância, webhook seguro por instância.
- Entidade `conversations` independente de `contacts` com departamentos, filas, distribuição (manual/round-robin/menor carga) e SLA.

## Fase 5 — Billing SaaS & Gateways de Pagamento
- Motor de assinaturas, faturas, pagamentos, cupons, usage metering, estados explícitos (sem exclusão de dados por inadimplência).
- Arquitetura de adaptadores de gateway (Asaas implementado + contratos para Mercado Pago, Efí Bank e Stripe) com webhooks idempotentes.

## Fase 6 — Revendas (Super Admin) & White Label Completo
- Painel de revendas com isolamento de carteira, limites de carteira e comissões.
- White Label completo (marca, logo, favicon, paleta Laranja + Branco padrão personalizável, domínio customizado com verificação DNS TXT anti-domain-takeover).

## Fase 7 & 8 — AI Hub Multi-Tenant & Workflow Engine Real
- Execução real de workflows com versões, triggers, ações roteadas por instância autorizada, simulação dry-run, idempotência e histórico por etapa.
- MCP e API Pública `/api/v1` com chaves/escopos isolados por tenant.

## Fase 9, 10 & 11 — UI SaaS, Docker Swarm / Portainer, Observabilidade, Backups & Testes
- Componentes UI: Mega Admin, Revendas, Central de Instâncias WhatsApp, White Label Theme.
- Stacks Docker Swarm (`stack-core.yml`, `stack-waha.yml` opcional, `stack-monitoring.yml`), `docker-compose.yml`, scripts de backup/restore e suíte de testes cobrindo os 40 cenários obrigatórios.
