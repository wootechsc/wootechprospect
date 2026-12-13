/**
 * Núcleo puro da busca de empresas (sem I/O): mapa de categorias pt-BR,
 * normalização de telefone brasileiro, candidatos de WhatsApp (com/sem 9º
 * dígito), deduplicação forte entre fontes e filtro de confiança.
 *
 * Critério de confiança (documentado): a base de referência traz um score de
 * existência 0–1 por empresa. A ingestão guarda score >= 0,3; a busca exibe
 * por padrão score >= 0,5 (abaixo disso a chance de empresa fechada/duplicada
 * é alta — no teste São José/SC, 48 de 250 estavam abaixo de 0,5). Registros
 * sem score (fonte complementar) nunca são filtrados por confiança.
 * Rascunho inicial via FreeLLM, revisado/corrigido manualmente.
 */
import { normalizarTexto } from './busca-osm.mjs';

export { normalizarTexto };

export const CONFIANCA_MINIMA_INGESTAO = 0.3;
export const CONFIANCA_MINIMA_BUSCA = 0.5;

// Segmento pt-BR -> categorias da taxonomia da base de referência.
// Chaves e sinônimos já normalizados (sem acento, minúsculos).
export const CATEGORIAS_PLACES = {
  barbearia: { rotulo: 'Barbearia', categorias: ['barber'], sinonimos: ['barbearias', 'barbeiro', 'barber', 'barbershop'] },
  'salao de beleza': { rotulo: 'Salão de beleza', categorias: ['beauty_salon', 'hair_salon'], sinonimos: ['salao', 'cabeleireiro', 'cabeleireira', 'estetica', 'beleza'] },
  academia: { rotulo: 'Academia', categorias: ['gym', 'sport_or_fitness_facility', 'pilates_studio'], sinonimos: ['academias', 'musculacao', 'crossfit', 'fitness'] },
  restaurante: { rotulo: 'Restaurante', categorias: ['restaurant'], sinonimos: ['restaurantes'] },
  pizzaria: { rotulo: 'Pizzaria', categorias: ['pizza_restaurant'], sinonimos: ['pizzarias', 'pizza'] },
  lanchonete: { rotulo: 'Lanchonete', categorias: ['fast_food_restaurant', 'sandwich_shop', 'burger_restaurant', 'diner'], sinonimos: ['lanchonetes', 'hamburgueria', 'lanche'] },
  bar: { rotulo: 'Bar', categorias: ['bar', 'pub'], sinonimos: ['bares', 'boteco'] },
  padaria: { rotulo: 'Padaria', categorias: ['bakery'], sinonimos: ['padarias', 'panificadora'] },
  mercado: { rotulo: 'Mercado', categorias: ['grocery_store', 'convenience_store'], sinonimos: ['mercados', 'supermercado', 'minimercado', 'mercearia'] },
  farmacia: { rotulo: 'Farmácia', categorias: ['pharmacy', 'drugstore'], sinonimos: ['farmacias', 'drogaria'] },
  petshop: { rotulo: 'Pet shop', categorias: ['pet_store', 'veterinarian', 'pet_groomer', 'animal_or_pet_service'], sinonimos: ['pet shop', 'petshops', 'veterinaria', 'clinica veterinaria'] },
  oficina: { rotulo: 'Oficina', categorias: ['automotive_repair', 'automotive_service', 'auto_body_shop'], sinonimos: ['oficinas', 'mecanica', 'auto center', 'borracharia'] },
  imobiliaria: { rotulo: 'Imobiliária', categorias: ['real_estate_service', 'real_estate_agent'], sinonimos: ['imobiliarias', 'corretora de imoveis'] },
  dentista: { rotulo: 'Dentista', categorias: ['dental_clinic', 'general_dentistry', 'cosmetic_dentistry', 'pediatric_dentistry', 'orthodontics', 'endodontics', 'oral_and_maxillofacial_surgery', 'prosthodontics', 'periodontics'], sinonimos: ['dentistas', 'clinica odontologica', 'odontologia'] },
  clinica: { rotulo: 'Clínica', categorias: ['doctors_office', 'health_care', 'outpatient_care_facility', 'medical_service_organization', 'pediatric_clinic'], sinonimos: ['clinicas', 'clinica medica'] },
  advocacia: { rotulo: 'Advocacia', categorias: ['attorney_or_law_firm', 'legal_service', 'employment_law', 'criminal_defense_law', 'divorce_and_family_law', 'real_estate_law', 'ip_and_internet_law', 'tax_law', 'medical_law', 'patent_law', 'social_security_law', 'immigration_law', 'bankruptcy_law', 'business_law', 'personal_injury_law', 'contract_law', 'civil_rights_lawyer'], sinonimos: ['advogado', 'advogados', 'escritorio de advocacia'] },
  contabilidade: { rotulo: 'Contabilidade', categorias: ['accountant'], sinonimos: ['contador', 'escritorio de contabilidade'] },
  hotel: { rotulo: 'Hotel', categorias: ['hotel', 'lodging', 'inn', 'bed_and_breakfast', 'hostel', 'lodge'], sinonimos: ['hoteis', 'pousada', 'pousadas'] },
  escola: { rotulo: 'Escola', categorias: ['school', 'elementary_school', 'preschool', 'public_school', 'private_school', 'high_school', 'specialty_school'], sinonimos: ['escolas', 'colegio'] },
  'loja de roupas': { rotulo: 'Loja de roupas', categorias: ['clothing_store', 'womens_clothing_store', 'mens_clothing_store', 'childrens_clothing_store', 'fashion_boutique'], sinonimos: ['roupas', 'vestuario', 'boutique'] },
};

export function resolverCategoriaPlaces(segmento) {
  const n = normalizarTexto(segmento);
  if (!n) return null;
  for (const [chave, cfg] of Object.entries(CATEGORIAS_PLACES)) {
    if (n === chave || cfg.sinonimos.includes(n)) return { chave, ...cfg };
  }
  for (const [chave, cfg] of Object.entries(CATEGORIAS_PLACES)) {
    if (n.includes(chave) || cfg.sinonimos.some((s) => s.length > 3 && n.includes(s))) return { chave, ...cfg };
  }
  return null;
}

/** Rótulo pt-BR de uma categoria da base (para o card); desconhecida vira texto legível. */
export function rotuloCategoria(categoria) {
  if (!categoria) return '';
  for (const cfg of Object.values(CATEGORIAS_PLACES)) {
    if (cfg.categorias.includes(categoria)) return cfg.rotulo;
  }
  return String(categoria).replace(/_/g, ' ');
}

export function somenteDigitos(v) {
  return String(v || '').replace(/\D/g, '');
}

/** Telefone BR -> dígitos com DDI 55 (12/13 dígitos) ou '' se inválido. */
export function normalizarTelefoneBR(bruto) {
  let d = somenteDigitos(bruto);
  if (d.startsWith('0')) d = d.replace(/^0+/, '');
  if ((d.length === 10 || d.length === 11) && !d.startsWith('55')) d = '55' + d;
  if (d.length < 12 || d.length > 13 || !d.startsWith('55')) return '';
  const ddd = Number(d.slice(2, 4));
  if (ddd < 11 || ddd > 99) return '';
  return d;
}

/**
 * Candidatos para consulta de WhatsApp: celular BR pode existir com ou sem o
 * 9º dígito no diretório — tentar as duas formas antes de declarar ausência.
 * Ordem: forma canônica provável primeiro (sem 9 para 9xxxx, com 9 para 8
 * dígitos iniciados em 6–9). Fixo (2–5) só ele mesmo.
 */
export function candidatosWhatsAppBR(telefone) {
  const d = normalizarTelefoneBR(telefone);
  if (!d) return [];
  const ddd = d.slice(2, 4);
  const resto = d.slice(4);
  if (resto.length === 9 && resto.startsWith('9')) {
    return [`55${ddd}${resto.slice(1)}`, d];
  }
  if (resto.length === 8 && /^[6-9]/.test(resto)) {
    return [d, `55${ddd}9${resto}`];
  }
  return [d];
}

/** Chave de telefone para cache/dedup: forma sem 9º dígito (canônica). */
export function telefoneCanonicoBR(telefone) {
  const d = normalizarTelefoneBR(telefone);
  if (!d) return '';
  const resto = d.slice(4);
  // Canônico = sem o 9º dígito (forma do diretório); 8 dígitos já é canônico.
  if (resto.length === 9 && resto.startsWith('9')) return `55${d.slice(2, 4)}${resto.slice(1)}`;
  return d;
}

const CAMPOS_MESCLA = ['telefone', 'email', 'endereco', 'site', 'instagram', 'horario', 'cidade', 'uf', 'categoria', 'cep'];

function chavesDedup(n) {
  const chaves = [];
  if (n.fonteId) chaves.push(`id:${n.fonteId}`);
  const tel = telefoneCanonicoBR(n.telefone);
  const nome = normalizarTexto(n.nome || n.empresa);
  if (tel) chaves.push(`tel:${tel}`);
  if (nome && n.endereco) chaves.push(`end:${nome}|${normalizarTexto(n.endereco).slice(0, 60)}`);
  if (nome && n.lat != null && n.lon != null) {
    chaves.push(`geo:${nome}|${Number(n.lat).toFixed(4)},${Number(n.lon).toFixed(4)}`);
  }
  if (nome && n.cidade) chaves.push(`nomecid:${nome}|${normalizarTexto(n.cidade)}`);
  return chaves;
}

/**
 * Dedup forte entre fontes: mesma empresa por id, telefone canônico,
 * nome+endereço, nome+coordenadas ou nome+cidade. Ao mesclar, campos vazios
 * são preenchidos pelo registro duplicado (enriquecimento) e o de maior
 * confiança/completude vira o principal.
 */
export function mesclarNegocios(...listas) {
  const resultado = [];
  const indice = new Map(); // chave -> posição em resultado
  let duplicados = 0;
  for (const lista of listas) {
    for (const bruto of lista || []) {
      const n = { ...bruto };
      const chaves = chavesDedup(n);
      const pos = chaves.map((c) => indice.get(c)).find((p) => p !== undefined);
      if (pos === undefined) {
        const p = resultado.length;
        resultado.push(n);
        chaves.forEach((c) => indice.set(c, p));
        continue;
      }
      duplicados += 1;
      const atual = resultado[pos];
      for (const campo of CAMPOS_MESCLA) {
        if (!atual[campo] && n[campo]) atual[campo] = n[campo];
      }
      if (atual.lat == null && n.lat != null) { atual.lat = n.lat; atual.lon = n.lon; }
      if (atual.confianca == null && n.confianca != null) atual.confianca = n.confianca;
      chaves.forEach((c) => { if (!indice.has(c)) indice.set(c, pos); });
    }
  }
  return { negocios: resultado, duplicados };
}

/** Separa por confiança mínima; sem score (null) sempre mantém. */
export function filtrarConfianca(negocios, minima = CONFIANCA_MINIMA_BUSCA) {
  const mantidos = [];
  const removidos = [];
  for (const n of negocios || []) {
    if (n.confianca == null || Number(n.confianca) >= minima) mantidos.push(n);
    else removidos.push(n);
  }
  return { mantidos, removidos };
}

/** Extrai UF (se houver) e nome da cidade de "São José, SC" / "sao jose sc". */
export function separarCidadeUf(cidade) {
  const UFS = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];
  const bruto = String(cidade || '').trim();
  const norm = normalizarTexto(bruto.replace(/[,/\\-]/g, ' '));
  const tokens = norm.split(' ').filter(Boolean);
  let uf = '';
  if (tokens.length > 1 && UFS.includes(tokens[tokens.length - 1].toUpperCase())) {
    uf = tokens.pop().toUpperCase();
  }
  return { cidadeNome: tokens.join(' '), uf };
}
