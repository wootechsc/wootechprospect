import { useEffect, useState } from 'react';
import {
  buscarRelatorios,
  buscarDashboard,
  fmtNumero,
  fmtMoeda,
  fmtPercentual,
  ETAPAS,
  rotuloEtapa,
} from './prospect-api';
import './prospect.css';

const STATUS_COLORS: Record<string, string> = {
  novo: '#60a5fa',
  em_contato: '#fbbf24',
  qualificado: '#a78bfa',
  proposta: '#34d399',
  negociacao: '#f87171',
  reuniao: '#22d3ee',
  fechado: '#4ade80',
  perdido: '#f472b6',
};

const defaultColor = '#ff7900';

function statusColor(id: string): string {
  return STATUS_COLORS[id] ?? defaultColor;
}

function fmtDataCurta(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

export function RelatoriosScreen({ toast }: { toast: (m: string) => void }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [partial, setPartial] = useState(false);

  const [kpis, setKpis] = useState({
    negociosEncontrados: 0,
    leadsCapturados: 0,
    campanhasAtivas: 0,
    taxaConversao: 0,
    vendas: 0,
  });
  const [leadsPorStatus, setLeadsPorStatus] = useState<{ id: string; total: number }[]>([]);
  const [origem, setOrigem] = useState<{ nome: string; total: number }[]>([]);
  const [campanhas, setCampanhas] = useState<
    { nome: string; leads: number; contatos: number; conversao: number; status: string }[]
  >([]);
  const [evolucao, setEvolucao] = useState<{ data: string; leads: number }[]>([]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(false);
      const [rep, dash] = await Promise.allSettled([buscarRelatorios(), buscarDashboard()]);
      if (cancelled) return;

      if (rep.status === 'rejected' && dash.status === 'rejected') {
        setError(true);
        setLoading(false);
        toast('Falha ao carregar relatórios');
        return;
      }

      if (rep.status === 'rejected') setPartial(true);

      const r = rep.status === 'fulfilled' ? rep.value : {};
      const d = dash.status === 'fulfilled' ? (dash.value as any) : {};

      // KPIs
      const k = {
        negociosEncontrados: Number(r.negociosEncontrados ?? d.negociosEncontrados ?? 0) || 0,
        leadsCapturados: Number(r.leadsCapturados ?? d.leadsCapturados ?? 0) || 0,
        campanhasAtivas: Number(r.campanhasAtivas ?? d.campanhasAtivas ?? 0) || 0,
        taxaConversao: Number(r.taxaConversao ?? d.taxaConversao ?? 0) || 0,
        vendas: Number(r.vendas ?? d.vendas ?? 0) || 0,
      };
      setKpis(k);

      // leadsPorStatus
      const lps: any = r.leadsPorStatus ?? r.porStatus ?? d.funil;
      if (Array.isArray(lps)) {
        setLeadsPorStatus(
          lps.map((x: any) => ({
            id: String(x.status ?? x.etapa ?? x.nome ?? ''),
            total: Number(x.total ?? 0),
          }))
        );
      } else if (lps && typeof lps === 'object') {
        setLeadsPorStatus(
          Object.entries(lps).map(([id, total]) => ({ id, total: Number(total) || 0 }))
        );
      } else {
        setLeadsPorStatus([]);
      }

      // origem
      const o: any = r.origem ?? r.origens ?? r.leadsPorOrigem;
      if (Array.isArray(o)) {
        setOrigem(
          o.map((x: any) => ({
            nome: String(x.origem ?? x.nome ?? ''),
            total: Number(x.total ?? 0),
          }))
        );
      } else if (o && typeof o === 'object') {
        setOrigem(
          Object.entries(o).map(([nome, total]) => ({ nome, total: Number(total) || 0 }))
        );
      } else {
        setOrigem([]);
      }

      // campanhas
      const c: any = r.campanhas ?? d.campanhasRecentes;
      if (Array.isArray(c)) {
        setCampanhas(
          c.map((x: any) => ({
            nome: String(x.nome ?? ''),
            leads: Number(x.totalLeads ?? x.leads ?? x.contatos ?? 0),
            contatos: Number(x.contatos ?? 0),
            conversao: Number(x.conversao ?? 0),
            status: String(x.status ?? ''),
          }))
        );
      } else {
        setCampanhas([]);
      }

      // evolucao
      const e: any = d.evolucao;
      if (Array.isArray(e)) {
        setEvolucao(
          e.map((x: any) => ({
            data: String(x.data ?? ''),
            leads: Number(x.leads ?? 0),
          }))
        );
      } else {
        setEvolucao([]);
      }

      setLoading(false);
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [toast]);

  if (loading) {
    return (
      <div className="pr-page">
        <div className="pr-head">
          <h1 className="pr-title">Relatórios</h1>
          <p className="pr-sub">Agregados reais da sua prospecção.</p>
        </div>
        <div className="pr-loading">Carregando…</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="pr-page">
        <div className="pr-head">
          <h1 className="pr-title">Relatórios</h1>
          <p className="pr-sub">Agregados reais da sua prospecção.</p>
        </div>
        <div className="pr-error">
          <p>Falha ao carregar relatórios.</p>
          <button className="pr-btn-ghost" onClick={() => window.location.reload()}>
            Tentar novamente
          </button>
        </div>
      </div>
    );
  }

  const totalLeads = leadsPorStatus.reduce((s, x) => s + x.total, 0);
  const totalOrigem = origem.reduce((s, x) => s + x.total, 0);
  const maxEvol = Math.max(1, ...evolucao.map((x) => x.leads));

  // Donut SVG
  const donutR = 60;
  const donutC = 2 * Math.PI * donutR;
  let acc = 0;
  const donutSegs = totalLeads
    ? leadsPorStatus.map((s) => {
        const frac = s.total / totalLeads;
        const seg = { color: statusColor(s.id), dash: frac * donutC, offset: -acc * donutC, id: s.id, total: s.total };
        acc += frac;
        return seg;
      })
    : [];

  return (
    <div className="pr-page">
      <div className="pr-head">
        <h1 className="pr-title">Relatórios</h1>
        <p className="pr-sub">Agregados reais da sua prospecção.</p>
      </div>

      {partial && (
        <div className="pr-warn">
          Relatório detalhado indisponível; mostrando agregados do dashboard.
        </div>
      )}

      <div className="pr-kpis">
        <div className="pr-kpi">
          <span className="pr-kpi-label">Negócios encontrados</span>
          <span className="pr-kpi-value">{fmtNumero(kpis.negociosEncontrados)}</span>
        </div>
        <div className="pr-kpi">
          <span className="pr-kpi-label">Leads capturados</span>
          <span className="pr-kpi-value">{fmtNumero(kpis.leadsCapturados)}</span>
        </div>
        <div className="pr-kpi">
          <span className="pr-kpi-label">Campanhas ativas</span>
          <span className="pr-kpi-value">{fmtNumero(kpis.campanhasAtivas)}</span>
        </div>
        <div className="pr-kpi">
          <span className="pr-kpi-label">Taxa de conversão</span>
          <span className="pr-kpi-value">{fmtPercentual(kpis.taxaConversao)}</span>
        </div>
        <div className="pr-kpi">
          <span className="pr-kpi-label">Vendas fechadas</span>
          <span className="pr-kpi-value">{fmtNumero(kpis.vendas)}</span>
        </div>
      </div>

      <div className="pr-grid-6040">
        <div className="pr-card">
          <h2 className="pr-card-title">Leads por status</h2>
          {!totalLeads ? (
            <div className="pr-empty">Sem leads para distribuir por status ainda.</div>
          ) : (
            <div style={{ display: 'flex', gap: 24, alignItems: 'center', flexWrap: 'wrap' }}>
              <svg width={140} height={140} viewBox="0 0 140 140">
                <circle cx={70} cy={70} r={donutR} fill="none" stroke="var(--rebaixo)" strokeWidth={20} />
                {donutSegs.map((s, i) => (
                  <circle
                    key={i}
                    cx={70}
                    cy={70}
                    r={donutR}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={20}
                    strokeDasharray={`${s.dash} ${donutC - s.dash}`}
                    strokeDashoffset={s.offset}
                    transform={`rotate(-90 70 70)`}
                    strokeLinecap="butt"
                  />
                ))}
                <text
                  x={70}
                  y={66}
                  textAnchor="middle"
                  fill="var(--tinta-1)"
                  fontSize={22}
                  fontWeight={700}
                >
                  {fmtNumero(totalLeads)}
                </text>
                <text x={70} y={84} textAnchor="middle" fill="var(--tinta-3)" fontSize={12}>
                  leads
                </text>
              </svg>
              <div className="pr-small pr-muted">
                {leadsPorStatus.map((s) => (
                  <div key={s.id} className="pr-bar-row" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span
                      style={{
                        width: 12,
                        height: 12,
                        borderRadius: 3,
                        background: statusColor(s.id),
                        display: 'inline-block',
                      }}
                    />
                    <span>{rotuloEtapa(s.id) || s.id}</span>
                    <span className="pr-muted">
                      {fmtNumero(s.total)} ({totalLeads ? fmtPercentual(s.total / totalLeads) : '0%'})
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="pr-card">
          <h2 className="pr-card-title">Origem dos leads</h2>
          {!totalOrigem ? (
            <div className="pr-empty">
              Sem dados de origem ainda. Leads capturados por busca, importação ou cadastro
              manual aparecerão aqui.
            </div>
          ) : (
            <div className="pr-small">
              {origem.map((o) => {
                const pct = totalOrigem ? (o.total / totalOrigem) * 100 : 0;
                return (
                  <div key={o.nome} style={{ marginBottom: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
                      <span>{o.nome}</span>
                      <span className="pr-muted">{fmtNumero(o.total)} · {fmtPercentual(totalOrigem ? o.total / totalOrigem : 0)}</span>
                    </div>
                    <div style={{ height: 6, background: 'var(--rebaixo)', borderRadius: 4 }}>
                      <div
                        style={{
                          width: `${pct}%`,
                          height: '100%',
                          background: 'var(--acao)',
                          borderRadius: 4,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="pr-grid-3">
        <div className="pr-card">
          <h2 className="pr-card-title">Campanhas</h2>
          {!campanhas.length ? (
            <div className="pr-empty">Nenhuma campanha ainda.</div>
          ) : (
            <div className="pr-table-wrap">
              <table className="pr-table">
                <thead>
                  <tr>
                    <th>Nome</th>
                    <th>Leads</th>
                    <th>Contatos</th>
                    <th>Conversão</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {campanhas.map((c, i) => (
                    <tr key={i}>
                      <td>{c.nome || '—'}</td>
                      <td>{fmtNumero(c.leads)}</td>
                      <td>{fmtNumero(c.contatos)}</td>
                      <td>{fmtPercentual(c.conversao)}</td>
                      <td>
                        <span className="pr-badge">{c.status || '—'}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="pr-card">
          <h2 className="pr-card-title">Evolução</h2>
          {!evolucao.length ? (
            <div className="pr-empty">Sem dados de evolução ainda.</div>
          ) : (
            <svg
              width="100%"
              height={120}
              viewBox={`0 0 ${evolucao.length * 32 + 40} 120`}
              preserveAspectRatio="xMidYMid meet"
            >
              {evolucao.map((p, i) => {
                const h = maxEvol ? (p.leads / maxEvol) * 80 : 0;
                const x = 20 + i * 32;
                const y = 100 - h;
                return (
                  <g key={i}>
                    <rect
                      x={x}
                      y={y}
                      width={20}
                      height={h}
                      rx={3}
                      fill="var(--acao)"
                    />
                    <text
                      x={x + 10}
                      y={116}
                      textAnchor="middle"
                      fontSize={9}
                      fill="var(--tinta-3)"
                    >
                      {fmtDataCurta(p.data)}
                    </text>
                    <text
                      x={x + 10}
                      y={y - 4}
                      textAnchor="middle"
                      fontSize={9}
                      fill="var(--tinta-1)"
                    >
                      {fmtNumero(p.leads)}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
        </div>
      </div>
    </div>
  );
}
