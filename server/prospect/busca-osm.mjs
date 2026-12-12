// Busca de empresas sem chave via OpenStreetMap: Nominatim -> Overpass -> Photon/OSM API.
// Dados ODbL. Atribuição obrigatória. Código gerado por FreeLLM e revisado.

export const ATRIBUICAO_OSM = '© OpenStreetMap contributors (ODbL)';
export const USER_AGENT_OSM = 'WooTechProspect/1.0 (busca sem API; contato suporte@wootech.com.br)';

export function normalizarTexto(v) {
  if (!v) return '';
  return String(v)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

export const SEGMENTOS_OSM = {
  barbearia: {
    sinonimos: ['barbearias','barbeiro','barber','barbershop','barba'],
    tags: [['shop','hairdresser'],['shop','beauty']],
    nomeRegex: /barbear|barber|barba/,
    tagExtra: ['hairdresser','barber'],
    filtroEstrito: true,
    cnae: ['9602501'],
    termoPhoton: 'barbearia'
  },
  'salao de beleza': {
    sinonimos: ['salao','cabeleireiro','cabeleireira','estetica','beleza'],
    tags: [['shop','hairdresser'],['shop','beauty']],
    nomeRegex: /salao|cabelo|beleza|estetica|studio/,
    tagExtra: null,
    filtroEstrito: false,
    cnae: ['9602501','9602502'],
    termoPhoton: 'salão de beleza'
  },
  academia: {
    sinonimos: ['academias','musculacao','crossfit','fitness'],
    tags: [['leisure','fitness_centre'],['sport','fitness']],
    nomeRegex: /academia|fitness|crossfit|muscula/,
    tagExtra: null,
    filtroEstrito: false,
    cnae: ['9313100'],
    termoPhoton: 'academia'
  },
  restaurante: {
    sinonimos: ['restaurantes','pizzaria','lanchonete','hamburgueria'],
    tags: [['amenity','restaurant'],['amenity','fast_food'],['amenity','cafe']],
    nomeRegex: /restaurante|pizzaria|lanche|burger|grill|cozinha/,
    tagExtra: null,
    filtroEstrito: false,
    cnae: ['5611201','5611203'],
    termoPhoton: 'restaurante'
  },
  farmacia: {
    sinonimos: ['farmacias','drogaria'],
    tags: [['amenity','pharmacy'],['shop','chemist']],
    nomeRegex: /farmacia|drogaria/,
    tagExtra: null,
    filtroEstrito: false,
    cnae: ['4771701'],
    termoPhoton: 'farmacia'
  },
  petshop: {
    sinonimos: ['pet shop','petshops','veterinaria','clinica veterinaria'],
    tags: [['shop','pet'],['amenity','veterinary']],
    nomeRegex: /pet|veterinari/,
    tagExtra: null,
    filtroEstrito: false,
    cnae: ['4789004','7500100'],
    termoPhoton: 'pet shop'
  },
  oficina: {
    sinonimos: ['oficinas','mecanica','auto center','borracharia'],
    tags: [['shop','car_repair'],['craft','car_repair']],
    nomeRegex: /oficina|mecanic|auto ?center|borracharia/,
    tagExtra: null,
    filtroEstrito: false,
    cnae: ['4520001'],
    termoPhoton: 'oficina mecânica'
  },
  imobiliaria: {
    sinonimos: ['imobiliarias','corretora de imoveis'],
    tags: [['office','estate_agent']],
    nomeRegex: /imobiliaria|imoveis/,
    tagExtra: null,
    filtroEstrito: false,
    cnae: ['6821801','6821802'],
    termoPhoton: 'imobiliaria'
  },
  dentista: {
    sinonimos: ['dentistas','clinica odontologica','odontologia'],
    tags: [['amenity','dentist'],['healthcare','dentist']],
    nomeRegex: /odonto|dentista|dental/,
    tagExtra: null,
    filtroEstrito: false,
    cnae: ['8630504'],
    termoPhoton: 'dentista'
  },
  advocacia: {
    sinonimos: ['advogado','advogados','escritorio de advocacia'],
    tags: [['office','lawyer']],
    nomeRegex: /advocacia|advogad/,
    tagExtra: null,
    filtroEstrito: false,
    cnae: ['6911701'],
    termoPhoton: 'advocacia'
  }
};

export function resolverSegmentoOsm(segmento) {
  const n = normalizarTexto(segmento);
  for (const [chave, cfg] of Object.entries(SEGMENTOS_OSM)) {
    if (n === normalizarTexto(chave) || cfg.sinonimos.some(s => n === normalizarTexto(s)))
      return { chave, cfg };
  }
  for (const [chave, cfg] of Object.entries(SEGMENTOS_OSM)) {
    if (n.includes(normalizarTexto(chave)) || cfg.sinonimos.some(s => n.includes(normalizarTexto(s))))
      return { chave, cfg };
  }
  return { chave: null, cfg: null };
}

function somenteDigitos(v) { return String(v || '').replace(/\D/g, ''); }

function telefoneDasTags(tags) {
  const ordem = ['contact:whatsapp','whatsapp','mobile','contact:mobile','phone','contact:phone'];
  for (const k of ordem) {
    if (tags[k]) {
      const bruto = String(tags[k]).split(';')[0].trim();
      const dig = somenteDigitos(bruto);
      if ((dig.length === 10 || dig.length === 11) && !dig.startsWith('55'))
        return { telefone: '55' + dig, telefoneTipo: (k.includes('whatsapp') || k.includes('mobile')) ? 'whatsapp' : 'telefone' };
      if (dig.length >= 12 && dig.length <= 13)
        return { telefone: dig, telefoneTipo: (k.includes('whatsapp') || k.includes('mobile')) ? 'whatsapp' : 'telefone' };
    }
  }
  return { telefone: '', telefoneTipo: '' };
}

function enderecoDasTags(tags, cidade, uf) {
  const rua = tags['addr:street'] || '';
  const num = tags['addr:housenumber'] || '';
  const bairro = tags['addr:suburb'] || tags['addr:neighbourhood'] || '';
  const partes = [
    rua + (num ? ', ' + num : ''),
    bairro,
    cidade,
    uf
  ].filter(p => p && p.trim());
  return partes.join(' — ');
}

export function negocioDoElementoOsm(el, segmento, cidadeInfo, cfg) {
  if (!el.tags || !el.tags.name) return null;
  const nome = el.tags.name;
  const { telefone, telefoneTipo } = telefoneDasTags(el.tags);
  const endereco = enderecoDasTags(el.tags, cidadeInfo.nome, cidadeInfo.uf);
  let score = cfg ? 0 : 1;
  if (cfg) {
    if (cfg.tagExtra && el.tags[cfg.tagExtra[0]] === cfg.tagExtra[1]) score += 3;
    if (cfg.nomeRegex.test(normalizarTexto(nome))) score += 3;
    if (cfg.tags[0] && el.tags[cfg.tags[0][0]] === cfg.tags[0][1]) score += 1;
    if (telefone) score += 1;
  }
  const tipos = [];
  for (const k of ['shop','amenity','leisure','office','craft','healthcare','sport','hairdresser']) {
    if (el.tags[k]) tipos.push(`${k}=${el.tags[k]}`);
  }
  return {
    fonteId: `osm:${el.type}/${el.id}`,
    placeId: '',
    nome,
    empresa: nome,
    telefone,
    telefoneTipo,
    email: el.tags['contact:email'] || el.tags.email || '',
    cidade: cidadeInfo.nome,
    uf: cidadeInfo.uf,
    segmento,
    endereco,
    site: el.tags.website || el.tags['contact:website'] || '',
    instagram: el.tags['contact:instagram'] || '',
    avaliacao: null,
    statusNegocio: '',
    lat: el.lat ?? el.center?.lat ?? null,
    lon: el.lon ?? el.center?.lon ?? null,
    tipos,
    score
  };
}

export function deduplicarNegocios(negocios) {
  const vistos = new Set();
  const resultado = [];
  let duplicados = 0;
  for (const n of negocios) {
    const chaves = [
      n.fonteId,
      'tel:' + n.telefone,
      'nome:' + normalizarTexto(n.nome) + '|' + normalizarTexto(n.cidade)
    ];
    const jaExiste = chaves.some(c => c && c !== 'nome:|' && c !== 'tel:' && vistos.has(c));
    if (jaExiste) { duplicados++; continue; }
    chaves.forEach(c => { if (c && c !== 'nome:|' && c !== 'tel:') vistos.add(c); });
    resultado.push(n);
  }
  return { negocios: resultado, duplicados };
}const TTL_CIDADE_MS = 30*86400_000; const TTL_BUSCA_MS = 7*86400_000;
const OVERPASS_HOSTS = ['https://overpass-api.de/api/interpreter','https://overpass.private.coffee/api/interpreter'];
export function criarBuscadorOsm({ fetchImpl = globalThis.fetch, dormir = (ms)=>new Promise(r=>setTimeout(r,ms)), agora = ()=>Date.now() } = {}) {
  const cache = new Map();
  function lerCache(chave){ const c=cache.get(chave); if(c && agora()<c.expira) return c.valor; return null; }
  function gravarCache(chave,valor,ttl){ cache.set(chave,{expira:agora()+ttl,valor}); }
  let filaNominatim = Promise.resolve(); let ultimoInicioNominatim = 0;
  async function fetchJson(url, {timeoutMs=15000, init={}}={}){
    const res = await fetchImpl(url, { ...init, headers:{ 'User-Agent':USER_AGENT_OSM,'Accept-Language':'pt-BR',...init.headers }, signal: AbortSignal.timeout(timeoutMs) });
    if(!res.ok){ const e = new Error(`HTTP ${res.status}`); e.statusHttp=res.status; throw e; }
    return res.json();
  }
  async function resolverCidade(cidade){
    const chave = 'cidade:'+normalizarTexto(cidade);
    const cached = lerCache(chave);
    if(cached) return cached;
    const UFS_BR = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];
    const tokens = normalizarTexto(cidade).split(' ').filter(Boolean);
    let ufPedida = null;
    for(let i=tokens.length-1;i>=0;i--){
      const t = tokens[i].toUpperCase();
      if(UFS_BR.includes(t) && t.length===2){ ufPedida = t; break; }
    }
    return filaNominatim = filaNominatim.catch(()=>{}).then(async ()=>{
      const espera = Math.max(0, 1100 - (agora() - ultimoInicioNominatim));
      await dormir(espera);
      ultimoInicioNominatim = agora();
      const params = new URLSearchParams({q:`${cidade}, Brasil`,format:'jsonv2',limit:'5',addressdetails:'1'});
      let itens;
      try {
        itens = await fetchJson(`https://nominatim.openstreetmap.org/search?${params}`, {timeoutMs:15000});
      } catch {
        const erro = new Error('A fonte pública de negócios está indisponível agora. Nenhum resultado foi inventado — tente novamente em alguns minutos.');
        erro.status = 502; erro.code = 'FONTE_PUBLICA_INDISPONIVEL';
        throw erro;
      }
      let candidatos = itens.filter(i => i.osm_type==='relation' && i.address?.municipality);
      if(ufPedida){
        const filtrados = candidatos.filter(i => (i.address?.['ISO3166-2-lvl4']||'').endsWith('-'+ufPedida));
        if(filtrados.length) candidatos = filtrados;
      }
      const escolhido = candidatos[0];
      if(!escolhido){
        const erro = new Error(`Não encontramos o município "${cidade}" na fonte pública. Confira o nome e a UF (ex.: "São José, SC") e tente de novo.`);
        erro.status=422; erro.code='CIDADE_NAO_ENCONTRADA';
        erro.sugestoes = itens.slice(0,5).map(i=>({nome:i.address?.municipality||i.address?.city||i.name||'',uf:(i.address?.['ISO3166-2-lvl4']||'').slice(-2)}));
        throw erro;
      }
      const [s,n,w,e] = escolhido.boundingbox;
      const bbox = [Number(w), Number(s), Number(e), Number(n)];
      const info = {
        nome: escolhido.address.municipality,
        uf: (escolhido.address?.['ISO3166-2-lvl4']||'').slice(-2),
        relationId: escolhido.osm_id,
        areaId: 3600000000 + Number(escolhido.osm_id),
        bbox,
        lat: Number(escolhido.lat),
        lon: Number(escolhido.lon)
      };
      gravarCache(chave, info, TTL_CIDADE_MS);
      return info;
    });
  }
  async function buscarOverpass(cfg, cidadeInfo){
    const query = `[out:json][timeout:25][maxsize:67108864];area(${cidadeInfo.areaId})->.a;(${cfg.tags.map(([k,v])=>`nwr["${k}"="${v}"](area.a);`).join('')});out center tags 200;`;
    let ultimoErro;
    for(let i=0; i<3; i++){
      const host = OVERPASS_HOSTS[i%2];
      try {
        const json = await fetchJson(host, {
          timeoutMs: 35000,
          init: {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({data: query}).toString()
          }
        });
        return json.elements || [];
      } catch(err){
        ultimoErro = err;
        if(i < 2) await dormir(3000 * 2**i);
      }
    }
    throw ultimoErro;
  }
  async function enriquecerTags(elementos) {
    for (const tipo of ['node', 'way', 'relation']) {
      const ids = elementos.filter((e) => e.type === tipo).slice(0, 100).map((e) => e.id).join(',');
      if (!ids) continue;
      try {
        const r = await fetchJson(`https://api.openstreetmap.org/api/0.6/${tipo}s.json?${tipo}s=${ids}`, { timeoutMs: 15000 });
        for (const el of r.elements || []) {
          const alvo = elementos.find((e) => e.type === tipo && String(e.id) === String(el.id));
          if (alvo && el.tags) Object.assign(alvo.tags, el.tags);
        }
      } catch { /* enriquecimento é opcional: mantém as tags do Photon */ }
    }
    return elementos;
  }
  async function buscarPhoton(termo, cidadeInfo) {
    const sp = new URLSearchParams({ q: termo, lat: String(cidadeInfo.lat), lon: String(cidadeInfo.lon), limit: '50', bbox: cidadeInfo.bbox.join(',') });
    const r = await fetchJson(`https://photon.komoot.io/api/?${sp}`, { timeoutMs: 15000 });
    const tipos = { N: 'node', W: 'way', R: 'relation' };
    const normCidade = normalizarTexto(cidadeInfo.nome);
    const elems = (r.features || [])
      .filter((f) => normalizarTexto(f.properties?.city) === normCidade)
      .map((f) => {
        const p = f.properties || {};
        return {
          type: tipos[p.osm_type],
          id: p.osm_id,
          lat: f.geometry?.coordinates?.[1] ?? null,
          lon: f.geometry?.coordinates?.[0] ?? null,
          tags: {
            name: p.name || '',
            ...(p.osm_key ? { [p.osm_key]: p.osm_value } : {}),
            'addr:street': p.street || '',
            'addr:housenumber': p.housenumber || '',
            'addr:suburb': p.district || '',
          },
        };
      })
      .filter((e) => e.type && e.id);
    return enriquecerTags(elems);
  }
async function buscar({segmento,cidade,limite=50}){const limiteFinal=Math.max(1,Math.min(100,limite||50));const{cfg}=resolverSegmentoOsm(segmento);const cidadeInfo=await resolverCidade(cidade);const chaveCache=`busca:${normalizarTexto(segmento)}|${normalizarTexto(cidadeInfo.nome)}|${cidadeInfo.uf}`;const c=lerCache(chaveCache);if(c){const fatia=c.negocios.slice(0,limiteFinal);return{...c,negocios:fatia,total:Math.min(c.total,limiteFinal),comTelefone:fatia.filter(n=>n.telefone).length,doCache:true}}
const avisos=['Fonte pública colaborativa (OpenStreetMap): a cobertura é parcial — nem todo negócio da cidade está mapeado.'];let elementos=null,via=null;if(cfg){try{elementos=await buscarOverpass(cfg,cidadeInfo);via='overpass'}catch{elementos=null}}
if(!elementos){const termo=cfg?cfg.termoPhoton:segmento;try{elementos=await buscarPhoton(termo,cidadeInfo);via='photon';if(cfg)avisos.push('A consulta principal à fonte pública estava ocupada; usamos a fonte alternativa — a cobertura pode ser menor.')}catch{throw{status:502,code:'FONTE_PUBLICA_INDISPONIVEL',message:'A fonte pública de negócios está indisponível agora. Nenhum resultado foi inventado — tente novamente em alguns minutos.'}}}
if(!cfg)avisos.push(`Segmento "${segmento}" ainda não tem mapeamento de categorias; fizemos busca textual pelo nome na fonte pública.`);
let negocios=elementos.map(el=>negocioDoElementoOsm(el,segmento,cidadeInfo,cfg)).filter(Boolean);if(cfg?.filtroEstrito)negocios=negocios.filter(n=>(n.score||0)>=3);negocios.sort((a,b)=>(b.score||0)-(a.score||0)||(a.nome||'').localeCompare(b.nome||'','pt-BR'));
const{negocios:unicos}=deduplicarNegocios(negocios);if(unicos.length===0)avisos.push(`Nenhum negócio desse segmento está mapeado em ${cidadeInfo.nome} na fonte pública. Isso não significa que não existam — tente ampliar o segmento ou importar uma lista.`);
const resultado={negocios:unicos,total:unicos.length,comTelefone:unicos.filter(n=>n.telefone).length,fonte:'openstreetmap',via,atribuicao:ATRIBUICAO_OSM,cobertura:'parcial',cidadeResolvida:{nome:cidadeInfo.nome,uf:cidadeInfo.uf},avisos};gravarCache(chaveCache,resultado,TTL_BUSCA_MS);const fatia=unicos.slice(0,limiteFinal);return{...resultado,negocios:fatia,total:Math.min(unicos.length,limiteFinal),comTelefone:fatia.filter(n=>n.telefone).length,doCache:false}}
return{buscar,_cache:cache,_resolverCidade:resolverCidade}}

export async function enriquecerMinhaReceita({fetchImpl=globalThis.fetch,cfg,uf,municipioIbge}={}){if(!cfg?.cnae?.length||!uf||!municipioIbge)return{ok:false,aviso:'Enriquecimento CNPJ não configurado para este segmento/cidade.'};try{const res=await fetchImpl(`https://minhareceita.org/?uf=${encodeURIComponent(uf)}&cnae_fiscal=${encodeURIComponent(cfg.cnae[0])}&municipio=${encodeURIComponent(municipioIbge)}&limit=20`,{headers:{'User-Agent':USER_AGENT_OSM},signal:AbortSignal.timeout(15000)});if(!res.ok)return{ok:false,aviso:`Minha Receita respondeu ${res.status}; enriquecimento ignorado.`};const data=await res.json();const itens=Array.isArray(data)?data:data.data||[];const ativas=itens.filter(i=>normalizarTexto(i.descricao_situacao_cadastral||i.situacao_cadastral||'')==='ativa');return{ok:true,totalAmostra:itens.length,ativos:ativas.length,aviso:'Amostra cadastral (Receita Federal via Minha Receita), sem baixar a base: contato pode estar desatualizado.'}}catch{return{ok:false,aviso:'Minha Receita indisponível agora; enriquecimento ignorado.'}}}// Opcional, nunca bloqueia a busca, nunca armazena base da RFB