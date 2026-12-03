# Integração WhatsApp Cloud API (Meta Oficial)

- **Adaptador:** [meta-adapter.mjs](file:///d:/zapflow/zapflow/server/whatsapp/adapters/meta-adapter.mjs)
- **Versão Graph API:** Configurável via `META_GRAPH_API_VERSION` (padrão `v21.0`).
- **Recursos:** Envio de texto, envio de templates aprovados (`sendTemplate`), verificação de assinatura `X-Hub-Signature-256` (HMAC-SHA256) e normalização de webhooks oficiais.
- **Políticas:** Requer WABA e Phone Number ID; mensagens iniciadas pela empresa fora da janela de 24h exigem templates aprovados pela Meta.
