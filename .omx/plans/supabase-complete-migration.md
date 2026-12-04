# Migração completa para Supabase PostgreSQL

## Resumo dos requisitos

- Remover a dependência operacional do SQLite em produção.
- Usar Supabase PostgreSQL como fonte única de verdade para CRM, autenticação, Inbox, instâncias WhatsApp, Baileys, filas, financeiro e configurações.
- Preservar isolamento por tenant com RLS e não expor chaves no frontend.
- Migrar dados existentes de `data/crm.sqlite` de forma idempotente, com validação e rollback operacional.
- Fazer o worker Baileys gravar e ler as mesmas instâncias e mensagens do CRM.

## Evidências do estado atual

- `server/db.mjs` cria `data/crm.sqlite` diretamente via `node:sqlite`.
- Há aproximadamente 960 usos de `db.prepare`/`db.exec` no código.
- A aplicação importa `db` em dezenas de módulos, incluindo `server/inbound.mjs`, `server/index.mjs` e `server/whatsapp/baileys-session-manager.mjs`.
- `packages/database/pg-pool.mjs` já possui pool PostgreSQL, transação com tenant e busca vetorial.
- `scripts/setup-postgres.mjs` já aplica schemas/RLS e possui migrador SQLite → PostgreSQL.

## Decisão arquitetural

Adotar uma camada de repositórios PostgreSQL assíncrona e migrar os módulos por domínio. Não será usado um adaptador síncrono improvisado nem acesso direto ao SQLite em produção.

Durante a transição, o modo SQLite continuará disponível apenas para testes locais legados, controlado explicitamente por `STORAGE_BACKEND=sqlite`. Em produção, `STORAGE_BACKEND=postgres` será obrigatório quando `NODE_ENV=production`.

## Etapas de implementação

1. **Contrato e bootstrap de banco**
   - Expandir `packages/database/pg-pool.mjs` com `query`, transações, retries limitados e healthcheck.
   - Criar `packages/database/postgres-repositories/` por domínio.
   - Completar índices, constraints e RLS em `packages/database/schema.sql`, `schema-operational.sql` e `rls.sql`.
   - Criar verificação de schema/versionamento idempotente.

2. **Domínio de autenticação e tenancy**
   - Migrar `server/auth-security.mjs`, `server/saas/tenancy.mjs`, RBAC, sessões, settings e usuários.
   - Validar login, tenant selecionado, permissões e suspensão.

3. **Domínio CRM e Inbox**
   - Migrar contatos, mensagens, conversas, notas, tags, distribuição, SLA e automações.
   - Refatorar `server/inbound.mjs` e `server/saas/conversations-inbox.mjs` para PostgreSQL.
   - Garantir idempotência por `provider_message_id`/`waId` e transação contato + mensagem.

4. **WhatsApp e Baileys**
   - Migrar `whatsapp_instances`, leases, provider nodes, JID mappings e configurações.
   - Atualizar `server/whatsapp/baileys-session-manager.mjs` e `apps/whatsapp-baileys/worker.mjs`.
   - Manter apenas sessões criptográficas no volume; estado operacional fica no Supabase.
   - Garantir que CRM e worker compartilhem o mesmo `DATABASE_URL`, sem depender de SQLite.

5. **Demais domínios operacionais**
   - Migrar catálogo, pedidos, estoque, propostas, contratos, agenda, financeiro, tracking, IA, RAG, workflows, webhooks e auditoria.
   - Substituir SQL SQLite por PostgreSQL parametrizado, incluindo diferenças de JSON, datas, `INSERT OR IGNORE`, `last_insert_rowid` e placeholders.

6. **Migração de dados**
   - Manter `scripts/migrate-sqlite-to-postgres.mjs` idempotente.
   - Criar relatório de contagens, chaves órfãs, duplicidades e checksums por tabela.
   - Executar backfill em lotes e somente depois ativar o modo PostgreSQL.

7. **Deploy e remoção do legado**
   - Atualizar stack para CRM + worker Baileys + WAHA opcional + Redis.
   - Fazer rollout com `STORAGE_BACKEND=postgres` e healthcheck de banco.
   - Após validação e backup, remover a montagem operacional de `crm.sqlite` e o fallback implícito.

## Critérios de aceitação

- Nenhum módulo de produção importa `node:sqlite` ou executa `db.prepare` diretamente.
- Com SQLite indisponível e `STORAGE_BACKEND=postgres`, CRM, login, Inbox e Baileys iniciam normalmente.
- Mensagem recebida pelo Baileys aparece uma única vez na Inbox e permanece após reinício do CRM e do worker.
- Dois tenants não conseguem ler ou alterar mensagens, contatos ou instâncias um do outro.
- Migração repetida não duplica contatos, mensagens, instâncias ou configurações.
- `npm run typecheck`, testes unitários, integração PostgreSQL e smoke test publicado passam.
- Logs não exibem `DATABASE_URL`, JWT secret, service key, master key ou WAHA key.

## Riscos e mitigação

- **Escopo amplo:** migrar por domínio, mantendo testes de regressão antes de avançar.
- **Diferenças SQLite/PostgreSQL:** usar queries parametrizadas e testes contra PostgreSQL real/Supabase de homologação.
- **RLS incorreto:** testes positivos e negativos por tenant antes do deploy.
- **Duplicação Baileys:** lease distribuído e uma única réplica do worker por ambiente.
- **Perda de dados:** backup, migração idempotente, relatório de contagens e janela de rollback.

## Verificação

1. Testes de repositórios contra PostgreSQL.
2. Testes de autenticação/RLS multi-tenant.
3. Testes de Inbox: inbound, outbound, mídia, duplicidade e mensagens após restart.
4. Teste de worker Baileys com sessão salva.
5. Typecheck, build e suíte existente.
6. Smoke test do stack e inspeção dos logs/healthchecks.

## ADR

- **Decisão:** PostgreSQL/Supabase como fonte única em produção; SQLite somente para testes locais controlados durante a transição.
- **Drivers:** consistência entre CRM e worker, concorrência multi-instância, RLS, persistência e operação em Swarm.
- **Alternativas:** manter SQLite compartilhado; rejeitada por não suportar corretamente múltiplos serviços/nós e por divergir do Supabase já provisionado. Fazer apenas uma ponte parcial; rejeitada porque manteria falhas silenciosas entre domínios.
- **Consequências:** refatoração extensa e APIs assíncronas; em troca, estado centralizado, isolamento e recuperação operacional confiáveis.
- **Follow-ups:** definir ambiente Supabase de homologação, executar migração de dados e somente então remover o volume SQLite.
