// Status canônicos do back-end (server/prospect/helpers.mjs LEAD_STATUSES).
export type EtapaFunil =
  | "novo"
  | "contatado"
  | "respondeu"
  | "qualificado"
  | "reuniao"
  | "proposta"
  | "venda"
  | "perdido"
  | "opt_out";

export const ETAPAS: { id: EtapaFunil; label: string; cor: string }[] = [
  { id: "novo", label: "Novo", cor: "#16a34a" },
  { id: "contatado", label: "Em contato", cor: "#ff7900" },
  { id: "respondeu", label: "Respondeu", cor: "#d97706" },
  { id: "qualificado", label: "Qualificado", cor: "#eab308" },
  { id: "reuniao", label: "Reunião", cor: "#db2777" },
  { id: "proposta", label: "Proposta", cor: "#2563eb" },
  { id: "venda", label: "Venda", cor: "#0891b2" },
  { id: "perdido", label: "Perdido", cor: "#6b7280" },
  { id: "opt_out", label: "Não quer contato", cor: "#374151" },
];

export interface ProspectStep {
  ordem: number;
  atrasoHoras: number;
  mensagem: string;
}

export interface ProspectLead {
  id: string;
  nome: string;
  telefone: string;
  email: string;
  segmento: string;
  cidade: string;
  uf: string;
  status: EtapaFunil;
  origem: string;
  listaId: string | null;
  criadoEm: string | null;
  valor: number;
}

export interface ProspectLista {
  id: string;
  nome: string;
  descricao: string;
  totalLeads: number;
}

export interface ProspectCampanha {
  id: string;
  nome: string;
  status: string;
  listaId: string | null;
  listaNome: string;
  totalLeads: number;
  contatos: number;
  conversao: number;
  progresso: number;
  enviados: number;
  respondidos: number;
  pendentes: number;
  steps: ProspectStep[];
  participantes: { leadId: string; nome: string; status: EtapaFunil; etapaAtual: EtapaFunil }[];
}

export interface ProspectAtividade {
  id: string;
  titulo: string;
  descricao: string;
  criadoEm: string | null;
}

export interface ProspectDashboard {
  negociosEncontrados: number;
  leadsCapturados: number;
  campanhasAtivas: number;
  taxaConversao: number;
  vendas: number;
  evolucao: { data: string; leads: number }[];
  funil: { etapa: string; total: number }[]; // etapa = rótulo do back (Leads captados, Contatados, ...)
  campanhasRecentes: ProspectCampanha[];
  leadsRecentes: ProspectLead[];
  atividadesRecentes: ProspectAtividade[];
}

export class ProspectApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ProspectApiError";
    this.status = status;
  }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const resp = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
  });
  if (!resp.ok) {
    let msg = `Erro ${resp.status}`;
    try {
      const json = await resp.json();
      msg = json?.mensagem || json?.error || json?.message || msg;
      if (resp.status === 404) msg = "Recurso não encontrado.";
      if (resp.status === 501 && !json?.mensagem && !json?.error && !json?.message) msg = "Recurso ainda não configurado no servidor.";
    } catch {
      /* ignore */
    }
    throw new ProspectApiError(resp.status, msg);
  }
  const text = await resp.text();
  if (!text) return {} as T;
  try {
    let parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && "data" in parsed && Object.keys(parsed).length === 1) {
      parsed = parsed.data;
    }
    return parsed as T;
  } catch {
    throw new ProspectApiError(resp.status, "Resposta inválida da API.");
  }
}

export function normalizarEtapa(valor?: string | null): EtapaFunil {
  if (!valor) return "novo";
  const v = valor.toLowerCase().trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[\s-]+/g, "_");
  const mapa: Record<string, EtapaFunil> = {
    novo: "novo",
    contatado: "contatado",
    em_contato: "contatado",
    respondeu: "respondeu",
    negociacao: "respondeu",
    qualificado: "qualificado",
    reuniao: "reuniao",
    proposta: "proposta",
    venda: "venda",
    fechado: "venda",
    ganho: "venda",
    perdido: "perdido",
    opt_out: "opt_out",
  };
  return mapa[v] ?? "novo";
}

export function rotuloEtapa(id: string): string {
  const e = ETAPAS.find((x) => x.id === id);
  if (e) return e.label;
  // Rótulo já vem pronto do back (funil do dashboard) ou status desconhecido.
  return id ? id.replace(/_/g, " ") : "Novo";
}

const ROTULO_ORIGEM: Record<string, string> = {
  manual: "Manual",
  importacao_csv: "Importação CSV",
  google_places: "Busca (Mapas)",
};
export function rotuloOrigem(origem?: string | null): string {
  if (!origem) return "—";
  return ROTULO_ORIGEM[origem] ?? origem;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function str(v: unknown): string {
  if (v == null) return "";
  return String(v);
}

function arr<T>(v: unknown): T[] {
  if (Array.isArray(v)) return v as T[];
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    for (const k of ["items", "leads", "listas", "campanhas", "resultados", "negocios", "participantes", "etapas", "steps"]) {
      if (Array.isArray(o[k])) return o[k] as T[];
    }
  }
  return [];
}

function normLead(raw: unknown): ProspectLead {
  const o = (raw ?? {}) as Record<string, unknown>;
  const statusStr = str(o.status ?? o.etapa);
  return {
    id: str(o.id ?? o.leadId ?? o.id_lead ?? o.lead_id),
    nome: str(o.empresa ?? o.nome),
    telefone: str(o.telefone ?? o.whatsapp),
    email: str(o.email),
    segmento: str(o.segmento),
    cidade: str(o.cidade),
    uf: str(o.uf),
    status: normalizarEtapa(statusStr),
    origem: rotuloOrigem(str(o.origem)),
    listaId: o.listaId != null ? str(o.listaId) : o.lista_id != null ? str(o.lista_id) : o.lista != null ? str(o.lista) : null,
    criadoEm: o.createdAt != null ? str(o.createdAt) : o.criadoEm != null ? str(o.criadoEm) : o.created_at != null ? str(o.created_at) : null,
    valor: num(o.valor),
  };
}

function normLista(raw: unknown): ProspectLista {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    id: str(o.id ?? o.listaId ?? o.lista_id),
    nome: str(o.nome),
    descricao: str(o.descricao),
    totalLeads: num(o.totalLeads ?? o.leadsCount ?? o.quantidade ?? o.total),
  };
}

function normStep(raw: unknown): ProspectStep {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    ordem: num(o.ordem ?? o.step ?? o.indice),
    atrasoHoras: num(o.atrasoHoras ?? o.atraso_horas ?? o.delayHoras),
    mensagem: str(o.mensagem ?? o.texto ?? o.msg),
  };
}

function normCampanha(raw: unknown): ProspectCampanha {
  const o = (raw ?? {}) as Record<string, unknown>;
  const steps = o.steps ?? o.etapas;
  const participantes = o.leadsDetalhe ?? o.participantes;
  return {
    id: str(o.id ?? o.campanhaId ?? o.campanha_id),
    nome: str(o.nome),
    status: str(o.status),
    listaId: o.listaId != null ? str(o.listaId) : o.lista_id != null ? str(o.lista_id) : null,
    listaNome: str(o.listaNome ?? o.lista_nome ?? o.lista),
    totalLeads: num(o.totalLeads ?? o.leads),
    contatos: num(o.enviados ?? o.contatos),
    conversao:
      o.conversao != null
        ? num(o.conversao)
        : num(o.totalLeads)
          ? Math.round((num(o.respondidos) / num(o.totalLeads)) * 1000) / 10
          : 0,
    progresso: num(o.progresso),
    enviados: num(o.enviados),
    respondidos: num(o.respondidos),
    pendentes: num(o.pendentes),
    steps: Array.isArray(steps) ? (steps as unknown[]).map(normStep) : [],
    participantes: Array.isArray(participantes)
      ? (participantes as unknown[]).map((p) => {
          const po = (p ?? {}) as Record<string, unknown>;
          return {
            leadId: str(po.leadId ?? po.lead_id ?? po.id),
            nome: str(po.nome),
            status: normalizarEtapa(str(po.status ?? po.etapa)),
            etapaAtual: normalizarEtapa(str(po.etapaAtual ?? po.stepAtual ?? po.etapa_atual)),
          };
        })
      : [],
  };
}

const ROTULO_ATIVIDADE: Record<string, string> = {
  lista_criada: "Lista criada",
  lead_status: "Lead atualizado",
  leads_importados: "Leads importados",
  busca_realizada: "Prospecção realizada",
  campanha_pausada: "Campanha pausada",
  campanha_aguardando_instancia: "Campanha aguardando instância",
};
function rotuloTipoAtividade(tipo: string): string {
  return ROTULO_ATIVIDADE[tipo] ?? (tipo ? tipo.replace(/_/g, " ") : "Atividade");
}

function normAtividade(raw: unknown): ProspectAtividade {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    id: str(o.id),
    titulo: str(o.titulo ?? rotuloTipoAtividade(str(o.tipo))),
    descricao: str(o.descricao),
    criadoEm: o.createdAt != null ? str(o.createdAt) : o.criadoEm != null ? str(o.criadoEm) : o.created_at != null ? str(o.created_at) : null,
  };
}

export async function buscarDashboard(): Promise<ProspectDashboard> {
  const raw = await api<Record<string, unknown>>("/api/prospect/dashboard");
  return {
    negociosEncontrados: num(raw.negociosEncontrados),
    leadsCapturados: num(raw.leadsCapturados),
    campanhasAtivas: num(raw.campanhasAtivas),
    taxaConversao: num(raw.taxaConversao),
    vendas: num(raw.vendas),
    evolucao: arr<{ data: unknown; leads: unknown }>(raw.evolucao).map((e) => ({ data: str(e.data), leads: num(e.leads) })),
    funil: arr<{ etapa: unknown; total: unknown }>(raw.funil).map((f) => ({ etapa: str(f.etapa), total: num(f.total) })),
    campanhasRecentes: arr<unknown>(raw.campanhasRecentes).map(normCampanha),
    leadsRecentes: arr<unknown>(raw.leadsRecentes).map(normLead),
    atividadesRecentes: arr<unknown>(raw.atividadesRecentes).map(normAtividade),
  };
}

export async function listarListas(): Promise<ProspectLista[]> {
  const raw = await api<unknown>("/api/prospect/lists");
  return arr<unknown>(raw).map(normLista);
}

export async function criarLista(payload: { nome: string; descricao?: string }): Promise<ProspectLista> {
  const raw = await api<unknown>("/api/prospect/lists", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normLista(raw);
}

export async function excluirLista(id: string): Promise<void> {
  await api<unknown>(`/api/prospect/lists/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function listarLeads(params?: {
  lista?: string;
  status?: string;
  busca?: string;
}): Promise<ProspectLead[]> {
  const qs = new URLSearchParams();
  if (params?.lista) qs.set("lista", params.lista);
  if (params?.status) qs.set("status", params.status);
  if (params?.busca) qs.set("busca", params.busca);
  const suffix = qs.size ? `?${qs.toString()}` : "";
  const raw = await api<unknown>(`/api/prospect/leads${suffix}`);
  return arr<unknown>(raw).map(normLead);
}

export async function criarLead(payload: Partial<ProspectLead> & { nome: string }): Promise<ProspectLead> {
  const body: Record<string, unknown> = { ...payload };
  if (body.listaId == null) delete body.listaId;
  if (typeof body.origem === "string") {
    const mapaOrigem: Record<string, string> = { Manual: "manual", Busca: "google_places", "Importação CSV": "importacao_csv" };
    body.origem = mapaOrigem[body.origem] ?? body.origem;
  }
  const raw = await api<unknown>("/api/prospect/leads", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return normLead(raw);
}

export async function atualizarLead(id: string, payload: Partial<ProspectLead>): Promise<ProspectLead> {
  const body: Record<string, unknown> = { ...payload };
  if (payload.status) body.etapa = payload.status;
  const raw = await api<unknown>(`/api/prospect/leads/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
  return normLead({ ...normLead({}), ...normLead(raw) });
}

export async function excluirLead(id: string): Promise<void> {
  await api<unknown>(`/api/prospect/leads/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function importarCsv(
  arquivo: File,
  listaId?: string
): Promise<{ importados: number; duplicados: number; ignorados: number }> {
  // Contrato do back: JSON { csv: "<conteúdo>", listaId } (sem multipart).
  const csv = await arquivo.text();
  const raw = await api<Record<string, unknown>>("/api/prospect/leads/import", {
    method: "POST",
    body: JSON.stringify({ csv, ...(listaId ? { listaId } : {}) }),
  });
  return { importados: num(raw.importados), duplicados: num(raw.duplicados), ignorados: num(raw.ignorados) };
}

export async function listarCampanhas(): Promise<ProspectCampanha[]> {
  const raw = await api<unknown>("/api/prospect/campaigns");
  return arr<unknown>(raw).map(normCampanha);
}

export async function criarCampanha(payload: {
  nome: string;
  listaId: string | null;
  steps: ProspectStep[];
}): Promise<ProspectCampanha> {
  const raw = await api<unknown>("/api/prospect/campaigns", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normCampanha(raw);
}

export async function iniciarCampanha(id: string): Promise<ProspectCampanha> {
  const raw = await api<unknown>(`/api/prospect/campaigns/${encodeURIComponent(id)}/start`, { method: "POST" });
  return normCampanha(raw);
}

export async function pausarCampanha(id: string): Promise<ProspectCampanha> {
  const raw = await api<unknown>(`/api/prospect/campaigns/${encodeURIComponent(id)}/pause`, { method: "POST" });
  return normCampanha(raw);
}

export interface ResultadoBusca {
  negocios: ProspectLead[];
  leadsCriados: number;
  duplicados: number;
  listaId: string | null;
  total: number;
  comTelefone: number;
  fonte: string;
  atribuicao: string;
  cobertura: string;
  cidadeResolvida: { nome: string; uf: string } | null;
  avisos: string[];
}

export async function buscarNegocios(params: {
  segmento: string;
  cidade: string;
  listaId?: string;
}): Promise<ResultadoBusca> {
  // Busca sem chave: fonte pública OpenStreetMap por padrão (Google Places só
  // opcional no servidor). O back captura os negócios como leads na lista
  // destino ou numa lista "segmento — cidade" criada por ele.
  const raw = await api<Record<string, unknown>>("/api/prospect/search", {
    method: "POST",
    body: JSON.stringify({
      segmento: params.segmento,
      cidade: params.cidade,
      ...(params.listaId ? { listaId: params.listaId } : {}),
    }),
  });
  const cidadeResolvida =
    raw.cidadeResolvida && typeof raw.cidadeResolvida === "object"
      ? {
          nome: str((raw.cidadeResolvida as Record<string, unknown>).nome),
          uf: str((raw.cidadeResolvida as Record<string, unknown>).uf),
        }
      : null;
  return {
    negocios: arr<unknown>(raw.negocios ?? raw).map(normLead),
    leadsCriados: num(raw.leadsCriados),
    duplicados: num(raw.duplicados),
    listaId: raw.listaId != null ? str(raw.listaId) : null,
    total: num(raw.total),
    comTelefone: num(raw.comTelefone),
    fonte: str(raw.fonte),
    atribuicao: str(raw.atribuicao),
    cobertura: str(raw.cobertura),
    cidadeResolvida,
    avisos: arr<unknown>(raw.avisos).map((a) => str(a)).filter(Boolean),
  };
}

export async function buscarRelatorios(): Promise<Record<string, unknown>> {
  const raw = await api<unknown>("/api/prospect/reports");
  return (raw as Record<string, unknown>) ?? {};
}

export function fmtNumero(n: number): string {
  return n.toLocaleString("pt-BR");
}

export function fmtMoeda(n: number): string {
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function fmtPercentual(n: number): string {
  return n.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function tempoRelativo(iso?: string | null): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "—";
  const diff = Math.max(0, Date.now() - t);
  const min = Math.floor(diff / 60000);
  if (min < 1) return "agora";
  if (min < 60) return `há ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.floor(h / 24);
  if (d < 30) return `há ${d} dias`;
  const m = Math.floor(d / 30);
  if (m < 12) return `há ${m} meses`;
  const y = Math.floor(m / 12);
  return `há ${y} ano${y > 1 ? "s" : ""}`;
}

export function dataCurta(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }).replace(".", "");
}

export function iniciais(nome?: string | null): string {
  if (!nome || !nome.trim()) return "–";
  const parts = nome.trim().split(/\s+/);
  const a = parts[0]?.[0] ?? "";
  const b = parts.length > 1 ? parts[parts.length - 1][0] ?? "" : "";
  return (a + b).toUpperCase() || "–";
}
