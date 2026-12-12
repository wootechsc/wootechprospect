// Prospecção: dashboard zerado honesto, CRUD de listas/leads, importação CSV,
// busca sem chave (501) e isolamento entre tenants. Roda no runner existente
// (NODE_ENV=test + ZAPFLOW_TEST_MEMORY=1, SQLite em memória).
import assert from 'node:assert/strict';
import express from 'express';
import { registerProspectRoutes } from '../server/prospect/routes.mjs';
import { parseProspectCsv, personalizarMensagem } from '../server/prospect/helpers.mjs';

// Parser CSV puro: ';', aspas e aliases.
const parsed = parseProspectCsv('nome;empresa;whatsapp;cidade\n"Ana; Maria";Padaria Sol;(48) 99999-0001;Palhoça\n;;;\n');
assert.equal(parsed.linhas.length, 1);
assert.equal(parsed.linhas[0].nome, 'Ana; Maria');
assert.equal(parsed.linhas[0].telefone, '48999990001');
assert.equal(parsed.ignoradas, 1);
assert.equal(personalizarMensagem('Oi {nome}, da {empresa}!', { nome: 'Ana', empresa: 'Padaria Sol' }), 'Oi Ana, da Padaria Sol!');

const app = express();
app.use(express.json());
registerProspectRoutes(app, {
  resolveTenant: (req) => req.headers['x-test-tenant'] || 'ten_prospect_a',
  sendWhatsAppText: async () => ({ sent: true, waId: 'teste' }),
  placesApiKey: '',
  schedulerMs: 0,
});
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

async function api(method, path, { tenant = 'ten_prospect_a', body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-tenant': tenant },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

try {
  // Dashboard de tenant novo: tudo zero, nada inventado.
  const dash0 = await api('GET', '/api/prospect/dashboard');
  assert.equal(dash0.status, 200);
  assert.equal(dash0.json.negociosEncontrados, 0);
  assert.equal(dash0.json.leadsCapturados, 0);
  assert.equal(dash0.json.campanhasAtivas, 0);
  assert.equal(dash0.json.taxaConversao, 0);
  assert.equal(dash0.json.vendas, 0);
  assert.equal(dash0.json.evolucao.length, 14);
  assert.ok(dash0.json.evolucao.every((e) => e.leads === 0 && /^\d{4}-\d{2}-\d{2}$/.test(e.data)));
  assert.ok(dash0.json.funil.every((f) => f.total === 0));
  assert.deepEqual(dash0.json.campanhasRecentes, []);
  assert.deepEqual(dash0.json.leadsRecentes, []);

  // Lista + lead manuais.
  const lista = await api('POST', '/api/prospect/lists', { body: { nome: 'Barbearias Palhoça', descricao: 'Teste' } });
  assert.equal(lista.status, 201);
  const listaId = lista.json.lista.id;
  assert.ok(listaId);

  const lead = await api('POST', '/api/prospect/leads', {
    body: { nome: 'Carlos', empresa: 'Barbearia do Carlos', telefone: '(48) 98888-1111', cidade: 'Palhoça', segmento: 'barbearia', listaId },
  });
  assert.equal(lead.status, 201);
  assert.equal(lead.json.lead.telefone, '48988881111');
  assert.equal(lead.json.lead.status, 'novo');
  const leadId = lead.json.lead.id;

  const semNome = await api('POST', '/api/prospect/leads', { body: { cidade: 'Palhoça' } });
  assert.equal(semNome.status, 400);

  // Importação CSV com ';', duplicado e linha ignorada.
  const csv = [
    'nome;empresa;telefone;email;cidade;segmento',
    'Ana;Padaria Sol;48 99999-0001;ana@exemplo.com;Palhoça;padaria',
    'Carlos Clone;Outra;48988881111;;Palhoça;barbearia',
    ';;;;;',
  ].join('\n');
  const imp = await api('POST', '/api/prospect/leads/import', { body: { csv, listaId } });
  assert.equal(imp.status, 201);
  assert.equal(imp.json.importados, 1);
  assert.equal(imp.json.duplicados, 1);
  assert.equal(imp.json.ignorados, 1);

  // Importação CSV com ',' e lista nova pelo nome.
  const imp2 = await api('POST', '/api/prospect/leads/import', {
    body: { csv: 'nome,empresa,telefone,cidade\nBia,Salão Bia,48977772222,São José', listaNome: 'Salões' },
  });
  assert.equal(imp2.json.importados, 1);
  assert.ok(imp2.json.listaId);

  // Filtros de leads.
  const porLista = await api('GET', `/api/prospect/leads?lista=${listaId}`);
  assert.equal(porLista.json.total, 2);
  const porBusca = await api('GET', '/api/prospect/leads?busca=padaria');
  assert.equal(porBusca.json.total, 1);
  assert.equal(porBusca.json.leads[0].empresa, 'Padaria Sol');

  // PATCH de status reflete no funil/dashboard.
  const patch = await api('PATCH', `/api/prospect/leads/${leadId}`, { body: { status: 'venda' } });
  assert.equal(patch.status, 200);
  assert.equal(patch.json.lead.status, 'venda');
  const dash = await api('GET', '/api/prospect/dashboard');
  assert.equal(dash.json.leadsCapturados, 3);
  assert.equal(dash.json.vendas, 1);
  assert.equal(dash.json.taxaConversao, 33.3);
  assert.equal(dash.json.funil.find((f) => f.etapa === 'Vendas').total, 1);
  assert.equal(dash.json.evolucao.at(-1).leads, 3);
  assert.ok(dash.json.atividadesRecentes.length > 0);

  // Relatórios agrupados do banco.
  const rel = await api('GET', '/api/prospect/reports');
  assert.equal(rel.json.totais.leads, 3);
  assert.equal(rel.json.leadsPorOrigem.find((r) => r.origem === 'importacao_csv').total, 2);
  assert.equal(rel.json.leadsPorCidade.find((r) => r.cidade === 'Palhoça').total, 2);

  // Busca sem GOOGLE_PLACES_API_KEY: 501 claro, sem inventar negócio.
  const busca = await api('POST', '/api/prospect/search', { body: { segmento: 'barbearia', cidade: 'Palhoça' } });
  assert.equal(busca.status, 501);
  assert.match(busca.json.error, /GOOGLE_PLACES_API_KEY/);

  // Isolamento: outro tenant não vê nem apaga dados deste.
  const dashB = await api('GET', '/api/prospect/dashboard', { tenant: 'ten_prospect_b' });
  assert.equal(dashB.json.leadsCapturados, 0);
  const listaB = await api('GET', `/api/prospect/lists/${listaId}`, { tenant: 'ten_prospect_b' });
  assert.equal(listaB.status, 404);
  const apagaB = await api('DELETE', `/api/prospect/leads/${leadId}`, { tenant: 'ten_prospect_b' });
  assert.equal(apagaB.status, 404);
  const leadsB = await api('GET', '/api/prospect/leads', { tenant: 'ten_prospect_b' });
  assert.equal(leadsB.json.total, 0);

  // DELETE do dono funciona.
  const apaga = await api('DELETE', `/api/prospect/leads/${leadId}`);
  assert.equal(apaga.status, 200);
  const apagaLista = await api('DELETE', `/api/prospect/lists/${listaId}`);
  assert.equal(apagaLista.status, 200);
  const listas = await api('GET', '/api/prospect/lists');
  assert.equal(listas.json.listas.length, 1); // restou "Salões"

  console.log('✅ Prospecção CRUD/import/dashboard/relatórios/isolamento validados.');
} finally {
  server.close();
}
