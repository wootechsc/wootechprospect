import React, { useEffect, useState } from 'react';
import { Globe, Palette, Users, Plus, CheckCircle2 } from 'lucide-react';

export function ResellerPanel() {
  const [tenants, setTenants] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [tenantName, setTenantName] = useState('');
  const [brandName, setBrandName] = useState('');
  const [primaryColor, setPrimaryColor] = useState('#EA580C');
  const [domainInput, setDomainInput] = useState('');
  const [dnsInfo, setDnsInfo] = useState<any>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/saas/reseller/tenants', { credentials: 'include' });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json?.error || 'Acesso restrito a Revendedores.');
      setTenants(json.tenants || []);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar carteira da revenda.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function handleCreateClient(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    const resp = await fetch('/api/saas/reseller/tenants', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: tenantName }),
    });
    const json = await resp.json();
    if (!resp.ok) setError(json?.error || 'Falha ao criar cliente.');
    else {
      setTenantName('');
      setMsg(`Empresa "${json.tenant.name}" criada na sua carteira.`);
      await load();
    }
  }

  async function handleSaveBranding(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    const resp = await fetch('/api/saas/reseller/branding', {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brandName, primaryColor }),
    });
    if (resp.ok) setMsg('Identidade White Label atualizada.');
  }

  async function handleAddDomain(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    const resp = await fetch('/api/saas/domains', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ domain: domainInput, domainType: 'reseller' }),
    });
    const json = await resp.json();
    if (!resp.ok) setError(json?.error || 'Falha ao cadastrar domínio.');
    else {
      setDnsInfo(json.domain);
      setDomainInput('');
    }
  }

  if (loading) return <div className="p-8 text-sm text-neutral-500 bg-white rounded-xl border">Carregando Painel de Revenda...</div>;
  if (error) return <div className="p-6 text-sm text-red-700 bg-red-50 rounded-xl border border-red-200">{error}</div>;

  return (
    <div className="bg-white text-neutral-900 rounded-xl border border-neutral-200 p-6 space-y-6">
      <div className="border-b border-neutral-200 pb-4">
        <h2 className="text-xl font-semibold flex items-center gap-2">
          <Users className="w-5 h-5 text-orange-600" />
          Painel Super Admin — Revenda & White Label
        </h2>
        <p className="text-sm text-neutral-500">Gerencie sua carteira de clientes, marca própria e domínios verificados.</p>
      </div>

      {msg && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" /> {msg}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <form onSubmit={handleSaveBranding} className="p-4 rounded-xl border border-neutral-200 space-y-3">
          <h3 className="text-sm font-semibold flex items-center gap-1.5">
            <Palette className="w-4 h-4 text-orange-600" /> Identidade White Label
          </h3>
          <input
            value={brandName}
            onChange={(e) => setBrandName(e.target.value)}
            placeholder="Nome Comercial da Marca"
            className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-300"
          />
          <div className="flex items-center gap-3">
            <label className="text-xs text-neutral-600">Cor Principal:</label>
            <input type="color" value={primaryColor} onChange={(e) => setPrimaryColor(e.target.value)} className="h-8 w-12 rounded cursor-pointer" />
            <span className="text-xs font-mono text-neutral-600">{primaryColor}</span>
          </div>
          <button type="submit" className="px-4 py-2 text-sm font-medium rounded-lg bg-orange-600 hover:bg-orange-700 text-white">
            Salvar Marca
          </button>
        </form>

        <form onSubmit={handleAddDomain} className="p-4 rounded-xl border border-neutral-200 space-y-3">
          <h3 className="text-sm font-semibold flex items-center gap-1.5">
            <Globe className="w-4 h-4 text-orange-600" /> Domínio Personalizado (DNS TXT)
          </h3>
          <input
            value={domainInput}
            onChange={(e) => setDomainInput(e.target.value)}
            placeholder="crm.suaagencia.com.br"
            className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-300"
          />
          <button type="submit" className="px-4 py-2 text-sm font-medium rounded-lg bg-neutral-900 text-white">
            Gerar Verificação DNS
          </button>
          {dnsInfo && (
            <div className="p-3 rounded-lg bg-neutral-50 border text-xs font-mono space-y-1">
              <div>Tipo: {dnsInfo.dnsInstructions.recordType}</div>
              <div>Host: {dnsInfo.dnsInstructions.host}</div>
              <div>Valor: {dnsInfo.dnsInstructions.value}</div>
            </div>
          )}
        </form>
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Meus Clientes ({tenants.length})</h3>
          <form onSubmit={handleCreateClient} className="flex gap-2">
            <input
              value={tenantName}
              onChange={(e) => setTenantName(e.target.value)}
              placeholder="Nova empresa cliente"
              required
              className="px-3 py-1.5 text-sm rounded-lg border border-neutral-300"
            />
            <button type="submit" className="px-3 py-1.5 text-sm font-medium rounded-lg bg-orange-600 hover:bg-orange-700 text-white inline-flex items-center gap-1">
              <Plus className="w-4 h-4" /> Adicionar
            </button>
          </form>
        </div>
        {tenants.length === 0 ? (
          <p className="text-sm text-neutral-500">Nenhuma empresa cadastrada na sua carteira ainda.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {tenants.map((t) => (
              <div key={t.id} className="p-3 rounded-lg border border-neutral-200">
                <div className="font-medium text-sm">{t.name}</div>
                <div className="text-xs text-neutral-500">{t.slug} · {t.status}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
