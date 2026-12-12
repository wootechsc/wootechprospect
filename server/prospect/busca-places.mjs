/**
 * Busca de empresas na base de referência própria (prospect_places, ingerida
 * mensalmente — ver scripts/places/) combinada com a fonte complementar
 * existente (enriquecimento: horário/redes e empresas exclusivas dela).
 *
 * Nenhuma fonte é nomeada nas respostas para o front: avisos são genéricos e
 * a atribuição legal vive só na página discreta de licenças do rodapé.
 * Cache de busca em memória (24 h): a base muda 1×/mês e o enriquecimento
 * já tem cache próprio de 7 dias.
 */
import { prospectQuery } from './store.mjs';
import {
  normalizarTexto,
  resolverCategoriaPlaces,
  rotuloCategoria,
  separarCidadeUf,
  mesclarNegocios,
  filtrarConfianca,
  CONFIANCA_MINIMA_BUSCA,
} from './places-core.mjs';

const TTL_BUSCA_MS = 24 * 3600_000;

function parseJsonArray(v) {
  if (Array.isArray(v)) return v;
  try {
    const p = JSON.parse(v || '[]');
    return Array.isArray(p) ? p : [];
  } catch {
    return [];
  }
}

function siteProprio(websites) {
  const lista = (websites || []).map(String).filter(Boolean);
  const proprio = lista.find((u) => !/(instagram|facebook|wa\.me|whatsapp|linktr\.ee|tiktok)/i.test(u));
  return proprio || lista[0] || '';
}

function instagramDe(socials, websites) {
  const todos = [...(socials || []), ...(websites || [])].map(String);
  return todos.find((u) => /instagram\.com/i.test(u)) || '';
}

export function negocioDaLinhaPlace(row, segmento) {
  const telefones = parseJsonArray(row.telefones);
  const socials = parseJsonArray(row.socials);
  const websites = row.site ? [row.site] : [];
  return {
    fonteId: `place:${row.id}`,
    placeId: '',
    nome: row.nome,
    empresa: row.nome,
    telefone: row.telefone || '',
    telefoneTipo: '',
    email: row.email || '',
    cidade: row.cidade || '',
    uf: row.uf || '',
    segmento,
    categoria: rotuloCategoria(row.categoria),
    endereco: row.endereco || '',
    cep: row.cep || '',
    site: siteProprio(websites),
    instagram: instagramDe(socials, websites),
    horario: '',
    avaliacao: null,
    statusNegocio: '',
    lat: row.lat ?? null,
    lon: row.lon ?? null,
    confianca: row.confianca == null ? null : Number(row.confianca),
    tipos: row.categoria ? [row.categoria] : [],
    score: 0,
  };
}

/**
 * Consulta a base própria. Retorna null quando a cidade/categoria ainda não
 * está coberta (aí o chamador cai para a fonte complementar sozinha).
 */
export async function buscarNaBase(tenantId, { segmento, cidade, limite = 300, confiancaMinima = CONFIANCA_MINIMA_BUSCA }) {
  const { cidadeNome, uf } = separarCidadeUf(cidade);
  if (!cidadeNome) return null;
  const cat = resolverCategoriaPlaces(segmento);
  const condicoes = ['cidade_norm = ?'];
  const params = [cidadeNome];
  if (uf) {
    condicoes.push('uf = ?');
    params.push(uf);
  }
  if (cat) {
    condicoes.push(`categoria IN (${cat.categorias.map(() => '?').join(',')})`);
    params.push(...cat.categorias);
  } else {
    condicoes.push('nome_norm LIKE ?');
    params.push(`%${normalizarTexto(segmento)}%`);
  }
  let rows;
  try {
    rows = await prospectQuery(
      tenantId,
      `SELECT * FROM prospect_places WHERE ${condicoes.join(' AND ')}
       ORDER BY confianca DESC NULLS LAST, telefone DESC LIMIT 2000`,
      params
    );
  } catch (err) {
    // Tabela ainda não ingerida/criada: trata como sem cobertura, sem quebrar.
    console.warn('[prospect] base de empresas indisponível:', err?.message || err);
    return null;
  }
  if (!rows.length) return null;
  const todos = rows.map((r) => negocioDaLinhaPlace(r, segmento));
  const { mantidos, removidos } = filtrarConfianca(todos, confiancaMinima);
  const ordenados = mantidos.sort(
    (a, b) =>
      (b.confianca ?? 0) - (a.confianca ?? 0) ||
      Number(Boolean(b.telefone)) - Number(Boolean(a.telefone)) ||
      a.nome.localeCompare(b.nome, 'pt-BR')
  );
  const cidadeResolvida = { nome: rows[0].cidade || cidade, uf: rows[0].uf || uf };
  return {
    negocios: ordenados.slice(0, limite),
    totalBase: todos.length,
    filtradosBaixaConfianca: removidos.length,
    cidadeResolvida,
    categoriaReconhecida: Boolean(cat),
  };
}

/**
 * Serviço nacional de busca (base completa na nossa infraestrutura, rede
 * interna). Retorna null em erro/timeout/sem resultado — o chamador cai
 * para a base parcial. Nenhuma fonte é nomeada.
 */
export async function buscarNoServicoNacional(
  { segmento, cidade, limite, confiancaMinima },
  { fetchImpl = globalThis.fetch, url = process.env.PROSPECT_SEARCH_URL, chave = process.env.PROSPECT_SEARCH_KEY, timeoutMs = 8000 } = {}
) {
  if (!fetchImpl || !url || !chave) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Search-Key': chave },
      body: JSON.stringify({ segmento, cidade, limite, confiancaMinima }),
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    const data = await resp.json().catch(() => null);
    if (!data || data.ok !== true || !Array.isArray(data.negocios) || !data.negocios.length) return null;
    return {
      negocios: data.negocios,
      totalBase: data.totalBase ?? data.negocios.length,
      filtradosBaixaConfianca: data.filtradosBaixaConfianca || 0,
      cidadeResolvida: data.cidadeResolvida || { nome: cidade, uf: '' },
      categoriaReconhecida: Boolean(data.categoriaReconhecida),
      avisos: Array.isArray(data.avisos) ? data.avisos : [],
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function criarBuscadorEmpresas({ buscadorComplementar, timeoutComplementoMs = 15000, agora = () => Date.now(), servicoNacional } = {}) {
  const cache = new Map();
  const complementoEmAndamento = new Map(); // chave -> Promise (single-flight)

  async function buscar(tenantId, { segmento, cidade, limite = 300, confiancaMinima = CONFIANCA_MINIMA_BUSCA }) {
    const chave = `${normalizarTexto(segmento)}|${normalizarTexto(cidade)}|${limite}|${confiancaMinima}`;
    const c = cache.get(chave);
    if (c && agora() < c.expira) return { ...c.valor, doCache: true };

    // Base nacional primeiro; sem cobertura/erro, base parcial atual.
    const base =
      (await buscarNoServicoNacional({ segmento, cidade, limite, confiancaMinima }, servicoNacional)) ||
      (await buscarNaBase(tenantId, { segmento, cidade, limite, confiancaMinima }));

    // Enriquecimento complementar com teto de espera: se demorar, responde
    // com a base e a próxima busca (cache do complementar quente) mescla.
    let complemento = null;
    let complementoLento = false;
    if (buscadorComplementar) {
      // Single-flight: o complementar pode levar ~1 min na primeira vez;
      // buscas repetidas aguardam a mesma promessa (que aquece o cache dele)
      // em vez de disparar consultas duplicadas.
      if (!complementoEmAndamento.has(chave)) {
        const promessa = buscadorComplementar
          .buscar({ segmento, cidade, limite: Math.min(limite, 100) })
          .finally(() => complementoEmAndamento.delete(chave));
        promessa.catch(() => {});
        complementoEmAndamento.set(chave, promessa);
      }
      try {
        complemento = await Promise.race([
          complementoEmAndamento.get(chave),
          new Promise((resolve) => setTimeout(() => { complementoLento = true; resolve(null); }, timeoutComplementoMs)),
        ]);
      } catch (err) {
        if (!base) throw err; // sem base e sem complemento: erro honesto
        complemento = null;
      }
    }

    if (!base && !complemento) {
      const erro = new Error('A busca de empresas está indisponível agora. Nenhum resultado foi inventado — tente novamente em alguns minutos.');
      erro.status = 502;
      erro.code = 'BUSCA_INDISPONIVEL';
      throw erro;
    }

    const avisos = [];
    let negocios;
    let totalEncontrado;
    let filtradosBaixaConfianca = 0;
    let cidadeResolvida;
    if (base) {
      const mescla = mesclarNegocios(base.negocios, complemento?.negocios || []);
      negocios = mescla.negocios.slice(0, limite);
      totalEncontrado = base.totalBase;
      filtradosBaixaConfianca = base.filtradosBaixaConfianca;
      cidadeResolvida = base.cidadeResolvida;
      if (filtradosBaixaConfianca > 0) {
        avisos.push(`${filtradosBaixaConfianca} registro(s) de baixa confiança foram ocultados para reduzir empresas fechadas ou duplicadas.`);
      }
      if (complementoLento) avisos.push('Parte dos dados complementares ainda está sendo atualizada; buscar de novo em instantes pode completar horários e redes sociais.');
      if (!base.categoriaReconhecida) avisos.push(`Segmento "${segmento}" ainda não tem categoria mapeada; fizemos busca textual pelo nome da empresa.`);
      for (const a of base.avisos || []) {
        if (!avisos.includes(a) && !/openstreetmap|overpass|overture|photon|nominatim/i.test(a)) avisos.push(a);
      }
    } else {
      // Fora da cobertura da base: só o complementar (cobertura parcial).
      negocios = (complemento.negocios || []).slice(0, limite);
      totalEncontrado = negocios.length;
      cidadeResolvida = complemento.cidadeResolvida;
      avisos.push('Esta cidade ainda está fora da cobertura completa da busca; a cobertura pode ser parcial — nem todo negócio está mapeado.');
      for (const a of complemento.avisos || []) {
        if (!/openstreetmap|overpass|overture|photon|nominatim/i.test(a)) avisos.push(a);
      }
    }

    const resultado = {
      negocios,
      total: negocios.length,
      totalEncontrado,
      filtradosBaixaConfianca,
      comTelefone: negocios.filter((n) => n.telefone).length,
      cobertura: base ? 'ampla' : 'parcial',
      cidadeResolvida,
      avisos,
      doCache: false,
    };
    // Só cacheia com complemento mesclado (ou sem complementar configurado);
    // lento/erro tenta de novo na próxima busca.
    if (!buscadorComplementar || complemento) {
      cache.set(chave, { expira: agora() + TTL_BUSCA_MS, valor: resultado });
    }
    return resultado;
  }

  return { buscar, _cache: cache };
}
