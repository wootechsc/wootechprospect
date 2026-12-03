# White Label Completo & Domínios Personalizados

Implementado em [reseller-whitelabel-routes.mjs](file:///d:/zapflow/zapflow/server/saas/reseller-whitelabel-routes.mjs) e [tenancy.mjs](file:///d:/zapflow/zapflow/server/saas/tenancy.mjs).

## Direção Visual Padrão
- Fundo branco (`#FFFFFF`), superfície neutra (`#F8FAFC`), laranja principal (`#EA580C`), texto grafite/preto (`#111827`), sem azul como cor primária. Tema escuro opcional.

## Proteção contra Domain Takeover
1. O cadastro de domínio (`POST /api/saas/domains`) gera um token único `zapflow-verify=<hex>` para registro DNS TXT em `_zapflow-verify.<dominio>`.
2. `GET /api/saas/branding/resolve` consulta `resolveVerifiedDomainBranding(host)` e **rejeita qualquer domínio com `verified = 0`**, retornando a marca padrão.
3. Somente após confirmação (`POST /api/saas/domains/:id/verify`) o domínio passa a servir identidade visual e certificados HTTPS via Traefik.
