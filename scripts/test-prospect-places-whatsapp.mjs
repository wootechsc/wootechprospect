import assert from 'node:assert/strict';
import express from 'express';
import { registerProspectRoutes } from '../server/prospect/routes.mjs';
import { db } from '../server/db.mjs';
import {
  resolverCategoriaPlaces,
  candidatosWhatsAppBR,
  telefoneCanonicoBR,
  mesclarNegocios,
  filtrarConfianca,
  separarCidadeUf,
} from '../server/prospect/places-core.mjs';
import { criarValidadorWhatsApp } from '../server/prospect/whatsapp-validacao.mjs';

// --- núcleo puro
assert.deepEqual(resolverCategoriaPlaces('Barbearias').categorias, ['barber']);
// Taxonomia real da base nacional (regressão: advogados em São José/SC dava 502
// porque o mapa usava lawyer/law_firm, inexistentes na base).
assert.ok(resolverCategoriaPlaces('advogados').categorias.includes('attorney_or_law_firm'));
assert.ok(resolverCategoriaPlaces('dentistas').categorias.includes('dental_clinic'));
assert.ok(resolverCategoriaPlaces('oficinas').categorias.includes('automotive_repair'));
assert.ok(resolverCategoriaPlaces('imobiliárias').categorias.includes('real_estate_service'));
assert.ok(resolverCategoriaPlaces('clínicas').categorias.includes('doctors_office'));
assert.equal(resolverCategoriaPlaces('chaveiro'), null);
assert.deepEqual(candidatosWhatsAppBR('5548996315740'), ['554896315740', '5548996315740']);
assert.deepEqual(candidatosWhatsAppBR('(48) 9631-5740'), ['554896315740', '5548996315740']);
assert.equal(telefoneCanonicoBR('554896315740'), telefoneCanonicoBR('5548996315740'));
assert.deepEqual(candidatosWhatsAppBR('554832410000'), ['554832410000'], 'fixo só ele mesmo');
assert.equal(telefoneCanonicoBR('5548996315740'), '554896315740');
assert.deepEqual(separarCidadeUf('São José, SC'), { cidadeNome: 'sao jose', uf: 'SC' });
assert.deepEqual(separarCidadeUf('Sao jose sc'), { cidadeNome: 'sao jose', uf: 'SC' });

const mescla = mesclarNegocios(
  [{ fonteId: 'place:1', nome: 'ATM Barber Shop', telefone: '5548999990001', cidade: 'São José', endereco: 'Rua A, 10', site: '', confianca: 0.9 }],
  [
    { fonteId: 'osm:node/9', nome: 'ATM Barbershop', telefone: '554899990001', cidade: 'São José', endereco: '', site: 'https://atm.example', horario: 'Mo-Sa 09:00-19:00' },
    { fonteId: 'osm:node/10', nome: 'Barbearia Exclusiva', telefone: '', cidade: 'São José' },
  ]
);
assert.equal(mescla.negocios.length, 2, 'dedup por telefone canônico + exclusiva do complemento');
assert.equal(mescla.negocios[0].site, 'https://atm.example', 'enriquecimento preenche vazio');
assert.equal(mescla.negocios[0].horario, 'Mo-Sa 09:00-19:00');

const filtro = filtrarConfianca([{ confianca: 0.9 }, { confianca: 0.4 }, { confianca: null }], 0.5);
assert.equal(filtro.mantidos.length, 2);
assert.equal(filtro.removidos.length, 1);

// --- base própria semeada (SQLite de teste) + complemento fake
db.exec(`DELETE FROM prospect_places; DELETE FROM prospect_whatsapp_checks;`);
const insPlace = db.prepare(
  `INSERT INTO prospect_places (id, nome, nome_norm, categoria, cidade, cidade_norm, uf, endereco, cep, telefone, telefones, site, email, socials, lat, lon, confianca, release, updated_at)
   VALUES (?, ?, ?, 'barber', 'São José', 'sao jose', 'SC', ?, '88100-000', ?, ?, ?, '', '[]', -27.6, -48.63, ?, 'teste', '')`
);
insPlace.run('p1', 'Barbearia Um', 'barbearia um', 'Rua A, 10', '5548999990001', '["5548999990001"]', 'https://um.example', 0.95);
insPlace.run('p2', 'Barbearia Dois', 'barbearia dois', 'Rua B, 20', '5548999990002', '["5548999990002"]', '', 0.8);
insPlace.run('p3', 'Barbearia Fraca', 'barbearia fraca', 'Rua C, 30', '5548999990003', '["5548999990003"]', '', 0.4);

// --- validador com adapter fake (nenhuma rede, nenhuma mensagem)
const chamadas = [];
const adapterFake = {
  async checkExists(session, phone) {
    chamadas.push(['check', phone]);
    // só existe na forma canônica sem o 9 (falso negativo com 9, como no real)
    return phone === '554899990001'
      ? { numberExists: true, chatId: '554899990001@c.us' }
      : { numberExists: false, chatId: '' };
  },
  async getContact() {
    chamadas.push(['contact']);
    return { name: '', pushname: 'Barbearia Um Oficial' };
  },
  async getProfilePicture() {
    chamadas.push(['foto']);
    return 'https://pps.whatsapp.net/fake.jpg';
  },
};
const validador = criarValidadorWhatsApp({
  adapter: adapterFake,
  config: { baseUrl: 'http://interno:3000', apiKey: 'x', session: 'sessao-teste', intervaloMs: 0, tetoHora: 60 },
  fetchImpl: async () => ({
    ok: true,
    headers: { get: () => 'image/jpeg' },
    arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff]).buffer,
  }),
  dormir: async () => {},
});
const v1 = await validador.validar('tenant-wa', '5548999990001');
assert.equal(v1.status, 'valido');
assert.equal(v1.pushname, 'Barbearia Um Oficial');
assert.equal(v1.temFoto, true);
assert.deepEqual(chamadas.filter((c) => c[0] === 'check').map((c) => c[1]), ['554899990001']);
const chamadasAntes = chamadas.length;
const v2 = await validador.validar('tenant-wa', '(48) 99999-0001');
assert.equal(v2.doCache, true, 'cache 7 dias por tenant+telefone canônico');
assert.equal(chamadas.length, chamadasAntes, 'cache não consulta de novo');
const vSem = await validador.validar('tenant-wa', '554832410000');
assert.equal(vSem.status, 'sem_whatsapp');
const foto = await validador.foto('tenant-wa', '5548999990001');
assert.ok(foto?.buffer?.length, 'foto via proxy/cache');

// --- rotas: busca na base + mescla, sem fonte nomeada, selo WhatsApp
const app = express();
app.use(express.json());
registerProspectRoutes(app, {
  resolveTenant: (req) => req.headers['x-test-tenant'] || 'tenant-1',
  sendWhatsAppText: async () => {},
  placesApiKey: '',
  schedulerMs: 0,
  dormir: async () => {},
  validadorWhatsApp: validador,
  buscadorOsm: {
    async buscar() {
      return {
        negocios: [
          { fonteId: 'osm:node/1', nome: 'Barbearia Um', empresa: 'Barbearia Um', telefone: '554899990001', cidade: 'São José', uf: 'SC', segmento: 'barbearia', endereco: '', site: '', instagram: '@barbeariaum', horario: 'Mo-Sa 09:00-19:00', lat: -27.6, lon: -48.63 },
          { fonteId: 'osm:node/2', nome: 'Barbearia Exclusiva', empresa: 'Barbearia Exclusiva', telefone: '', cidade: 'São José', uf: 'SC', segmento: 'barbearia', endereco: 'Rua Z, 1', site: '', instagram: '', horario: '', lat: null, lon: null },
        ],
        cidadeResolvida: { nome: 'São José', uf: 'SC' },
        avisos: [],
      };
    },
  },
});

const server = app.listen(0, async () => {
  try {
    const base = `http://localhost:${server.address().port}`;
    const post = async (path, body, tenant = 'tenant-places') => {
      const r = await fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-tenant': tenant },
        body: JSON.stringify(body),
      });
      return { status: r.status, json: await r.json() };
    };

    const busca = await post('/api/prospect/search', { segmento: 'Barbearias', cidade: 'São José SC' });
    assert.equal(busca.status, 200);
    assert.equal(busca.json.total, 3, '2 da base (confiança>=0,5) + 1 exclusiva do complemento');
    assert.equal(busca.json.totalEncontrado, 3);
    assert.equal(busca.json.filtradosBaixaConfianca, 1);
    assert.equal(busca.json.cobertura, 'ampla');
    assert.ok(!JSON.stringify(busca.json).match(/openstreetmap|overpass|overture|waha/i), 'nenhuma fonte nomeada');
    const um = busca.json.negocios.find((n) => n.nome === 'Barbearia Um');
    assert.equal(um.endereco, 'Rua A, 10');
    assert.equal(um.horario, 'Mo-Sa 09:00-19:00', 'horário veio do enriquecimento');
    assert.ok(um.leadId, 'resultado traz leadId');

    const busca2 = await post('/api/prospect/search', { segmento: 'Barbearias', cidade: 'São José SC' });
    assert.equal(busca2.json.leadsCriados, 0, 'repetir busca não duplica');
    assert.equal(busca2.json.duplicados, 3);

    const valida = await post('/api/prospect/whatsapp/validar', { telefone: '5548999990001', leadId: um.leadId });
    assert.equal(valida.json.whatsapp.status, 'valido');
    assert.equal(valida.json.whatsapp.pushname, 'Barbearia Um Oficial');
    assert.ok(valida.json.whatsapp.fotoUrl.startsWith('/api/prospect/whatsapp/foto'), 'foto só via proxy');

    const fotoResp = await fetch(`${base}/api/prospect/whatsapp/foto?telefone=5548999990001`, {
      headers: { 'x-test-tenant': 'tenant-places' },
    });
    assert.equal(fotoResp.status, 200);
    assert.match(fotoResp.headers.get('content-type'), /image/);

    console.log('✅ Places (base+mescla+confiança) e validação WhatsApp (selo/cache/foto) validados.');
  } finally {
    server.close();
  }
});
