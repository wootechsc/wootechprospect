/**
 * Helpers puros do módulo de prospecção (sem I/O): status do funil, parser de
 * CSV de importação, personalização de mensagem e guardrails de campanha.
 * Gerados via FreeLLM e revisados/corrigidos manualmente (status inventados
 * pelo rascunho removidos; variável errada no guardrail corrigida).
 */

export const LEAD_STATUSES = Object.freeze([
  'novo',
  'contatado',
  'respondeu',
  'qualificado',
  'reuniao',
  'proposta',
  'venda',
  'perdido',
  'opt_out',
]);

/**
 * Funil comercial cumulativo do dashboard: cada etapa conta os leads que já
 * alcançaram pelo menos aquele ponto (rótulos das telas de referência).
 */
export const FUNIL_ETAPAS = Object.freeze([
  { etapa: 'Leads captados', statuses: [...LEAD_STATUSES] },
  { etapa: 'Contatados', statuses: ['contatado', 'respondeu', 'qualificado', 'reuniao', 'proposta', 'venda'] },
  { etapa: 'Em negociação', statuses: ['respondeu', 'qualificado', 'proposta'] },
  { etapa: 'Reuniões', statuses: ['reuniao', 'proposta', 'venda'] },
  { etapa: 'Vendas', statuses: ['venda'] },
]);

export function somenteDigitos(valor) {
  return String(valor || '').replace(/\D/g, '');
}

function normalizarCabecalho(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

const ALIAS_CAMPOS = {
  nome: ['nome', 'name', 'contato', 'responsavel'],
  empresa: ['empresa', 'negocio', 'razao social', 'company'],
  telefone: ['telefone', 'whatsapp', 'celular', 'fone', 'tel', 'phone'],
  email: ['email', 'e-mail', 'mail'],
  cidade: ['cidade', 'city'],
  segmento: ['segmento', 'nicho', 'ramo', 'categoria'],
};
const ORDEM_PADRAO = ['nome', 'empresa', 'telefone', 'email', 'cidade', 'segmento'];

/** Quebra o texto em linhas lógicas respeitando aspas (quebra dentro de campo). */
function linhasLogicas(texto) {
  const linhas = [];
  let atual = '';
  let emAspas = false;
  for (let i = 0; i < texto.length; i += 1) {
    const ch = texto[i];
    if (ch === '"') {
      if (emAspas && texto[i + 1] === '"') {
        atual += '""';
        i += 1;
      } else {
        emAspas = !emAspas;
        atual += ch;
      }
    } else if ((ch === '\n' || ch === '\r') && !emAspas) {
      if (ch === '\r' && texto[i + 1] === '\n') i += 1;
      linhas.push(atual);
      atual = '';
    } else {
      atual += ch;
    }
  }
  if (atual.length) linhas.push(atual);
  return linhas;
}

function parseLinha(linha, delimitador) {
  const campos = [];
  let atual = '';
  let emAspas = false;
  for (let i = 0; i < linha.length; i += 1) {
    const ch = linha[i];
    if (ch === '"') {
      if (emAspas && linha[i + 1] === '"') {
        atual += '"';
        i += 1;
      } else {
        emAspas = !emAspas;
      }
    } else if (ch === delimitador && !emAspas) {
      campos.push(atual);
      atual = '';
    } else {
      atual += ch;
    }
  }
  campos.push(atual);
  return campos.map((c) => c.trim());
}

function detectarDelimitador(linha) {
  let emAspas = false;
  let pontoVirgula = 0;
  let virgula = 0;
  for (const ch of linha) {
    if (ch === '"') emAspas = !emAspas;
    else if (!emAspas && ch === ';') pontoVirgula += 1;
    else if (!emAspas && ch === ',') virgula += 1;
  }
  return pontoVirgula >= virgula && pontoVirgula > 0 ? ';' : ',';
}

/**
 * Parser de CSV de leads: tolerante a ';' e ',', aspas, BOM e CRLF.
 * Cabeçalho reconhecido por alias; sem cabeçalho, assume a ordem
 * nome,empresa,telefone,email,cidade,segmento.
 * Retorna { linhas, ignoradas } — linha sem nome, empresa e telefone é ignorada.
 */
export function parseProspectCsv(texto) {
  const conteudo = String(texto || '').replace(/^\uFEFF/, '');
  const brutas = linhasLogicas(conteudo).filter((l) => l.trim() !== '');
  if (!brutas.length) return { linhas: [], ignoradas: 0 };

  const delimitador = detectarDelimitador(brutas[0]);
  const cabecalho = parseLinha(brutas[0], delimitador).map(normalizarCabecalho);
  const indices = {};
  let temCabecalho = false;
  for (const campo of ORDEM_PADRAO) {
    indices[campo] = cabecalho.findIndex((h) => ALIAS_CAMPOS[campo].includes(h));
    if (indices[campo] !== -1) temCabecalho = true;
  }
  if (!temCabecalho) {
    ORDEM_PADRAO.forEach((campo, i) => {
      indices[campo] = i;
    });
  }

  const linhas = [];
  let ignoradas = 0;
  for (const bruta of brutas.slice(temCabecalho ? 1 : 0)) {
    const celulas = parseLinha(bruta, delimitador);
    const valor = (campo) => (indices[campo] >= 0 ? String(celulas[indices[campo]] || '').trim() : '');
    const linha = {
      nome: valor('nome'),
      empresa: valor('empresa'),
      telefone: somenteDigitos(valor('telefone')),
      email: valor('email'),
      cidade: valor('cidade'),
      segmento: valor('segmento'),
    };
    if (!linha.nome && !linha.empresa && !linha.telefone) {
      ignoradas += 1;
      continue;
    }
    linhas.push(linha);
  }
  return { linhas, ignoradas };
}

/** Substitui {nome} {empresa} {cidade} {segmento}; ausente vira vazio. */
export function personalizarMensagem(template, lead = {}) {
  return String(template || '')
    .replace(/\{nome\}/g, String(lead.nome || ''))
    .replace(/\{empresa\}/g, String(lead.empresa || ''))
    .replace(/\{cidade\}/g, String(lead.cidade || ''))
    .replace(/\{segmento\}/g, String(lead.segmento || ''))
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function leadOptOut(lead) {
  return Boolean(lead?.opt_out || lead?.optOut || lead?.status === 'opt_out');
}

/**
 * Guardrails de início/retomada de campanha: opt-out e sem telefone são
 * excluídos; sem instância conectada o estado é 'aguardando_instancia'
 * (nada é enviado); limite diário limita os elegíveis de hoje.
 */
export function avaliarInicioCampanha({ campanha = {}, leads = [], enviadosHoje = 0, instanciaConectada = false } = {}) {
  const limiteBruto = Number(campanha.limite_diario ?? campanha.limiteDiario ?? 50);
  const limiteDiario = Number.isFinite(limiteBruto) && limiteBruto >= 1 ? Math.floor(limiteBruto) : 50;
  const restanteHoje = Math.max(0, limiteDiario - Math.max(0, Number(enviadosHoje) || 0));

  const excluidos = { optOut: 0, semTelefone: 0 };
  const elegiveisTodos = [];
  for (const lead of leads) {
    if (leadOptOut(lead)) excluidos.optOut += 1;
    else if (somenteDigitos(lead.telefone).length < 10) excluidos.semTelefone += 1;
    else elegiveisTodos.push(lead);
  }

  let estado = 'ativa';
  let motivo = '';
  if (!instanciaConectada) {
    estado = 'aguardando_instancia';
    motivo = 'Nenhuma instância de WhatsApp conectada para esta empresa. Conecte uma instância e inicie a campanha novamente.';
  } else if (restanteHoje <= 0) {
    estado = 'limite_diario';
    motivo = `Limite diário de ${limiteDiario} envios já atingido hoje.`;
  }

  return {
    estado,
    motivo,
    limiteDiario,
    restanteHoje,
    excluidos,
    elegiveis: estado === 'ativa' ? elegiveisTodos.slice(0, restanteHoje) : elegiveisTodos,
    totalElegiveis: elegiveisTodos.length,
  };
}

/** Data/hora ISO do próximo passo somando o atraso (horas) ao instante dado. */
export function proximoEnvio(step = {}, agora = new Date()) {
  const atraso = Number(step.atraso_horas ?? step.atrasoHoras ?? 0) || 0;
  return new Date(new Date(agora).getTime() + atraso * 3600_000).toISOString();
}
