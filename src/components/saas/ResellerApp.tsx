import React, { useEffect, useState } from 'react';
import { Building2, Palette, Globe, Coins, LogOut, Plus, RefreshCw } from 'lucide-react';
import type { AuthUser } from '../AuthGate';
import { WootechLogo } from '../WootechLogo';
import './portals.css';

type ResellerSection = 'clients' | 'commissions' | 'whitelabel' | 'domains';

interface ResellerAppProps {
  user: AuthUser;
  onLogout: () => void;
}

export function ResellerApp({ user, onLogout }: ResellerAppProps) {
  const [section, setSection] = useState<ResellerSection>('clients');
  const [tenants, setTenants] = useState<any[]>([]);
  const [commissions, setCommissions] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [newClientName, setNewClientName] = useState('');
  const [brandName, setBrandName] = useState('');
  const [primaryColor, setPrimaryColor] = useState('#FF7900');
  const [domainInput, setDomainInput] = useState('');
  const [dnsInfo, setDnsInfo] = useState<any>(null);

  async function loadAll() {
    setError(null);
    try {
      const [tRes, cRes] = await Promise.all([
        fetch('/api/saas/reseller/tenants', { credentials: 'include' }),
        fetch('/api/saas/reseller/commissions', { credentials: 'include' }),
      ]);
      const [t, c] = await Promise.all([tRes.json(), cRes.json()]);
      if (!tRes.ok) throw new Error(t?.error || 'Falha ao carregar carteira da revenda.');
      setTenants(t.tenants || []);
      setCommissions(c.commissions || []);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar dados da revenda.');
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleCreateClient(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    const resp = await fetch('/api/saas/reseller/tenants', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newClientName }),
    });
    const j = await resp.json();
    if (!resp.ok) setError(j?.error || 'Erro ao criar cliente.');
    else {
      setNewClientName('');
      setNotice(`Empresa "${j.tenant?.name}" criada na sua carteira.`);
      await loadAll();
    }
  }

  async function handleSaveBranding(e: React.FormEvent) {
    e.preventDefault();
    const resp = await fetch('/api/saas/reseller/branding', {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brandName, primaryColor }),
    });
    if (resp.ok) setNotice('Identidade White Label atualizada.');
  }

  async function handleAddDomain(e: React.FormEvent) {
    e.preventDefault();
    const resp = await fetch('/api/saas/domains', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ domain: domainInput, domainType: 'reseller' }),
    });
    const j = await resp.json();
    if (!resp.ok) setError(j?.error || 'Erro ao cadastrar domínio.');
    else {
      setDnsInfo(j.domain);
      setDomainInput('');
    }
  }

  const navItems: { id: ResellerSection; label: string; icon: React.ReactNode }[] = [
    { id: 'clients', label: 'Meus Clientes', icon: <Building2 size={17} /> },
    { id: 'commissions', label: 'Comissões', icon: <Coins size={17} /> },
    { id: 'whitelabel', label: 'White Label', icon: <Palette size={17} /> },
    { id: 'domains', label: 'Domínios DNS', icon: <Globe size={17} /> },
  ];

  return (
    <div className="portal-shell">
      <aside className="portal-sidebar">
        <div>
          <div className="portal-brand" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
            <WootechLogo variant="horizontal" size={30} subtitle={brandName || 'SUPER ADMIN'} />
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
          <button type="button" className="portal-logout-btn" onClick={onLogout}>
            <LogOut size={15} /> Sair do Portal Revenda
          </button>
        </div>
      </aside>

      <main className="portal-main">
        <header className="portal-topbar">
          <div>
            <h1>Painel Super Admin — Revendedor</h1>
            <p>Gestão isolada da sua carteira de clientes, marca White Label e comissões</p>
          </div>
          <button type="button" className="portal-btn-secondary" onClick={loadAll}>
            <RefreshCw size={15} /> Atualizar
          </button>
        </header>

        <div className="portal-content">
          {error && <div className="portal-alert error">{error}</div>}
          {notice && <div className="portal-alert success">{notice}</div>}

          {section === 'clients' && (
            <div className="portal-card">
              <div className="portal-card-head">
                <h2 className="portal-card-title">Meus Clientes ({tenants.length})</h2>
                <form onSubmit={handleCreateClient} className="portal-form-row">
                  <input
                    className="portal-input"
                    value={newClientName}
                    onChange={(e) => setNewClientName(e.target.value)}
                    placeholder="Nome da empresa cliente"
                    required
                  />
                  <button type="submit" className="portal-btn-primary">
                    <Plus size={15} /> Nova Empresa
                  </button>
                </form>
              </div>
              <table className="portal-table">
                <thead>
                  <tr>
                    <th>Empresa</th>
                    <th>Slug</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {tenants.map((t) => (
                    <tr key={t.id}>
                      <td style={{ fontWeight: 600 }}>{t.name}</td>
                      <td>{t.slug}</td>
                      <td><span className="portal-badge green">{t.status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {section === 'commissions' && (
            <div className="portal-card">
              <h2 className="portal-card-title" style={{ marginBottom: 14 }}>Extrato de Comissões ({commissions.length})</h2>
              {commissions.length === 0 ? (
                <p style={{ color: '#6b7280', fontSize: 13.5 }}>Nenhuma comissão registrada ainda.</p>
              ) : (
                <table className="portal-table">
                  <thead>
                    <tr>
                      <th>Data</th>
                      <th>Tenant</th>
                      <th>Comissão</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {commissions.map((c) => (
                      <tr key={c.id}>
                        <td>{new Date(c.created_at).toLocaleDateString('pt-BR')}</td>
                        <td>{c.tenant_id}</td>
                        <td>{(Number(c.commission_cents || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</td>
                        <td><span className="portal-badge orange">{c.status}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {section === 'whitelabel' && (
            <div className="portal-card">
              <h2 className="portal-card-title" style={{ marginBottom: 14 }}>Personalização White Label</h2>
              <form onSubmit={handleSaveBranding} className="portal-form-row">
                <input className="portal-input" value={brandName} onChange={(e) => setBrandName(e.target.value)} placeholder="Nome Comercial da Marca" required />
                <input type="color" value={primaryColor} onChange={(e) => setPrimaryColor(e.target.value)} style={{ height: 38, width: 52, border: 'none', cursor: 'pointer' }} />
                <button type="submit" className="portal-btn-primary">Salvar Marca</button>
              </form>
            </div>
          )}

          {section === 'domains' && (
            <div className="portal-card">
              <h2 className="portal-card-title" style={{ marginBottom: 14 }}>Domínio Personalizado (Verificação DNS TXT)</h2>
              <form onSubmit={handleAddDomain} className="portal-form-row">
                <input className="portal-input" value={domainInput} onChange={(e) => setDomainInput(e.target.value)} placeholder="crm.suaagencia.com.br" required />
                <button type="submit" className="portal-btn-primary">Gerar Registro TXT</button>
              </form>
              {dnsInfo && (
                <div style={{ marginTop: 14, padding: 12, background: '#f8fafc', borderRadius: 8, fontFamily: 'IBM Plex Mono, monospace', fontSize: 12 }}>
                  <div>Tipo: {dnsInfo.dnsInstructions.recordType}</div>
                  <div>Host: {dnsInfo.dnsInstructions.host}</div>
                  <div>Valor: {dnsInfo.dnsInstructions.value}</div>
                </div>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
