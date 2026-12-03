import React, { useEffect, useState } from 'react';
import { Smartphone, ShieldCheck, Users, BookOpen, Webhook, Layers, CreditCard } from 'lucide-react';
import './saas.css';
import { WhatsAppInstancesHub } from './WhatsAppInstancesHub';
import { MegaAdminPanel } from './MegaAdminPanel';
import { ResellerPanel } from './ResellerPanel';

type SaasSection = 'whatsapp' | 'mega' | 'reseller' | 'knowledge' | 'webhooks' | 'billing';

export function SaasControlCenter() {
  const [section, setSection] = useState<SaasSection>('whatsapp');
  const [docs, setDocs] = useState<any[]>([]);
  const [docTitle, setDocTitle] = useState('');
  const [docContent, setDocContent] = useState('');
  const [ragQuery, setRagQuery] = useState('');
  const [ragHits, setRagHits] = useState<any[]>([]);

  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('');
  const [subInfo, setSubInfo] = useState<any>(null);
  const [verticals, setVerticals] = useState<any[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (section === 'knowledge') {
      fetch('/api/saas/knowledge/documents', { credentials: 'include' })
        .then((r) => r.json())
        .then((j) => setDocs(j.documents || []))
        .catch(() => {});
    } else if (section === 'webhooks') {
      fetch('/api/saas/webhooks', { credentials: 'include' })
        .then((r) => r.json())
        .then((j) => setWebhooks(j.webhooks || []))
        .catch(() => {});
    } else if (section === 'billing') {
      Promise.all([
        fetch('/api/saas/billing/subscription', { credentials: 'include' }).then((r) => r.json()),
        fetch('/api/saas/verticals/catalog', { credentials: 'include' }).then((r) => r.json()),
      ])
        .then(([s, v]) => {
          setSubInfo(s);
          setVerticals(v.verticals || []);
        })
        .catch(() => {});
    }
  }, [section]);

  async function handleIndexDoc(e: React.FormEvent) {
    e.preventDefault();
    setStatusMsg(null);
    const resp = await fetch('/api/saas/knowledge/documents', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: docTitle, content: docContent }),
    });
    if (resp.ok) {
      setDocTitle('');
      setDocContent('');
      setStatusMsg('Documento indexado na Base de Conhecimento (RAG).');
      const r = await fetch('/api/saas/knowledge/documents', { credentials: 'include' });
      const j = await r.json();
      setDocs(j.documents || []);
    }
  }

  async function handleSearchRag(e: React.FormEvent) {
    e.preventDefault();
    const resp = await fetch('/api/saas/knowledge/search', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: ragQuery, limit: 5 }),
    });
    const j = await resp.json();
    setRagHits(j.results || []);
  }

  async function handleAddWebhook(e: React.FormEvent) {
    e.preventDefault();
    setStatusMsg(null);
    const resp = await fetch('/api/saas/webhooks', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: whName, url: whUrl, events: ['*'] }),
    });
    const j = await resp.json();
    if (!resp.ok) setStatusMsg(j.error || 'Erro ao cadastrar webhook.');
    else {
      setWhName('');
      setWhUrl('');
      setStatusMsg(`Webhook criado. Segredo HMAC: ${j.webhook?.secret}`);
      const r = await fetch('/api/saas/webhooks', { credentials: 'include' });
      const list = await r.json();
      setWebhooks(list.webhooks || []);
    }
  }

  const tabs: { id: SaasSection; label: string; icon: React.ReactNode }[] = [
    { id: 'whatsapp', label: 'WhatsApp Multiprovider', icon: <Smartphone className="w-4 h-4" /> },
    { id: 'mega', label: 'Mega Admin', icon: <ShieldCheck className="w-4 h-4" /> },
    { id: 'reseller', label: 'Revendas & White Label', icon: <Users className="w-4 h-4" /> },
    { id: 'knowledge', label: 'Base RAG & IA', icon: <BookOpen className="w-4 h-4" /> },
    { id: 'webhooks', label: 'Webhooks & API v1', icon: <Webhook className="w-4 h-4" /> },
    { id: 'billing', label: 'Assinatura & Verticais', icon: <CreditCard className="w-4 h-4" /> },
  ];

  return (
    <div className="saas-root">
      <div className="flex flex-wrap items-center gap-2 bg-white border border-neutral-200 rounded-xl p-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setStatusMsg(null);
              setSection(t.id);
            }}
            className={`px-3.5 py-2 text-sm font-medium rounded-lg inline-flex items-center gap-2 transition-colors ${
              section === t.id ? 'bg-orange-600 text-white' : 'text-neutral-700 hover:bg-neutral-100'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {statusMsg && (
        <div className="p-3 rounded-lg bg-orange-50 border border-orange-200 text-orange-900 text-sm">{statusMsg}</div>
      )}

      {section === 'whatsapp' && <WhatsAppInstancesHub />}
      {section === 'mega' && <MegaAdminPanel />}
      {section === 'reseller' && <ResellerPanel />}

      {section === 'knowledge' && (
        <div className="bg-white rounded-xl border border-neutral-200 p-6 space-y-6">
          <h2 className="text-lg font-semibold text-neutral-900">Base de Conhecimento & RAG (Isolado por Empresa)</h2>
          <form onSubmit={handleIndexDoc} className="space-y-3">
            <input
              value={docTitle}
              onChange={(e) => setDocTitle(e.target.value)}
              placeholder="Título do documento / FAQ / Política"
              required
              className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-300"
            />
            <textarea
              value={docContent}
              onChange={(e) => setDocContent(e.target.value)}
              placeholder="Cole o conteúdo em texto ou Markdown para chunking e indexação vetorial..."
              rows={4}
              required
              className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-300"
            />
            <button type="submit" className="px-4 py-2 text-sm font-medium rounded-lg bg-orange-600 text-white">
              Indexar Documento
            </button>
          </form>

          <form onSubmit={handleSearchRag} className="flex gap-2">
            <input
              value={ragQuery}
              onChange={(e) => setRagQuery(e.target.value)}
              placeholder="Testar busca semântica na base..."
              className="flex-1 px-3 py-2 text-sm rounded-lg border border-neutral-300"
            />
            <button type="submit" className="px-4 py-2 text-sm font-medium rounded-lg bg-neutral-900 text-white">
              Buscar
            </button>
          </form>

          {ragHits.length > 0 && (
            <div className="space-y-2">
              {ragHits.map((h) => (
                <div key={h.chunkId} className="p-3 rounded-lg border border-neutral-200 bg-neutral-50 text-sm">
                  <div className="text-xs font-mono text-orange-700">{h.citation} · score {h.score}</div>
                  <p className="text-neutral-700 mt-1">{h.content}</p>
                </div>
              ))}
            </div>
          )}

          <div className="text-xs text-neutral-500">Documentos indexados: {docs.length}</div>
        </div>
      )}

      {section === 'webhooks' && (
        <div className="bg-white rounded-xl border border-neutral-200 p-6 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-neutral-900">Central de Webhooks Outbound (HMAC) & API Pública</h2>
            <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer" className="text-xs font-medium text-orange-600 underline">
              Abrir OpenAPI 3.1 JSON
            </a>
          </div>
          <form onSubmit={handleAddWebhook} className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              value={whName}
              onChange={(e) => setWhName(e.target.value)}
              placeholder="Nome do endpoint"
              required
              className="px-3 py-2 text-sm rounded-lg border border-neutral-300"
            />
            <input
              value={whUrl}
              onChange={(e) => setWhUrl(e.target.value)}
              placeholder="https://seu-sistema.com/webhook"
              required
              className="px-3 py-2 text-sm rounded-lg border border-neutral-300"
            />
            <button type="submit" className="px-4 py-2 text-sm font-medium rounded-lg bg-orange-600 text-white">
              Cadastrar Webhook
            </button>
          </form>
          <div className="space-y-2">
            {webhooks.map((w) => (
              <div key={w.id} className="p-3 rounded-lg border border-neutral-200 flex items-center justify-between text-sm">
                <div>
                  <div className="font-medium">{w.name}</div>
                  <div className="text-xs text-neutral-500">{w.url}</div>
                </div>
                <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">Ativo</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {section === 'billing' && (
        <div className="bg-white rounded-xl border border-neutral-200 p-6 space-y-6">
          <div>
            <h2 className="text-lg font-semibold text-neutral-900 flex items-center gap-2">
              <Layers className="w-5 h-5 text-orange-600" /> Assinatura & Módulos Verticais
            </h2>
            <p className="text-sm text-neutral-500 mt-1">
              Plano atual: <strong>{subInfo?.subscription?.plan_name || 'Enterprise'}</strong> ({subInfo?.subscription?.status || 'active'})
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {verticals.map((v) => (
              <div key={v.key} className="p-4 rounded-xl border border-neutral-200 space-y-1.5">
                <div className="font-semibold text-sm text-neutral-900">{v.name}</div>
                <div className="text-xs text-orange-700">{v.entities.join(' · ')}</div>
                <p className="text-xs text-neutral-500">{v.sensitiveDataNotice}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
