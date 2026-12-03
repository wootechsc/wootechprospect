# Banco de Dados — PostgreSQL + RLS + pgvector

- **Schema DDL:** [schema.sql](file:///d:/zapflow/zapflow/packages/database/schema.sql)
- **Políticas RLS:** [rls.sql](file:///d:/zapflow/zapflow/packages/database/rls.sql)
- **Pool Transacional RLS:** [pg-pool.mjs](file:///d:/zapflow/zapflow/packages/database/pg-pool.mjs)

## Diagrama Entidade-Relacionamento (Resumo)

```mermaid
erDiagram
    RESELLERS ||--o{ TENANTS : manages
    TENANTS ||--o{ TENANT_MEMBERSHIPS : has
    USERS ||--o{ TENANT_MEMBERSHIPS : joins
    TENANTS ||--o{ SAAS_SUBSCRIPTIONS : subscribes
    SAAS_PLANS ||--o{ SAAS_SUBSCRIPTIONS : defines
    TENANTS ||--o{ WHATSAPP_INSTANCES : owns
    TENANTS ||--o{ CONTACTS : owns
    CONTACTS ||--o{ CONVERSATIONS : opens
    CONVERSATIONS ||--o{ MESSAGES : contains
    TENANTS ||--o{ KNOWLEDGE_DOCUMENTS : indexes
    KNOWLEDGE_DOCUMENTS ||--o{ KNOWLEDGE_CHUNKS : splits
```

## Padrões Obrigatórios
- `tenant_id NOT NULL` em todas as tabelas operacionais.
- Unicidades contextualizadas: `UNIQUE(tenant_id, normalized_phone)`, `UNIQUE(tenant_id, idempotency_key)`, `UNIQUE(tenant_id, instance_id, provider_message_id)`.
- Valores monetários em centavos (`BIGINT`) ou `NUMERIC(14,2)`.
- Role `zapflow_app` criada com `NOBYPASSRLS` para garantir aplicação real do RLS.
