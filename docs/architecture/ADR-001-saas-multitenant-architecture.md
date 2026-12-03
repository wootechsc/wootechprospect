# ADR-001: Arquitetura Multi-Tenant SaaS e Migração SQLite → PostgreSQL

- **Status:** Aceito
- **Data:** 2026-12-03

## Contexto
O ZapFlow OS original utiliza um arquivo SQLite local (`data/crm.sqlite`) sem coluna `tenant_id` e com restrições de unicidade globais (`contacts.phone UNIQUE`, `settings.key PRIMARY KEY`). Para operar como plataforma SaaS comercial multiempresa com revendedores e White Label, é obrigatório garantir isolamento real de dados, suporte a múltiplos workers e escalabilidade horizontal.

## Decisão
1. **Arquitetura de Monólito Modular + Workers Dedicados:** Preservar todos os módulos existentes do ZapFlow e adicionar camadas modulares em `server/saas/` e `server/whatsapp/`, evitando explosão prematura de microsserviços.
2. **PostgreSQL como Banco Principal SaaS:** Definir schema PostgreSQL completo com `tenant_id NOT NULL` em todas as entidades operacionais, constraints compostas `UNIQUE(tenant_id, ...)`, `JSONB`, valores monetários exatos (`BIGINT` em centavos / `NUMERIC(14,2)`), `pgvector` para RAG e **Row-Level Security (RLS)** usando `current_setting('app.current_tenant_id', true)`.
3. **Compatibilidade Retroativa + Migrador Idempotente:** Adicionar `tenant_id` (default `'ten_default'`) e tabelas SaaS no runtime atual para manter 100% dos testes legados passando enquanto o migrador `scripts/migrate-sqlite-to-postgres.mjs` migra instalações legadas para PostgreSQL com dry-run, backup, mapeamento de IDs e reconciliação.
4. **Resolução Segura de Tenant:** Nunca confiar em `tenant_id` enviado livremente pelo navegador. O tenant ativo é resolvido exclusivamente a partir da sessão autenticada e de `tenant_memberships` válidas (ou token API/MCP vinculado a um tenant específico).

## Consequências
- Isolamento verificável por testes automatizados em nível de aplicação e banco.
- Zero regressão nas funcionalidades existentes do ZapFlow OS.
- Caminho claro de migração de instalações single-tenant para o SaaS compartilhado.
