# AI Hub, Agentes de IA & Base de Conhecimento (RAG)

Implementado em [ai-hub-rag.mjs](file:///d:/zapflow/zapflow/server/saas/ai-hub-rag.mjs) (evoluindo `server/ai.mjs`, `server/ai-metering.mjs`, `server/consult.mjs` e `server/intel/*`).

## Pipeline RAG Multi-Tenant
`Upload -> Validação -> Normalização -> Chunking com overlap -> Embeddings (local + pgvector) -> Indexação isolada por tenant_id -> Busca semântica -> Citações (documento#chunk)`.

- A exclusão de documento remove imediatamente todos os chunks e embeddings associados.
- **Tool Policy Guard (`executeAgentToolSafely`):** Valida permissões RBAC do papel do agente, bloqueia ferramentas de SQL/shell arbitrárias (`TOOL_FORBIDDEN`) e exige aprovação humana explícita (`APPROVAL_REQUIRED`) para ações financeiras ou destrutivas (`create_charge`, `delete_contact`).
