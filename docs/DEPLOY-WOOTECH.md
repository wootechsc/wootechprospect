# Deploy WooTech Prospect

**Runbook de Implantação em Produção**
*Status: Nada executado. Documento baseado em fatos atuais.*

## 1. Pré-requisitos e Variáveis de Ambiente

### Variáveis Obrigatórias
*   `STORAGE_BACKEND=postgres`
*   `DATABASE_URL`: String de conexão do pooler do Supabase (com `?sslmode=require` ou `PG_SSL=true`).
*   `ZAPFLOW_MASTER_KEY`: 64 caracteres hexadecimais. Gere com `openssl rand -hex 32`. Deve ser idêntica para App e Worker. Fora do repositório.
*   `WAHA_API_KEY`: Chave da API WAHA.
*   `APP_DOMAIN`: Domínio público (ex: `prospect.wootech.com.br`).
*   `APP_IMAGE_TAG`: SHA completo do commit (ex: `abc123...`). **Não use `latest` em produção.**
*   `WAHA_IMAGE_TAG`: Tag fixa da imagem WAHA.

### Notas sobre Supabase
*   Uso exclusivo do Postgres. Módulos de Auth e Storage do Supabase **não** são utilizados.
*   Variáveis `SUPABASE_*` e `NEXT_PUBLIC_*` do Supabase são ignoradas pelo app.

## 2. Ordem de Execução

1.  Configurar DNS
2.  Provisão Supabase e Schema
3.  Obter Imagem pelo SHA
4.  Deploy da Stack Portainer
5.  Validação de Saúde (Health Checks)
6.  Criação do Primeiro Admin

## 3. Configuração de DNS

*   **Domínio Atual:** `wooprospect.wootech.com.br` (A já registrado).
*   **Domínio Alternativo:** `prospect.wootech.com.br`.
    *   *Ação:* Requer registro de novo registro `A` apontando para o IP do servidor Portainer **antes** do deploy.
    *   *Alerta:* Sem o registro `A`, a emissão do certificado Let's Encrypt falhará.

## 4. Banco de Dados (Supabase)

### Passo A: Criação
1.  Criar projeto Supabase (conta Paulo).
2.  Copiar Token pela tela segura.
3.  Configurar `DATABASE_URL` apontando para o **pooler** com SSL ativo.

### Passo B: Aplicação de Schema
Execute no servidor do app:
```bash
npm run db:setup
```
*   Aplica `packages/database/schema.sql`, `schema-operational.sql` e `rls.sql`.
*   Registra versões 001, 002, 003 em `schema_migrations`.
*   *Nota:* Se existir `data/crm.sqlite` local antigo, migra dados. Em banco novo, ignora.

### Passo C: Validação
```bash
npm run db:test:live
```

### Passo D: Opcional (Provision Role)
Se necessário criar role específico:
```bash
npm run db:provision-role # Exige ZAPFLOW_APP_PASSWORD
```

## 5. Imagem Docker

*   Repositório: `ghcr.io/wootechsc/wootechprospect`
*   Tags publicadas pelo CI: `:latest` e `:<sha_completo>`.
*   **Ação:** Identificar o SHA completo do build atual e definir `APP_IMAGE_TAG=<sha>`.

## 6. Deploy da Stack Portainer

**Arquivo:** `infrastructure/swarm/stack-wootech-portainer.yml`

### Componentes da Stack
*   **App:** Node/Express + Vite.
*   **Worker Baileys** e **WAHA** (imagem pinada por `WAHA_IMAGE_TAG`).
*   **Valkey:** Cache/Cache.
*   **Rede:** `woo-network` (externa).
*   **Traefik:** `websecure` (Let's Encrypt automático).

### Execução
1.  Abrir UI do Portainer.
2.  Carregar `stack-wootech-portainer.yml`.
3.  Preencher todas as variáveis listadas na Seção 1.
4.  Assegurar que o volume `wootech_data` está mapeado para persistência (ver Aviso 7).
5.  Deploy da Stack.

## 7. Validação de Saúde

Acesse os endpoints na porta 4180 (ou via proxy Traefik):
1.  `GET /api/health` -> Deve retornar 200 OK.
2.  `GET /api/health/db` -> Deve confirmar conexão com Postgres.
3.  `GET /api/auth/status` -> Deve retornar estado de auth.

Se falhar, verifique:
*   `DATABASE_URL` está correta e `PG_SSL=true`.
*   `ZAPFLOW_MASTER_KEY` é a mesma no App e Worker.
*   DNS está resolvido corretamente.

## 8. Primeiro Admin

1.  Acesse o `APP_DOMAIN` no navegador.
2.  A tela inicial permitirá criar a conta.
3.  Backend dispara `POST /api/auth/setup`.
4.  **Atenção:** O endpoint trava após a criação do 1º usuário. Não reutilize a tela.
5.  O tenant padrão `ten_default` é garantido pelo backend.

## 9. Lacunas e Avisos Críticos

*   **Scheduler EXCLUIDO:** O `apps/scheduler` usa SQLite local, incompatível com Postgres compartilhado. **Não subir.** Lacuna conhecida até migração futura.
*   **Módulos Legados:** Ainda usam SQLite em `/app/data` mesmo em ambiente Postgres.
    *   **Ação:** O volume `wootech_data` DEVE persistir e ser incluído em backups. Perda desse volume corrompe dados legados.

## 10. Rollback

**Aplicação:**
1.  Alterar `APP_IMAGE_TAG` no Portainer para o SHA anterior.
2.  Redeploy da stack.

**Banco de Dados:**
*   Antes de qualquer schema em banco com dados, criar **Backup** ou garantir **PITR** no Supabase.
*   Rollback de schema não é automático; requer restauração do snapshot.

## Checklist Rápido

- [ ] DNS apontando para IP do Portainer
- [ ] Projeto Supabase criado (Pooler URL obtida)
- [ ] `ZAPFLOW_MASTER_KEY` gerada (64 hex)
- [ ] SHA da imagem identificado
- [ ] `npm run db:setup` executado com sucesso
- [ ] `npm run db:test:live` passando
- [ ] Stack Portainer com `APP_IMAGE_TAG=<sha>`
- [ ] Health checks (`/api/health`, `/api/health/db`) OK
- [ ] Primeiro admin criado
- [ ] Volume `wootech_data` verificado em backup