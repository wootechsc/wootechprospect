# Deploy WooTech Prospect — runbook de subida

**Domínio final (decisão Paulo 2026-12-12): `wooprospect.wootech.com.br`**
**Status 2026-12-12: preparação completa, stack NÃO subida.** Falta o banco
Supabase (acesso em providenciamento pelo Paulo; não existe conector
`custom.supabase` registrado nesta máquina).

## Estado verificado em 2026-12-12 (DevOps)

- **DNS:** `wooprospect.wootech.com.br` → A `207.58.153.219`, proxied=false
  (confirmado por DoH público, TTL 300). Nada a criar no Cloudflare.
- **Host livre:** nenhum router Traefik atual usa esse host e não existe stack
  `wootechprospect` no Portainer (9 stacks ativas: woo-storage, woo-freeai,
  wooimob, woocrm2, woobaroficial, condo360, notasai1, geotrack, woojuris —
  nenhuma deve ser tocada por esta subida).
- **RAM do nó** (`woo-core-01`, 4 CPUs): total 5.931 MiB; 32 containers
  somando ~4.388 MiB de uso (Voicebox do woocrm2 sozinho ~2.765 MiB) =>
  ~1,5 GiB livres antes do SO. Limites desta stack somam 1.536 MiB
  (app 512 + worker 384 + WAHA 512 + Valkey 128; reservas 384 MiB).
  **Remedir imediatamente antes de subir** e vigiar OOM dos vizinhos.
- **Imagem:** `ghcr.io/wootechsc/wootechprospect` publicada pelo CI em
  `:latest` e `:<sha_completo>`. Em produção, `APP_IMAGE_TAG` = SHA completo
  do commit mergeado que vai subir (nunca `latest`).
- **WAHA pinada:** `devlikeapro/waha:latest-2026.11.1` — mesmo digest já
  rodando no nó (woocrm2/woojuris), sem pull novo. A tag `2025.2.1` citada
  antes **não existe** no Docker Hub (404 verificado).
- **Supabase:** usado só como Postgres via `DATABASE_URL` (pooler). O app tem
  auth própria; `SUPABASE_*`/`NEXT_PUBLIC_*` não são lidas — não cadastrar.
  Áudio, se houver, vai para MinIO, nunca Supabase (regra permanente).

## Envs exatas da stack (só nomes; valores no Portainer/cofre, nunca no repo)

Obrigatórias ao criar a stack:

| Env | Valor esperado |
|---|---|
| `DATABASE_URL` | connection string do **pooler** do Supabase (com senha) |
| `ZAPFLOW_MASTER_KEY` | 64 hex (`openssl rand -hex 32`), mesma no app e no worker, guardada fora do repo — perder/trocar quebra segredos cifrados |
| `WAHA_API_KEY` | chave gerada p/ este WAHA, mesma no app e no serviço WAHA |
| `APP_IMAGE_TAG` | SHA completo do CI (ex.: o merge que contém esta stack) |

Opcionais: `WAHA_IMAGE_TAG` (default `latest-2026.11.1`).
Busca de negócios da prospecção funciona **sem chave** por padrão, via fonte
pública OpenStreetMap (Nominatim → Overpass → Photon/OSM API, cache em
memória do app, atribuição ODbL na tela, cobertura parcial honesta).
`GOOGLE_PLACES_API_KEY` é opcional e só é usada com
`PROSPECT_SEARCH_PROVIDER=google` ou `osm+google` (default `osm`).

Fixas no arquivo da stack (não cadastrar): `NODE_ENV=production`,
`STORAGE_BACKEND=postgres`, `HOST=0.0.0.0`, `PORT=4180`,
`APP_URL=https://wooprospect.wootech.com.br`, `TRUST_PROXY`, `TZ=America/Sao_Paulo`,
`PG_SSL=true`, `PG_POOL_MAX` (10 app / 5 worker),
`REDIS_URL=redis://wootech-redis:6379`,
`WAHA_BASE_URL=http://wootech-waha:3000`, `META_GRAPH_API_VERSION=v21.0`,
`BAILEYS_MAX_SESSIONS=10` (teto inicial; subir só medindo RAM/sessão).
Lista completa comentada em `.env.example`.

## Ordem de subida (quando o Supabase estiver acessível)

1. **Supabase:** criar o projeto (conta do Paulo) e obter a `DATABASE_URL`
   do **pooler** (não a conexão direta) pela tela segura/cofre. Conferir
   backup/PITR do plano antes de dado real.
2. **Schema:** com `DATABASE_URL` + `PG_SSL=true` no ambiente de um checkout
   ou container da imagem do SHA escolhido:
   ```bash
   npm run db:setup      # schema.sql + schema-operational.sql + schema-prospect.sql + rls.sql (versões 001–004)
   npm run db:test:live  # valida conexão/pooler/SSL
   ```
   Opcional: `npm run db:provision-role` (exige `ZAPFLOW_APP_PASSWORD`).
   Busca de negócios da prospecção (`POST /api/prospect/search`) não exige
   chave (OpenStreetMap); Google Places só opcional via
   `PROSPECT_SEARCH_PROVIDER` + `GOOGLE_PLACES_API_KEY`.
   Em banco novo não há SQLite p/ migrar; se existir `data/crm.sqlite`, o
   setup migra — conferir antes.
3. **Envs:** gerar `ZAPFLOW_MASTER_KEY` e `WAHA_API_KEY`, guardar no cofre e
   cadastrar as 4 envs obrigatórias na criação da stack (passo 4). Nenhum
   valor em arquivo, chat ou relatório.
4. **Stack:** criar no Portainer (endpoint `primary`, Swarm) a stack
   **`wootechprospect`** a partir de
   `infrastructure/swarm/stack-wootech-portainer.yml` (UI ou
   `POST /api/stacks/create/swarm/string?endpointId=1`), com as envs do
   passo 3. Antes: remediar RAM livre do nó; se o Voicebox estiver acima de
   ~2,7 GiB, adiar ou reduzir limites. Não tocar nas stacks existentes.
5. **Saúde:** aguardar os 4 serviços `healthy` (app `/api/health`, WAHA
   `/ping`, Valkey `PING`, worker processo vivo) e validar de fora:
   `GET https://wooprospect.wootech.com.br/api/health` (200, certificado
   Let's Encrypt emitido pelo Traefik), `/api/health/db` (Postgres ok) e
   `/api/auth/status`. Se o certificado falhar, conferir DNS/proxied=false
   antes de mexer na stack.
6. **Admin:** abrir `https://wooprospect.wootech.com.br` e criar o primeiro
   admin na tela de setup (`POST /api/auth/setup` trava após o 1º usuário;
   tenant padrão `ten_default` é garantido pelo backend). Fazer isso
   imediatamente após o passo 5 — a tela de setup é pública até lá.
7. **Testes de aceite:** login/logout; isolamento entre tenants (2º tenant de
   teste não vê dados do 1º); 1 instância WhatsApp API não oficial (QR,
   enviar/receber, ack, reconexão e sessão persistindo após restart do
   serviço); restart da stack sem perda (volumes `wootech_data`,
   `wootech_waha_sessions`, `wootech_redis_data`); RAM dos 4 serviços e dos
   vizinhos (woocrm2/woobar/woojuris) após 30–60 min.

## Lacunas e avisos

- **Scheduler fora da stack:** `apps/scheduler` usa SQLite local, incompatível
  com o Postgres compartilhado. Não subir até migrar.
- **Volume `wootech_data` é dado de produção:** módulos legados ainda usam
  SQLite em `/app/data` mesmo com Postgres. Incluir no backup junto com o
  Supabase; perder o volume corrompe dados legados e sessões Baileys.
- **RLS parcial:** isolamento real é no backend. Nunca expor o Supabase
  direto ao front sem completar as policies.
- **Anti-ban:** antes de qualquer disparo, configurar limite diário, janela
  e opt-out nas instâncias (API não oficial).

## Rollback

- **App:** voltar `APP_IMAGE_TAG` ao SHA anterior na stack e redeployar
  (update `stop-first`, 1 réplica).
- **Banco:** sem rollback automático de schema — restaurar backup/PITR do
  Supabase. Por isso o passo 1 confere backup antes do primeiro `db:setup`
  em banco com dados.
- **Stack inteira:** remover só a stack `wootechprospect` (volumes ficam;
  apagar volume é decisão separada, com backup conferido).

## Checklist do que falta para subir

- [ ] Acesso Supabase (projeto criado ou access token via tela segura)
- [ ] `DATABASE_URL` do pooler obtida (cofre)
- [ ] `npm run db:setup` + `db:test:live` verdes
- [ ] `ZAPFLOW_MASTER_KEY` e `WAHA_API_KEY` geradas e no cofre
- [ ] `APP_IMAGE_TAG` = SHA completo do merge final (CI Docker verde)
- [ ] RAM livre do nó remedida na hora da subida
- [ ] Stack `wootechprospect` criada com as 4 envs; 4 serviços healthy
- [ ] HTTPS + `/api/health` + `/api/health/db` OK de fora
- [ ] Primeiro admin criado logo em seguida
- [ ] Aceite: login, isolamento de tenant, WhatsApp QR/envio/ack/restart
- [ ] Backup cobrindo Supabase + volume `wootech_data`
