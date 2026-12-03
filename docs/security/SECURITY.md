# Segurança & LGPD — ZapFlow SaaS 360°

## Controles Implementados
- **Criptografia de Credenciais:** AES-256-GCM (`server/whatsapp/types.mjs`, `server/garimpo-system.mjs`) usando `ZAPFLOW_MASTER_KEY` (Docker Secret em produção). Credenciais nunca retornam ao navegador.
- **Autenticação & Sessões:** `scrypt` para senhas, cookies `HttpOnly` + `SameSite=Lax` + `Secure` em HTTPS, verificação CSRF por `Origin`, MFA TOTP RFC 6238 (`server/saas/mfa.mjs`) obrigatório para Mega Admin.
- **RBAC Deny-by-Default:** `server/saas/rbac.mjs` valida todas as permissões no backend; papéis/permissões desconhecidos são sempre negados.
- **Multi-Tenancy & RLS:** Isolamento na camada de aplicação (`resolveAuthorizedTenant`) + PostgreSQL `FORCE ROW LEVEL SECURITY` (`packages/database/rls.sql`) com `SET LOCAL app.current_tenant_id`.
- **Proteção SSRF:** `isSafeWebhookUrl` (`server/saas/webhooks-marketplace-api.mjs`) e `server/net-guard.mjs` bloqueiam loopback, LAN privada, link-local e metadados de nuvem.
- **Redação de Logs:** `redactSensitiveData` em `server/saas/tenancy.mjs` remove `password`, `token`, `apiKey`, `secret`, `authorization` e `cookie` antes de gravar em `saas_audit_logs`.
- **LGPD:** Trilha de auditoria completa, proteção reforçada para módulos sensíveis (`clinicas`, `home_care`), retenção de dados no cancelamento (sem deleção destrutiva automática por inadimplência) e suporte a exportação/exclusão controlada.
