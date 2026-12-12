// Prospecção: campanha sem instância (aguardando_instancia, sem fingir envio),
// guardrails de opt-out/sem telefone/limite diário, envio via dispatcher
// injetado, pausa, conclusão e isolamento entre tenants.
import assert from 'node:assert/strict';
import express from 'express';
import { db } from '../server/db.mjs';
import { registerProspectRoutes } from '../server/prospect/routes.mjs';

const envios = [];
const app = express();
app.use(express.json());
registerProspectRoutes(app, {
  resolveTenant: (req) => req.headers['x-test-tenant'] || 'ten_camp_a',
  sendWhatsAppText: async (phone, text, opts) => {
    envios.push({ phone, text, opts });
    return { sent: true, waId: `wa_${envios.length}` };
  },
  placesApiKey: '',
  schedulerMs: 0,
});
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

async function api(method, path, { tenant = 'ten_camp_a', body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-tenant': tenant },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

try {
  const lista = await api('POST', '/api/prospect/lists', { body: { nome: 'Campanha teste' } });
  const listaId = lista.json.lista.id;
  const criarLead = async (dados) => (await api('POST', '/api/prospect/leads', { body: { listaId, ...dados } })).json.lead;
  const leadOk1 = await criarLead({ nome: 'Ana', empresa: 'Padaria Sol', telefone: '48999990001' });
  await criarLead({ nome: 'Bia', empresa: 'Salão Bia', telefone: '48999990002' });
  const leadOptOut = await criarLead({ nome: 'Caio', empresa: 'Loja Caio', telefone: '48999990003' });
  await criarLead({ nome: 'Duda', empresa: 'Sem Telefone' });
  await api('PATCH', `/api/prospect/leads/${leadOptOut.id}`, { body: { status: 'opt_out' } });

  const campanha = await api('POST', '/api/prospect/campaigns', {
    body: {
      nome: 'Primeiro contato',
      listaId,
      limiteDiario: 1,
      steps: [
        { ordem: 1, atrasoHoras: 0, mensagem: 'Oi {nome}, tudo bem? Vi a {empresa} e queria apresentar uma ideia.' },
        { ordem: 2, atrasoHoras: 24, mensagem: '{nome}, posso te mostrar em 2 minutos?' },
      ],
    },
  });
  assert.equal(campanha.status, 201);
  assert.equal(campanha.json.campanha.status, 'rascunho');
  assert.equal(campanha.json.campanha.steps.length, 2);
  const campaignId = campanha.json.campanha.id;

  // Sem instância conectada: aguardando_instancia e ZERO envio fingido.
  const semInstancia = await api('POST', `/api/prospect/campaigns/${campaignId}/start`, { body: {} });
  assert.equal(semInstancia.status, 200);
  assert.equal(semInstancia.json.estado, 'aguardando_instancia');
  assert.equal(semInstancia.json.enviados, 0);
  assert.equal(semInstancia.json.campanha.status, 'aguardando_instancia');
  assert.equal(semInstancia.json.excluidos.optOut, 1);
  assert.equal(semInstancia.json.excluidos.semTelefone, 1);
  assert.equal(envios.length, 0);

  // Conecta uma instância do tenant (fixture na tabela existente).
  db.exec(`CREATE TABLE IF NOT EXISTS whatsapp_instances (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, provider TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'CREATED', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`);
  const agora = new Date().toISOString();
  db.prepare(
    `INSERT INTO whatsapp_instances (id, tenant_id, name, provider, status, created_at, updated_at)
     VALUES ('inst_teste', 'ten_camp_a', 'Teste', 'baileys', 'CONNECTED', ?, ?)`
  ).run(agora, agora);

  // Com instância e limite diário 1: envia só 1, personalizado, pela instância.
  const inicio = await api('POST', `/api/prospect/campaigns/${campaignId}/start`, { body: {} });
  assert.equal(inicio.json.estado, 'ativa');
  assert.equal(inicio.json.enviados, 1);
  assert.equal(envios.length, 1);
  assert.equal(envios[0].opts.instanceId, 'inst_teste');
  assert.match(envios[0].text, /Oi (Ana|Bia), tudo bem\?/);
  assert.ok(!envios[0].text.includes('{nome}'));

  // Segundo start no mesmo dia bate no limite diário.
  const limite = await api('POST', `/api/prospect/campaigns/${campaignId}/start`, { body: {} });
  assert.equal(limite.json.estado, 'limite_diario');
  assert.equal(limite.json.enviados, 0);
  assert.equal(envios.length, 1);

  // Lead contatado saiu de 'novo'.
  const leads = await api('GET', `/api/prospect/leads?lista=${listaId}`);
  assert.equal(leads.json.leads.filter((l) => l.status === 'contatado').length, 1);
  assert.ok(leadOk1.id);

  // Pausa.
  const pausa = await api('POST', `/api/prospect/campaigns/${campaignId}/pause`, { body: {} });
  assert.equal(pausa.json.campanha.status, 'pausada');

  // Campanha curta conclui: 1 lead, 1 passo (limite diário é por campanha).
  const lista2 = await api('POST', '/api/prospect/lists', { body: { nome: 'Curta' } });
  await api('POST', '/api/prospect/leads', {
    body: { nome: 'Eva', empresa: 'Café Eva', telefone: '48999990009', listaId: lista2.json.lista.id },
  });
  const curta = await api('POST', '/api/prospect/campaigns', {
    body: { nome: 'Curta', listaId: lista2.json.lista.id, limiteDiario: 10, mensagem: 'Oi {nome}!' },
  });
  const fim = await api('POST', `/api/prospect/campaigns/${curta.json.campanha.id}/start`, { body: {} });
  assert.equal(fim.json.estado, 'concluida');
  assert.equal(fim.json.enviados, 1);
  assert.equal(fim.json.campanha.status, 'concluida');
  assert.equal(fim.json.campanha.enviados, 1);

  // Relatórios de campanha: enviados/respondidos do banco.
  const rel = await api('GET', '/api/prospect/reports');
  assert.equal(rel.json.totais.campanhas, 2);
  assert.equal(rel.json.campanhas.find((c) => c.id === curta.json.campanha.id).enviados, 1);

  // Isolamento: outro tenant não inicia nem lista campanhas alheias.
  const startB = await api('POST', `/api/prospect/campaigns/${campaignId}/start`, { tenant: 'ten_camp_b', body: {} });
  assert.equal(startB.status, 404);
  const campanhasB = await api('GET', '/api/prospect/campaigns', { tenant: 'ten_camp_b' });
  assert.equal(campanhasB.json.campanhas.length, 0);

  console.log('✅ Prospecção campanhas/guardrails/sem-instância/isolamento validados.');
} finally {
  server.close();
}
