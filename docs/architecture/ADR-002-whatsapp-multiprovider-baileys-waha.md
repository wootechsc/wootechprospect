# ADR-002: Arquitetura WhatsApp Multiprovider (Baileys Nativo + WAHA Complementar + Meta Oficial)

- **Status:** Aceito (Diretriz Obrigatória)
- **Data:** 2026-12-03

## Contexto
O ZapFlow possui integração nativa funcional com `@whiskeysockets/baileys`, além de suporte parcial a Meta Cloud API, WAHA, Evolution, Z-API e UAZAPI em `server/whatsapp-dispatcher.mjs`. Contudo, o Baileys atual usa um único socket global e o dispatcher escolhe um único provedor global para toda a instalação.

## Decisão
1. **Preservar e Evoluir Baileys Nativo:** Refatorar `server/baileys.mjs` por meio do novo `BaileysSessionManager` (`server/whatsapp/baileys-session-manager.mjs`), suportando múltiplas instâncias simultâneas isoladas por `(tenant_id, instance_id)`, diretórios de autenticação independentes, migração automática de sessões legadas (`data/baileys-auth`), locks distribuídos com fencing token e reconexão com backoff exponencial + jitter.
2. **Adicionar WAHA como Provedor Complementar e Opcional:** Implementar `WahaProviderAdapter` conectando via REST API + webhooks a um ou múltiplos servidores WAHA cadastrados pelo Mega Admin. O sistema **nunca** exige WAHA para iniciar ou para operar Baileys/Meta.
3. **Preservar Meta Cloud API e Demais Provedores:** Implementar adaptadores uniformes (`WhatsAppProviderAdapter`) para `baileys`, `waha`, `meta`, `evolution`, `zapi` e `uazapi`, cada qual declarando suas capacidades reais (`getCapabilities()`).
4. **Roteamento por Instância e Normalização:** Toda mensagem entra e sai via `Tenant -> Instance -> Provider -> Adapter`, sendo normalizada em `NormalizedMessage` com deduplicação contextualizada `(tenant_id, instance_id, provider_message_id)`.
5. **Coexistência no Mesmo Tenant:** Uma mesma empresa pode manter simultaneamente instâncias Baileys, WAHA e Meta sem interferência mútua.

## Consequências
- Independência operacional total entre provedores.
- Limites granulares por plano (`max_baileys_instances`, `max_waha_instances`, `max_meta_instances`).
- Falha em um provedor ou tenant não derruba os demais.
