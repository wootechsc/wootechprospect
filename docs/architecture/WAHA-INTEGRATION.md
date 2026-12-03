# Integração WAHA (Complementar e Opcional)

- **Adaptador:** [waha-adapter.mjs](file:///d:/zapflow/zapflow/server/whatsapp/adapters/waha-adapter.mjs)
- **Stack Swarm Opcional:** [stack-waha.yml](file:///d:/zapflow/zapflow/infrastructure/swarm/stack-waha.yml)

## Características
- **Estritamente opcional:** O ZapFlow inicia e opera Baileys e Meta sem nenhum servidor WAHA configurado.
- **Multi-Servidor:** Mega Admin cadastra servidores WAHA em `whatsapp_provider_nodes` (URL interna, API Key criptografada, edição, engine, região, capacidade e prioridade).
- **Nomenclatura de Sessão:** `tenant_<tenantId>_instance_<instanceId>`.
- **Segurança:** API administrativa do WAHA nunca é exposta publicamente nem enviada ao navegador; webhooks verificados por assinatura HMAC e resolvidos exclusivamente pelo registro interno `whatsapp_instances`.
- **Limitações:** Sujeito aos recursos da edição WAHA contratada (Core/Plus) e políticas do WhatsApp (integração não oficial).
