import assert from 'node:assert/strict';
import express from 'express';
import { registerProspectRoutes } from '../server/prospect/routes.mjs';
import { criarBuscadorOsm, resolverSegmentoOsm } from '../server/prospect/busca-osm.mjs';

let chamadas = {};
let falharOverpass = false;

const fake = async (url, init = {}) => {
  const host = new URL(url).host;
  chamadas[host] = (chamadas[host] || 0) + 1;
  if (falharOverpass && host.includes('overpass')) {
    return { ok: false, status: 502, json: async () => ({}) };
  }

  if (host === 'nominatim.openstreetmap.org') {
    const q = new URL(url).searchParams.get('q') || '';
    if (q.includes('CidadeInexistente')) {
      return { ok: true, status: 200, json: async () => [] };
    }
    return {
      ok: true, status: 200,
      json: async () => [{
        osm_type: 'relation', osm_id: 296626, lat: '-27.6157733', lon: '-48.6276491',
        boundingbox: ['-27.6626', '-27.5172', '-48.7460', '-48.5686'],
        address: { municipality: 'São José', 'ISO3166-2-lvl4': 'BR-SC' }
      }]
    };
  }

  if (host.includes('overpass')) {
    return {
      ok: true, status: 200,
      json: async () => ({
        elements: [
          { type: 'node', id: 1, lat: -27.59, lon: -48.63, tags: { name: 'Mexicano Barbearia', shop: 'hairdresser', hairdresser: 'barber', mobile: '(48) 99631-5740', 'addr:street': 'Rua Afrísio de Senna Vaz', 'addr:suburb': 'Serraria' } },
          { type: 'node', id: 2, tags: { name: 'Barbearia do Gui', shop: 'hairdresser', phone: '48 3241-0000' } },
          { type: 'node', id: 3, tags: { name: 'Status Cabeleireiro', shop: 'hairdresser' } },
          { type: 'way', id: 4, center: { lat: -27.6, lon: -48.62 }, tags: { name: 'Sultão da Barba', shop: 'beauty' } }
        ]
      })
    };
  }

  if (host === 'photon.komoot.io') {
    return {
      ok: true, status: 200,
      json: async () => ({
        features: [
          { geometry: { coordinates: [-48.63, -27.59] }, properties: { osm_type: 'N', osm_id: 1, name: 'Mexicano Barbearia', city: 'São José', osm_key: 'shop', osm_value: 'hairdresser', street: 'Rua Afrísio de Senna Vaz' } },
          { geometry: { coordinates: [-48.5, -27.59] }, properties: { osm_type: 'N', osm_id: 99, name: 'Barbearia Floripa', city: 'Florianópolis', osm_key: 'shop', osm_value: 'hairdresser' } }
        ]
      })
    };
  }

  if (host === 'api.openstreetmap.org') {
    return {
      ok: true, status: 200,
      json: async () => ({
        elements: [{ type: 'node', id: 1, tags: { name: 'Mexicano Barbearia', shop: 'hairdresser', hairdresser: 'barber', mobile: '(48) 99631-5740' } }]
      })
    };
  }

  return { ok: false, status: 500, json: async () => ({}) };
};

// Testes do módulo
const segBarb = resolverSegmentoOsm('Barbearias');
assert.equal(segBarb.chave, 'barbearia');
assert.equal(resolverSegmentoOsm('chaveiro').cfg, null);
assert.equal(resolverSegmentoOsm('academias').chave, 'academia');

let buscador = criarBuscadorOsm({ fetchImpl: fake, dormir: async () => {} });
let r = await buscador.buscar({ segmento: 'Barbearias', cidade: 'Sao jose sc' });
assert.equal(r.total, 3);
assert.equal(r.comTelefone, 2);
assert.equal(r.fonte, 'openstreetmap');
assert.equal(r.via, 'overpass');
assert.ok(r.atribuicao.includes('ODbL'));
assert.equal(r.cidadeResolvida.nome, 'São José');
assert.equal(r.cidadeResolvida.uf, 'SC');

const mexicano = r.negocios.find(l => l.nome === 'Mexicano Barbearia');
assert.equal(mexicano.telefone, '5548996315740');
assert.equal(mexicano.telefoneTipo, 'whatsapp');
const sultao = r.negocios.find(l => l.nome === 'Sultão da Barba');
assert.ok(sultao, 'barbearia em shop=beauty entra pelo nome');
assert.equal(sultao.telefone, '', 'sem telefone na fonte = vazio, nunca inventado');
assert.ok(!r.negocios.some(l => l.nome === 'Status Cabeleireiro'), 'vizinho de tag não entra como barbearia');

const chamadasOverpassAntes = chamadas['overpass-api.de'] || 0;
const r2 = await buscador.buscar({ segmento: 'Barbearias', cidade: 'Sao jose sc' });
assert.equal(r2.doCache, true);
assert.equal(chamadas['overpass-api.de'] || 0, chamadasOverpassAntes);

falharOverpass = true;
buscador = criarBuscadorOsm({ fetchImpl: fake, dormir: async () => {} });
const r3 = await buscador.buscar({ segmento: 'Barbearias', cidade: 'Sao jose sc' });
assert.equal(r3.via, 'photon');
assert.equal(r3.total, 1); // Floripa é outra cidade, deve ser filtrada por cidadeResolvida
assert.ok(r3.negocios.every(l => l.nome !== 'Barbearia Floripa'));
assert.equal(r3.negocios[0].nome, 'Mexicano Barbearia');
assert.equal(r3.negocios[0].telefone, '5548996315740', 'telefone completado via OSM API');

await assert.rejects(
  () => buscador.buscar({ segmento: 'Barbearias', cidade: 'CidadeInexistente' }),
  (err) => {
    assert.equal(err.status, 422);
    assert.equal(err.code, 'CIDADE_NAO_ENCONTRADA');
    return true;
  }
);

falharOverpass = false;
const fakeTotal = async () => ({ ok: false, status: 502, json: async () => ({}) });
buscador = criarBuscadorOsm({ fetchImpl: fakeTotal, dormir: async () => {} });
await assert.rejects(
  () => buscador.buscar({ segmento: 'Barbearias', cidade: 'Sao jose sc' }),
  (err) => {
    assert.equal(err.status, 502);
    assert.equal(err.code, 'FONTE_PUBLICA_INDISPONIVEL');
    assert.ok(!err.message.includes('chave'));
    return true;
  }
);

// Testes de Rota
const app = express();
app.use(express.json());
registerProspectRoutes(app, {
  resolveTenant: (req) => req.headers['x-test-tenant'] || 'tenant-1',
  sendWhatsAppText: async () => {},
  placesApiKey: '',
  schedulerMs: 0,
  fetchImpl: fake,
  dormir: async () => {}
});

const server = app.listen(0, async () => {
  try {
    const port = server.address().port;
    const base = `http://localhost:${port}`;

    const res1 = await fetch(`${base}/api/prospect/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-tenant': 'tenant-A' },
      body: JSON.stringify({ segmento: 'Barbearias', cidade: 'Sao jose sc' })
    });
    assert.equal(res1.status, 200);
    const data1 = await res1.json();
    assert.equal(data1.total, 3);
    assert.equal(data1.leadsCriados, 3);
    assert.equal(data1.duplicados, 0);
    assert.ok(data1.listaId);
    assert.ok(!JSON.stringify(data1).match(/openstreetmap|overpass|overture/i), 'nenhuma fonte nomeada na resposta');
    assert.ok(data1.avisos.length > 0);

    const res2 = await fetch(`${base}/api/prospect/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-tenant': 'tenant-A' },
      body: JSON.stringify({ segmento: 'Barbearias', cidade: 'Sao jose sc' })
    });
    const data2 = await res2.json();
    assert.equal(data2.leadsCriados, 0);
    assert.equal(data2.duplicados, 3);
    assert.equal(data2.listaId, data1.listaId);

    const res3 = await fetch(`${base}/api/prospect/lists`, {
      headers: { 'x-test-tenant': 'tenant-A' }
    });
    const data3 = await res3.json();
    assert.ok(data3.listas.some(l => l.origem === 'busca_empresas' && l.totalLeads === 3));

    const res4 = await fetch(`${base}/api/prospect/dashboard`, {
      headers: { 'x-test-tenant': 'tenant-A' }
    });
    const data4 = await res4.json();
    assert.equal(data4.negociosEncontrados, 3);

    const res5 = await fetch(`${base}/api/prospect/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-tenant': 'tenant-B' },
      body: JSON.stringify({ segmento: 'Barbearias', cidade: 'Sao jose sc' })
    });
    const data5 = await res5.json();
    assert.equal(data5.leadsCriados, 3);
    assert.equal(data5.duplicados, 0);

    const res6 = await fetch(`${base}/api/prospect/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-tenant': 'tenant-A' },
      body: JSON.stringify({ segmento: 'Barbearias', cidade: 'CidadeInexistente' })
    });
    assert.equal(res6.status, 422);
    const data6 = await res6.json();
    assert.equal(data6.code, 'CIDADE_NAO_ENCONTRADA');

    console.log('✅ Busca OSM sem chave (módulo+rota, dedup, cache, fallback, erros honestos) validada.');
  } finally {
    server.close();
  }
});