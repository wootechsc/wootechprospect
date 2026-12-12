import { useEffect, useState } from "react";
import { Search, UserPlus, Megaphone, Target, ShoppingBag, Activity, TrendingUp } from "lucide-react";
import {
  rotuloEtapa,
  buscarDashboard,
  fmtNumero,
  fmtPercentual,
  tempoRelativo,
  dataCurta,
  iniciais,
  ProspectApiError,
  type ProspectDashboard,
} from "./prospect-api";
import "./prospect.css";

const PALETA_PASTEL = [
  "rgba(255,121,0,0.18)",
  "rgba(34,197,94,0.18)",
  "rgba(59,130,246,0.18)",
  "rgba(168,85,247,0.18)",
  "rgba(236,72,153,0.18)",
];

function corAvatar(nome: string): string {
  let hash = 0;
  for (let i = 0; i < nome.length; i++) {
    hash = (hash * 31 + nome.charCodeAt(i)) >>> 0;
  }
  return PALETA_PASTEL[hash % PALETA_PASTEL.length];
}

function normalizaStatus(c: string | undefined): "ativa" | "pausada" | "aguardando" | "concluida" | "rascunho" {
  const s = (c || "").toLowerCase();
  if (s === "ativa") return "ativa";
  if (s === "pausada") return "pausada";
  if (s === "aguardando_instancia") return "aguardando";
  if (s === "concluida") return "concluida";
  return "rascunho";
}

function saudacao(): string {
  const h = new Date().getHours();
  if (h < 12) return "Bom dia";
  if (h < 18) return "Boa tarde";
  return "Boa noite";
}

function primeiroNomeDe(n: string): string {
  const t = (n || "").trim();
  if (!t) return "aqui";
  const p = t.split(/\s+/);
  return p[0] || "aqui";
}

interface Props {
  nomeUsuario: string;
  onNovaProspeccao: () => void;
  onVerCampanhas: () => void;
  onVerLeads: () => void;
}

export function ProspectDashboard({ nomeUsuario, onNovaProspeccao, onVerCampanhas, onVerLeads }: Props) {
  const [dados, setDados] = useState<ProspectDashboard | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [busca, setBusca] = useState(0);

  useEffect(() => {
    let ativo = true;
    setCarregando(true);
    setErro(null);
    buscarDashboard()
      .then((d) => {
        if (!ativo) return;
        setDados(d);
      })
      .catch((e: unknown) => {
        if (!ativo) return;
        if (e instanceof ProspectApiError) {
          setErro(e.message || "Erro ao carregar.");
        } else {
          setErro("Erro inesperado ao carregar os dados.");
        }
      })
      .finally(() => {
        if (!ativo) return;
        setCarregando(false);
      });
    return () => {
      ativo = false;
    };
  }, [busca]);

  if (carregando) {
    return (
      <div className="pr-page" role="status" aria-live="polite">
        <div className="pr-loading">
          <span className="pr-muted">Carregando desempenho…</span>
        </div>
      </div>
    );
  }

  const d = dados;
  const negocios = d?.negociosEncontrados ?? 0;
  const leads = d?.leadsCapturados ?? 0;
  const campanhasAtivas = d?.campanhasAtivas ?? 0;
  const taxa = d?.taxaConversao ?? 0;
  const vendas = d?.vendas ?? 0;
  const evolucao = d?.evolucao ?? [];
  const funil = d?.funil ?? [];
  const campanhasRecentes = d?.campanhasRecentes ?? [];
  const leadsRecentes = d?.leadsRecentes ?? [];
  const atividadesRecentes = d?.atividadesRecentes ?? [];

  const primeiroNome = primeiroNomeDe(nomeUsuario);
  const evolucaoVazia = !evolucao.length || evolucao.every((p) => !p.leads || p.leads === 0);

  const kpis = [
    { id: "negocios", icone: Search, rotulo: "Negócios encontrados", valor: fmtNumero(negocios), aria: "Negócios encontrados: " + fmtNumero(negocios) },
    { id: "leads", icone: UserPlus, rotulo: "Leads capturados", valor: fmtNumero(leads), aria: "Leads capturados: " + fmtNumero(leads) },
    { id: "campanhas", icone: Megaphone, rotulo: "Campanhas ativas", valor: fmtNumero(campanhasAtivas), aria: "Campanhas ativas: " + fmtNumero(campanhasAtivas) },
    { id: "taxa", icone: Target, rotulo: "Taxa de conversão", valor: fmtPercentual(taxa) + "%", aria: "Taxa de conversão: " + fmtPercentual(taxa) + " por cento" },
    { id: "vendas", icone: ShoppingBag, rotulo: "Vendas fechadas", valor: fmtNumero(vendas), aria: "Vendas fechadas: " + fmtNumero(vendas) },
  ];

  const svgW = 520;
  const svgH = 180;
  const padT = 12;
  const padB = 28;
  const padL = 40;
  const padR = 16;
  const maxVal = Math.max(1, ...evolucao.map((p) => p.leads || 0));
  // QA: ticks Y inteiros sem duplicata (maxVal=3 gerava 3,2,2,1,0)
  const stepY = Math.max(1, Math.ceil(maxVal / 4));
  const yMax = stepY * 4;
  const n = evolucao.length;
  const xs = (i: number) => padL + (n <= 1 ? (svgW - padL - padR) / 2 : (i * (svgW - padL - padR)) / (n - 1));
  const ys = (v: number) => padT + (svgH - padT - padB) * (1 - v / yMax);
  const pontos = evolucao.map((p, i) => ({ x: xs(i), y: ys(p.leads || 0), label: p.leads || 0 }));
  const linhaPath = pontos.length ? "M " + pontos.map((p) => p.x + " " + p.y).join(" L ") : "";
  const areaPath = pontos.length ? linhaPath + " L " + pontos[pontos.length - 1].x + " " + (svgH - padB) + " L " + pontos[0].x + " " + (svgH - padB) + " Z" : "";
  const ultimoValor = pontos.length ? pontos[pontos.length - 1] : null;
  const ariaGrafico = !evolucao.length
    ? "Gráfico de evolução sem dados"
    : "Gráfico de evolução da prospecção: " +
      evolucao
        .map((p) => dataCurta(p.data) + " " + fmtNumero(p.leads || 0) + " leads")
        .join(", ");

  const totalFunilPrim = funil.length ? Math.max(0, funil[0].total || 0) : 0;
  const maxFunil = Math.max(1, ...funil.map((f) => f.total || 0));
  const funilCompletado = funil.length
    ? funil
    : ["Leads captados", "Contatados", "Em negociação", "Reuniões", "Vendas"].map((etapa) => ({ etapa, total: 0 }));

  const statusInfo = {
    ativa: { txt: "Ativa", cor: "var(--ok-suave)", borda: "var(--ok)" },
    pausada: { txt: "Pausada", cor: "var(--alerta-suave)", borda: "var(--alerta)" },
    aguardando: { txt: "Aguardando instância", cor: "var(--alerta-suave)", borda: "var(--alerta)" },
    concluida: { txt: "Concluída", cor: "var(--ok-suave)", borda: "var(--ok)" },
    rascunho: { txt: "Rascunho", cor: "var(--rebaixo)", borda: "var(--linha-forte)" },
  } as const;

  function badgeEtapa(etapa: string | undefined) {
    const e = etapa || "novo";
    const rotulo = rotuloEtapa(e);
    const classes: Record<string, string> = {
      novo: "var(--ok-suave)",
      contatado: "var(--acao-suave)",
      respondeu: "var(--alerta-suave)",
      qualificado: "var(--alerta-suave)",
      reuniao: "var(--alerta-suave)",
      proposta: "var(--acao-suave)",
      venda: "var(--ok-suave)",
      perdido: "var(--erro-suave)",
      opt_out: "var(--rebaixo)",
    };
    const cor = classes[e] || "var(--rebaixo)";
    return (
      <span className="pr-badge" style={{ background: cor }} aria-label={`Status ${rotulo}`}>
        {rotulo}
      </span>
    );
  }

  return (
    <div className="pr-page">
      <header className="pr-head">
        <div>
          <h1 className="pr-title">
            {saudacao()}, {primeiroNome}!
          </h1>
          <p className="pr-sub">Aqui está o desempenho da sua prospecção.</p>
        </div>
        <button type="button" className="pr-btn-primary" onClick={onNovaProspeccao} aria-label="Nova Prospecção">
          <span aria-hidden="true">+</span> Nova Prospecção
        </button>
      </header>

      {erro && (
        <div className="pr-error" role="alert">
          <strong>Não foi possível carregar os dados da prospecção agora.</strong>
          <p className="pr-small">{erro}</p>
          <button type="button" onClick={() => setBusca((b) => b + 1)} className="pr-btn-primary" style={{ background: "var(--tinta-1)", color: "var(--fundo)" }}>
            Tentar novamente
          </button>
        </div>
      )}

      <section className="pr-kpis" aria-label="Indicadores de desempenho">
        {kpis.map((k) => {
          const Ico = k.icone;
          return (
            <div className="pr-kpi" key={k.id} aria-label={k.aria}>
              <div className="pr-kpi-icon" aria-hidden="true">
                <Ico size={20} />
              </div>
              <div className="pr-kpi-label">{k.rotulo}</div>
              <div className="pr-kpi-value">{k.valor}</div>
            </div>
          );
        })}
      </section>

      <div className="pr-grid-6040">
        <div className="pr-card">
          <div className="pr-card-head">
            <h2 className="pr-card-title">Evolução da Prospecção</h2>
            <TrendingUp size={18} aria-hidden="true" style={{ color: "var(--acao)" }} />
          </div>
          {evolucaoVazia ? (
            <div className="pr-empty">Sem dados de evolução ainda. Capture leads para ver o gráfico.</div>
          ) : (
            <svg
              viewBox={`0 0 ${svgW} ${svgH}`}
              role="img"
              aria-label={ariaGrafico}
              style={{ width: "100%", height: "auto", display: "block" }}
            >
              <defs>
                <linearGradient id="pr-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--acao)" stopOpacity="0.28" />
                  <stop offset="100%" stopColor="var(--acao)" stopOpacity="0.02" />
                </linearGradient>
              </defs>
              {Array.from({ length: 5 }, (_, i) => {
                const y = padT + ((svgH - padT - padB) / 4) * i;
                const val = yMax - stepY * i;
                return (
                  <g key={i}>
                    <line x1={padL} x2={svgW - padR} y1={y} y2={y} stroke="var(--linha)" strokeWidth={1} />
                    <text x={padL - 6} y={y + 4} textAnchor="end" fontSize="11" fill="var(--tinta-3)" style={{ fill: "var(--tinta-3)" }}>
                      {fmtNumero(val)}
                    </text>
                  </g>
                );
              })}
              {pontos.map((p, i) => {
                const stepX = Math.ceil(n / 6);
                if (n <= 6 || i === n - 1 || (i % stepX === 0 && n - 1 - i >= stepX)) {
                  return (
                    <text key={"x" + i} x={p.x} y={svgH - 6} textAnchor={i === n - 1 ? "end" : "middle"} fontSize="11" style={{ fill: "var(--tinta-3)" }}>
                      {dataCurta(evolucao[i].data)}
                    </text>
                  );
                }
                return null;
              })}
              {areaPath && <path d={areaPath} fill="url(#pr-grad)" />}
              {linhaPath && <path d={linhaPath} fill="none" stroke="var(--acao)" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />}
              {pontos.map((p, i) => (
                <circle key={i} cx={p.x} cy={p.y} r={3} fill="var(--fundo)" stroke="var(--acao)" strokeWidth={2} />
              ))}
              {ultimoValor && (
                <g>
                  <rect x={ultimoValor.x - 34} y={ultimoValor.y - 22} width={48} height={16} rx={4} fill="var(--acao)" />
                  <text x={ultimoValor.x - 10} y={ultimoValor.y - 11} textAnchor="middle" fontSize="10" fill="#ffffff">
                    {fmtNumero(ultimoValor.label)}
                  </text>
                </g>
              )}
            </svg>
          )}
        </div>

        <div className="pr-card">
          <div className="pr-card-head">
            <h2 className="pr-card-title">Funil de Prospecção</h2>
          </div>
          <div className="pr-funnel" role="list" aria-label="Funil de prospecção por etapa">
            {funilCompletado.map((f, i) => {
              const etapaId = f.etapa as string;
              const total = f.total || 0;
              const pct = totalFunilPrim > 0 ? (total / totalFunilPrim) * 100 : 0;
              const larguraPct = maxFunil > 0 ? Math.max(18, (Math.max(1, total) / maxFunil) * 100) : 18;
              return (
                <div className="pr-funnel-row" key={i} role="listitem" aria-label={`${rotuloEtapa(etapaId)}: ${fmtNumero(total)} (${fmtPercentual(pct)} por cento)`}>
                  <div style={{ display: "flex", justifyContent: "flex-end", width: 56, flexShrink: 0 }}>
                    <span className="pr-small" style={{ color: "var(--tinta-2)" }}>
                      {fmtNumero(total)}
                    </span>
                  </div>
                  <div style={{ position: "relative", height: 34, flex: 1, marginRight: 64 }}>
                    <div
                      style={{
                        height: "100%",
                        width: larguraPct + "%",
                        margin: "0 auto",
                        background: "linear-gradient(90deg, var(--acao-suave), var(--acao))",
                        borderRadius: "var(--raio-controle)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        minWidth: "fit-content",
                        padding: "0 12px",
                        whiteSpace: "nowrap",
                      }}
                    >
                      <span style={{ fontSize: 12, fontWeight: 600, color: total >= totalFunilPrim ? "var(--tinta-1)" : "#ffffff" }}>
                        {rotuloEtapa(etapaId)}
                      </span>
                    </div>
                  </div>
                  <div style={{ width: 64, flexShrink: 0 }}>
                    <span className="pr-small" style={{ color: "var(--tinta-3)" }}>
                      {fmtPercentual(pct)}%
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="pr-grid-3">
        <div className="pr-card">
          <div className="pr-card-head">
            <h2 className="pr-card-title">Campanhas Ativas</h2>
            <button type="button" className="pr-link" onClick={onVerCampanhas} aria-label="Ver todas as campanhas">
              Ver todas
            </button>
          </div>
          {!campanhasRecentes.length ? (
            <div className="pr-empty">Nenhuma campanha ativa ainda.</div>
          ) : (
            <div className="pr-list">
              {campanhasRecentes.map((c, i) => {
                const st = normalizaStatus(c.status);
                const info = statusInfo[st];
                const conv = c.progresso || 0;
                const total = c.totalLeads;
                const pct = conv > 100 ? 100 : conv;
                return (
                  <div className="pr-list-item" key={i} aria-label={`Campanha ${c.nome}`}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 600, fontSize: 14, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {c.nome || "Sem nome"}
                        </div>
                        <div className="pr-small" style={{ color: "var(--tinta-2)", display: "flex", gap: 8, alignItems: "center", marginTop: 4 }}>
                          <span style={{ background: info.cor, color: "var(--tinta-1)", borderRadius: "var(--raio-pilula)", padding: "2px 8px", fontSize: 11, fontWeight: 600 }}>
                            {info.txt}
                          </span>
                          <span>{fmtNumero(total)} Leads</span>
                        </div>
                      </div>
                    </div>
                    {conv > 0 && (
                      <div style={{ marginTop: 10 }} aria-label={`Progresso ${fmtPercentual(conv)} por cento`}>
                        <div style={{ height: 6, background: "var(--rebaixo)", borderRadius: "var(--raio-pilula)", overflow: "hidden" }}>
                          <div className="pr-progress" style={{ width: pct + "%", height: "100%", background: "var(--acao)" }} />
                        </div>
                        <div className="pr-small" style={{ color: "var(--tinta-3)", marginTop: 4 }}>
                          Progresso {fmtPercentual(conv)}%
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="pr-card">
          <div className="pr-card-head">
            <h2 className="pr-card-title">Leads Recentes</h2>
            <button type="button" className="pr-link" onClick={onVerLeads} aria-label="Ver todos os leads">
              Ver todos
            </button>
          </div>
          {!leadsRecentes.length ? (
            <div className="pr-empty">Nenhum lead recente ainda.</div>
          ) : (
            <div className="pr-list">
              {leadsRecentes.map((l, i) => {
                const nome = l.nome || "Sem nome";
                const cidade = l.cidade ? (l.uf ? `${l.cidade}/${l.uf}` : l.cidade) : "";
                const etapa = l.status;
                const criado = l.criadoEm;
                return (
                  <div className="pr-list-item" key={i} aria-label={`Lead ${nome}`}>
                    <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                      <div
                        className="pr-avatar"
                        aria-hidden="true"
                        style={{ background: corAvatar(nome), color: "var(--tinta-1)", fontSize: 12, fontWeight: 700 }}
                      >
                        {iniciais(nome)}
                      </div>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 600, fontSize: 14, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {nome}
                        </div>
                        <div className="pr-small" style={{ color: "var(--tinta-3)" }}>
                          {cidade || "Sem cidade"}
                        </div>
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
                        {badgeEtapa(etapa)}
                        <span className="pr-small" style={{ color: "var(--tinta-3)" }}>
                          {crioRelativo(criado)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="pr-card">
          <div className="pr-card-head">
            <h2 className="pr-card-title">Atividades Recentes</h2>
          </div>
          {!atividadesRecentes.length ? (
            <div className="pr-empty">Nenhuma atividade recente.</div>
          ) : (
            <div className="pr-list">
              {atividadesRecentes.map((a, i) => {
                const titulo = a.titulo || "Atividade";
                const criado = a.criadoEm;
                return (
                  <div className="pr-list-item" key={i} aria-label={`Atividade ${titulo}`}>
                    <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                      <div
                        className="pr-kpi-icon"
                        style={{ width: 34, height: 34, background: "var(--acao-suave)", color: "var(--acao)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, borderRadius: "var(--raio-controle)" }}
                        aria-hidden="true"
                      >
                        <Activity size={16} />
                      </div>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 600, fontSize: 14 }}>{titulo}</div>
                        {a.descricao && (
                          <div className="pr-small" style={{ color: "var(--tinta-2)", marginTop: 2 }}>
                            {a.descricao}
                          </div>
                        )}
                        <div className="pr-small" style={{ color: "var(--tinta-3)", marginTop: 4 }}>
                          {crioRelativo(criado)}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function crioRelativo(v: unknown): string {
  if (!v) return "";
  const t = tempoRelativo(v as any);
  return t ? `há ${t}` : "";
}
