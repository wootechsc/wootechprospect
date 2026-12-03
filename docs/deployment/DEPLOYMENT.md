# Manual de Deploy — Docker Swarm & Portainer

## Stacks Disponíveis
1. **Core (Obrigatória):** [stack-core.yml](file:///d:/zapflow/zapflow/infrastructure/swarm/stack-core.yml) — `saas-api`, `saas-baileys-worker`, `saas-postgres` (`pgvector:pg16`), `saas-redis` (`valkey:8.0-alpine`).
2. **WAHA (Opcional):** [stack-waha.yml](file:///d:/zapflow/zapflow/infrastructure/swarm/stack-waha.yml) — implante somente se desejar oferecer WAHA além do Baileys nativo e Meta.
3. **Observabilidade:** [stack-monitoring.yml](file:///d:/zapflow/zapflow/infrastructure/swarm/stack-monitoring.yml) — Prometheus + Grafana.
4. **Desenvolvimento local:** [docker-compose.yml](file:///d:/zapflow/zapflow/infrastructure/docker/docker-compose.yml).

## Passo a Passo (Portainer / Swarm)
1. Crie os Docker Secrets: `postgres_password`, `zapflow_master_key`, `asaas_api_key` (e `waha_api_key` se usar WAHA).
2. Rotule os nós stateful para afinidade de volume local:
   - `docker node update --label-add zapflow_db=true <node-db>`
   - `docker node update --label-add zapflow_baileys=true <node-baileys>`
3. Faça deploy da `stack-core.yml` (imagens pinadas, sem `:latest`).
4. **Rollback:** `docker service rollback <stack>_saas-api` (ou automático via `failure_action: rollback` configurado na stack).
