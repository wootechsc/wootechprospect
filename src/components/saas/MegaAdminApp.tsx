import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Building2,
  Users,
  CreditCard,
  Smartphone,
  ShieldCheck,
  LogOut,
  Plus,
  RefreshCw,
  PauseCircle,
  PlayCircle,
  Server,
} from 'lucide-react';
import type { AuthUser } from '../AuthGate';
import { WootechLogo } from '../WootechLogo';
import './portals.css';

type MegaSection = 'overview' | 'tenants' | 'resellers' | 'plans' | 'providers' | 'audit';

interface MegaAdminAppProps {
  user: AuthUser;
  onLogout: () => void;
  onOpenTenant?: () => void;
}

const fmtBrl = (cents: number) =>
  (Number(cents || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export function MegaAdminApp({ user, onLogout, onOpenTenant }: MegaAdminAppProps) {
  const [section, setSection] = useState<MegaSection>('overview');
  const [dashboard, setDashboard] = useState<any>(null);
  const [tenants, setTenants] = useState<any[]>([]);
  const [resellers, setResellers] = useState<any[]>([]);
  const [plans, setPlans] = useState<any[]>([]);
  const [nodes, setNodes] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Form states
  const [newTenantName, setNewTenantName] = useState('');
  const [newTenantPlan, setNewTenantPlan] = useState('plan_pro');
  const [newResellerName, setNewResellerName] = useState('');
  const [newResellerMaxTenants, setNewResellerMaxTenants] = useState('50');
  const [newNodeName, setNewNodeName] = useState('');
  const [newNodeUrl, setNewNodeUrl] = useState('');
  const [newNodeKey, setNewNodeKey] = useState('');

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [dRes, tRes, rRes, pRes, nRes, aRes] = await Promise.all([
        fetch('/api/saas/mega/dashboard', { credentials: 'include' }),
        fetch('/api/saas/mega/tenants', { credentials: 'include' }),
        fetch('/api/saas/mega/resellers', { credentials: 'include' }),
        fetch('/api/saas/mega/plans', { credentials: 'include' }),
        fetch('/api/saas/mega/whatsapp/nodes', { credentials: 'include' }),
        fetch('/api/saas/mega/audit?limit=40', { credentials: 'include' }),
      ]);
      const [d, t, r, p, n, a] = await Promise.all([dRes.json(), tRes.json(), rRes.json(), pRes.json(), nRes.json(), aRes.json()]);
      if (!dRes.ok) throw new Error(d?.error || 'Falha ao carregar painel Mega Admin.');
      setDashboard(d.dashboard);
      setTenants(t.tenants || []);
      setResellers(r.resellers || []);
      setPlans(p.plans || []);
      setNodes(n.nodes || []);
      setAuditLogs(a.items || []);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar dados da plataforma.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleCreateTenant(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    const resp = await fetch('/api/saas/mega/tenants', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newTenantName, planId: newTenantPlan }),
    });
    const j = await resp.json();
    if (!resp.ok) setError(j?.error || 'Erro ao criar empresa.');
    else {
      setNewTenantName('');
      setNotice(`Empresa "${j.tenant?.name}" criada com sucesso.`);
      await loadAll();
    }
  }

  async function handleToggleTenant(t: any) {
    const action = t.status === 'suspended' ? 'reactivate' : 'suspend';
    await fetch(`/api/saas/mega/tenants/${encodeURIComponent(t.id)}/${action}`, { method: 'POST', credentials: 'include' });
    await loadAll();
  }

  async function handleCreateReseller(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    const resp = await fetch('/api/saas/mega/resellers', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newResellerName, maxTenants: Number(newResellerMaxTenants) || 50 }),
    });
    const j = await resp.json();
    if (!resp.ok) setError(j?.error || 'Erro ao criar revenda.');
    else {
      setNewResellerName('');
      setNotice(`Revenda "${j.reseller?.name}" criada com sucesso.`);
      await loadAll();
    }
  }

  async function handleToggleProvider(providerKey: string, currentAllowed: boolean) {
    await fetch(`/api/saas/mega/providers/${encodeURIComponent(providerKey)}`, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowNewConnections: !currentAllowed }),
    });
    setNotice(`Política do provedor ${providerKey.toUpperCase()} atualizada.`);
    await loadAll();
  }

  async function handleRegisterWahaNode(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    const resp = await fetch('/api/saas/mega/whatsapp/nodes', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'waha', name: newNodeName, baseUrl: newNodeUrl, apiKey: newNodeKey }),
    });
    const j = await resp.json();
    if (!resp.ok) setError(j?.error || 'Erro ao cadastrar servidor WAHA.');
    else {
      setNewNodeName('');
      setNewNodeUrl('');
      setNewNodeKey('');
      setNotice(`Servidor WAHA "${j.node?.name}" cadastrado com credenciais criptografadas.`);
      await loadAll();
    }
  }

  const navItems: { id: MegaSection; label: string; icon: React.ReactNode }[] = [
    { id: 'overview', label: 'Visão Geral', icon: <LayoutDashboard size={17} /> },
    { id: 'tenants', label: 'Empresas', icon: <Building2 size={17} /> },
    { id: 'resellers', label: 'Revendedores', icon: <Users size={17} /> },
    { id: 'plans', label: 'Planos & Assinaturas', icon: <CreditCard size={17} /> },
    { id: 'providers', label: 'Provedores WhatsApp', icon: <Smartphone size={17} /> },
    { id: 'audit', label: 'Auditoria & Segurança', icon: <ShieldCheck size={17} /> },
  ];

  const titles: Record<MegaSection, { title: string; sub: string }> = {
    overview: { title: 'Visão Geral da Plataforma', sub: 'Métricas financeiras reais, empresas, revendas e saúde WhatsApp' },
    tenants: { title: 'Gestão de Empresas (Tenants)', sub: 'Criar, suspender, reativar e administrar planos das empresas' },
    resellers: { title: 'Gestão de Revendedores (Super Admin)', sub: 'Carteiras, limites de empresas e comissões White Label' },
    plans: { title: 'Planos & Limites Comerciais', sub: 'Configuração de limites globais e por provedor WhatsApp' },
    providers: { title: 'Provedores WhatsApp (Baileys · WAHA · Meta)', sub: 'Governança global, workers Baileys e servidores WAHA opcionais' },
    audit: { title: 'Auditoria & Segurança', sub: 'Trilha de eventos administrativos com redação automática de segredos' },
  };

  return (
    <div className="portal-shell">
      <aside className="portal-sidebar">
        <div>
          <div className="portal-brand" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
            <WootechLogo variant="horizontal" size={30} subtitle="MEGA ADMIN" />
          </div>

          <nav className="portal-nav">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setNotice(null);
                  setSection(item.id);
                }}
                className={`portal-nav-btn ${section === item.id ? 'active' : ''}`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </div>

        <div className="portal-user-box">
          <div className="portal-user-meta">
            <div className="portal-user-name">{user.name}</div>
            <div className="portal-user-email">{user.email}</div>
          </div>
          {onOpenTenant && (
            <button type="button" className="portal-logout-btn" onClick={onOpenTenant}>
              <LayoutDashboard size={15} /> Abrir WooTech Prospect
            </button>
          )}
          <button type="button" className="portal-logout-btn" onClick={onLogout}>
            <LogOut size={15} /> Sair do Mega Admin
          </button>
        </div>
      </aside>

      <main className="portal-main">
        <header className="portal-topbar">
          <div>
            <h1>{titles[section].title}</h1>
            <p>{titles[section].sub}</p>
          </div>
          <button type="button" className="portal-btn-secondary" onClick={loadAll}>
            <RefreshCw size={15} /> Atualizar
          </button>
        </header>

        <div className="portal-content">
          {error && <div className="portal-alert error">{error}</div>}
          {notice && <div className="portal-alert success">{notice}</div>}

          {loading && !dashboard ? (
            <div className="portal-card">Carregando indicadores da plataforma...</div>
          ) : (
            <>
              {section === 'overview' && dashboard && (
                <>
                  <div className="portal-kpi-grid">
                    <div className="portal-kpi-card">
                      <div className="portal-kpi-label">MRR</div>
                      <div className="portal-kpi-value">{fmtBrl(dashboard.mrrCents)}</div>
                      <div className="portal-kpi-sub">ARR: {fmtBrl(dashboard.arrCents)}</div>
                    </div>
                    <div className="portal-kpi-card">
                      <div className="portal-kpi-label">Empresas Ativas</div>
                      <div className="portal-kpi-value">{dashboard.tenants.active}</div>
                      <div className="portal-kpi-sub">
                        Total: {dashboard.tenants.total} · Trial: {dashboard.tenants.trial} · Suspensas: {dashboard.tenants.suspended}
                      </div>
                    </div>
                    <div className="portal-kpi-card">
                      <div className="portal-kpi-label">Instâncias WhatsApp</div>
                      <div className="portal-kpi-value accent">{dashboard.whatsapp.totalInstances}</div>
                      <div className="portal-kpi-sub">
                        Baileys: {dashboard.whatsapp.baileys} · WAHA: {dashboard.whatsapp.waha} · Meta: {dashboard.whatsapp.meta}
                      </div>
                    </div>
                    <div className="portal-kpi-card">
                      <div className="portal-kpi-label">Revendedores & Usuários</div>
                      <div className="portal-kpi-value">
                        {dashboard.resellersActive} / {dashboard.usersActive}
                      </div>
                      <div className="portal-kpi-sub">Mensagens processadas: {dashboard.messagesTotal}</div>
                    </div>
                  </div>

                  <div className="portal-card">
                    <div className="portal-card-head">
                      <h2 className="portal-card-title">Status dos Provedores WhatsApp</h2>
                    </div>
                    <div className="portal-provider-grid">
                      {Object.entries(dashboard.providers || {}).map(([key, p]: [string, any]) => (
                        <div key={key} className="portal-provider-box">
                          <div>
                            <div style={{ fontWeight: 600, fontSize: 14 }}>{p.label}</div>
                            <div style={{ fontSize: 12, color: '#6b7280' }}>{p.official ? 'API Oficial' : 'Integração não oficial'}</div>
                          </div>
                          <span className={`portal-badge ${p.allowNewConnections ? 'orange' : 'gray'}`}>
                            {p.allowNewConnections ? 'Ativo' : 'Pausado'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {section === 'tenants' && (
                <div className="portal-card">
                  <div className="portal-card-head">
                    <h2 className="portal-card-title">Empresas Cadastradas ({tenants.length})</h2>
                    <form onSubmit={handleCreateTenant} className="portal-form-row">
                      <input
                        className="portal-input"
                        value={newTenantName}
                        onChange={(e) => setNewTenantName(e.target.value)}
                        placeholder="Nome da nova empresa"
                        required
                      />
                      <select className="portal-select" value={newTenantPlan} onChange={(e) => setNewTenantPlan(e.target.value)}>
                        {plans.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                      <button type="submit" className="portal-btn-primary">
                        <Plus size={15} /> Criar Empresa
                      </button>
                    </form>
                  </div>
                  <table className="portal-table">
                    <thead>
                      <tr>
                        <th>Empresa</th>
                        <th>Slug</th>
                        <th>Plano</th>
                        <th>Status</th>
                        <th style={{ textAlign: 'right' }}>Ações</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tenants.map((t) => (
                        <tr key={t.id}>
                          <td style={{ fontWeight: 600 }}>{t.name}</td>
                          <td style={{ fontFamily: 'IBM Plex Mono, monospace', fontSize: 12 }}>{t.slug}</td>
                          <td>{t.plan_name || '—'}</td>
                          <td>
                            <span className={`portal-badge ${t.status === 'active' ? 'green' : 'red'}`}>{t.status}</span>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <button type="button" className="portal-btn-secondary" onClick={() => handleToggleTenant(t)}>
                              {t.status === 'suspended' ? <PlayCircle size={14} /> : <PauseCircle size={14} />}
                              {t.status === 'suspended' ? 'Reativar' : 'Suspender'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {section === 'resellers' && (
                <div className="portal-card">
                  <div className="portal-card-head">
                    <h2 className="portal-card-title">Revendedores ({resellers.length})</h2>
                    <form onSubmit={handleCreateReseller} className="portal-form-row">
                      <input
                        className="portal-input"
                        value={newResellerName}
                        onChange={(e) => setNewResellerName(e.target.value)}
                        placeholder="Nome da revenda"
                        required
                      />
                      <input
                        className="portal-input"
                        type="number"
                        style={{ width: 120 }}
                        value={newResellerMaxTenants}
                        onChange={(e) => setNewResellerMaxTenants(e.target.value)}
                        placeholder="Max empresas"
                      />
                      <button type="submit" className="portal-btn-primary">
                        <Plus size={15} /> Nova Revenda
                      </button>
                    </form>
                  </div>
                  {resellers.length === 0 ? (
                    <p style={{ color: '#6b7280', fontSize: 13.5 }}>Nenhuma revenda cadastrada ainda.</p>
                  ) : (
                    <table className="portal-table">
                      <thead>
                        <tr>
                          <th>Revenda</th>
                          <th>Modelo</th>
                          <th>Limite Empresas</th>
                          <th>Comissão</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {resellers.map((r) => (
                          <tr key={r.id}>
                            <td style={{ fontWeight: 600 }}>{r.name}</td>
                            <td>{r.billing_model}</td>
                            <td>{r.max_tenants}</td>
                            <td>{(Number(r.commission_rate_bps || 0) / 100).toFixed(1)}%</td>
                            <td>
                              <span className="portal-badge green">{r.status}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              {section === 'plans' && (
                <div className="portal-kpi-grid">
                  {plans.map((p) => (
                    <div key={p.id} className="portal-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <h3 style={{ margin: 0, fontSize: 16 }}>{p.name}</h3>
                        <span className="portal-badge orange">{p.code}</span>
                      </div>
                      <div className="portal-kpi-value" style={{ marginTop: 10 }}>
                        {fmtBrl(p.monthly_price_cents)}
                        <span style={{ fontSize: 13, fontWeight: 500, color: '#6b7280' }}>/mês</span>
                      </div>
                      <p style={{ fontSize: 12.5, color: '#6b7280', marginTop: 8 }}>{p.description}</p>
                      <div style={{ marginTop: 12, fontSize: 12.5, color: '#374151', lineHeight: 1.7 }}>
                        <div>Usuários: <strong>{p.limits?.max_users}</strong></div>
                        <div>Instâncias WhatsApp: <strong>{p.limits?.max_whatsapp_instances}</strong></div>
                        <div>Baileys: <strong>{p.limits?.max_baileys_instances}</strong> · WAHA: <strong>{p.limits?.max_waha_instances}</strong> · Meta: <strong>{p.limits?.max_meta_instances}</strong></div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {section === 'providers' && dashboard && (
                <>
                  <div className="portal-card">
                    <div className="portal-card-head">
                      <h2 className="portal-card-title">Governança Global de Provedores WhatsApp</h2>
                    </div>
                    <div className="portal-provider-grid">
                      {Object.entries(dashboard.providers || {}).map(([key, p]: [string, any]) => (
                        <div key={key} className="portal-provider-box">
                          <div>
                            <div style={{ fontWeight: 600, fontSize: 14 }}>{p.label}</div>
                            <div style={{ fontSize: 12, color: '#6b7280' }}>
                              {p.official ? 'Oficial Meta' : key === 'baileys' ? 'Nativo (sem dependência WAHA)' : 'Opcional / Complementar'}
                            </div>
                          </div>
                          <button
                            type="button"
                            className={p.allowNewConnections ? 'portal-btn-primary' : 'portal-btn-secondary'}
                            onClick={() => handleToggleProvider(key, p.allowNewConnections)}
                          >
                            {p.allowNewConnections ? 'Liberado' : 'Pausado'}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="portal-card">
                    <div className="portal-card-head">
                      <h2 className="portal-card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Server size={16} /> Servidores WAHA & Workers Baileys ({nodes.length})
                      </h2>
                      <form onSubmit={handleRegisterWahaNode} className="portal-form-row">
                        <input className="portal-input" value={newNodeName} onChange={(e) => setNewNodeName(e.target.value)} placeholder="Nome (ex: WAHA BR-1)" required />
                        <input className="portal-input" value={newNodeUrl} onChange={(e) => setNewNodeUrl(e.target.value)} placeholder="http://saas-waha:3000" required />
                        <input className="portal-input" type="password" value={newNodeKey} onChange={(e) => setNewNodeKey(e.target.value)} placeholder="API Key WAHA" />
                        <button type="submit" className="portal-btn-primary">
                          <Plus size={15} /> Cadastrar Servidor WAHA
                        </button>
                      </form>
                    </div>
                    {nodes.length === 0 ? (
                      <p style={{ color: '#6b7280', fontSize: 13 }}>
                        Nenhum servidor WAHA externo cadastrado. O Baileys nativo opera normalmente de forma independente.
                      </p>
                    ) : (
                      <table className="portal-table">
                        <thead>
                          <tr>
                            <th>Nome</th>
                            <th>Provedor</th>
                            <th>URL / Região</th>
                            <th>Sessões</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {nodes.map((n) => (
                            <tr key={n.id}>
                              <td style={{ fontWeight: 600 }}>{n.name}</td>
                              <td><span className="portal-badge orange">{n.provider}</span></td>
                              <td>{n.base_url || n.region}</td>
                              <td>{n.active_sessions} / {n.max_sessions}</td>
                              <td><span className="portal-badge green">{n.status}</span></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </>
              )}

              {section === 'audit' && (
                <div className="portal-card">
                  <div className="portal-card-head">
                    <h2 className="portal-card-title">Trilha de Auditoria Administrativa ({auditLogs.length})</h2>
                  </div>
                  <table className="portal-table">
                    <thead>
                      <tr>
                        <th>Data</th>
                        <th>Ação</th>
                        <th>Recurso</th>
                        <th>Tenant</th>
                        <th>Resultado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditLogs.map((l) => (
                        <tr key={l.id}>
                          <td style={{ fontSize: 12, color: '#6b7280' }}>{new Date(l.created_at).toLocaleString('pt-BR')}</td>
                          <td style={{ fontWeight: 600 }}>{l.action}</td>
                          <td>{l.resource}</td>
                          <td style={{ fontFamily: 'IBM Plex Mono, monospace', fontSize: 12 }}>{l.tenant_id || 'platform'}</td>
                          <td><span className="portal-badge green">{l.result}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
