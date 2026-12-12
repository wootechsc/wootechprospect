# Base de empresas — ingestão mensal

A busca de empresas usa uma base própria (`prospect_places` no Postgres do
Prospect), ingerida do dataset aberto Overture Maps Places (sem chave, custo
R$ 0) e combinada em tempo de busca com a fonte complementar existente
(horários/redes e empresas exclusivas dela). Nenhuma fonte é nomeada no
front; a atribuição legal fica na página discreta "Fontes e licenças" do
rodapé das telas de prospecção/leads.

## Como atualizar (1×/mês, nova release)

```bash
pip install duckdb
python3 scripts/places/extract-places.py --ufs SC,PR,RS \
    --release <RELEASE> --out places-sul.ndjson.gz
DATABASE_URL=<pooler do Supabase do Prospect> \
    node scripts/places/load-places.mjs places-sul.ndjson.gz
```

- Release mais recente: catálogo em https://docs.overturemaps.org/ (tema
  places). A varredura remota leva minutos — rodar fora de horário, nunca no
  request do usuário.
- Cobertura incremental por UF: comece por SC/PR/RS e adicione UFs no
  `--ufs` quando quiser expandir (o upsert por id é repetível; linhas de
  releases antigas de outras UFs permanecem).
- `DATABASE_URL` só no ambiente/stack — nunca em arquivo ou commit.

## Critérios de qualidade

- **Confiança**: ingestão guarda score de existência ≥ 0,3; a busca exibe por
  padrão ≥ 0,5 e informa quantos registros de baixa confiança foram
  ocultados. Abaixo disso cresce a chance de empresa fechada/duplicada.
- **Dedup**: por id na carga; nome+telefone na carga; na busca, mescla forte
  entre fontes (id, telefone canônico com/sem 9º dígito, nome+endereço,
  nome+coordenadas, nome+cidade), preenchendo campos vazios.
- **Cache de busca**: 24 h em memória por segmento+cidade+limite+confiança.
- Telefone/site só aparecem quando publicados — nada é inventado.

## Validação de WhatsApp (somente consulta)

Ao expandir o card, o backend consulta existência/nome/foto na sessão de
prospecção configurada nas variáveis da stack
(`PROSPECT_WA_VALIDATION_BASE_URL/API_KEY/SESSION`) — nenhuma mensagem é
enviada. Fila serial com intervalo mínimo (padrão 3,5 s), teto de 60
consultas/hora, cache de 7 dias por tenant+telefone, tentativa com e sem o
9º dígito antes de declarar "sem WhatsApp". Foto via proxy com cache curto
(24 h em memória), nunca gravada no banco nem exposta pela URL de origem.
