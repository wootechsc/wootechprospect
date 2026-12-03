# Estratégia de Testes Automatizados

## Suítes Disponíveis
- **Suíte SaaS 360° & WhatsApp Multiprovider:** `node scripts/test-saas-multitenant-whatsapp.mjs` (cobre isolamento multi-tenant, revendas, RBAC, MFA, redação de logs, White Label DNS, billing idempotente, MCP por tenant, RAG isolado, Tool Policy Guard, filas persistentes/DLQ, scheduler lock, proteção SSRF/HMAC de webhooks, Baileys fencing lock, independência Baileys/WAHA/Meta, migração de sessão e dry-run do migrador SQLite → PostgreSQL).
- **Suíte completa de regressão ZapFlow:** `npm test` (`scripts/run-tests.mjs`).
- **Verificação estática TypeScript:** `npm run typecheck`.
- **Build de produção frontend:** `npm run build`.
