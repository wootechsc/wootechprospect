import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2, Play, Pause, ChevronDown, ChevronRight, Users, MessageSquare, Clock, GripVertical, ArrowRight } from 'lucide-react';
import {
  ETAPAS, rotuloEtapa, listarListas, listarLeads, atualizarLead, listarCampanhas, criarCampanha,
  iniciarCampanha, pausarCampanha, fmtNumero, fmtMoeda, fmtPercentual, tempoRelativo, iniciais,
  type ProspectLead, type ProspectLista, type ProspectCampanha, type ProspectStep, type EtapaFunil,
} from './prospect-api';
import './prospect.css';

function statusBadgeCls(s: string): string {
  const v = (s || '').toLowerCase();
  if (v === 'ativa' || v === 'concluida') return 'ok';
  if (v === 'pausada' || v === 'aguardando_instancia') return 'alerta';
  return 'neutral';
}
const ROTULO_STATUS_CAMPANHA: Record<string, string> = {
  ativa: 'Ativa',
  pausada: 'Pausada',
  rascunho: 'Rascunho',
  concluida: 'Concluída',
  aguardando_instancia: 'Aguardando instância',
};

export function CampanhasScreen({ toast, focoSequencias }: { toast: (m: string) => void; focoSequencias?: boolean }) {
  const [campanhas, setCampanhas] = useState<ProspectCampanha[]>([]);
  const [listas, setListas] = useState<ProspectLista[]>([]);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState('');
  const [expandido, setExpandido] = useState<Record<string, boolean>>({});
  const [leadsDaCampanha, setLeadsDaCampanha] = useState<Record<string, ProspectLead[]>>({});

  const [nome, setNome] = useState('');
  const [listaId, setListaId] = useState('');
  const [steps, setSteps] = useState<{ mensagem: string; atrasoHoras: string }[]>([{ mensagem: '', atrasoHoras: '0' }]);

  async function carregar() {
    setLoading(true);
    setErro('');
    try {
      const [c, l] = await Promise.all([listarCampanhas(), listarListas()]);
      setCampanhas(Array.isArray(c) ? c : []);
      setListas(Array.isArray(l) ? l : []);
    } catch (e: any) {
      setErro(e?.message || 'Falha ao carregar campanhas');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void carregar(); }, []);

  function addStep() {
    setSteps((p) => [...p, { mensagem: '', atrasoHoras: '0' }]);
  }
  function remStep(i: number) {
    setSteps((p) => p.filter((_, idx) => idx !== i));
  }

  async function criar() {
    if (!nome.trim()) { toast('Informe o nome da campanha.'); return; }
    const passos = steps.map((s, i) => ({ ordem: i + 1, atrasoHoras: Number(s.atrasoHoras) || 0, mensagem: s.mensagem }));
    if (passos.some((s) => !s.mensagem.trim())) { toast('Preencha a mensagem de todos os passos.'); return; }
    try {
      await criarCampanha({ nome: nome.trim(), listaId: listaId || null, steps: passos });
      toast('Campanha criada.');
      setNome(''); setListaId(''); setSteps([{ mensagem: '', atrasoHoras: '0' }]);
      void carregar();
    } catch (e: any) {
      toast(e?.message || 'Falha ao criar campanha.');
    }
  }

  async function toggleStatus(c: ProspectCampanha) {
    const st = (c.status || '').toLowerCase().replace(/[\s-]/g, '_');
    try {
      if (['pausada', 'paused', 'pending', 'rascunho', 'draft'].includes(st)) {
        await iniciarCampanha(c.id);
        toast('Campanha iniciada.');
      } else {
        await pausarCampanha(c.id);
        toast('Campanha pausada.');
      }
      void carregar();
    } catch (e: any) {
      toast(e?.message || 'Falha ao atualizar status.');
    }
  }

  return (
    <div className="pr-page">
      <div className="pr-head">
        <h1 className="pr-title">{focoSequencias ? 'Sequências' : 'Campanhas'}</h1>
        <p className="pr-sub">Cadência de mensagens automáticas via API não oficial ou API do Meta, conforme a instância conectada.</p>
      </div>

      <div className="pr-card" style={{ marginBottom: 16 }}>
        <h2 className="pr-card-title">Nova campanha</h2>
        <div className="pr-form">
          <div className="pr-field">
            <label className="pr-label">Nome *</label>
            <input className="pr-input" value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Ex.: Sequência SaaS" />
          </div>
          <div className="pr-field">
            <label className="pr-label">Lista de leads</label>
            <select className="pr-select" value={listaId} onChange={(e) => setListaId(e.target.value)}>
              <option value="">Selecione uma lista</option>
              {listas.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
            </select>
          </div>

          <div className="pr-muted pr-small" style={{ marginBottom: 8 }}>
            Passos da sequência — variáveis disponíveis: <code>{'{{nome}}'}</code> <code>{'{{empresa}}'}</code> <code>{'{{cidade}}'}</code>
          </div>
          {steps.map((s, i) => (
            <div key={i} className="pr-step-row">
              <span className="pr-muted pr-small">Passo {i + 1}</span>
              <textarea
                className="pr-textarea"
                rows={2}
                value={s.mensagem}
                onChange={(e) => setSteps((p) => p.map((x, xi) => xi === i ? { ...x, mensagem: e.target.value } : x))}
                placeholder={i === 0 ? 'Mensagem inicial ({{nome}}) de {{empresa}} em {{cidade}}...' : `Mensagem do passo ${i + 1}...`}
              />
              <input
                className="pr-input"
                style={{ width: 120, marginTop: 6 }}
                type="number"
                min={0}
                value={s.atrasoHoras}
                onChange={(e) => setSteps((p) => p.map((x, xi) => xi === i ? { ...x, atrasoHoras: e.target.value } : x))}
                placeholder="Atraso (horas)"
              />
              <span className="pr-muted pr-small">{i === 0 ? 'horas após iniciar' : 'horas após o passo anterior'}</span>
              {i > 0 && (
                <button className="pr-btn-ghost pr-btn-danger" onClick={() => remStep(i)} title="Remover passo">
                  <Trash2 size={14} /> Remover
                </button>
              )}
            </div>
          ))}
          <button className="pr-btn-ghost" onClick={addStep}><Plus size={14} /> Adicionar passo</button>
          <button className="pr-btn-primary" onClick={criar}><Play size={14} /> Criar campanha</button>
        </div>
      </div>

      {loading ? (
        <div className="pr-loading">Carregando campanhas...</div>
      ) : erro ? (
        <div className="pr-error">{erro} <button className="pr-btn-ghost" onClick={() => void carregar()}>Tentar novamente</button></div>
      ) : campanhas.length === 0 ? (
        <div className="pr-empty">Nenhuma campanha ainda. Crie a primeira campanha com uma sequência de mensagens.</div>
      ) : (
        <div className="pr-grid-cards">
          {campanhas.map((c) => {
            const stCls = statusBadgeCls(c.status);
            const stLbl = ROTULO_STATUS_CAMPANHA[(c.status || '').toLowerCase()] || c.status || 'Rascunho';
            const abertos = !!expandido[c.id];
            const passos = (c.steps || []).slice().sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0));
            const participantes = c.participantes || [];
            return (
              <div key={c.id} className="pr-list-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    <strong>{c.nome}</strong>
                    <div className="pr-muted pr-small">{c.listaNome || '—'}</div>
                  </div>
                  <span className={`pr-badge ${stCls}`}>{stLbl}</span>
                </div>
                <div className="pr-muted pr-small" style={{ marginTop: 8 }}>
                  {fmtNumero(c.totalLeads)} leads · {fmtNumero(c.enviados)} enviados · {fmtNumero(c.respondidos)} respondidos · {fmtPercentual(c.progresso)} de progresso · {passos.length} passos
                </div>
                <div className="pr-actions" style={{ marginTop: 10 }}>
                  <button className="pr-btn-primary" onClick={() => void toggleStatus(c)}>
                    {['ativa', 'aguardando_instancia'].includes((c.status || '').toLowerCase()) ? <><Pause size={14} /> Pausar</> : <><Play size={14} /> Iniciar</>}
                  </button>
                  <button className="pr-btn-ghost" onClick={() => {
                    setExpandido((p) => ({ ...p, [c.id]: !abertos }));
                    if (!abertos && c.listaId && !leadsDaCampanha[c.id]) {
                      listarLeads({ lista: c.listaId })
                        .then((ls) => setLeadsDaCampanha((p) => ({ ...p, [c.id]: ls })))
                        .catch(() => setLeadsDaCampanha((p) => ({ ...p, [c.id]: [] })));
                    }
                  }}>
                    {abertos ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Ver passos e leads
                  </button>
                </div>
                {abertos && (
                  <div style={{ marginTop: 12 }}>
                    {passos.length === 0 ? <span className="pr-muted pr-small">Sem passos definidos.</span> : passos.map((p) => (
                      <div key={p.ordem} className="pr-step-row">
                        <span className="pr-muted pr-small">Passo {p.ordem} · após {p.atrasoHoras}h</span>
                        <div className="pr-small">{p.mensagem}</div>
                      </div>
                    ))}
                    <div className="pr-actions" style={{ gap: 12, flexWrap: 'wrap' }}>
                      {participantes.length > 0
                        ? participantes.map((pl, i) => (
                            <span key={i} className="pr-badge" style={{ background: 'var(--rebaixo)' }}>
                              {pl.nome} · {rotuloEtapa(pl.status)}
                            </span>
                          ))
                        : (leadsDaCampanha[c.id] || []).length > 0
                          ? (leadsDaCampanha[c.id] || []).map((l) => (
                              <span key={l.id} className="pr-badge" style={{ background: 'var(--rebaixo)' }}>
                                {l.nome} · {rotuloEtapa(l.status)}
                              </span>
                            ))
                          : (
                            <span className="pr-muted pr-small">
                              {c.listaId ? 'Carregando leads da lista…' : 'Campanha sem lista: nenhum lead inscrito ainda.'}
                            </span>
                          )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function FunilScreen({ toast }: { toast: (m: string) => void }) {
  const [leads, setLeads] = useState<ProspectLead[]>([]);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState('');
  const dragId = useRef<string | null>(null);

  async function carregar() {
    setLoading(true);
    setErro('');
    try {
      const r = await listarLeads();
      setLeads(Array.isArray(r) ? r : []);
    } catch (e: any) {
      setErro(e?.message || 'Falha ao carregar leads');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void carregar(); }, []);

  function normalizarEtapa(v: string | undefined): EtapaFunil {
    const s = (v || '').toLowerCase().replace(/[\s-]/g, '_');
    for (const et of ETAPAS) {
      if (et.id === s) return et.id;
      if (et.alternativas?.includes(s)) return et.id;
    }
    const mapa: Record<string, EtapaFunil> = {
      contatado: 'em_contato', 'em contato': 'em_contato', ganho: 'fechado', venda: 'fechado', fechado: 'fechado',
      'fechado': 'fechado', perdido: 'perdido',
    };
    return mapa[s] || 'novo';
  }

  async function mover(lead: ProspectLead, etapa: EtapaFunil) {
    const antiga = lead.status || lead.etapa;
    setLeads((p) => p.map((x) => x.id === lead.id ? { ...x, status: etapa, etapa } : x));
    try {
      await atualizarLead(lead.id, { status: etapa });
      toast('Lead movido para ' + rotuloEtapa(etapa) + '.');
    } catch (e: any) {
      setLeads((p) => p.map((x) => x.id === lead.id ? { ...x, status: antiga, etapa } : x));
      toast(e?.message || 'Falha ao mover lead.');
    }
  }

  const ordenadas = [...ETAPAS.filter((e) => e.id !== 'perdido'), ...ETAPAS.filter((e) => e.id === 'perdido')];
  const total = leads.length;

  return (
    <div className="pr-page">
      <div className="pr-head">
        <h1 className="pr-title">Funil de Vendas</h1>
        <p className="pr-sub">Arraste ou selecione a etapa para mover o lead. {total} leads no total.</p>
      </div>

      {loading ? <div className="pr-loading">Carregando funil...</div> :
        erro ? <div className="pr-error">{erro} <button className="pr-btn-ghost" onClick={() => void carregar()}>Tentar novamente</button></div> :
        <div className="pr-kanban">
          {ordenadas.map((et) => {
            const itens = leads.filter((l) => normalizarEtapa(l.status || l.etapa) === et.id);
            return (
              <div
                key={et.id}
                className="pr-kanban-col"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const id = dragId.current;
                  if (!id) return;
                  const lead = leads.find((x) => x.id === id);
                  if (lead && normalizarEtapa(lead.status || lead.etapa) !== et.id) void mover(lead, et.id);
                  dragId.current = null;
                }}
              >
                <div className="pr-kanban-head" style={{ borderColor: et.cor }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ width: 10, height: 10, borderRadius: '50%', background: et.cor, display: 'inline-block' }} />
                    <strong>{rotuloEtapa(et.id)}</strong>
                  </span>
                  <span className="pr-muted pr-small">{fmtNumero(itens.length)}</span>
                </div>
                {itens.length === 0 ? (
                  <div className="pr-empty">Nenhum lead nesta etapa.</div>
                ) : (
                  itens.map((l) => (
                    <div
                      key={l.id}
                      className="pr-kanban-card"
                      draggable
                      onDragStart={() => { dragId.current = l.id; }}
                      onDragEnd={() => { dragId.current = null; }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                        <div>
                          <div className="pr-muted pr-small">{iniciais(l.nome || l.empresa || '?')}</div>
                          <strong>{l.nome || l.empresa}</strong>
                        </div>
                        <GripVertical size={14} className="pr-muted" />
                      </div>
                      <div className="pr-muted pr-small">{[l.cidade, l.uf].filter(Boolean).join(' · ') || '—'}</div>
                      <div className="pr-muted pr-small">{l.telefone || l.whatsapp || '—'} · {tempoRelativo(l.criadoEm || l.created_at || l.criado_em)}</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
                        <ArrowRight size={12} className="pr-muted" />
                        <select
                          className="pr-select"
                          value={normalizarEtapa(l.status || l.etapa)}
                          onChange={(e) => void mover(l, e.target.value as EtapaFunil)}
                        >
                          {ETAPAS.map((ee) => <option key={ee.id} value={ee.id}>{rotuloEtapa(ee.id)}</option>)}
                        </select>
                      </div>
                    </div>
                  ))
                )}
              </div>
            );
          })}
        </div>}
    </div>
  );
}
