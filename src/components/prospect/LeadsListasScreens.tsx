src/components/prospect/LeadsListasScreens.tsx
import { useEffect, useState, useRef } from 'react'
import { Plus, Search, RotateCw, X, Users, Trash2, Inbox } from 'lucide-react'
import {
  ETAPAS,
  rotuloEtapa,
  listarListas,
  criarLista,
  excluirLista,
  listarLeads,
  atualizarLead,
  excluirLead,
  fmtNumero,
  tempoRelativo,
  iniciais,
  type ProspectLead,
  type ProspectLista,
} from './prospect-api'
import './prospect.css'

export function LeadsScreen({ toast, listaInicial }: { toast: (m: string) => void; listaInicial?: string }) {
  const [leads, setLeads] = useState<ProspectLead[]>([])
  const [listas, setListas] = useState<ProspectLista[]>([])
  const [busca, setBusca] = useState('')
  const [listaF, setListaF] = useState(listaInicial ?? '')
  const [statusF, setStatusF] = useState('')
  const [carregando, setCarregando] = useState(false)
  const [erro, setErro] = useState('')
  const [novoLead, setNovoLead] = useState(false)

  const carregar = async (b: string, l: string, s: string) => {
    setCarregando(true)
    setErro('')
    try {
      const dados = await listarLeads({
        lista: l || undefined,
        status: s || undefined,
        busca: b || undefined,
      })
      setLeads(Array.isArray(dados) ? dados : [])
    } catch {
      setErro('Não foi possível carregar os leads. Tente novamente.')
    } finally {
      setCarregando(false)
    }
  }

  useEffect(() => {
    const t = setTimeout(() => carregar(busca, listaF, statusF), 400)
    return () => clearTimeout(t)
  }, [busca, listaF, statusF])

  useEffect(() => {
    listarListas()
      .then((d) => setListas(Array.isArray(d) ? d : []))
      .catch(() => {})
  }, [])

  const mudarStatus = async (id: string, novoStatus: string) => {
    const prev = leads
    setLeads((ls) => ls.map((l) => (l.id === id ? { ...l, status: novoStatus } : l)))
    try {
      await atualizarLead(id, { status: novoStatus })
      toast('Status atualizado.')
    } catch {
      setLeads(prev)
      toast('Falha ao atualizar status.')
    }
  }

  const remover = async (id: string) => {
    if (!window.confirm('Excluir este lead? Esta ação não pode ser desfeita.')) return
    try {
      await excluirLead(id)
      toast('Lead excluído.')
      carregar(busca, listaF, statusF)
    } catch {
      toast('Erro ao excluir lead.')
    }
  }

  return (
    <div className="pr-page">
      <div className="pr-head">
        <div>
          <h1 className="pr-title">Leads</h1>
          <p className="pr-sub">{fmtNumero(leads.length)} registros encontrados</p>
        </div>
        <button
          className="pr-btn-primary"
          onClick={() => setNovoLead(true)}
        >
          <Plus size={16} /> Novo lead
        </button>
      </div>

      <div className="pr-card">
        <div className="pr-toolbar">
          <div className="pr-field">
            <Search size={16} className="pr-muted" />
            <input
              className="pr-input"
              placeholder="Buscar por empresa, telefone ou cidade…"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
            />
          </div>
          <select className="pr-select" value={listaF} onChange={(e) => setListaF(e.target.value)}>
            <option value="">Todas as listas</option>
            {listas.map((l) => (
              <option key={l.id} value={l.id}>{l.nome}</option>
            ))}
          </select>
          <select className="pr-select" value={statusF} onChange={(e) => setStatusF(e.target.value)}>
            <option value="">Todos os status</option>
            {ETAPAS.map((e) => (
              <option key={e.id} value={e.id}>{e.label}</option>
            ))}
          </select>
          <button className="pr-btn-ghost" onClick={() => carregar(busca, listaF, statusF)}>
            <RotateCw size={14} /> Atualizar
          </button>
        </div>

        {carregando && <div className="pr-loading">Carregando leads…</div>}
        {erro && (
          <div className="pr-error">
            {erro}{' '}
            <button onClick={() => carregar(busca, listaF, statusF)}>Tentar novamente</button>
          </div>
        )}

        {!carregando && !erro && (
          leads.length === 0 ? (
            <div className="pr-empty">
              <Inbox size={32} />
              <p>Nenhum lead encontrado. Faça uma prospecção, importe um CSV ou adicione manualmente.</p>
            </div>
          ) : (
            <div className="pr-table-wrap">
              <table className="pr-table">
                <thead>
                  <tr>
                    <th>Empresa</th>
                    <th>Telefone</th>
                    <th>Cidade/UF</th>
                    <th>Origem</th>
                    <th>Status</th>
                    <th>Capturado em</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {leads.map((l) => (
                    <tr key={l.id}>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span className="pr-avatar">{iniciais(l.nome || l.empresa || l.telefone || '??')}</span>
                          <div>
                            <strong>{l.nome || l.empresa}</strong>
                            {l.segmento && <span className="pr-muted pr-small"> · {l.segmento}</span>}
                          </div>
                        </div>
                      </td>
                      <td>{l.telefone || l.whatsapp || '—'}</td>
                      <td>{[l.cidade, l.uf].filter(Boolean).join('/') || '—'}</td>
                      <td>{l.origem || '—'}</td>
                      <td>
                        <select
                          className="pr-select pr-badge"
                          value={l.status || l.etapa || ''}
                          onChange={(e) => mudarStatus(l.id, e.target.value)}
                        >
                          <option value="">—</option>
                          {ETAPAS.map((e) => (
                            <option key={e.id} value={e.id}>{e.label}</option>
                          ))}
                        </select>
                      </td>
                      <td className="pr-muted pr-small">{tempoRelativo(l.criadoEm || l.created_at || l.criado_em)}</td>
                      <td>
                        <button className="pr-btn-danger" onClick={() => remover(l.id)}>
                          <Trash2 size={14} /> Excluir
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}
      </div>

      {novoLead && <NovoLeadModal onClose={() => setNovoLead(false)} onSalvo={() => {
        setNovoLead(false)
        carregar(busca, listaF, statusF)
      }} toast={toast} listas={listas} />}
    </div>
  )
}

function NovoLeadModal({
  onClose,
  onSalvo,
  toast,
  listas,
}: {
  onClose: () => void
  onSalvo: () => void
  toast: (m: string) => void
  listas: ProspectLista[]
}) {
  const [nome, setNome] = useState('')
  const [fone, setFone] = useState('')
  const [email, setEmail] = useState('')
  const [cidade, setCidade] = useState('')
  const [lista, setLista] = useState('')
  const [salvando, setSalvando] = useState(false)

  const salvar = async () => {
    setSalvando(true)
    try {
      const { criarLead } = await import('./prospect-api')
      await criarLead({ nome, telefone: fone, email, cidade, lista: lista || undefined })
      toast('Lead adicionado.')
      onSalvo()
    } catch {
      toast('Falha ao criar lead.')
    } finally {
      setSalvando(false)
    }
  }

  return (
    <div className="pr-modal-overlay" onClick={onClose}>
      <div className="pr-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pr-head">
          <h2 className="pr-title">Novo lead</h2>
          <button className="pr-btn-ghost" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="pr-form">
          <div className="pr-field"><label className="pr-label">Empresa / Nome *</label>
            <input className="pr-input" value={nome} onChange={(e) => setNome(e.target.value)} /></div>
          <div className="pr-field"><label className="pr-label">Telefone</label>
            <input className="pr-input" value={fone} onChange={(e) => setFone(e.target.value)} /></div>
          <div className="pr-field"><label className="pr-label">E-mail</label>
            <input className="pr-input" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <div className="pr-field"><label className="pr-label">Cidade</label>
            <input className="pr-input" value={cidade} onChange={(e) => setCidade(e.target.value)} /></div>
          <div className="pr-field"><label className="pr-label">Lista</label>
            <select className="pr-select" value={lista} onChange={(e) => setLista(e.target.value)}>
              <option value="">—</option>
              {listas.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
            </select></div>
          <div className="pr-actions">
            <button className="pr-btn-ghost" onClick={onClose}>Cancelar</button>
            <button className="pr-btn-primary" disabled={salvando} onClick={salvar}>Salvar</button>
          </div>
        </div>
      </div>
    </div>
  )
}

export function ListasScreen({ toast, onVerLeadsDaLista }: { toast: (m: string) => void; onVerLeadsDaLista?: (id: string) => void }) {
  const [listas, setListas] = useState<ProspectLista[]>([])
  const [carregando, setCarregando] = useState(false)
  const [erro, setErro] = useState('')
  const [nome, setNome] = useState('')
  const [desc, setDesc] = useState('')

  const carregar = () => {
    setCarregando(true)
    setErro('')
    listarListas()
      .then((d) => setListas(Array.isArray(d) ? d : []))
      .catch(() => setErro('Não foi possível carregar as listas.'))
      .finally(() => setCarregando(false))
  }

  useEffect(carregar, [])

  const criar = async () => {
    if (!nome.trim()) return
    try {
      await criarLista({ nome, descricao: desc || undefined })
      toast('Lista criada.')
      setNome('')
      setDesc('')
      carregar()
    } catch {
      toast('Falha ao criar lista.')
    }
  }

  const remover = async (id: string) => {
    if (!window.confirm('Excluir esta lista? Os leads não serão apagados.')) return
    try {
      await excluirLista(id)
      toast('Lista excluída.')
      carregar()
    } catch {
      toast('Erro ao excluir lista.')
    }
  }

  return (
    <div className="pr-page">
      <div className="pr-head">
        <div>
          <h1 className="pr-title">Listas</h1>
          <p className="pr-sub">Organize seus leads por segmentos, regiões ou campanhas.</p>
        </div>
      </div>

      <div className="pr-card">
        <h3 className="pr-card-title">Criar lista</h3>
        <div className="pr-form">
          <div className="pr-field"><label className="pr-label">Nome *</label>
            <input className="pr-input" value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Ex.: Hotéis em SP" /></div>
          <div className="pr-field"><label className="pr-label">Descrição</label>
            <input className="pr-input" value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
          <div className="pr-actions">
            <button className="pr-btn-primary" onClick={criar}><Plus size={14} /> Criar lista</button>
          </div>
        </div>
      </div>

      {carregando && <div className="pr-loading">Carregando listas…</div>}
      {erro && <div className="pr-error">{erro} <button onClick={carregar}>Tentar novamente</button></div>}

      {!carregando && !erro && (
        listas.length === 0 ? (
          <div className="pr-empty">
            <Users size={32} />
            <p>Nenhuma lista ainda. Crie a primeira lista para organizar seus leads.</p>
          </div>
        ) : (
          <div className="pr-grid-cards">
            {listas.map((l) => (
              <div key={l.id} className="pr-list-card">
                <strong>{l.nome}</strong>
                <p className="pr-muted pr-small">{l.descricao || 'Sem descrição.'}</p>
                <p className="pr-small">{fmtNumero(l.totalLeads ?? l.leadsCount ?? l.quantidade ?? l.total ?? 0)} leads</p>
                <div className="pr-actions">
                  <button className="pr-btn-ghost" onClick={() => onVerLeadsDaLista?.(l.id)}>Ver leads</button>
                  <button className="pr-btn-danger" onClick={() => remover(l.id)}><Trash2 size={14} /> Excluir</button>
                </div>
              </div>
            ))}
          </div>
        )
      )}
    </div>
  )
}
