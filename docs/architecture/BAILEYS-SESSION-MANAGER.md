# Baileys Session Manager

Implementado em [baileys-session-manager.mjs](file:///d:/zapflow/zapflow/server/whatsapp/baileys-session-manager.mjs).

## Responsabilidades
1. **Isolamento por Instância:** Cada `(tenantId, instanceId)` possui contexto, socket, fila de envio, mapa `@lid` (`wa_instance_jids`) e diretório `data/baileys-sessions/<tenantId>/<instanceId>/` independentes.
2. **Propriedade Exclusiva (Fencing Lock):** `acquireSessionLease` garante que dois workers nunca inicializem a mesma sessão simultaneamente, usando `fencing_token` monotonicamente crescente.
3. **Reconexão Controlada:** Backoff exponencial com jitter (`computeBackoffDelayMs`), máximo de 8 tentativas, tratamento distinto para `DisconnectReason.loggedOut` (`LOGGED_OUT`) e `restartRequired` (reconexão rápida).
4. **Migração Legada:** `migrateLegacySession` copia `data/baileys-auth/creds.json` para o diretório isolado do tenant sem forçar novo QR Code.
5. **Graceful Shutdown:** `gracefulShutdown()` encerra sockets e libera leases sem perder credenciais salvas.
