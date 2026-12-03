# API Pública (`/api/v1`) & Control Plane (`/api/saas`)

- **Especificação OpenAPI 3.1:** [openapi.json](file:///d:/zapflow/zapflow/docs/api/openapi.json) · servida em `GET /api/v1/openapi.json`.
- **Autenticação `/api/v1/*`:** `Authorization: Bearer zfk_<chave_do_tenant>` (chaves criadas em `POST /api/saas/api-keys`, isoladas por `tenant_id`, com escopos e expiração).
- **MCP (`/mcp`):** `Authorization: Bearer zfm_<chave_mcp_do_tenant>` (isolada estritamente ao `tenant_id` em `server/mcp.mjs`).
- **Webhooks Outbound:** Assinatura `X-ZapFlow-Signature: sha256=HMAC(secret, timestamp.body)` + proteção SSRF + retry/DLQ em `server/saas/webhooks-marketplace-api.mjs`.
