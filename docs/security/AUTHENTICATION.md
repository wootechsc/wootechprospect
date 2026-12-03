# Autenticação & MFA

- **Serviço compartilhado:** [auth-security.mjs](file:///d:/zapflow/zapflow/server/auth-security.mjs) e [mfa.mjs](file:///d:/zapflow/zapflow/server/saas/mfa.mjs).
- **Hash de senhas:** `crypto.scryptSync` com salt aleatório de 16 bytes e comparação em tempo constante (`timingSafeEqual`).
- **Sessões:** Tokens aleatórios de 32 bytes armazenados apenas como hash SHA-256 em `auth_sessions`, entregues via cookie `HttpOnly; SameSite=Lax; Secure` (em HTTPS).
- **MFA TOTP (RFC 6238):** `generateTotpSecret`, `generateTotpCode`, `verifyTotpCode` (±1 janela de 30s) e `buildTotpUri`. Obrigatório para `mega_admin`.
- **Proteções:** Rate limiting por IP, proteção CSRF por `Origin`, revogação global (`/api/auth/logout-all`) e trilha de auditoria.
