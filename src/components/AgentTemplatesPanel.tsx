import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Bot,
  Calendar,
  Check,
  Eye,
  FileText,
  Layers,
  Play,
  Plus,
  QrCode,
  Search,
  ShieldAlert,
  ShoppingBag,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import type { AgentAutonomyConfig, AgentItem, AgentTemplateItem } from '../types';

export const AUTONOMY_BADGES: {
  key: keyof AgentAutonomyConfig;
  label: string;
  hint: string;
  icon: React.ReactNode;
}[] = [
  { key: 'canUpdateDossier', label: 'Dossiê', hint: 'Preenche ficha e dados do cliente automaticamente', icon: <UserCheck size={11} /> },
  { key: 'canAdvanceStage', label: 'Funil', hint: 'Move lead nas etapas do CRM', icon: <Layers size={11} /> },
  { key: 'canSchedule', label: 'Agenda', hint: 'Consulta horários reais e marca compromissos', icon: <Calendar size={11} /> },
  { key: 'canCreateOrder', label: 'Pedidos', hint: 'Registra pedidos com estoque e entrega', icon: <ShoppingBag size={11} /> },
  { key: 'canCreateProposal', label: 'Proposta', hint: 'Gera proposta comercial em rascunho', icon: <FileText size={11} /> },
  { key: 'canGeneratePix', label: 'Pix', hint: 'Gera cobrança Pix copia-e-cola quando configurado', icon: <QrCode size={11} /> },
  { key: 'canLookupPack', label: 'DataJud/CEP', hint: 'Consulta CNJ, CEP ou auditoria de site ao vivo', icon: <Search size={11} /> },
  { key: 'handoffOnEmergency', label: 'Handoff', hint: 'Pausa IA e transfere em emergências ou pedido humano', icon: <ShieldAlert size={11} /> },
];

export function resolveAgentAutonomy(agent: AgentItem): AgentAutonomyConfig {
  const tools = agent.tools || [];
  const skills = agent.skills || [];
  const cfg = agent.config?.autonomy || {};
  return {
    canUpdateDossier: cfg.canUpdateDossier ?? true,
    canAdvanceStage: cfg.canAdvanceStage ?? true,
    canSchedule: cfg.canSchedule ?? (tools.includes('schedule_meeting') || tools.includes('schedule_meet') || skills.includes('agenda') || skills.includes('agendamento-autonomo')),
    canCreateOrder: cfg.canCreateOrder ?? (tools.includes('create_order') || skills.includes('pedido-delivery-carrinho')),
    canCreateProposal: cfg.canCreateProposal ?? (tools.includes('create_proposal') || skills.includes('proposta')),
    canGeneratePix: cfg.canGeneratePix ?? (tools.includes('generate_pix') || skills.includes('cobranca-pix-autonoma')),
    canLookupPack: cfg.canLookupPack ?? (tools.includes('datajud_lookup') || agent.niche?.startsWith('advoc')),
    handoffOnEmergency: cfg.handoffOnEmergency ?? true,
  };
}

type TemplatesProps = {
  templates: AgentTemplateItem[];
  categories: string[];
  existingAgents: AgentItem[];
  onInstantiate: (templateId: string) => Promise<void>;
  onInstantiateCategory: (category: string) => Promise<void>;
  onOpenExistingAgent: (agentId: string) => void;
};

export const AgentTemplatesPanel: React.FC<TemplatesProps> = ({
  templates,
  categories,
  existingAgents,
  onInstantiate,
  onInstantiateCategory,
  onOpenExistingAgent,
}) => {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('Todos');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [previewTpl, setPreviewTpl] = useState<AgentTemplateItem | null>(null);

  const byTemplateId = useMemo(() => {
    const map = new Map<string, AgentItem>();
    for (const ag of existingAgents) {
      const tid = ag.config?.templateId;
      if (tid) map.set(tid, ag);
    }
    return map;
  }, [existingAgents]);

  const catCounts = useMemo(() => {
    const counts: Record<string, number> = { Todos: templates.length };
    for (const t of templates) {
      counts[t.category] = (counts[t.category] || 0) + 1;
    }
    return counts;
  }, [templates]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((t) => {
      if (category !== 'Todos' && t.category !== category) return false;
      if (!q) return true;
      return `${t.name} ${t.category} ${t.subArea} ${t.tagline} ${t.triggers.join(' ')}`.toLowerCase().includes(q);
    });
  }, [templates, category, search]);

  const missingInCategory = useMemo(() => {
    if (category === 'Todos') return 0;
    return filtered.filter((t) => !byTemplateId.has(t.id)).length;
  }, [category, filtered, byTemplateId]);

  return (
    <div className="agent-templates-wrap">
      <section className="agent-board-heading">
        <div>
          <span className="agent-board-kicker">MODELOS AUTÔNOMOS DE NEGÓCIOS LOCAIS</span>
          <h2>
            Biblioteca por Nicho & Sub-área<span className="agent-title-dot">.</span>
          </h2>
        </div>
        <div className="agent-overview-strip">
          <div className="agent-overview-primary">
            <strong>{templates.length}</strong>
            <span>Modelos completos</span>
          </div>
          <div className="agent-overview-tile">
            <strong>{byTemplateId.size}</strong>
            <span>Ativados</span>
          </div>
        </div>
      </section>

      <div className="agent-templates-toolbar">
        <div style={{ position: 'relative', flex: '1 1 260px' }}>
          <input
            className="input"
            style={{ paddingLeft: 36 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar sub-área, sintoma ou gatilho (ex: trabalhista, odonto, pizzaria, barbearia...)"
            aria-label="Buscar modelos de agentes"
          />
          <Search
            size={15}
            style={{ position: 'absolute', left: 12, top: 13, color: 'var(--tinta-3)', pointerEvents: 'none' }}
          />
        </div>
        {category !== 'Todos' && missingInCategory > 0 && (
          <button
            className="btn btn-acao"
            type="button"
            disabled={batchBusy}
            onClick={async () => {
              setBatchBusy(true);
              try {
                await onInstantiateCategory(category);
              } finally {
                setBatchBusy(false);
              }
            }}
          >
            <Plus size={14} /> {batchBusy ? 'Ativando equipe...' : `Ativar ${missingInCategory} de ${category}`}
          </button>
        )}
      </div>

      <div className="chip-bar" role="tablist" aria-label="Categorias de negócios locais">
        {(categories.length ? categories : Object.keys(catCounts)).map((cat) => (
          <button
            key={cat}
            type="button"
            className={`chip ${category === cat ? 'active' : ''}`}
            onClick={() => setCategory(cat)}
          >
            {cat} ({catCounts[cat] ?? 0})
          </button>
        ))}
      </div>

      <div className="agent-template-grid">
        {filtered.map((tpl) => {
          const existing = byTemplateId.get(tpl.id);
          const isBusy = busyId === tpl.id;
          return (
            <article key={tpl.id} className={`agent-template-card ${existing ? 'is-installed' : ''}`}>
              <div className="agent-template-head">
                <span className="agent-template-cat">{tpl.category}</span>
                <span className="agent-template-sub">{tpl.subArea}</span>
              </div>

              <h3 className="agent-template-title">{tpl.name}</h3>
              <p className="agent-template-tagline">{tpl.tagline}</p>

              <div className="agent-autonomy-row" aria-label="Capacidades autônomas">
                {AUTONOMY_BADGES.filter((b) => tpl.autonomy?.[b.key]).map((b) => (
                  <span key={b.key} className="agent-autonomy-pill" title={b.hint}>
                    {b.icon} {b.label}
                  </span>
                ))}
              </div>

              <div className="agent-template-triggers">
                <span>Gatilhos:</span> {tpl.triggers.slice(0, 5).join(', ')}
                {tpl.triggers.length > 5 ? ` +${tpl.triggers.length - 5}` : ''}
              </div>

              <div className="agent-template-actions">
                <button className="btn" type="button" onClick={() => setPreviewTpl(tpl)}>
                  <Eye size={14} /> Ver protocolo
                </button>
                {existing ? (
                  <button
                    className="btn btn-acao"
                    type="button"
                    onClick={() => onOpenExistingAgent(existing.id)}
                  >
                    <Check size={14} /> {existing.active ? 'Na equipe · Abrir' : 'Pausado · Abrir'}
                  </button>
                ) : (
                  <button
                    className="btn btn-acao"
                    type="button"
                    disabled={isBusy}
                    onClick={async () => {
                      setBusyId(tpl.id);
                      try {
                        await onInstantiate(tpl.id);
                      } finally {
                        setBusyId(null);
                      }
                    }}
                  >
                    <Plus size={14} /> {isBusy ? 'Ativando...' : 'Ativar agente'}
                  </button>
                )}
              </div>
            </article>
          );
        })}

        {!filtered.length && (
          <section className="folha" style={{ gridColumn: '1 / -1' }}>
            Nenhum modelo encontrado para esse filtro.
          </section>
        )}
      </div>

      {previewTpl && (
        <div className="agent-detail-backdrop" onClick={() => setPreviewTpl(null)}>
          <aside
            className="agent-template-modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={`Protocolo de ${previewTpl.name}`}
          >
            <header className="agent-template-modal-head">
              <div>
                <span className="agent-template-cat">{previewTpl.category} · {previewTpl.subArea}</span>
                <h3>{previewTpl.name}</h3>
                <p>{previewTpl.tagline}</p>
              </div>
              <button
                className="agent-detail-close"
                type="button"
                onClick={() => setPreviewTpl(null)}
                aria-label="Fechar protocolo"
              >
                <X size={18} />
              </button>
            </header>

            <div className="agent-template-modal-body">
              <div className="agent-autonomy-row">
                {AUTONOMY_BADGES.filter((b) => previewTpl.autonomy?.[b.key]).map((b) => (
                  <span key={b.key} className="agent-autonomy-pill" title={b.hint}>
                    {b.icon} {b.label}
                  </span>
                ))}
              </div>

              <div>
                <span className="rotulo">Protocolo autônomo de atendimento (Prompt)</span>
                <pre className="agent-protocol-pre">{previewTpl.system_prompt}</pre>
              </div>

              <div className="grade-2">
                <div>
                  <span className="rotulo">Gatilhos de roteamento automático ({previewTpl.triggers.length})</span>
                  <div className="agent-trigger-chips">
                    {previewTpl.triggers.map((t) => (
                      <span key={t} className="selo">{t}</span>
                    ))}
                  </div>
                </div>
                <div>
                  <span className="rotulo">Requisitos e Skills vinculadas</span>
                  <div className="agent-trigger-chips" style={{ marginBottom: 8 }}>
                    {previewTpl.requiredIntegrations.map((req) => (
                      <span key={req} className="selo selo-info">{req}</span>
                    ))}
                  </div>
                  <div className="agent-trigger-chips">
                    {previewTpl.skills.map((sk) => (
                      <span key={sk} className="selo selo-ok">{sk}</span>
                    ))}
                  </div>
                </div>
              </div>

              <div className="agent-sample-box">
                <span>Exemplo de mensagem do cliente:</span>
                <strong>“{previewTpl.sampleClientMessage}”</strong>
              </div>
            </div>

            <footer className="agent-template-modal-foot">
              <button className="btn" type="button" onClick={() => setPreviewTpl(null)}>
                Fechar
              </button>
              {byTemplateId.has(previewTpl.id) ? (
                <button
                  className="btn btn-acao"
                  type="button"
                  onClick={() => {
                    const ex = byTemplateId.get(previewTpl.id);
                    setPreviewTpl(null);
                    if (ex) onOpenExistingAgent(ex.id);
                  }}
                >
                  Abrir ficha do agente <ArrowUpRight size={14} />
                </button>
              ) : (
                <button
                  className="btn btn-acao"
                  type="button"
                  disabled={busyId === previewTpl.id}
                  onClick={async () => {
                    setBusyId(previewTpl.id);
                    try {
                      await onInstantiate(previewTpl.id);
                      setPreviewTpl(null);
                    } finally {
                      setBusyId(null);
                    }
                  }}
                >
                  <Plus size={14} /> {busyId === previewTpl.id ? 'Ativando...' : 'Ativar este agente na equipe'}
                </button>
              )}
            </footer>
          </aside>
        </div>
      )}
    </div>
  );
};

type SimulatorProps = {
  agent: AgentItem;
};

export const AgentSandboxSimulator: React.FC<SimulatorProps> = ({ agent }) => {
  const [input, setInput] = useState(agent.config?.sampleClientMessage || '');
  const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState<
    {
      role: 'user' | 'assistant';
      text: string;
      plannedActions?: { type: string; [k: string]: unknown }[];
      usedBYOK?: boolean;
    }[]
  >([]);

  const runSim = async (overrideText?: string) => {
    const msg = String(overrideText ?? input).trim();
    if (!msg || busy) return;
    setBusy(true);
    const history = turns.map((t) => ({ role: t.role, content: t.text }));
    setTurns((prev) => [...prev, { role: 'user', text: msg }]);
    if (!overrideText) setInput('');
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(agent.id)}/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: msg, history }),
      });
      const out = await res.json();
      setTurns((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: out.replyText || out.error || 'Sem resposta.',
          plannedActions: Array.isArray(out.plannedActions) ? out.plannedActions : [],
          usedBYOK: Boolean(out.usedBYOK),
        },
      ]);
    } catch {
      setTurns((prev) => [...prev, { role: 'assistant', text: 'Falha ao conectar com o simulador.' }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="agent-sim-box">
      <div className="agent-sim-turns">
        {turns.length === 0 ? (
          <p className="agent-sim-empty">
            <Bot size={14} /> Envie uma mensagem como cliente para testar a resposta e as ações autônomas (Dossiê, Funil, Agenda, Pedido, Pix, Handoff) sem afetar contatos reais.
          </p>
        ) : (
          turns.map((t, idx) => (
            <div key={idx} className={`agent-sim-msg ${t.role}`}>
              <div className="agent-sim-bubble">{t.text}</div>
              {t.plannedActions && t.plannedActions.length > 0 && (
                <div className="agent-sim-actions">
                  <Sparkles size={11} /> Ações autônomas:
                  {t.plannedActions.map((a, i) => (
                    <span key={i} className="selo selo-ok mono" style={{ fontSize: 10 }}>
                      {a.type}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      <div className="agent-sim-controls">
        <input
          className="input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              runSim();
            }
          }}
          placeholder="Simular mensagem de cliente no WhatsApp..."
        />
        <button className="btn btn-acao" type="button" disabled={busy || !input.trim()} onClick={() => runSim()}>
          <Play size={13} /> {busy ? 'Testando...' : 'Testar'}
        </button>
      </div>
    </div>
  );
};
