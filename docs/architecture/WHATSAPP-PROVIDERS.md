# Arquitetura WhatsApp Multiprovider

Implementada em [provider-manager.mjs](file:///d:/zapflow/zapflow/server/whatsapp/provider-manager.mjs) e [instances-routes.mjs](file:///d:/zapflow/zapflow/server/whatsapp/instances-routes.mjs).

## Provedores Suportados Simultaneamente
| Provedor | Tipo | Oficial | Obrigatório | Adaptador |
|---|---|---|---|---|
| **Baileys** | Nativo multi-instância | Não | Não | `server/whatsapp/adapters/baileys-adapter.mjs` |
| **WAHA** | Complementar REST/Webhook | Não | **Não (Opcional)** | `server/whatsapp/adapters/waha-adapter.mjs` |
| **Meta Cloud API** | WhatsApp Business Platform | **Sim** | Não | `server/whatsapp/adapters/meta-adapter.mjs` |
| **Evolution / Z-API / UAZAPI** | Gateways preservados | Não | Não | `server/whatsapp/adapters/legacy-adapters.mjs` |

## Garantias
- Uma mesma empresa pode operar Baileys, WAHA e Meta simultaneamente.
- Falha em um provedor ou tenant nunca derruba outros provedores/tenants.
- Mensagens normalizadas (`NormalizedMessage`) com deduplicação `(tenantId, instanceId, providerMessageId)`.
- Estados normalizados: `CREATED`, `INITIALIZING`, `QR_REQUIRED`, `AUTHENTICATING`, `CONNECTED`, `DEGRADED`, `DISCONNECTED`, `RECONNECTING`, `LOGGED_OUT`, `ERROR`, `STOPPED`, `SUSPENDED`.
