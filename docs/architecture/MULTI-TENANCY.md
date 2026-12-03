# Arquitetura Multi-Tenant

## Resolução de Tenant
Implementada em `resolveAuthorizedTenant` ([tenancy.mjs](file:///d:/zapflow/zapflow/server/saas/tenancy.mjs)):
1. Nunca confia exclusivamente em cabeçalhos `X-Tenant-Id` enviados pelo navegador.
2. Verifica associação ativa em `tenant_memberships`, propriedade da carteira para `reseller_admin`, ou sessão temporária auditada em `support_access_sessions` para `mega_admin`.
3. Bloqueia imediatamente usuários ou empresas com status `suspended` ou `blocked`.
4. Chaves API (`zfk_`) e MCP (`zfm_`) são vinculadas a um único `tenant_id` no banco (`tenant_api_keys`).

## Isolamento em Camadas
- **Banco (PostgreSQL):** `SET LOCAL app.current_tenant_id` em cada transação + `FORCE ROW LEVEL SECURITY`.
- **Arquivos/Sessões Baileys:** `data/baileys-sessions/<tenantId>/<instanceId>/`.
- **Webhooks WhatsApp:** Resolvem `tenant_id` exclusivamente pelo registro interno `whatsapp_instances` via `instanceId`.
- **RAG/Embeddings:** Consultas em `saas_knowledge_chunks` e `knowledge_chunks` filtradas por `tenant_id`.
