import React, { useEffect, useState } from 'react';
import { Building2, ShieldCheck, Activity, Plus, PauseCircle, PlayCircle, RefreshCw } from 'lucide-react';

interface DashboardData {
  mrrCents: number;
  arrCents: number;
  receivedCents: number;
  openCents: number;
  tenants: { total: number; active: number; trial: number; suspended: number; canceled: number };
  resellersActive: number;
  usersActive: number;
  messagesTotal: number;
  whatsapp: { totalInstances: number; baileys: number; waha: number; meta: number };
  providers: Record<string, { enabled: boolean; allowNewConnections: boolean; label: string; official: boolean }>;
}

const fmtBrl = (cents: number) =>
  (Number(cents || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export function MegaAdminPanel() {
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [tenants, setTenants] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newPlan, setNewPlan] = useState('plan_pro');

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [dRes, tRes] = await Promise.all([
        fetch('/api/saas/mega/dashboard', { credentials: 'include' }),
        fetch('/api/saas/mega/tenants', { credentials: 'include' }),
      ]);
      const dJson = await dRes.json();
      const tJson = await tRes.json();
      if (!dRes.ok) throw new Error(dJson?.error || 'Acesso restrito ao Mega Admin.');
      setDashboard(dJson.dashboard);
      setTenants(tJson.tenants || []);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar painel Mega Admin.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function handleCreateTenant(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    const resp = await fetch('/api/saas/mega/tenants', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName.trim(), planId: newPlan }),
    });
    if (resp.ok) {
      setNewName('');
      await load();
    } else {
      const j = await resp.json().catch(() => ({}));
      setError(j?.error || 'Erro ao criar empresa.');
    }
  }

  async function toggleSuspend(t: any) {
    const action = t.status === 'suspended' ? 'reactivate' : 'suspend';
    await fetch(`/api/saas/mega/tenants/${encodeURIComponent(t.id)}/${action}`, {
      method: 'POST',
      credentials: 'include',
    });
    await load();
  }

  async function toggleProvider(providerKey: string, current: boolean) {
    await fetch(`/api/saas/mega/providers/${encodeURIComponent(providerKey)}`, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowNewConnections: !current }),
    });
    await load();
  }

  if (loading) return <div className="p-8 text-sm text-neutral-500 bg-white rounded-xl border">Carregando Painel Mega Admin...</div>;
  if (error) return <div className="p-6 text-sm text-red-700 bg-red-50 rounded-xl border border-red-200">{error}</div>;

  return (
    <div className="bg-white text-neutral-900 rounded-xl border border-neutral-200 p-6 space-y-6">
      <div className="flex items-center justify-between border-b border-neutral-200 pb-4">
        <div>
          <h2 className="text-xl font-semibold flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-orange-600" />
            Painel Mega Admin — Plataforma SaaS
          </h2>
          <p className="text-sm text-neutral-500">Indicadores reais, gestão de empresas, planos e governança WhatsApp.</p>
        </div>
        <button onClick={load} className="px-3 py-2 text-sm rounded-lg border border-neutral-300 hover:bg-neutral-50 inline-flex items-center gap-1.5">
          <RefreshCw className="w-4 h-4" /> Atualizar
        </button>
      </div>

      {dashboard && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl border border-neutral-200 bg-neutral-50">
              <div className="text-xs text-neutral-500">MRR</div>
              <div className="text-2xl font-bold text-neutral-900 mt-1">{fmtBrl(dashboard.mrrCents)}</div>
              <div className="text-xs text-neutral-500 mt-1">ARR: {fmtBrl(dashboard.arrCents)}</div>
            </div>
            <div className="p-4 rounded-xl border border-neutral-200 bg-neutral-50">
              <div className="text-xs text-neutral-500">Empresas Ativas</div>
              <div className="text-2xl font-bold text-neutral-900 mt-1">{dashboard.tenants.active}</div>
              <div className="text-xs text-neutral-500 mt-1">
                Suspensas: {dashboard.tenants.suspended} · Trial: {dashboard.tenants.trial}
              </div>
            </div>
            <div className="p-4 rounded-xl border border-neutral-200 bg-neutral-50">
              <div className="text-xs text-neutral-500">Instâncias WhatsApp</div>
              <div className="text-2xl font-bold text-orange-600 mt-1">{dashboard.whatsapp.totalInstances}</div>
              <div className="text-xs text-neutral-500 mt-1">
                Baileys: {dashboard.whatsapp.baileys} · WAHA: {dashboard.whatsapp.waha} · Meta: {dashboard.whatsapp.meta}
              </div>
            </div>
            <div className="p-4 rounded-xl border border-neutral-200 bg-neutral-50">
              <div className="text-xs text-neutral-500">Revendedores / Usuários</div>
              <div className="text-2xl font-bold text-neutral-900 mt-1">
                {dashboard.resellersActive} / {dashboard.usersActive}
              </div>
              <div className="text-xs text-neutral-500 mt-1">Mensagens: {dashboard.messagesTotal}</div>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-neutral-800 flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-orange-600" /> Provedores WhatsApp (Novas Conexões)
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {Object.entries(dashboard.providers).map(([key, p]) => (
                <div key={key} className="p-3 rounded-lg border border-neutral-200 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-medium">{p.label}</div>
                    <div className="text-xs text-neutral-500">{p.official ? 'Oficial' : 'Não oficial'}</div>
                  </div>
                  <button
                    onClick={() => toggleProvider(key, p.allowNewConnections)}
                    className={`px-2.5 py-1 text-xs rounded-full font-medium ${
                      p.allowNewConnections ? 'bg-orange-600 text-white' : 'bg-neutral-200 text-neutral-700'
                    }`}
                  >
                    {p.allowNewConnections ? 'Liberado' : 'Pausado'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-neutral-800 flex items-center gap-1.5">
            <Building2 className="w-4 h-4 text-orange-600" /> Empresas ({tenants.length})
          </h3>
          <form onSubmit={handleCreateTenant} className="flex items-center gap-2">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Nome da nova empresa"
              className="px-3 py-1.5 text-sm rounded-lg border border-neutral-300"
            />
            <select value={newPlan} onChange={(e) => setNewPlan(e.target.value)} className="px-2.5 py-1.5 text-sm rounded-lg border border-neutral-300">
              <option value="plan_starter">Starter</option>
              <option value="plan_pro">Pro 360°</option>
              <option value="plan_enterprise">Enterprise</option>
            </select>
            <button type="submit" className="px-3 py-1.5 text-sm font-medium rounded-lg bg-orange-600 hover:bg-orange-700 text-white inline-flex items-center gap-1">
              <Plus className="w-4 h-4" /> Criar
            </button>
          </form>
        </div>

        <div className="overflow-x-auto border border-neutral-200 rounded-xl">
          <table className="w-full text-sm text-left">
            <thead className="bg-neutral-50 text-xs text-neutral-500 uppercase">
              <tr>
                <th className="px-4 py-2.5">Empresa</th>
                <th className="px-4 py-2.5">Plano</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {tenants.map((t) => (
                <tr key={t.id}>
                  <td className="px-4 py-2.5 font-medium">{t.name}</td>
                  <td className="px-4 py-2.5 text-neutral-600">{t.plan_name || '—'}</td>
                  <td className="px-4 py-2.5">
                    <span className={`text-xs px-2 py-0.5 rounded-full ${t.status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
                      {t.status}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      onClick={() => toggleSuspend(t)}
                      className="px-2.5 py-1 text-xs rounded-lg border border-neutral-300 hover:bg-neutral-50 inline-flex items-center gap-1"
                    >
                      {t.status === 'suspended' ? <PlayCircle className="w-3.5 h-3.5 text-emerald-600" /> : <PauseCircle className="w-3.5 h-3.5 text-red-600" />}
                      {t.status === 'suspended' ? 'Reativar' : 'Suspender'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
