# ZapFlow OS → Plataforma SaaS 360° Multi-Tenant & White Label — Arquitetura

> **Base auditada:** Repositório `matheusmongarde/zapflow` · Commit base `7131279` (`Correções: login com maiúsculas, conversa ao vivo, follow-up editável, webhook e rastreamento`) · Licença MIT preservada.

## 1. Auditoria da Arquitetura Legada (Baseline)

### 1.1 Stack Atual
- **Runtime:** Node.js 22+ (`type: "module"`), Express 5.1, React 19, TypeScript 5.8, Vite 6.3.
- **Banco de Dados Atual:** SQLite via `node:sqlite` (`DatabaseSync`) em `data/crm.sqlite` (~58 tabelas espalhadas por módulos: `db.mjs`, `auth-security.mjs`, `finance-v3.mjs`, `catalog-v3.mjs`, `tracking-v3.mjs`, `ai-metering.mjs`, `intel/*`).
- **WhatsApp Atual:**
  - **Baileys nativo** (`@whiskeysockets/baileys` ^6.7.16) em `server/baileys.mjs` — **preservado integralmente**, porém acoplado a um único socket global (`let sock = null`), diretório global `data/baileys-auth`, fila em memória e tabela `wa_jids` sem `tenant_id`.
  - **Dispatcher** (`server/whatsapp-dispatcher.mjs`) com provedor único global (`getActiveWhatsAppProvider()`): suporta `meta`, `baileys`, `waha`, `evolution`, `zapi`, `uazapi`.
- **Autenticação & Segurança Atual:** `scrypt`, cookie `HttpOnly` (`zapflow_sid`), rate-limiter em memória, CORS estrito, headers CSP/HSTS, `net-guard.mjs` (proteção SSRF), AES-256-GCM com chave local `data/.secret.key`.
- **Módulos Operacionais Preservados:** CRM/Kanban, Inbox WhatsApp, Financeiro 3.0, Catálogo 3.0 & Estoque, Propostas A4 & Contratos, Agenda + Google Calendar/Meet, Tracking 3.0 (UTM/GCLID/SDK), Consulta Inteligente (RAG/Embeddings locais/Grafo), WorkflowCanvas (`@xyflow/react`), MCP Server (`/mcp`), API Pública (`/api/v1`).

### 1.2 Riscos e Gargalos Identificados na Auditoria
1. **Ausência de Multi-Tenancy:** Nenhuma tabela operacional possui `tenant_id`; unicidades globais (ex.: `contacts.phone UNIQUE`, `settings.key PRIMARY KEY`) impedem múltiplas empresas no mesmo banco.
2. **SQLite Single-Node:** Inadequado para SaaS compartilhado multi-tenant em produção com múltiplos workers; ausência de Row-Level Security (RLS) e `pgvector`.
3. **Socket Baileys Singleton:** Apenas 1 sessão WhatsApp Baileys por processo, sem isolamento por tenant/instância nem lock distribuído entre workers.
4. **Provedor WhatsApp Global:** `getActiveWhatsAppProvider()` define um único provedor para toda a instalação; empresas não podem misturar Baileys + WAHA + Meta simultaneamente.
5. **Bootstrap & RBAC Single-Role:** `/api/auth/setup` cria 1 admin único; ausência de hierarquia 5 níveis (Mega Admin, Super Admin/Revenda, Tenant Admin, Supervisor, Operador), RBAC granular deny-by-default e MFA TOTP obrigatório para Mega Admin.
6. **Token MCP & Webhook Global:** Um único `mcp_token` e `webhook_token` global sem escopo por tenant ou por instância.
7. **Tarefas em Memória:** Debounce de IA (`aiTurn`), filas de envio Baileys e rate limiting residem em memória de processo único.

---

## 2. Arquitetura Alvo — Monólito Modular + Workers Dedicados

```mermaid
flowchart TD
    CLIENT["Frontend React/TS + White Label Theme"] --> TRAEFIK["Traefik / HTTPS / Custom Domains"]
    TRAEFIK --> API["API Backend Express Modular"]
    API --> AUTH["Authentication + MFA TOTP + Sessions"]
    AUTH --> TENANT["Tenant Resolver (Session + Membership + Verified Domain)"]
    TENANT --> RBAC["RBAC Deny-by-Default + Entitlements Service"]
    RBAC --> DOM["Domain Services"]

    DOM --> CRM["CRM 360° & Kanban"]
    DOM --> INBOX["Inbox Omnichannel (Conversations + SLA)"]
    DOM --> WA["WhatsApp Provider Manager"]
    DOM --> FIN["Financeiro 3.0 & Catálogo 3.0"]
    DOM --> AI["AI Hub & Agentes & RAG"]
    DOM --> WF["Workflow Engine Real"]
    DOM --> BILL["Billing SaaS & Gateways (Asaas/Stripe)"]
    DOM --> MEGA["Mega Admin & Revendas & White Label"]

    WA --> PM["Provider Adapter Interface"]
    PM --> BAILEYS["Baileys Session Manager (Nativo Multi-Instância)"]
    PM --> WAHA["WAHA Adapter (Opcional / Multi-Servidor)"]
    PM --> META["Meta Cloud API Adapter (Oficial)"]
    PM --> OTHERS["Evolution / Z-API / UAZAPI Adapters"]

    DOM --> PG["PostgreSQL + RLS + pgvector"]
    DOM --> REDIS["Redis / Valkey + BullMQ"]
    DOM --> S3["S3 / MinIO Storage"]
```

---

## 3. Fluxo de Roteamento WhatsApp Multiprovider

```mermaid
flowchart LR
    T["Tenant"] --> I["WhatsApp Instance (instance_id)"]
    I --> P["Provider (baileys | waha | meta | evolution | zapi | uazapi)"]
    P --> A["WhatsAppProviderAdapter"]
    A --> Q["Per-Instance Queue / Worker"]
    Q --> N["NormalizedMessage + Deduplication (tenant_id, instance_id, provider_msg_id)"]
    N --> C["Conversations / Inbox / AI / Workflows"]
```

### Invariantes Arquiteturais Obrigatórios
- **Baileys Nativo Preservado:** Evoluído para `BaileysSessionManager` multi-instância com persistência isolada por `(tenant_id, instance_id)` e fencing locks distribuídos. Funciona 100% sem WAHA.
- **WAHA Complementar e Opcional:** Conectado via API REST + Webhooks com cadastro de múltiplos servidores pelo Mega Admin. Nunca obrigatório.
- **Meta Cloud API Oficial Preservada:** WABA, Phone Number ID, assinatura HMAC-SHA256, templates e monitoramento.
- **Isolamento Estrito:** Cross-tenant impossível tanto na camada de aplicação (`TenantResolver` + filtros obrigatórios) quanto no PostgreSQL (RLS + composite unique/FKs).
