# Workflow Engine Real

Implementado em [workflow-engine.mjs](file:///d:/zapflow/zapflow/server/saas/workflow-engine.mjs), evoluindo o editor visual `WorkflowCanvas` (`@xyflow/react`).

## Recursos
- **Execuções persistidas:** `workflow_executions` com status (`running`, `completed`, `failed`, `canceled`) e log passo a passo (`steps_json`).
- **Idempotência:** Chave `UNIQUE(tenant_id, idempotency_key)` garante que reprocessamentos nunca dupliquem efeitos externos.
- **Dry-Run:** Simulação completa sem disparo externo.
- **Roteamento WhatsApp Autorizado:** Ações `whatsapp_send` utilizam `WhatsAppProviderManager.sendText({ tenantId, instanceId, ... })`, nunca chamando Baileys ou WAHA diretamente.
