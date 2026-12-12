import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Building2,
  CheckCircle2,
  Clock,
  Loader2,
  MoreHorizontal,
  Phone,
  Plus,
  Power,
  PowerOff,
  QrCode,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  Settings,
  ShieldAlert,
  Trash2,
  User,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import './saas.css';
import { emitZapFlowSync } from '../../lib/liveSync';
import {
  friendlyWhatsAppProviderKind,
  friendlyWhatsAppProviderLabel,
  sanitizeProviderTerms,
} from '../../lib/provider-labels';

interface InstanceItem {
  id: string;
  name: string;
  provider: string;
  status: string;
  statusLabel?: string;
  raw_status?: string;
  phone_number?: string | null;
  external_session_id?: string | null;
  department_id?: string | null;
  node_id?: string | null;
  nodeName?: string | null;
  nodeBaseUrl?: string | null;
  isWahaConfigured?: boolean;
  last_connected_at?: string | null;
  last_error?: string | null;
  hasCredentials?: boolean;
  config?: {
    responsibleName?: string;
    aiAgentId?: string;
    wahaEdition?: string;
    baileysMarkOnline?: boolean;
    [k: string]: any;
  };
  capabilities?: Record<string, any>;
}

interface WahaServerItem {
  id: string;
  name: string;
  base_url: string;
  edition?: string;
  engine?: string;
  region?: string;
  max_sessions: number;
  active_sessions: number;
  status: string;
  hasCredentials: boolean;
  last_heartbeat_at?: string | null;
}

interface ProviderCap {
  provider: string;
  official?: boolean;
  native?: boolean;
  disclaimer?: string;
  supportsQRCode?: boolean;
  supportsTemplates?: boolean;
}

interface ConnectionLogItem {
  id: string;
  event: string;
  status: string;
  detail?: string | null;
  created_at: string;
}

export interface WhatsAppInstancesHubProps {
  /** Optional external trigger counter to open the New Instance modal from the global header CTA */
  openNewSignal?: number;
  /** Optional list of AI agents available in the workspace */
  availableAgents?: Array<{ id: string; name: string }>;
}

const STATUS_LABELS_PT: Record<string, string> = {
  CREATED: 'Criada',
  INITIALIZING: 'Inicializando',
  QR_REQUIRED: 'Aguardando QR Code',
  AUTHENTICATING: 'Conectando',
  CONNECTED: 'Conectada',
  DEGRADED: 'Instável',
  DISCONNECTED: 'Desconectada',
  AWAITING_CONFIG: 'Aguardando configuração',
  RECONNECTING: 'Reconectando',
  LOGGED_OUT: 'Desconectada',
  ERROR: 'Erro',
  STOPPED: 'Pausada',
  SUSPENDED: 'Pausada',
};

// Cliente final vê só o tipo de conexão; o motor fica no admin da plataforma.
const providerKindLabel = friendlyWhatsAppProviderKind;

function getStatusTone(status: string): 'connected' | 'waiting' | 'qr' | 'error' | 'disconnected' | 'neutral' {
  switch (status) {
    case 'CONNECTED':
      return 'connected';
    case 'AWAITING_CONFIG':
    case 'INITIALIZING':
    case 'AUTHENTICATING':
    case 'RECONNECTING':
      return 'waiting';
    case 'QR_REQUIRED':
      return 'qr';
    case 'ERROR':
      return 'error';
    case 'DISCONNECTED':
    case 'LOGGED_OUT':
      return 'disconnected';
    default:
      return 'neutral';
  }
}

function getStatusDescription(inst: InstanceItem): string {
  if (inst.status === 'AWAITING_CONFIG') {
    if (inst.provider === 'waha') return 'Instância criada, mas a conexão ainda não foi configurada.';
    return sanitizeProviderTerms(inst.last_error) || 'Instância criada, aguardando configuração de credenciais para operar.';
  }
  if (inst.status === 'CONNECTED') {
    return inst.phone_number
      ? `Conectada e operando normalmente no número ${inst.phone_number}.`
      : 'Instância conectada e pronta para enviar e receber mensagens.';
  }
  if (inst.status === 'INITIALIZING' || inst.status === 'AUTHENTICATING' || inst.status === 'RECONNECTING') {
    return 'A instância está sendo inicializada. Aguarde a conclusão do processo.';
  }
  if (inst.status === 'QR_REQUIRED') {
    return 'QR Code disponível. Escaneie no WhatsApp do celular para concluir a conexão.';
  }
  if (inst.status === 'ERROR') {
    return sanitizeProviderTerms(inst.last_error) || 'Ocorreu um erro ao conectar esta instância. Verifique a configuração ou o histórico de conexão.';
  }
  if (inst.status === 'STOPPED' || inst.status === 'SUSPENDED') {
    return 'A instância está pausada. Clique em Conectar para retomar o atendimento.';
  }
  if (inst.status === 'CREATED') {
    return 'Instância cadastrada e pronta para iniciar a primeira conexão.';
  }
  return sanitizeProviderTerms(inst.last_error) || 'A instância está desconectada. Conecte para voltar a utilizar.';
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function WhatsAppInstancesHub({ openNewSignal = 0, availableAgents = [] }: WhatsAppInstancesHubProps) {
  const [instances, setInstances] = useState<InstanceItem[]>([]);
  const [wahaServers, setWahaServers] = useState<WahaServerItem[]>([]);
  const [wahaEnvConfigured, setWahaEnvConfigured] = useState(false);
  const [capabilities, setCapabilities] = useState<Record<string, ProviderCap>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [providerFilter, setProviderFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [departmentFilter, setDepartmentFilter] = useState('all');

  // Action menu popover per card
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  // Modal: New Instance
  const [showNewModal, setShowNewModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newProvider, setNewProvider] = useState('baileys');
  const [newDepartment, setNewDepartment] = useState('');
  const [newResponsible, setNewResponsible] = useState('');
  const [newAiAgent, setNewAiAgent] = useState('');
  const [newSessionName, setNewSessionName] = useState('');
  const [newNodeId, setNewNodeId] = useState('');
  const [newWahaUrl, setNewWahaUrl] = useState('');
  const [newWahaApiKey, setNewWahaApiKey] = useState('');
  const [newAllowDraft, setNewAllowDraft] = useState(false);
  const [newMetaWabaId, setNewMetaWabaId] = useState('');
  const [newMetaPhoneId, setNewMetaPhoneId] = useState('');
  const [newMetaToken, setNewMetaToken] = useState('');
  const [newEvoUrl, setNewEvoUrl] = useState('');
  const [newEvoInstance, setNewEvoInstance] = useState('');
  const [newEvoApiKey, setNewEvoApiKey] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Modal: Configure existing instance
  const [configInst, setConfigInst] = useState<InstanceItem | null>(null);
  const [cfgName, setCfgName] = useState('');
  const [cfgDepartment, setCfgDepartment] = useState('');
  const [cfgResponsible, setCfgResponsible] = useState('');
  const [cfgAiAgent, setCfgAiAgent] = useState('');
  const [cfgSession, setCfgSession] = useState('');
  const [cfgNodeId, setCfgNodeId] = useState('');
  const [cfgBaseUrl, setCfgBaseUrl] = useState('');
  const [cfgApiKey, setCfgApiKey] = useState('');
  const [cfgPhoneId, setCfgPhoneId] = useState('');
  const [cfgToken, setCfgToken] = useState('');

  // Modal: registro de servidores de conexão
  const [showWahaServersModal, setShowWahaServersModal] = useState(false);
  const [srvName, setSrvName] = useState('');
  const [srvUrl, setSrvUrl] = useState('');
  const [srvApiKey, setSrvApiKey] = useState('');
  const [srvMaxSessions, setSrvMaxSessions] = useState('50');
  const [srvEdition, setSrvEdition] = useState('core');
  const [testingServerId, setTestingServerId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  // Modal: QR Code / Live Status
  const [qrModal, setQrModal] = useState<{
    id: string;
    name: string;
    provider: string;
    status: string;
    qrDataUrl: string | null;
    lastError?: string | null;
  } | null>(null);

  // Modal: Logs
  const [logsModal, setLogsModal] = useState<{ instance: InstanceItem; logs: ConnectionLogItem[]; loading: boolean } | null>(null);

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [instRes, capRes, srvRes] = await Promise.all([
        fetch('/api/saas/whatsapp/instances', { credentials: 'include' }),
        fetch('/api/saas/whatsapp/capabilities', { credentials: 'include' }),
        fetch('/api/saas/whatsapp/waha-servers', { credentials: 'include' }),
      ]);
      const [instJson, capJson, srvJson] = await Promise.all([
        instRes.json().catch(() => ({})),
        capRes.json().catch(() => ({})),
        srvRes.json().catch(() => ({})),
      ]);
      if (!instRes.ok) throw new Error(instJson?.error || 'Falha ao carregar instâncias WhatsApp.');
      setInstances(instJson.instances || []);
      setCapabilities(capJson.capabilities || {});
      if (srvRes.ok) {
        setWahaServers(srvJson.servers || []);
        setWahaEnvConfigured(Boolean(srvJson.envConfigured));
      }
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar instâncias.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    if (openNewSignal > 0) {
      setShowNewModal(true);
    }
  }, [openNewSignal]);

  // Close card action menu on outside click
  useEffect(() => {
    if (!openMenuId) return;
    const onDocClick = () => setOpenMenuId(null);
    window.addEventListener('click', onDocClick);
    return () => window.removeEventListener('click', onDocClick);
  }, [openMenuId]);

  // Poll live QR code & connection status while QR modal is open
  useEffect(() => {
    if (!qrModal) return;
    let active = true;
    const poll = async () => {
      try {
        const resp = await fetch(`/api/saas/whatsapp/instances/${encodeURIComponent(qrModal.id)}/qr`, { credentials: 'include' });
        const json = await resp.json();
        if (!active || !resp.ok) return;
        if (json.status === 'CONNECTED') {
          setQrModal(null);
          setFeedback(`Instância "${qrModal.name}" conectada com sucesso!`);
          emitZapFlowSync(['connections']);
          loadAll();
          return;
        }
        setQrModal((prev) =>
          prev
            ? {
                ...prev,
                status: json.status || prev.status,
                qrDataUrl: json.qrDataUrl || prev.qrDataUrl,
                lastError: json.lastError || null,
              }
            : null
        );
      } catch {}
    };
    const timer = setInterval(poll, 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [qrModal?.id]);

  // KPI metrics (100% real data)
  const kpis = useMemo(() => {
    const total = instances.length;
    const connected = instances.filter((i) => i.status === 'CONNECTED').length;
    const disconnected = instances.filter((i) => ['DISCONNECTED', 'STOPPED', 'LOGGED_OUT', 'SUSPENDED', 'CREATED'].includes(i.status)).length;
    const awaitingOrError = instances.filter((i) => ['AWAITING_CONFIG', 'ERROR', 'INITIALIZING', 'QR_REQUIRED', 'RECONNECTING', 'AUTHENTICATING'].includes(i.status)).length;
    return { total, connected, disconnected, awaitingOrError };
  }, [instances]);

  const hasUnconfiguredWaha = useMemo(
    () =>
      instances.some((i) => i.provider === 'waha' && (i.status === 'AWAITING_CONFIG' || i.isWahaConfigured === false)) ||
      (wahaServers.length === 0 && !wahaEnvConfigured && instances.some((i) => i.provider === 'waha')),
    [instances, wahaServers, wahaEnvConfigured]
  );

  const departments = useMemo(() => {
    const set = new Set<string>();
    instances.forEach((i) => {
      if (i.department_id) set.add(i.department_id);
    });
    return Array.from(set).sort();
  }, [instances]);

  const filteredInstances = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return instances.filter((inst) => {
      if (providerFilter === 'meta' && inst.provider !== 'meta') return false;
      if (providerFilter === 'unofficial' && inst.provider === 'meta') return false;
      if (statusFilter !== 'all' && inst.status !== statusFilter) return false;
      if (departmentFilter !== 'all' && (inst.department_id || '') !== departmentFilter) return false;
      if (q) {
        const hay = `${inst.name} ${providerKindLabel(inst.provider)} ${inst.phone_number || ''} ${inst.department_id || ''} ${inst.nodeName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [instances, searchQuery, providerFilter, statusFilter, departmentFilter]);

  function resetNewForm() {
    setNewName('');
    setNewProvider('baileys');
    setNewDepartment('');
    setNewResponsible('');
    setNewAiAgent('');
    setNewSessionName('');
    setNewNodeId('');
    setNewWahaUrl('');
    setNewWahaApiKey('');
    setNewAllowDraft(false);
    setNewMetaWabaId('');
    setNewMetaPhoneId('');
    setNewMetaToken('');
    setNewEvoUrl('');
    setNewEvoInstance('');
    setNewEvoApiKey('');
  }

  async function handleCreateInstance(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setSubmitting(true);

    const credentials: Record<string, string> = {};
    if (newProvider === 'waha') {
      if (newWahaUrl.trim()) credentials.baseUrl = newWahaUrl.trim();
      if (newWahaApiKey.trim()) credentials.apiKey = newWahaApiKey.trim();
    } else if (newProvider === 'meta') {
      if (newMetaWabaId.trim()) credentials.wabaId = newMetaWabaId.trim();
      if (newMetaPhoneId.trim()) credentials.phoneNumberId = newMetaPhoneId.trim();
      if (newMetaToken.trim()) credentials.token = newMetaToken.trim();
    } else if (['evolution', 'zapi', 'uazapi'].includes(newProvider)) {
      if (newEvoUrl.trim()) credentials.baseUrl = newEvoUrl.trim();
      if (newEvoInstance.trim()) credentials.instanceName = newEvoInstance.trim();
      if (newEvoApiKey.trim()) credentials.apiKey = newEvoApiKey.trim();
    }

    try {
      const resp = await fetch('/api/saas/whatsapp/instances', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName.trim() || `WhatsApp ${newProvider.toUpperCase()}`,
          provider: newProvider,
          departmentId: newDepartment.trim() || null,
          nodeId: newProvider === 'waha' ? newNodeId || null : null,
          externalSessionId: newSessionName.trim() || newEvoInstance.trim() || null,
          allowDraft: newAllowDraft,
          credentials,
          config: {
            responsibleName: newResponsible.trim() || undefined,
            aiAgentId: newAiAgent || undefined,
          },
        }),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(json?.error || `Falha ao criar instância (HTTP ${resp.status}).`);
      const created = json.instance as InstanceItem;
      setShowNewModal(false);
      resetNewForm();
      await loadAll();

      if (created.status === 'AWAITING_CONFIG') {
        setFeedback(`Rascunho "${created.name}" salvo como Aguardando configuração.`);
      } else if (created.provider === 'baileys' || created.provider === 'waha') {
        // Já inicia a sessão e abre o QR Code automaticamente ao criar
        await handleConnect(created, false);
      } else {
        setFeedback(`Instância "${created.name}" (${friendlyWhatsAppProviderLabel(created.provider)}) registrada.`);
      }
    } catch (err: any) {
      setError(err?.message || 'Erro ao criar instância.');
    } finally {
      setSubmitting(false);
    }
  }

  function openConfigureModal(inst: InstanceItem) {
    setConfigInst(inst);
    setCfgName(inst.name);
    setCfgDepartment(inst.department_id || '');
    setCfgResponsible(inst.config?.responsibleName || '');
    setCfgAiAgent(inst.config?.aiAgentId || '');
    setCfgSession(inst.external_session_id || '');
    setCfgNodeId(inst.node_id || '');
    setCfgBaseUrl('');
    setCfgApiKey('');
    setCfgPhoneId('');
    setCfgToken('');
  }

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!configInst) return;
    setError(null);
    setSubmitting(true);
    const credentials: Record<string, string> = {};
    if (cfgBaseUrl.trim()) credentials.baseUrl = cfgBaseUrl.trim();
    if (cfgApiKey.trim()) credentials.apiKey = cfgApiKey.trim();
    if (cfgPhoneId.trim()) credentials.phoneNumberId = cfgPhoneId.trim();
    if (cfgToken.trim()) credentials.token = cfgToken.trim();

    try {
      const resp = await fetch(`/api/saas/whatsapp/instances/${encodeURIComponent(configInst.id)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: cfgName.trim(),
          departmentId: cfgDepartment.trim() || null,
          nodeId: configInst.provider === 'waha' ? cfgNodeId || null : undefined,
          externalSessionId: cfgSession.trim() || undefined,
          credentials,
          config: {
            responsibleName: cfgResponsible.trim() || undefined,
            aiAgentId: cfgAiAgent || undefined,
          },
        }),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(json?.error || 'Falha ao atualizar configuração.');
      setConfigInst(null);
      setFeedback(`Configuração da instância "${json.instance?.name}" salva com sucesso.`);
      await loadAll();
    } catch (err: any) {
      setError(err?.message || 'Erro ao salvar configuração.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConnect(inst: InstanceItem, reconnect = false) {
    setError(null);
    setFeedback(null);
    if (inst.provider === 'waha' && inst.status === 'AWAITING_CONFIG') {
      openConfigureModal(inst);
      return;
    }
    if (inst.provider === 'baileys' || inst.provider === 'waha') {
      setQrModal({ id: inst.id, name: inst.name, provider: inst.provider, status: 'INITIALIZING', qrDataUrl: null });
    }
    try {
      const endpoint = reconnect ? 'reconnect' : 'connect';
      const resp = await fetch(`/api/saas/whatsapp/instances/${encodeURIComponent(inst.id)}/${endpoint}`, {
        method: 'POST',
        credentials: 'include',
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setQrModal(null);
        if (json?.code === 'WAHA_SERVER_NOT_CONFIGURED') {
          openConfigureModal(inst);
        }
        throw new Error(json?.error || 'Falha ao conectar instância.');
      }
      if (json.instance?.status === 'CONNECTED') {
        setQrModal(null);
        setFeedback(`Instância "${inst.name}" conectada!`);
        emitZapFlowSync(['connections']);
      } else if (inst.provider === 'baileys' || inst.provider === 'waha') {
        setQrModal({
          id: inst.id,
          name: inst.name,
          provider: inst.provider,
          status: json.instance?.status || 'INITIALIZING',
          qrDataUrl: json.instance?.qrDataUrl || null,
          lastError: json.instance?.last_error || null,
        });
      } else {
        setFeedback(`Conexão iniciada para "${inst.name}" (${STATUS_LABELS_PT[json.instance?.status] || 'em andamento'}).`);
      }
      await loadAll();
    } catch (err: any) {
      setError(err?.message || 'Erro ao conectar.');
    }
  }

  async function handleViewStatusOrQr(inst: InstanceItem) {
    setError(null);
    setQrModal({
      id: inst.id,
      name: inst.name,
      provider: inst.provider,
      status: inst.status,
      qrDataUrl: null,
      lastError: inst.last_error || null,
    });
    try {
      const resp = await fetch(`/api/saas/whatsapp/instances/${encodeURIComponent(inst.id)}/qr`, { credentials: 'include' });
      const json = await resp.json().catch(() => ({}));
      if (resp.ok) {
        setQrModal({
          id: inst.id,
          name: inst.name,
          provider: inst.provider,
          status: json.status || inst.status,
          qrDataUrl: json.qrDataUrl || null,
          lastError: json.lastError || null,
        });
        await loadAll();
      }
    } catch {}
  }

  async function handleDisconnect(inst: InstanceItem) {
    setError(null);
    const resp = await fetch(`/api/saas/whatsapp/instances/${encodeURIComponent(inst.id)}/disconnect`, {
      method: 'POST',
      credentials: 'include',
    });
    if (!resp.ok) {
      const j = await resp.json().catch(() => ({}));
      setError(j?.error || 'Falha ao desconectar.');
    } else {
      setFeedback(`Instância "${inst.name}" desconectada.`);
      emitZapFlowSync(['connections']);
      await loadAll();
    }
  }

  async function handleDelete(inst: InstanceItem) {
    if (!window.confirm(`Excluir a instância "${inst.name}" (${friendlyWhatsAppProviderLabel(inst.provider)})?\nO histórico comercial da plataforma será preservado.`)) {
      return;
    }
    const resp = await fetch(`/api/saas/whatsapp/instances/${encodeURIComponent(inst.id)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    if (!resp.ok) {
      const j = await resp.json().catch(() => ({}));
      setError(j?.error || 'Falha ao excluir instância.');
    } else {
      setFeedback(`Instância "${inst.name}" removida.`);
      await loadAll();
    }
  }

  async function handleOpenLogs(inst: InstanceItem) {
    setLogsModal({ instance: inst, logs: [], loading: true });
    try {
      const resp = await fetch(`/api/saas/whatsapp/instances/${encodeURIComponent(inst.id)}/logs`, { credentials: 'include' });
      const json = await resp.json().catch(() => ({}));
      setLogsModal({ instance: inst, logs: json.logs || [], loading: false });
    } catch {
      setLogsModal({ instance: inst, logs: [], loading: false });
    }
  }

  // WAHA Server Registry actions
  async function handleCreateWahaServer(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setTestResult(null);
    setSubmitting(true);
    try {
      const resp = await fetch('/api/saas/whatsapp/waha-servers', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: srvName.trim(),
          baseUrl: srvUrl.trim(),
          apiKey: srvApiKey.trim() || null,
          maxSessions: Number(srvMaxSessions) || 50,
          edition: srvEdition,
        }),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(json?.error || 'Falha ao cadastrar servidor de conexão.');
      setSrvName('');
      setSrvUrl('');
      setSrvApiKey('');
      setFeedback(`Servidor de conexão "${json.server?.name}" cadastrado com chave de API protegida.`);
      await loadAll();
    } catch (err: any) {
      setError(err?.message || 'Erro ao cadastrar servidor de conexão.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTestWahaDraft() {
    if (!srvUrl.trim()) {
      setTestResult({ ok: false, msg: 'Informe a URL base antes de testar a conexão.' });
      return;
    }
    setTestingServerId('draft');
    setTestResult(null);
    try {
      const resp = await fetch('/api/saas/whatsapp/waha-servers/test', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: srvUrl.trim(), apiKey: srvApiKey.trim() || null }),
      });
      const json = await resp.json().catch(() => ({}));
      const r = json.result;
      setTestResult({
        ok: Boolean(r?.ok),
        msg: r?.ok ? `Conexão bem-sucedida (${r.latencyMs}ms · HTTP ${r.status})` : r?.error || 'Servidor inacessível.',
      });
    } catch {
      setTestResult({ ok: false, msg: 'Falha ao testar servidor de conexão.' });
    } finally {
      setTestingServerId(null);
    }
  }

  async function handleTestRegisteredServer(server: WahaServerItem) {
    setTestingServerId(server.id);
    setTestResult(null);
    try {
      const resp = await fetch(`/api/saas/whatsapp/waha-servers/${encodeURIComponent(server.id)}/test`, {
        method: 'POST',
        credentials: 'include',
      });
      const json = await resp.json().catch(() => ({}));
      const r = json.result;
      setTestResult({
        ok: Boolean(r?.ok),
        msg: r?.ok
          ? `"${server.name}" no ar (${r.latencyMs} ms · HTTP ${r.status})`
          : `"${server.name}": ${r?.error || 'fora do ar'}`,
      });
      await loadAll();
    } finally {
      setTestingServerId(null);
    }
  }

  async function handleDeleteWahaServer(server: WahaServerItem) {
    if (!window.confirm(`Remover o servidor de conexão "${server.name}" (${server.base_url})?`)) return;
    await fetch(`/api/saas/whatsapp/waha-servers/${encodeURIComponent(server.id)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    await loadAll();
  }

  const selectedCap = capabilities[newProvider];

  return (
    <div className="wt-inst-hub">
      {/* Page Heading */}
      <div className="wt-inst-head">
        <div>
          <h2 className="wt-inst-title">Instâncias WhatsApp</h2>
          <p className="wt-inst-sub">Gerencie suas conexões em um único lugar.</p>
        </div>
        <div className="wt-inst-head-actions">
          <button
            type="button"
            className="wt-btn-secondary"
            onClick={() => {
              setTestResult(null);
              setShowWahaServersModal(true);
            }}
          >
            <Server size={15} /> Servidores de conexão ({wahaServers.length})
          </button>
          <button type="button" className="wt-btn-primary" onClick={() => setShowNewModal(true)}>
            <Plus size={16} /> Nova instância
          </button>
        </div>
      </div>

      {/* 4 KPI Indicator Cards */}
      <div className="wt-kpi-grid">
        <div className="wt-kpi-card is-orange">
          <div className="wt-kpi-icon">
            <Phone size={20} />
          </div>
          <div>
            <div className="wt-kpi-label">Total de instâncias</div>
            <div className="wt-kpi-value">{kpis.total}</div>
          </div>
        </div>

        <div className="wt-kpi-card is-green">
          <div className="wt-kpi-icon">
            <CheckCircle2 size={20} />
          </div>
          <div>
            <div className="wt-kpi-label">Conectadas</div>
            <div className="wt-kpi-value">{kpis.connected}</div>
          </div>
        </div>

        <div className="wt-kpi-card is-red">
          <div className="wt-kpi-icon">
            <XCircle size={20} />
          </div>
          <div>
            <div className="wt-kpi-label">Desconectadas</div>
            <div className="wt-kpi-value">{kpis.disconnected}</div>
          </div>
        </div>

        <div className="wt-kpi-card is-amber">
          <div className="wt-kpi-icon">
            <Settings size={20} />
          </div>
          <div>
            <div className="wt-kpi-label">Aguardando configuração</div>
            <div className="wt-kpi-value">{kpis.awaitingOrError}</div>
          </div>
        </div>
      </div>

      {/* Alerta de conexão não oficial não configurada */}
      {hasUnconfiguredWaha && (
        <div className="wt-waha-banner" role="alert">
          <div className="wt-waha-banner-left">
            <AlertTriangle size={22} className="wt-waha-banner-ico" />
            <div>
              <div className="wt-waha-banner-title">Conexão via API não oficial indisponível no momento</div>
              <div className="wt-waha-banner-desc">
                Verifique a configuração da plataforma para liberar as instâncias via API não oficial.
              </div>
            </div>
          </div>
          <button
            type="button"
            className="wt-btn-outline-orange"
            onClick={() => {
              setTestResult(null);
              setShowWahaServersModal(true);
            }}
          >
            Configurar conexão
          </button>
        </div>
      )}

      {/* Feedback / Error Banners */}
      {error && (
        <div className="wt-alert is-error" role="alert">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <ShieldAlert size={16} /> {sanitizeProviderTerms(error)}
          </span>
          <button type="button" className="wt-btn-icon" style={{ width: 26, height: 26 }} onClick={() => setError(null)} aria-label="Fechar erro">
            <X size={14} />
          </button>
        </div>
      )}

      {feedback && (
        <div className="wt-alert is-success" role="status">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <CheckCircle2 size={16} /> {sanitizeProviderTerms(feedback)}
          </span>
          <button type="button" className="wt-btn-icon" style={{ width: 26, height: 26 }} onClick={() => setFeedback(null)} aria-label="Fechar aviso">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Filters Row */}
      <div className="wt-filter-bar">
        <div className="wt-search-wrap">
          <Search size={15} className="wt-search-ico" />
          <input
            className="wt-input"
            placeholder="Buscar instância..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <select className="wt-select" value={providerFilter} onChange={(e) => setProviderFilter(e.target.value)} aria-label="Filtrar por tipo de conexão">
          <option value="all">Todos os tipos de conexão</option>
          <option value="unofficial">API não oficial</option>
          <option value="meta">API do Meta</option>
        </select>

        <select className="wt-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filtrar por status">
          <option value="all">Todos os status</option>
          <option value="CONNECTED">Conectada</option>
          <option value="DISCONNECTED">Desconectada</option>
          <option value="AWAITING_CONFIG">Aguardando configuração</option>
          <option value="INITIALIZING">Inicializando</option>
          <option value="QR_REQUIRED">Aguardando QR Code</option>
          <option value="ERROR">Erro</option>
          <option value="STOPPED">Pausada</option>
          <option value="CREATED">Criada</option>
        </select>

        {departments.length > 0 && (
          <select className="wt-select" value={departmentFilter} onChange={(e) => setDepartmentFilter(e.target.value)} aria-label="Filtrar por departamento">
            <option value="all">Todos os departamentos</option>
            {departments.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        )}

        <button type="button" className="wt-btn-secondary" onClick={loadAll}>
          <RefreshCw size={14} /> Atualizar
        </button>
      </div>

      {/* Instances Grid */}
      {loading ? (
        <div className="wt-skeleton-grid" aria-busy="true">
          <div className="wt-skeleton-card" />
          <div className="wt-skeleton-card" />
          <div className="wt-skeleton-card" />
        </div>
      ) : filteredInstances.length === 0 ? (
        <div className="wt-empty-box">
          <Phone size={28} style={{ color: '#ff7900' }} />
          <div style={{ fontWeight: 600, fontSize: 15 }}>
            {instances.length === 0 ? 'Nenhuma instância WhatsApp cadastrada ainda' : 'Nenhuma instância encontrada com os filtros atuais'}
          </div>
          <p style={{ fontSize: 13, color: 'var(--tinta-2)', maxWidth: 420 }}>
            {instances.length === 0
              ? 'Conecte via API não oficial (QR Code) ou API do Meta para iniciar o atendimento.'
              : 'Limpe os filtros ou cadastre uma nova instância.'}
          </p>
          {instances.length === 0 && (
            <button type="button" className="wt-btn-primary" onClick={() => setShowNewModal(true)}>
              <Plus size={15} /> Criar primeira instância
            </button>
          )}
        </div>
      ) : (
        <div className="wt-inst-grid">
          {filteredInstances.map((inst) => {
            const tone = getStatusTone(inst.status);
            const labelPt = sanitizeProviderTerms(inst.statusLabel) || STATUS_LABELS_PT[inst.status] || inst.status;
            const isInit = ['INITIALIZING', 'AUTHENTICATING', 'RECONNECTING'].includes(inst.status);
            const isConnected = inst.status === 'CONNECTED';
            const isAwaiting = inst.status === 'AWAITING_CONFIG';
            const isQr = inst.status === 'QR_REQUIRED';

            return (
              <div key={inst.id} className="wt-inst-card">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div className="wt-inst-card-top">
                    <div style={{ minWidth: 0 }}>
                      <div className="wt-inst-name">{inst.name}</div>
                      <span className="wt-inst-prov">{providerKindLabel(inst.provider)}</span>
                    </div>
                    <span className={`wt-status-pill is-${tone}`}>
                      {isConnected && <CheckCircle2 size={12} />}
                      {isAwaiting && <Settings size={12} />}
                      {isInit && <Loader2 size={12} className="wt-spin" />}
                      {isQr && <QrCode size={12} />}
                      {(tone === 'disconnected' || tone === 'error') && <XCircle size={12} />}
                      {labelPt}
                    </span>
                  </div>

                  <div className="wt-inst-desc">
                    <span style={{ marginTop: 2, color: 'var(--tinta-3)', flexShrink: 0 }}>
                      {isAwaiting ? (
                        <Server size={16} />
                      ) : isInit ? (
                        <Loader2 size={16} className="wt-spin" />
                      ) : isConnected ? (
                        <CheckCircle2 size={16} style={{ color: 'var(--ok)' }} />
                      ) : (
                        <WifiOff size={16} />
                      )}
                    </span>
                    <span>{getStatusDescription(inst)}</span>
                  </div>

                  <div className="wt-inst-meta">
                    {inst.phone_number && (
                      <span>
                        <Phone size={12} /> {inst.phone_number}
                      </span>
                    )}
                    {inst.department_id && (
                      <span>
                        <Building2 size={12} /> {inst.department_id}
                      </span>
                    )}
                    {inst.nodeName && (
                      <span>
                        <Server size={12} /> {inst.nodeName}
                      </span>
                    )}
                    {inst.config?.responsibleName && (
                      <span>
                        <User size={12} /> {inst.config.responsibleName}
                      </span>
                    )}
                    <span>
                      <Clock size={12} /> Última conexão: {formatDateTime(inst.last_connected_at)}
                    </span>
                  </div>
                </div>

                {/* Contextual Primary Action + "..." Menu */}
                <div className="wt-inst-actions">
                  {isAwaiting ? (
                    <button type="button" className="wt-btn-primary" onClick={() => openConfigureModal(inst)}>
                      <Settings size={15} /> Configurar
                    </button>
                  ) : isInit ? (
                    <button type="button" className="wt-btn-outline-orange" onClick={() => handleViewStatusOrQr(inst)}>
                      <Activity size={15} /> Ver status
                    </button>
                  ) : isQr ? (
                    <button type="button" className="wt-btn-primary" onClick={() => handleViewStatusOrQr(inst)}>
                      <QrCode size={15} /> Exibir QR Code
                    </button>
                  ) : isConnected ? (
                    <button type="button" className="wt-btn-secondary" onClick={() => handleDisconnect(inst)}>
                      <PowerOff size={15} /> Desconectar
                    </button>
                  ) : (
                    <button type="button" className="wt-btn-primary" onClick={() => handleConnect(inst, false)}>
                      <Power size={15} /> Conectar
                    </button>
                  )}

                  <button
                    type="button"
                    className="wt-btn-icon"
                    aria-label="Mais ações"
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpenMenuId((cur) => (cur === inst.id ? null : inst.id));
                    }}
                  >
                    <MoreHorizontal size={16} />
                  </button>

                  {openMenuId === inst.id && (
                    <div className="wt-menu-popover" onClick={(e) => e.stopPropagation()}>
                      {!isConnected && (
                        <button
                          type="button"
                          className="wt-menu-item"
                          onClick={() => {
                            setOpenMenuId(null);
                            handleConnect(inst, false);
                          }}
                        >
                          <Power size={14} /> Conectar
                        </button>
                      )}
                      {(inst.provider === 'baileys' || inst.provider === 'waha') && (
                        <button
                          type="button"
                          className="wt-menu-item"
                          onClick={() => {
                            setOpenMenuId(null);
                            handleViewStatusOrQr(inst);
                          }}
                        >
                          <QrCode size={14} /> Exibir QR Code / Status
                        </button>
                      )}
                      <button
                        type="button"
                        className="wt-menu-item"
                        onClick={() => {
                          setOpenMenuId(null);
                          handleConnect(inst, true);
                        }}
                      >
                        <RefreshCw size={14} /> Reconectar
                      </button>
                      {isConnected && (
                        <button
                          type="button"
                          className="wt-menu-item"
                          onClick={() => {
                            setOpenMenuId(null);
                            handleDisconnect(inst);
                          }}
                        >
                          <PowerOff size={14} /> Desconectar
                        </button>
                      )}
                      <button
                        type="button"
                        className="wt-menu-item"
                        onClick={() => {
                          setOpenMenuId(null);
                          openConfigureModal(inst);
                        }}
                      >
                        <Settings size={14} /> Configurar
                      </button>
                      <button
                        type="button"
                        className="wt-menu-item"
                        onClick={() => {
                          setOpenMenuId(null);
                          handleOpenLogs(inst);
                        }}
                      >
                        <ScrollText size={14} /> Consultar histórico
                      </button>
                      <button
                        type="button"
                        className="wt-menu-item is-danger"
                        onClick={() => {
                          setOpenMenuId(null);
                          handleDelete(inst);
                        }}
                      >
                        <Trash2 size={14} /> Excluir instância
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* MODAL 1: Nova Instância */}
      {showNewModal && (
        <div className="wt-modal-backdrop" onClick={() => setShowNewModal(false)}>
          <div className="wt-modal" onClick={(e) => e.stopPropagation()}>
            <div className="wt-modal-head">
              <h3>Nova Instância WhatsApp</h3>
              <button type="button" className="wt-btn-icon" onClick={() => setShowNewModal(false)} aria-label="Fechar">
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleCreateInstance}>
              <div className="wt-modal-body">
                <div className="wt-form-grid">
                  <div className="wt-field">
                    <label>Nome da instância *</label>
                    <input
                      className="wt-input"
                      placeholder="Ex.: Comercial Principal"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      required
                    />
                  </div>
                  <div className="wt-field">
                    <label>Tipo de conexão *</label>
                    <select className="wt-input" value={newProvider} onChange={(e) => setNewProvider(e.target.value)}>
                      <option value="baileys">{friendlyWhatsAppProviderLabel('baileys')}</option>
                      <option value="waha">{friendlyWhatsAppProviderLabel('waha')}</option>
                      <option value="meta">{friendlyWhatsAppProviderLabel('meta')}</option>
                      <option value="evolution">{friendlyWhatsAppProviderLabel('evolution')}</option>
                      <option value="zapi">{friendlyWhatsAppProviderLabel('zapi')}</option>
                      <option value="uazapi">{friendlyWhatsAppProviderLabel('uazapi')}</option>
                    </select>
                  </div>
                </div>

                <div className="wt-form-grid">
                  <div className="wt-field">
                    <label>Departamento</label>
                    <input
                      className="wt-input"
                      placeholder="Ex.: Vendas, Suporte, Financeiro"
                      value={newDepartment}
                      onChange={(e) => setNewDepartment(e.target.value)}
                    />
                  </div>
                  <div className="wt-field">
                    <label>Responsável</label>
                    <input
                      className="wt-input"
                      placeholder="Nome do responsável"
                      value={newResponsible}
                      onChange={(e) => setNewResponsible(e.target.value)}
                    />
                  </div>
                </div>

                {availableAgents.length > 0 && (
                  <div className="wt-field">
                    <label>Agente de IA (opcional)</label>
                    <select className="wt-input" value={newAiAgent} onChange={(e) => setNewAiAgent(e.target.value)}>
                      <option value="">Nenhum agente vinculado</option>
                      {availableAgents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {selectedCap?.disclaimer && (
                  <div className="wt-log-item" style={{ color: 'var(--tinta-2)' }}>
                    {sanitizeProviderTerms(selectedCap.disclaimer)}
                  </div>
                )}

                {/* Campos condicionais: API não oficial via QR Code direto */}
                {newProvider === 'baileys' && (
                  <div className="wt-field">
                    <label>Nome da sessão (opcional)</label>
                    <input
                      className="wt-input"
                      placeholder="Gerado automaticamente se vazio"
                      value={newSessionName}
                      onChange={(e) => setNewSessionName(e.target.value)}
                    />
                    <small>Após criar, clique em Conectar para gerar o QR Code.</small>
                  </div>
                )}

                {/* Campos condicionais: API não oficial com servidor dedicado */}
                {newProvider === 'waha' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    {(wahaEnvConfigured || wahaServers.length > 0) && (
                      <div className="wt-alert is-success" style={{ padding: '10px 12px' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                          <CheckCircle2 size={15} />
                          Servidor de conexão pronto para uso. Ao criar, o QR Code será gerado automaticamente.
                        </span>
                      </div>
                    )}

                    <div className="wt-field">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <label>Servidor de conexão</label>
                        <button
                          type="button"
                          className="wt-btn-outline-orange"
                          style={{ padding: '4px 10px', fontSize: 11.5 }}
                          onClick={() => {
                            setTestResult(null);
                            setShowWahaServersModal(true);
                          }}
                        >
                          + Gerenciar servidores de conexão
                        </button>
                      </div>
                      <select className="wt-input" value={newNodeId} onChange={(e) => setNewNodeId(e.target.value)}>
                        <option value="">
                          {wahaServers.length > 0 || wahaEnvConfigured
                            ? 'Usar o servidor de conexão da plataforma automaticamente'
                            : 'Nenhum servidor de conexão cadastrado'}
                        </option>
                        {wahaServers.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} — {s.base_url} ({s.active_sessions}/{s.max_sessions})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="wt-form-grid">
                      <div className="wt-field">
                        <label>Nome da sessão (opcional)</label>
                        <input
                          className="wt-input"
                          placeholder="Ex.: comercial_01"
                          value={newSessionName}
                          onChange={(e) => setNewSessionName(e.target.value)}
                        />
                      </div>
                      <div className="wt-field">
                        <label>URL dedicada (opcional)</label>
                        <input
                          className="wt-input"
                          placeholder="https://servidor.exemplo.com.br"
                          value={newWahaUrl}
                          onChange={(e) => setNewWahaUrl(e.target.value)}
                        />
                      </div>
                    </div>

                    {newWahaUrl.trim() && (
                      <div className="wt-field">
                        <label>Chave de API (protegida no servidor)</label>
                        <input
                          className="wt-input"
                          type="password"
                          placeholder="••••••••"
                          value={newWahaApiKey}
                          onChange={(e) => setNewWahaApiKey(e.target.value)}
                        />
                      </div>
                    )}

                    {wahaServers.length === 0 && !wahaEnvConfigured && !newWahaUrl.trim() && (
                      <label className="wt-checkbox-row">
                        <input type="checkbox" checked={newAllowDraft} onChange={(e) => setNewAllowDraft(e.target.checked)} />
                        <span>Salvar como rascunho (status: Aguardando configuração)</span>
                      </label>
                    )}
                  </div>
                )}

                {/* Campos condicionais: API do Meta */}
                {newProvider === 'meta' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div className="wt-form-grid">
                      <div className="wt-field">
                        <label>ID da conta WhatsApp Business (WABA)</label>
                        <input
                          className="wt-input"
                          placeholder="ID da Conta WhatsApp Business"
                          value={newMetaWabaId}
                          onChange={(e) => setNewMetaWabaId(e.target.value)}
                        />
                      </div>
                      <div className="wt-field">
                        <label>ID do número de telefone *</label>
                        <input
                          className="wt-input"
                          placeholder="ID do número no Meta"
                          value={newMetaPhoneId}
                          onChange={(e) => setNewMetaPhoneId(e.target.value)}
                          required={!newAllowDraft}
                        />
                      </div>
                    </div>
                    <div className="wt-field">
                      <label>Token de acesso (protegido) *</label>
                      <input
                        className="wt-input"
                        type="password"
                        placeholder="EAA..."
                        value={newMetaToken}
                        onChange={(e) => setNewMetaToken(e.target.value)}
                        required={!newAllowDraft}
                      />
                    </div>
                  </div>
                )}

                {/* Campos condicionais: API não oficial com servidor externo */}
                {['evolution', 'zapi', 'uazapi'].includes(newProvider) && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div className="wt-form-grid">
                      <div className="wt-field">
                        <label>URL do servidor *</label>
                        <input
                          className="wt-input"
                          placeholder="https://api.seuservidor.com"
                          value={newEvoUrl}
                          onChange={(e) => setNewEvoUrl(e.target.value)}
                        />
                      </div>
                      <div className="wt-field">
                        <label>Nome / ID da Instância</label>
                        <input
                          className="wt-input"
                          placeholder="Ex.: atendimento-01"
                          value={newEvoInstance}
                          onChange={(e) => setNewEvoInstance(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="wt-field">
                      <label>Chave de API / token (protegido)</label>
                      <input
                        className="wt-input"
                        type="password"
                        placeholder="••••••••"
                        value={newEvoApiKey}
                        onChange={(e) => setNewEvoApiKey(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="wt-modal-foot">
                <button type="button" className="wt-btn-secondary" onClick={() => setShowNewModal(false)}>
                  Cancelar
                </button>
                <button type="submit" className="wt-btn-primary" disabled={submitting}>
                  {submitting
                    ? 'Iniciando...'
                    : newProvider === 'baileys' || newProvider === 'waha'
                      ? 'Criar e gerar QR Code'
                      : 'Criar instância'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: Configurar Instância */}
      {configInst && (
        <div className="wt-modal-backdrop" onClick={() => setConfigInst(null)}>
          <div className="wt-modal" onClick={(e) => e.stopPropagation()}>
            <div className="wt-modal-head">
              <h3>Configurar — {configInst.name}</h3>
              <button type="button" className="wt-btn-icon" onClick={() => setConfigInst(null)} aria-label="Fechar">
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleSaveConfig}>
              <div className="wt-modal-body">
                <div className="wt-form-grid">
                  <div className="wt-field">
                    <label>Nome da instância</label>
                    <input className="wt-input" value={cfgName} onChange={(e) => setCfgName(e.target.value)} required />
                  </div>
                  <div className="wt-field">
                    <label>Departamento</label>
                    <input className="wt-input" value={cfgDepartment} onChange={(e) => setCfgDepartment(e.target.value)} placeholder="Comercial, Suporte..." />
                  </div>
                </div>
                <div className="wt-form-grid">
                  <div className="wt-field">
                    <label>Responsável</label>
                    <input className="wt-input" value={cfgResponsible} onChange={(e) => setCfgResponsible(e.target.value)} />
                  </div>
                  <div className="wt-field">
                    <label>Sessão / Identificador</label>
                    <input className="wt-input" value={cfgSession} onChange={(e) => setCfgSession(e.target.value)} />
                  </div>
                </div>

                {configInst.provider === 'waha' && (
                  <>
                    <div className="wt-field">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <label>Servidor de conexão vinculado</label>
                        <button
                          type="button"
                          className="wt-btn-outline-orange"
                          style={{ padding: '4px 10px', fontSize: 11.5 }}
                          onClick={() => {
                            setTestResult(null);
                            setShowWahaServersModal(true);
                          }}
                        >
                          Gerenciar servidores de conexão
                        </button>
                      </div>
                      <select className="wt-input" value={cfgNodeId} onChange={(e) => setCfgNodeId(e.target.value)}>
                        <option value="">Nenhum servidor vinculado</option>
                        {wahaServers.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} — {s.base_url}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="wt-form-grid">
                      <div className="wt-field">
                        <label>URL dedicada do servidor (opcional)</label>
                        <input className="wt-input" placeholder="https://servidor.exemplo.com.br" value={cfgBaseUrl} onChange={(e) => setCfgBaseUrl(e.target.value)} />
                      </div>
                      <div className="wt-field">
                        <label>Nova chave de API (deixe vazio para manter)</label>
                        <input className="wt-input" type="password" placeholder="••••••••" value={cfgApiKey} onChange={(e) => setCfgApiKey(e.target.value)} />
                      </div>
                    </div>
                  </>
                )}

                {configInst.provider === 'meta' && (
                  <div className="wt-form-grid">
                    <div className="wt-field">
                      <label>ID do número de telefone</label>
                      <input className="wt-input" value={cfgPhoneId} onChange={(e) => setCfgPhoneId(e.target.value)} placeholder="Deixe vazio para manter" />
                    </div>
                    <div className="wt-field">
                      <label>Token de acesso</label>
                      <input className="wt-input" type="password" value={cfgToken} onChange={(e) => setCfgToken(e.target.value)} placeholder="Deixe vazio para manter" />
                    </div>
                  </div>
                )}

                {['evolution', 'zapi', 'uazapi'].includes(configInst.provider) && (
                  <div className="wt-form-grid">
                    <div className="wt-field">
                      <label>URL do servidor</label>
                      <input className="wt-input" value={cfgBaseUrl} onChange={(e) => setCfgBaseUrl(e.target.value)} placeholder="https://..." />
                    </div>
                    <div className="wt-field">
                      <label>Chave de API / token (deixe vazio para manter)</label>
                      <input className="wt-input" type="password" value={cfgApiKey} onChange={(e) => setCfgApiKey(e.target.value)} placeholder="••••••••" />
                    </div>
                  </div>
                )}
              </div>
              <div className="wt-modal-foot">
                <button type="button" className="wt-btn-secondary" onClick={() => setConfigInst(null)}>
                  Cancelar
                </button>
                <button type="submit" className="wt-btn-primary" disabled={submitting}>
                  {submitting ? 'Salvando...' : 'Salvar configuração'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: Cadastro e teste de servidores de conexão */}
      {showWahaServersModal && (
        <div className="wt-modal-backdrop" onClick={() => setShowWahaServersModal(false)}>
          <div className="wt-modal is-wide" onClick={(e) => e.stopPropagation()}>
            <div className="wt-modal-head">
              <h3>Servidores de conexão</h3>
              <button type="button" className="wt-btn-icon" onClick={() => setShowWahaServersModal(false)} aria-label="Fechar">
                <X size={16} />
              </button>
            </div>
            <div className="wt-modal-body">
              <p style={{ fontSize: 13, color: 'var(--tinta-2)' }}>
                Cadastre um ou mais servidores de conexão para uso complementar. As chaves de API são criptografadas no servidor e nunca expostas ao navegador.
              </p>

              {testResult && (
                <div className={`wt-alert ${testResult.ok ? 'is-success' : 'is-error'}`}>
                  <span>{sanitizeProviderTerms(testResult.msg)}</span>
                </div>
              )}

              <form onSubmit={handleCreateWahaServer} style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 14, borderRadius: 12, border: '1px solid var(--linha)', background: 'var(--rebaixo)' }}>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>Adicionar novo servidor de conexão</div>
                <div className="wt-form-grid">
                  <div className="wt-field">
                    <label>Nome do servidor *</label>
                    <input className="wt-input" placeholder="Ex.: Servidor Produção SP" value={srvName} onChange={(e) => setSrvName(e.target.value)} required />
                  </div>
                  <div className="wt-field">
                    <label>URL base *</label>
                    <input className="wt-input" placeholder="https://servidor.exemplo.com.br" value={srvUrl} onChange={(e) => setSrvUrl(e.target.value)} required />
                  </div>
                </div>
                <div className="wt-form-grid">
                  <div className="wt-field">
                    <label>Chave de API protegida</label>
                    <input className="wt-input" type="password" placeholder="••••••••" value={srvApiKey} onChange={(e) => setSrvApiKey(e.target.value)} />
                  </div>
                  <div className="wt-field">
                    <label>Capacidade (sessões simultâneas)</label>
                    <input className="wt-input" type="number" min={1} max={500} value={srvMaxSessions} onChange={(e) => setSrvMaxSessions(e.target.value)} />
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button
                    type="button"
                    className="wt-btn-secondary"
                    onClick={handleTestWahaDraft}
                    disabled={testingServerId === 'draft'}
                  >
                    {testingServerId === 'draft' ? <Loader2 size={14} className="wt-spin" /> : <Activity size={14} />} Testar conexão
                  </button>
                  <button type="submit" className="wt-btn-primary" disabled={submitting}>
                    <Plus size={14} /> Salvar servidor
                  </button>
                </div>
              </form>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontWeight: 600, fontSize: 13 }}>Servidores cadastrados ({wahaServers.length})</div>
                {wahaServers.length === 0 ? (
                  <div className="wt-log-item" style={{ color: 'var(--tinta-2)' }}>
                    Nenhum servidor de conexão cadastrado ainda.
                  </div>
                ) : (
                  wahaServers.map((s) => (
                    <div key={s.id} className="wt-server-row">
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 8 }}>
                          {s.name}
                          <span className={`wt-status-pill ${s.status === 'online' ? 'is-connected' : 'is-disconnected'}`}>
                            {s.status === 'online' ? 'No ar' : 'Fora do ar'}
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--tinta-2)', marginTop: 2 }}>
                          {s.base_url} · Capacidade: {s.active_sessions}/{s.max_sessions} · {s.hasCredentials ? 'Chave de API protegida' : 'Sem chave de API'}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="wt-btn-secondary"
                          onClick={() => handleTestRegisteredServer(s)}
                          disabled={testingServerId === s.id}
                        >
                          {testingServerId === s.id ? <Loader2 size={13} className="wt-spin" /> : <Activity size={13} />} Testar
                        </button>
                        <button type="button" className="wt-btn-icon" onClick={() => handleDeleteWahaServer(s)} title="Remover servidor">
                          <Trash2 size={14} style={{ color: 'var(--erro)' }} />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="wt-modal-foot">
              <button type="button" className="wt-btn-secondary" onClick={() => setShowWahaServersModal(false)}>
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 4: QR Code / Live Status */}
      {qrModal && (
        <div className="wt-modal-backdrop" onClick={() => setQrModal(null)}>
          <div className="wt-modal" style={{ maxWidth: 420, textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
            <div className="wt-modal-head">
              <h3>
                {qrModal.name} · {providerKindLabel(qrModal.provider)}
              </h3>
              <button type="button" className="wt-btn-icon" onClick={() => setQrModal(null)} aria-label="Fechar">
                <X size={16} />
              </button>
            </div>
            <div className="wt-modal-body" style={{ alignItems: 'center' }}>
              <span className={`wt-status-pill is-${getStatusTone(qrModal.status)}`}>
                {STATUS_LABELS_PT[qrModal.status] || qrModal.status}
              </span>
              <p style={{ fontSize: 12.5, color: 'var(--tinta-2)' }}>
                Abra o WhatsApp no celular → Aparelhos conectados → Conectar aparelho
              </p>
              {qrModal.qrDataUrl ? (
                <img
                  src={qrModal.qrDataUrl}
                  alt="WhatsApp QR Code"
                  style={{ width: 256, height: 256, borderRadius: 12, border: '1px solid var(--linha)', background: '#ffffff', padding: 8 }}
                />
              ) : (
                <div
                  style={{
                    width: '100%',
                    height: 210,
                    borderRadius: 12,
                    border: '1px dashed var(--linha-forte)',
                    background: 'var(--rebaixo)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 10,
                    color: 'var(--tinta-2)',
                    fontSize: 13,
                    padding: 16,
                  }}
                >
                  <Loader2 size={24} className="wt-spin" style={{ color: '#ff7900' }} />
                  <span>Aguardando geração do QR Code...</span>
                </div>
              )}
              {qrModal.lastError && <div style={{ fontSize: 12, color: 'var(--erro)' }}>{sanitizeProviderTerms(qrModal.lastError)}</div>}
            </div>
            <div className="wt-modal-foot">
              <button type="button" className="wt-btn-secondary" onClick={() => setQrModal(null)}>
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 5: Connection Logs */}
      {logsModal && (
        <div className="wt-modal-backdrop" onClick={() => setLogsModal(null)}>
          <div className="wt-modal" onClick={(e) => e.stopPropagation()}>
            <div className="wt-modal-head">
              <h3>Histórico de conexão — {logsModal.instance.name}</h3>
              <button type="button" className="wt-btn-icon" onClick={() => setLogsModal(null)} aria-label="Fechar">
                <X size={16} />
              </button>
            </div>
            <div className="wt-modal-body">
              {logsModal.loading ? (
                <div style={{ textAlign: 'center', padding: 24, color: 'var(--tinta-2)' }}>Carregando histórico...</div>
              ) : logsModal.logs.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 24, color: 'var(--tinta-2)' }}>Nenhum evento registrado para esta instância.</div>
              ) : (
                <div className="wt-log-list">
                  {logsModal.logs.map((l) => (
                    <div key={l.id} className="wt-log-item">
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontWeight: 600 }}>
                        <span>{l.event}</span>
                        <span style={{ color: 'var(--tinta-3)', fontWeight: 400 }}>{formatDateTime(l.created_at)}</span>
                      </div>
                      <div style={{ color: 'var(--tinta-2)', marginTop: 2 }}>
                        Status: {STATUS_LABELS_PT[l.status] || l.status}
                        {l.detail ? ` — ${sanitizeProviderTerms(l.detail)}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="wt-modal-foot">
              <button type="button" className="wt-btn-secondary" onClick={() => setLogsModal(null)}>
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
