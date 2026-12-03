import { db, getSetting, localDate, setSetting, uid } from './db.mjs';
import { queryDataJudProcess, auditLeadWebsite } from './packs.mjs';
import { attributeFromText } from './tracking.mjs';
import { applyOrderStockLifecycle, listCatalogProducts } from './catalog-v3.mjs';
import { AGENT_SKILL_INSTRUCTIONS } from './agent-skills.mjs';
import { CONNECTION_GROUPS, getDecryptedConnectionConfig } from './garimpo-system.mjs';
import { getAvailability, createMeeting } from './google-calendar.mjs';
import { generatePixCharge } from './pix.mjs';
import {
  calculateAiCost,
  checkAndReserveBudget,
  computeContextBreakdown,
  estimateTokens,
  recordAiUsage,
  releaseBudgetReservation,
} from './ai-metering.mjs';

const PROVIDER_ENDPOINTS = {
  openai: 'https://api.openai.com/v1/chat/completions',
  grok: 'https://api.x.ai/v1/chat/completions',
  deepseek: 'https://api.deepseek.com/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  ollama: 'http://127.0.0.1:11434/v1/chat/completions',
};

const PROVIDER_DEFAULT_MODELS = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-5-mini',
  gemini: 'gemini-flash-latest',
  grok: 'grok-4.3',
  deepseek: 'deepseek-chat',
  openrouter: 'openai/gpt-5-mini',
  ollama: 'llama3.2',
};

// Modelos aposentados pelos provedores: quem salvou um desses antes não pode ficar quebrado.
const RETIRED_MODELS = {
  anthropic: /^claude-(3|3-5|3-7|instant|2)(-|$)|^claude-3/i,
  gemini: /^gemini-(1\.0|1\.5|2\.0)(-|$)|^gemini-pro$/i,
  grok: /^grok-(beta|vision-beta|2|3)(-|$)/i,
};

export function upgradeModel(provider, model) {
  const m = String(model || '').trim();
  const rx = RETIRED_MODELS[provider];
  if (!m) return PROVIDER_DEFAULT_MODELS[provider] || m;
  if (rx && rx.test(m)) return PROVIDER_DEFAULT_MODELS[provider];
  return m;
}

// Família GPT-5 e o-series (raciocínio) só aceitam max_completion_tokens e temperatura padrão.
const isOpenAiReasoning = (model) => /^(gpt-5|o\d)/i.test(String(model || '').replace(/^openai\//, ''));

export function formatFriendlyAiError(rawErr, provider = '', model = '') {
  const msg = String(rawErr || '').trim();
  const l = msg.toLowerCase();
  if (!msg) return 'Não foi possível comunicar com o provedor de IA.';
  if (/incorrect api key|invalid x-api-key|invalid api key|api_key_invalid|401|unauthorized/.test(l)) {
    return `Chave de API inválida ou revogada para ${provider || 'o provedor'}. Verifique em Configurações → Conexões → IA.`;
  }
  if (/insufficient_quota|credit balance|billing|402|payment required/.test(l)) {
    return `Saldo ou cota esgotada no provedor ${provider || 'de IA'}. Confira o faturamento da sua conta.`;
  }
  if (/rate limit|429|too many requests|quota exceeded/.test(l)) {
    return `Limite de requisições atingido em ${provider || 'IA'} (HTTP 429). Tente novamente em instantes.`;
  }
  if (/model.*not found|does not exist|404|unsupported model/.test(l)) {
    return `Modelo "${model || 'selecionado'}" não encontrado ou indisponível nesta chave (${provider || 'IA'}).`;
  }
  if (/econnrefused|fetch failed|enotfound|network/.test(l)) {
    if (provider === 'ollama') {
      return 'Ollama local não respondeu em 127.0.0.1:11434. Verifique se o serviço está aberto e rodando.';
    }
    return `Falha de rede ao alcançar o servidor de ${provider || 'IA'}. Verifique internet e URL base.`;
  }
  if (/timeout|aborted/.test(l)) {
    return `Tempo limite excedido ao aguardar resposta de ${provider || 'IA'}.`;
  }
  return msg.slice(0, 220);
}

export function getConfiguredAiProviders() {
  const iaGroup = CONNECTION_GROUPS.find((g) => g.id === 'ia');
  const aiCfg = getSetting('ai_config', {});
  const store = getSetting('garimpo_connections', { active: {}, providers: {} });
  const activeConn = store?.active?.ia || (aiCfg?.apiKey ? aiCfg.provider : null) || null;
  const providers = [];

  for (const p of iaGroup?.provedores || []) {
    const dec = getDecryptedConnectionConfig('ia', p.id);
    const hasNative = aiCfg?.provider === p.id && Boolean(aiCfg?.apiKey);
    const apiKey = dec.chave || (hasNative ? aiCfg.apiKey : '');
    const baseUrl = dec.url || (aiCfg?.provider === p.id ? aiCfg.baseUrl || '' : '');
    const savedModel = dec.modelo || (aiCfg?.provider === p.id ? aiCfg.model : '') || PROVIDER_DEFAULT_MODELS[p.id] || '';
    const modelField = p.campos.find((c) => c.id === 'modelo');
    const suggestedModels = Array.isArray(modelField?.sugestoes) ? [...modelField.sugestoes] : [];
    if (savedModel && !suggestedModels.includes(savedModel)) suggestedModels.unshift(savedModel);

    const configured = p.id === 'ollama'
      ? Boolean(dec.modelo || dec.url || store?.providers?.ia?.ollama)
      : Boolean(apiKey);

    providers.push({
      id: p.id,
      name: p.nome,
      summary: p.resumo,
      configured,
      isDefault: activeConn === p.id,
      savedModel,
      models: suggestedModels.length ? suggestedModels : [PROVIDER_DEFAULT_MODELS[p.id] || 'default'],
      hasBaseUrl: Boolean(baseUrl),
      keyHint: apiKey ? `••••${apiKey.slice(-4)}` : '',
    });
  }
  return { providers, defaultProvider: activeConn };
}

export function resolveConsultAiConfig(override = null) {
  const pref = getSetting('consult_ai_preference', null);
  const { providers, defaultProvider } = getConfiguredAiProviders();
  const configuredMap = new Map(providers.filter((p) => p.configured).map((p) => [p.id, p]));

  const requestedMode = override?.mode || pref?.mode || (configuredMap.size > 0 ? 'llm' : 'local');
  if (requestedMode === 'local') {
    return { mode: 'local', effectiveMode: 'local', provider: null, model: null, apiKey: '', baseUrl: '', configured: false };
  }

  const chosenProvider =
    override?.provider ||
    (pref?.provider && configuredMap.has(pref.provider) ? pref.provider : null) ||
    (defaultProvider && configuredMap.has(defaultProvider) ? defaultProvider : null) ||
    Array.from(configuredMap.keys())[0] ||
    null;

  if (!chosenProvider || !configuredMap.has(chosenProvider)) {
    return {
      mode: requestedMode,
      effectiveMode: 'local',
      provider: chosenProvider,
      model: null,
      apiKey: '',
      baseUrl: '',
      configured: false,
      reason: 'Nenhum provedor de IA configurado em Configurações → Conexões.',
    };
  }

  const dec = getDecryptedConnectionConfig('ia', chosenProvider);
  const aiCfg = getSetting('ai_config', {});
  const apiKey = dec.chave || (aiCfg.provider === chosenProvider ? aiCfg.apiKey || '' : '');
  const baseUrl = dec.url || (aiCfg.provider === chosenProvider ? aiCfg.baseUrl || '' : '');
  const model =
    String(override?.model || pref?.model || dec.modelo || (aiCfg.provider === chosenProvider ? aiCfg.model : '') || PROVIDER_DEFAULT_MODELS[chosenProvider] || '').trim();

  return {
    mode: 'llm',
    effectiveMode: 'llm',
    provider: chosenProvider,
    model,
    apiKey,
    baseUrl,
    configured: true,
    providerName: configuredMap.get(chosenProvider)?.name || chosenProvider,
  };
}

export function getConsultAiStatus() {
  const { providers, defaultProvider } = getConfiguredAiProviders();
  const pref = getSetting('consult_ai_preference', null);
  const resolved = resolveConsultAiConfig();
  return {
    mode: resolved.effectiveMode,
    requestedMode: pref?.mode || resolved.effectiveMode,
    provider: resolved.provider,
    providerName: resolved.providerName || null,
    model: resolved.model,
    configuredCount: providers.filter((p) => p.configured).length,
    defaultProvider,
    lastTest: pref?.lastTest || null,
    providers,
  };
}

export function setConsultAiPreference({ mode, provider, model } = {}) {
  const cur = getSetting('consult_ai_preference', {});
  const cleanMode = mode === 'local' ? 'local' : 'llm';
  if (cleanMode === 'local') {
    const next = { ...cur, mode: 'local', updatedAt: new Date().toISOString() };
    setSetting('consult_ai_preference', next);
    return { ok: true, status: getConsultAiStatus() };
  }

  const { providers } = getConfiguredAiProviders();
  const target = providers.find((p) => p.id === provider) || providers.find((p) => p.configured);
  if (!target || !target.configured) {
    return {
      ok: false,
      error: 'Configure primeiro uma chave de IA em Configurações → Conexões → IA.',
      status: getConsultAiStatus(),
    };
  }

  const nextModel = String(model || target.savedModel || PROVIDER_DEFAULT_MODELS[target.id] || '').trim();
  const next = {
    ...cur,
    mode: 'llm',
    provider: target.id,
    model: nextModel,
    updatedAt: new Date().toISOString(),
  };
  setSetting('consult_ai_preference', next);
  return { ok: true, status: getConsultAiStatus() };
}

export async function testConsultAiConnection({ provider = null, model = null, fetchImpl = fetch } = {}) {
  const { providers } = getConfiguredAiProviders();
  const resolved = provider
    ? resolveConsultAiConfig({ mode: 'llm', provider, model })
    : resolveConsultAiConfig({ mode: 'llm', model });

  if (!resolved.configured || !resolved.provider) {
    return {
      ok: false,
      error: 'Provedor de IA não configurado. Salve sua chave em Configurações → Conexões → IA.',
      provider: provider || null,
      model: model || null,
    };
  }

  const started = Date.now();
  const out = await callBYOK({
    system: 'Responda apenas: OK.',
    messages: [{ role: 'user', content: 'Teste de conexão ZapFlow.' }],
    maxTokens: 20,
    temperature: 0,
    signal: AbortSignal.timeout(15000),
    fetchImpl,
    providerOverride: resolved.provider,
    modelOverride: resolved.model,
    apiKeyOverride: resolved.apiKey,
    baseUrlOverride: resolved.baseUrl,
    telemetry: {
      module: 'consult',
      feature: 'connection_test',
    },
  });

  const latencyMs = Date.now() - started;
  const friendlyError = out.ok ? null : formatFriendlyAiError(out.error || (out.noKey ? 'Chave não configurada' : ''), resolved.provider, resolved.model);

  const cur = getSetting('consult_ai_preference', {});
  setSetting('consult_ai_preference', {
    ...cur,
    lastTest: {
      ok: Boolean(out.ok),
      provider: resolved.provider,
      model: resolved.model,
      latencyMs,
      error: friendlyError,
      checkedAt: new Date().toISOString(),
    },
  });

  const provName = providers.find((p) => p.id === resolved.provider)?.name || resolved.provider;
  return {
    ok: Boolean(out.ok),
    provider: resolved.provider,
    providerName: provName,
    model: resolved.model,
    latencyMs,
    reply: out.ok ? String(out.text || 'OK').trim().slice(0, 80) : '',
    message: out.ok ? `${provName} (${resolved.model}) respondeu em ${latencyMs}ms.` : undefined,
    error: friendlyError || undefined,
    telemetry: out.telemetry || null,
  };
}

export async function callBYOK({
  system,
  messages,
  maxTokens = 700,
  temperature = 0.5,
  signal,
  telemetry = {},
  maxRetries = 0,
  fetchImpl = fetch,
  providerOverride = null,
  modelOverride = null,
  apiKeyOverride = null,
  baseUrlOverride = null,
}) {
  const cfg = getSetting('ai_config', {});
  const provider = String(providerOverride || cfg.provider || 'openai').toLowerCase();
  const decConn = providerOverride ? getDecryptedConnectionConfig('ia', provider) : {};
  const apiKey = String(
    apiKeyOverride !== null
      ? apiKeyOverride
      : providerOverride
        ? decConn.chave || (cfg.provider === provider ? cfg.apiKey || '' : '')
        : cfg.apiKey || ''
  ).trim();
  const baseUrl = String(
    baseUrlOverride !== null
      ? baseUrlOverride
      : providerOverride
        ? decConn.url || (cfg.provider === provider ? cfg.baseUrl || '' : '')
        : cfg.baseUrl || ''
  ).trim();
  const model = upgradeModel(provider,
    String(modelOverride || decConn.modelo || (cfg.provider === provider ? cfg.model : '') || '').trim() ||
    PROVIDER_DEFAULT_MODELS[provider] ||
    'gpt-5-mini');

  if (!apiKey && provider !== 'ollama') {
    return { ok: false, noKey: true, text: '' };
  }

  const executionId = telemetry.executionId || uid('aiexec');
  const ctxParts = telemetry.contextParts || {
    system: system || '',
    history: Array.isArray(messages) ? messages.slice(0, -1).map((m) => m.content || '').join('\n') : '',
    user: Array.isArray(messages) && messages.length ? messages[messages.length - 1]?.content || '' : '',
  };
  const estimatedIn = estimateTokens(system || '') + estimateTokens(Array.isArray(messages) ? messages.map((m) => m.content || '').join('\n') : '');
  const preCost = calculateAiCost({
    provider,
    model,
    inputTokens: estimatedIn,
    outputTokens: Math.min(maxTokens, 300),
  });

  // Checagem de orçamento / limites com reserva concorrente
  const budgetCheck = checkAndReserveBudget({
    module: telemetry.module || 'general',
    provider,
    model,
    agentId: telemetry.agentId || null,
    agentName: telemetry.agentName || null,
    projectId: telemetry.projectId || null,
    estimatedBrlMicro: preCost.estimatedCostBrlMicro || 0,
  });

  if (!budgetCheck.allowed) {
    recordAiUsage({
      executionId,
      provider,
      requestedModel: model,
      usedModel: model,
      module: telemetry.module || 'general',
      feature: telemetry.feature || 'completion',
      agentId: telemetry.agentId || null,
      agentName: telemetry.agentName || null,
      contactId: telemetry.contactId || null,
      conversationId: telemetry.conversationId || null,
      projectId: telemetry.projectId || null,
      investigationId: telemetry.investigationId || null,
      status: 'blocked_budget',
      errorMessage: budgetCheck.warnings[0] || 'Orçamento excedido.',
      contextBreakdown: computeContextBreakdown(ctxParts),
      toolsUsed: telemetry.toolsUsed || [],
      roundsCount: telemetry.roundsCount || 1,
    });
    return {
      ok: false,
      budgetBlocked: true,
      blockedBy: budgetCheck.blockedBy,
      error: budgetCheck.warnings[0] || 'Orçamento configurado atingido.',
      text: '',
    };
  }

  const startedAt = Date.now();
  let attempt = 0;
  let lastError = '';
  const attemptsLimit = Math.max(0, Math.min(3, Number(maxRetries) || 0));

  try {
    while (attempt <= attemptsLimit) {
      try {
        let text = '';
        let usedModel = model;
        let externalCallId = null;
        let inputTokens = 0;
        let outputTokens = 0;
        let cacheReadTokens = 0;
        let cacheWriteTokens = 0;
        let reasoningTokens = 0;
        let confirmedCostOrig = null;
        let confirmedCurrency = null;
        let cacheIncludedInInput = provider !== 'anthropic';

        if (provider === 'anthropic') {
          const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            signal,
            headers: {
              'x-api-key': apiKey,
              'anthropic-version': '2023-06-01',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model,
              max_tokens: maxTokens,
              system,
              messages: messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })),
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error?.message || `Anthropic HTTP ${res.status}`);
          text = (data?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
          usedModel = data?.model || model;
          externalCallId = data?.id || null;
          inputTokens = Number(data?.usage?.input_tokens || 0);
          outputTokens = Number(data?.usage?.output_tokens || 0);
          cacheReadTokens = Number(data?.usage?.cache_read_input_tokens || 0);
          cacheWriteTokens = Number(data?.usage?.cache_creation_input_tokens || 0);
          cacheIncludedInInput = false;
        } else if (provider === 'gemini') {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
          const res = await fetchImpl(url, {
            method: 'POST',
            signal,
            // Chave no header (x-goog-api-key), não na URL, para não vazar em logs.
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: system }] },
              contents: messages.map((m) => ({
                role: m.role === 'assistant' ? 'model' : 'user',
                parts: [{ text: m.content }],
              })),
              generationConfig: { temperature, maxOutputTokens: maxTokens },
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error?.message || `Gemini HTTP ${res.status}`);
          text = (data?.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
          usedModel = data?.modelVersion || model;
          externalCallId = data?.responseId || null;
          inputTokens = Number(data?.usageMetadata?.promptTokenCount || 0);
          outputTokens = Number(data?.usageMetadata?.candidatesTokenCount || 0);
          cacheReadTokens = Number(data?.usageMetadata?.cachedContentTokenCount || 0);
          reasoningTokens = Number(data?.usageMetadata?.thoughtsTokenCount || 0);
        } else {
          // OpenAI-compatible (OpenAI, Grok/xAI, DeepSeek, OpenRouter, Ollama, custom baseUrl)
          let endpoint = baseUrl || PROVIDER_ENDPOINTS[provider] || PROVIDER_ENDPOINTS.openai;
          if (baseUrl && !/\/chat\/completions\/?$/i.test(baseUrl)) {
            endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
          }
          const headers = { 'Content-Type': 'application/json' };
          if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
          const res = await fetchImpl(endpoint, {
            method: 'POST',
            signal,
            headers,
            body: JSON.stringify({
              model,
              ...(isOpenAiReasoning(model)
                ? { max_completion_tokens: Math.max(maxTokens, 2048) }
                : { temperature, max_tokens: maxTokens }),
              messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages],
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error?.message || `${provider} HTTP ${res.status}`);
          text = data?.choices?.[0]?.message?.content || '';
          usedModel = data?.model || model;
          externalCallId = data?.id || null;
          inputTokens = Number(data?.usage?.prompt_tokens || 0);
          outputTokens = Number(data?.usage?.completion_tokens || 0);
          cacheReadTokens = Number(data?.usage?.prompt_tokens_details?.cached_tokens || 0);
          reasoningTokens = Number(data?.usage?.completion_tokens_details?.reasoning_tokens || 0);
          if (data?.usage?.cost !== undefined && data?.usage?.cost !== null) {
            confirmedCostOrig = Number(data.usage.cost);
            confirmedCurrency = 'USD';
          }
        }

        const ctxBreakdown = computeContextBreakdown({ ...ctxParts, output: text });
        const recorded = recordAiUsage({
          executionId,
          provider,
          requestedModel: model,
          usedModel,
          module: telemetry.module || 'general',
          feature: telemetry.feature || 'completion',
          agentId: telemetry.agentId || null,
          agentName: telemetry.agentName || null,
          contactId: telemetry.contactId || null,
          conversationId: telemetry.conversationId || null,
          projectId: telemetry.projectId || null,
          investigationId: telemetry.investigationId || null,
          externalCallId,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          reasoningTokens,
          cacheIncludedInInput,
          confirmedCostOrig,
          confirmedCurrency,
          callsCount: attempt + 1,
          latencyMs: Date.now() - startedAt,
          status: 'ok',
          retryCount: attempt,
          contextBreakdown: ctxBreakdown,
          toolsUsed: telemetry.toolsUsed || [],
          roundsCount: telemetry.roundsCount || 1,
        });

        return {
          ok: true,
          text,
          usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens },
          telemetry: recorded,
          budgetWarnings: budgetCheck.warnings,
        };
      } catch (err) {
        lastError = err?.message || String(err);
        if (attempt < attemptsLimit) {
          attempt += 1;
          continue;
        }
        recordAiUsage({
          executionId,
          provider,
          requestedModel: model,
          usedModel: model,
          module: telemetry.module || 'general',
          feature: telemetry.feature || 'completion',
          agentId: telemetry.agentId || null,
          agentName: telemetry.agentName || null,
          contactId: telemetry.contactId || null,
          conversationId: telemetry.conversationId || null,
          projectId: telemetry.projectId || null,
          investigationId: telemetry.investigationId || null,
          callsCount: attempt + 1,
          latencyMs: Date.now() - startedAt,
          status: 'error',
          retryCount: attempt,
          errorMessage: lastError,
          contextBreakdown: computeContextBreakdown(ctxParts),
          toolsUsed: telemetry.toolsUsed || [],
          roundsCount: telemetry.roundsCount || 1,
        });
        return { ok: false, error: lastError, text: '' };
      }
    }
    return { ok: false, error: lastError || 'Falha desconhecida', text: '' };
  } finally {
    for (const rid of budgetCheck.reservationIds || []) releaseBudgetReservation(rid);
  }
}

function normText(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function parseJsonSafe(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function hydrateAgent(row) {
  if (!row) return null;
  const tools = parseJsonSafe(row.tools_json, []);
  const skills = parseJsonSafe(row.skills_json, []);
  const config = parseJsonSafe(row.config_json, {});
  const autonomy = {
    canUpdateDossier: true,
    canAdvanceStage: true,
    canSchedule:
      tools.includes('schedule_meeting') ||
      tools.includes('schedule_meet') ||
      skills.includes('agenda') ||
      skills.includes('agendamento-autonomo'),
    canCreateOrder: tools.includes('create_order') || skills.includes('pedido-delivery-carrinho'),
    canCreateProposal: tools.includes('create_proposal') || skills.includes('proposta'),
    canGeneratePix: tools.includes('generate_pix') || skills.includes('cobranca-pix-autonoma'),
    canLookupPack: tools.includes('datajud_lookup') || row.niche?.startsWith('advoc'),
    handoffOnEmergency: true,
    ...(config?.autonomy && typeof config.autonomy === 'object' ? config.autonomy : {}),
  };
  const triggers = Array.isArray(config?.triggers) ? config.triggers : [];
  return { ...row, tools, skills, config, autonomy, triggers };
}

export function selectAgentForMessage(rawAgents, contact, dossier, text, { cnjMatch = null } = {}) {
  const agents = (rawAgents || []).map(hydrateAgent).filter(Boolean);
  if (!agents.length) return { chosenAgent: null, routeReason: 'none' };

  if (cnjMatch) {
    const legal =
      agents.find((a) => /^advogad|^advocacia/i.test(a.niche || '') || a.tools.includes('datajud_lookup')) ||
      null;
    if (legal) return { chosenAgent: legal, routeReason: 'cnj_match' };
  }

  const normalized = normText(text);
  let bestAgent = null;
  let bestScore = 0;

  for (const agent of agents) {
    let score = 0;
    for (const trig of agent.triggers) {
      const nt = normText(trig).trim();
      if (nt && normalized.includes(nt)) score += 3;
    }
    const nicheTokens = normText(`${agent.niche || ''} ${agent.config?.subArea || ''}`)
      .split(/[\s\-_/]+/)
      .filter((t) => t.length >= 4 && t !== 'geral' && t !== 'niche');
    for (const tok of nicheTokens) {
      if (normalized.includes(tok)) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      bestAgent = agent;
    }
  }

  if (bestAgent && bestScore > 0) {
    return { chosenAgent: bestAgent, routeReason: 'trigger_match' };
  }

  if (dossier?.assignedAgentId) {
    const pinned = agents.find((a) => a.id === dossier.assignedAgentId);
    if (pinned) return { chosenAgent: pinned, routeReason: 'pinned_specialist' };
  }

  if (contact?.niche && contact.niche !== 'geral') {
    const byNiche = agents.find((a) => a.niche === contact.niche);
    if (byNiche) return { chosenAgent: byNiche, routeReason: 'contact_niche' };
  }

  const singleNiche = agents.filter((a) => a.role === 'niche');
  if (/pre[çc]o|valor|proposta|quanto custa|or[çc]amento/i.test(text)) {
    const closer = agents.find((a) => a.role === 'closer');
    if (closer) return { chosenAgent: closer, routeReason: 'price_closer' };
  }

  if (singleNiche.length === 1 && !agents.some((a) => a.id === 'ag_sdr' && a.active)) {
    return { chosenAgent: singleNiche[0], routeReason: 'sole_specialist' };
  }

  const sdr = agents.find((a) => a.role === 'sdr');
  if (sdr) return { chosenAgent: sdr, routeReason: 'default_sdr' };
  return { chosenAgent: singleNiche[0] || agents[0], routeReason: 'first_active' };
}

function buildCompanyContextText() {
  const companyProfile = getSetting('company_profile', null);
  if (!companyProfile || typeof companyProfile !== 'object') return '';
  const lines = [];
  if (companyProfile.companyName) lines.push(`Empresa: ${companyProfile.companyName}${companyProfile.segment ? ` (${companyProfile.segment})` : ''}`);
  if (companyProfile.whatWeDo) lines.push(`O que fazemos: ${companyProfile.whatWeDo}`);
  if (companyProfile.whoWeServe) lines.push(`Para quem resolvemos (ICP): ${companyProfile.whoWeServe}`);
  if (companyProfile.differentials) lines.push(`Diferenciais reais: ${companyProfile.differentials}`);
  if (companyProfile.toneOfVoice) lines.push(`Tom de voz obrigatório: ${companyProfile.toneOfVoice}`);
  if (companyProfile.businessHours) lines.push(`Horário comercial: ${companyProfile.businessHours}`);
  if (companyProfile.serviceRules) lines.push(`Regras de atendimento: ${companyProfile.serviceRules}`);
  if (Array.isArray(companyProfile.blacklist) && companyProfile.blacklist.length) {
    lines.push(`LISTA NEGRA (NUNCA abordar, mencionar ou atender fora da política): ${companyProfile.blacklist.join(', ')}`);
  }
  if (Array.isArray(companyProfile.forbiddenJargon) && companyProfile.forbiddenJargon.length) {
    lines.push(`JARGÕES E PALAVRAS PROIBIDAS (NUNCA usar na resposta): ${companyProfile.forbiddenJargon.join(', ')}`);
  }
  return lines.length ? `\n\nIDENTIDADE E REGRAS DA EMPRESA:\n${lines.join('\n')}` : '';
}

function buildCatalogSummary(products) {
  return (products || [])
    .filter((p) => p.item_type !== 'raw_material')
    .map((p) => {
      const availLabel =
        p.availability === 'paused'
          ? 'INDISPONÍVEL (pausado)'
          : p.production_capacity
            ? p.production_capacity.unlimited
              ? 'disponível'
              : `${p.production_capacity.producibleUnits} un. produzíveis`
            : !p.track_stock
              ? 'disponível (serviço/digital)'
              : (p.available_stock ?? 0) > 0
                ? `${p.available_stock} ${p.unit} disponíveis`
                : 'SEM ESTOQUE (NÃO OFERECER)';
      const varLabel =
        Array.isArray(p.variants) && p.variants.length > 0
          ? ` | variações: ${p.variants.filter((v) => v.active !== false).map((v) => `${v.name} R$ ${v.price}`).join(', ')}`
          : '';
      return `- [${p.id}] ${p.name} [${p.category}] · R$ ${p.price}/${p.unit} · ${availLabel}${varLabel}: ${p.description}`;
    })
    .join('\n');
}

async function fetchAvailabilityPreview(autonomy) {
  if (!autonomy?.canSchedule) return '';
  try {
    const todayIso = localDate();
    const days = [0, 1, 2].map((offset) => {
      const base = new Date(Date.parse(`${todayIso}T12:00:00Z`) + offset * 86400000);
      return base.toISOString().slice(0, 10);
    });
    const parts = [];
    for (const d of days) {
      const av = await getAvailability({ date: d, actor: 'agent' }).catch(() => null);
      if (!av?.ok) continue;
      const free = (av.slots || []).filter((s) => s.available).slice(0, 6).map((s) => s.time);
      if (free.length) parts.push(`${d}: ${free.join(', ')}`);
    }
    return parts.length ? parts.join(' | ') : '';
  } catch {
    return '';
  }
}

async function lookupCepInsight(text, autonomy) {
  if (process.env.NODE_ENV === 'test' || !autonomy?.canLookupPack) return '';
  const m = String(text || '').match(/\b(\d{5})-?(\d{3})\b/);
  if (!m) return '';
  const cep = `${m[1]}${m[2]}`;
  try {
    const res = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return '';
    const data = await res.json();
    if (data?.erro) return `[ViaCEP ${cep}] CEP não encontrado.`;
    const street = [data.logradouro, data.bairro].filter(Boolean).join(', ');
    return `[ViaCEP ${cep}] ${street ? `${street} · ` : ''}${data.localidade}/${data.uf}`;
  } catch {
    return '';
  }
}

export function extractActionsFromReply(rawText) {
  const src = String(rawText || '');
  const match = src.match(/<actions>\s*([\s\S]*?)\s*<\/actions>/i);
  let actions = [];
  if (match && match[1]) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (Array.isArray(parsed)) actions = parsed.filter((a) => a && typeof a === 'object' && typeof a.type === 'string');
    } catch {}
  }
  const cleanText = src
    .replace(/<actions>[\s\S]*?<\/actions>/gi, '')
    .replace(/<actions>[\s\S]*$/gi, '')
    .trim();
  return { cleanText, actions };
}

function buildAutonomousDirective(autonomy, { hasPixKey, availabilityText }) {
  const allowed = [];
  if (autonomy.canUpdateDossier) {
    allowed.push('{"type":"update_dossier","fields":{"pain":"...","urgency":"alta|media|baixa","budget":"...","nextStep":"...","city":"...","email":"...","doc":"...","summary":"...","tags":["..."],"custom":{}}}');
  }
  if (autonomy.canAdvanceStage) {
    allowed.push('{"type":"advance_stage","stage":"novo|qualificacao|proposta|reuniao|fechado"}');
  }
  if (autonomy.canSchedule) {
    allowed.push('{"type":"schedule_meeting","title":"...","scheduled_at":"YYYY-MM-DDTHH:MM:00","duration_minutes":30,"notes":"..."} (SOMENTE quando o cliente confirmar dia e horário dentre os disponíveis)');
  }
  if (autonomy.canCreateOrder) {
    allowed.push('{"type":"create_order","product_id":"ID_DO_CATALOGO_SE_HOUVER","item_name":"...","quantity":1,"total_amount":0,"notes":"Endereço, observações e forma de pagamento"} (SOMENTE após o cliente confirmar o pedido)');
  }
  if (autonomy.canCreateProposal) {
    allowed.push('{"type":"create_proposal","product_id":"ID_DO_CATALOGO_OPCIONAL"}');
  }
  if (autonomy.canGeneratePix && hasPixKey) {
    allowed.push('{"type":"generate_pix","amount":0,"description":"..."} (SOMENTE com valor confirmado e pedido do cliente)');
  }
  if (autonomy.handoffOnEmergency) {
    allowed.push('{"type":"handoff_human","reason":"..."} (quando pedir atendente humano, houver emergência clínica/criminal/urgência crítica ou caso fora da alçada)');
  }

  if (!allowed.length) return '';
  return `
EXECUÇÃO AUTÔNOMA NO CRM (INVISÍVEL AO CLIENTE):
${availabilityText ? `Horários livres reais na Agenda (use SOMENTE estes ao propor horário): ${availabilityText}\n` : ''}Após redigir sua mensagem curta para o WhatsApp, se houver dados novos ou ação confirmada pelo cliente, anexe no FINAL da resposta um bloco JSON exatamente no formato:
<actions>[...]</actions>
Ações habilitadas para você:
- ${allowed.join('\n- ')}
NUNCA mencione "<actions>", JSON ou sistemas internos na mensagem do cliente.`;
}

async function executeAutonomousActions({ actions, contact, chosenAgent, autonomy, products, dryRun = false }) {
  const executed = [];
  let generatedPix = null;
  const gcalAuto = getSetting('google_calendar_config', {})?.automation || {};
  const todayIso = localDate();

  for (const act of actions.slice(0, 6)) {
    const type = String(act?.type || '').trim();
    if (!type) continue;

    if (dryRun) {
      executed.push({ type, status: 'simulated', payload: act });
      continue;
    }

    if (type === 'update_dossier' && autonomy.canUpdateDossier) {
      const fields = act.fields && typeof act.fields === 'object' ? act.fields : act;
      const curDossier = parseJsonSafe(contact.dossier_json, {});
      const nextTags = Array.isArray(fields.tags)
        ? [...new Set([...(Array.isArray(curDossier.tags) ? curDossier.tags : []), ...fields.tags.map(String)])]
        : curDossier.tags;
      const merged = {
        ...curDossier,
        ...(fields.summary ? { summary: String(fields.summary).slice(0, 320) } : {}),
        ...(fields.pain ? { pain: String(fields.pain).slice(0, 220) } : {}),
        ...(fields.urgency ? { urgency: String(fields.urgency).slice(0, 40) } : {}),
        ...(fields.budget ? { budget: String(fields.budget).slice(0, 80) } : {}),
        ...(fields.nextStep ? { nextStep: String(fields.nextStep).slice(0, 180) } : {}),
        ...(fields.custom && typeof fields.custom === 'object' ? { custom: { ...(curDossier.custom || {}), ...fields.custom } } : {}),
        ...(nextTags ? { tags: nextTags } : {}),
        updatedAt: new Date().toISOString(),
      };
      contact.dossier_json = JSON.stringify(merged);
      db.prepare(
        `UPDATE contacts SET
          dossier_json = ?,
          city = COALESCE(NULLIF(?, ''), city),
          email = COALESCE(NULLIF(?, ''), email),
          doc = COALESCE(NULLIF(?, ''), doc)
         WHERE id = ?`
      ).run(
        contact.dossier_json,
        String(fields.city || '').trim(),
        String(fields.email || '').trim(),
        String(fields.doc || '').trim(),
        contact.id
      );
      executed.push({ type, status: 'ok' });
    } else if (type === 'advance_stage' && autonomy.canAdvanceStage) {
      const allowedStages = (getSetting('commercial_stages', []) || []).map((s) => s.id);
      const validSet = new Set(allowedStages.length ? allowedStages : ['novo', 'qualificacao', 'proposta', 'reuniao', 'fechado']);
      const nextStage = String(act.stage || '').trim();
      if (validSet.has(nextStage) && nextStage !== contact.stage) {
        db.prepare('UPDATE contacts SET stage = ?, updated_at = ? WHERE id = ?').run(nextStage, new Date().toISOString(), contact.id);
        contact.stage = nextStage;
        executed.push({ type, status: 'ok', stage: nextStage });
      }
    } else if (type === 'schedule_meeting' && autonomy.canSchedule) {
      if (gcalAuto.allowAgentsSchedule === false) {
        executed.push({ type, status: 'blocked', reason: 'Agendamento automático por agentes desativado.' });
        continue;
      }
      const scheduledAt = String(act.scheduled_at || '').trim();
      if (!scheduledAt) continue;
      try {
        const resMtg = await createMeeting(
          {
            contact_id: contact.id,
            agent_id: chosenAgent?.id || null,
            title: String(act.title || `Atendimento · ${contact.name}`).slice(0, 120),
            scheduled_at: scheduledAt.length === 16 ? `${scheduledAt}:00` : scheduledAt,
            duration_minutes: Number(act.duration_minutes) || 30,
            notes: String(act.notes || `Agendado automaticamente por ${chosenAgent?.name || 'Agente IA'}`).slice(0, 400),
          },
          { actor: 'agent' }
        );
        if (resMtg?.ok && resMtg.meeting) {
          db.prepare("UPDATE contacts SET stage = 'reuniao', updated_at = ? WHERE id = ?").run(new Date().toISOString(), contact.id);
          executed.push({
            type,
            status: 'ok',
            meetingId: resMtg.meeting.id,
            scheduled_at: resMtg.meeting.scheduled_at,
            meet_url: resMtg.meeting.meet_url || '',
          });
        }
      } catch (err) {
        executed.push({ type, status: 'error', reason: err?.message || 'Falha ao agendar' });
      }
    } else if (type === 'create_order' && autonomy.canCreateOrder) {
      const qty = Math.max(1, Number(act.quantity || 1));
      const matchedProd =
        (act.product_id ? products.find((p) => p.id === act.product_id) : null) ||
        products.find((p) => normText(p.name) === normText(act.item_name || '')) ||
        null;
      const itemName = String(act.item_name || matchedProd?.name || 'Pedido WhatsApp').slice(0, 140);
      const amount = Number(act.total_amount) > 0 ? Number(act.total_amount) : matchedProd ? Number(matchedProd.price) * qty : 0;
      const orderId = uid('ord');
      const now = new Date().toISOString();
      try {
        db.exec('BEGIN');
        db.prepare(
          'INSERT INTO orders (id, contact_id, customer_name, product_id, item_name, quantity, total_amount, op_stage, notes, stock_state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(orderId, contact.id, contact.name, matchedProd?.id || null, itemName, qty, amount, 'recebido', String(act.notes || '').slice(0, 400), 'none', now);
        if (matchedProd?.id) {
          const inserted = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
          applyOrderStockLifecycle(inserted, 'created', { actor: 'agent', skipTransaction: true });
        }
        db.prepare("UPDATE contacts SET stage = 'fechado', deal_value = CASE WHEN ? > 0 THEN ? ELSE deal_value END, updated_at = ? WHERE id = ?").run(
          amount,
          amount,
          now,
          contact.id
        );
        db.exec('COMMIT');
        executed.push({ type, status: 'ok', orderId, itemName, totalAmount: amount });
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        executed.push({ type, status: 'error', reason: err?.message || 'Falha ao registrar pedido' });
      }
    } else if (type === 'create_proposal' && autonomy.canCreateProposal) {
      try {
        const prop = await generateProposalForContact(contact.id, act.product_id || null);
        executed.push({ type, status: 'ok', proposalId: prop?.id, amount: prop?.amount });
      } catch (err) {
        executed.push({ type, status: 'error', reason: err?.message || 'Falha ao gerar proposta' });
      }
    } else if (type === 'generate_pix' && autonomy.canGeneratePix) {
      const pixCfg = getSetting('pix_config', {});
      const amount = Number(act.amount || 0);
      if (pixCfg?.key && amount > 0) {
        const pix = await generatePixCharge({
          key: pixCfg.key,
          merchantName: pixCfg.merchantName || 'ZAPFLOW',
          city: pixCfg.city || 'SAO PAULO',
          amount,
          description: String(act.description || `Pedido ${contact.name}`).slice(0, 40),
        });
        if (pix.ok) {
          generatedPix = pix;
          executed.push({ type, status: 'ok', amount: pix.amount, txid: pix.txid });
        } else {
          executed.push({ type, status: 'error', reason: pix.error });
        }
      }
    } else if (type === 'handoff_human') {
      const reason = String(act.reason || 'Solicitado encaminhamento para atendente humano').slice(0, 200);
      const pauseHours = Number(getSetting('auto_reply_rules', {})?.humanPauseHours ?? 12) || 12;
      const until = new Date(Date.now() + pauseHours * 3600_000).toISOString();
      const curDossier = parseJsonSafe(contact.dossier_json, {});
      const nextTags = [...new Set([...(Array.isArray(curDossier.tags) ? curDossier.tags : []), 'aguardando_humano'])];
      db.prepare('UPDATE contacts SET ai_paused_until = ?, dossier_json = ?, updated_at = ? WHERE id = ?').run(
        until,
        JSON.stringify({ ...curDossier, handoffReason: reason, tags: nextTags, updatedAt: new Date().toISOString() }),
        new Date().toISOString(),
        contact.id
      );
      db.prepare(
        "INSERT INTO messages (id, contact_id, sender, agent_name, body, meta_json, created_at) VALUES (?, ?, 'system', 'Handoff', ?, ?, ?)"
      ).run(uid('msg'), contact.id, `Atendimento transferido para humano (${chosenAgent?.name || 'Agente'}): ${reason}`, JSON.stringify({ handoff: true, reason, date: todayIso }), new Date().toISOString());
      executed.push({ type, status: 'ok', reason, pausedUntil: until });
    }
  }

  return { executed, generatedPix };
}

// live = mensagem real de um cliente no WhatsApp. Os lembretes de configuração ("conecte sua chave")
// só aparecem no simulador: no WhatsApp eles chegariam ao cliente final.
export async function processIncomingMessage(contactId, text, { live = false } = {}) {
  const contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);
  if (!contact) return null;
  try { attributeFromText(contactId, text); } catch {}

  const products = listCatalogProducts();
  const agents = db.prepare('SELECT * FROM agents WHERE active = 1 ORDER BY created_at ASC').all();
  const history = db
    .prepare('SELECT sender, body FROM messages WHERE contact_id = ? ORDER BY created_at DESC LIMIT 12')
    .all(contactId)
    .reverse();

  const dossier = parseJsonSafe(contact.dossier_json, {});
  const cnjMatch = text.match(/\d{7}-?\d{2}\.?\d{4}\.?\d\.?\d{2}\.?\d{4}/);
  const urlMatch = text.match(/https?:\/\/[^\s]+/i);

  const { chosenAgent, routeReason } = selectAgentForMessage(agents, contact, dossier, text, { cnjMatch });
  const autonomy = chosenAgent?.autonomy || {
    canUpdateDossier: true,
    canAdvanceStage: true,
    canSchedule: false,
    canCreateOrder: false,
    canCreateProposal: false,
    canGeneratePix: false,
    canLookupPack: false,
    handoffOnEmergency: true,
  };

  // Detect niche super-power triggers automatically (CNJ number, Website URL, ViaCEP)
  let packInsight = '';
  if (cnjMatch) {
    const dj = await queryDataJudProcess(cnjMatch[0]);
    if (dj.ok) {
      packInsight = `[DataJud CNJ · ${dj.tribunal}] Classe: ${dj.classe}. Órgão: ${dj.orgaoJulgador}. ${dj.resumoCliente}`;
    } else {
      packInsight = `[DataJud CNJ] ${dj.error}`;
    }
  } else if (urlMatch) {
    const audit = await auditLeadWebsite(urlMatch[0]);
    if (audit.ok) {
      packInsight = `[Auditoria de Site] ${audit.pitchHook}`;
    }
  } else {
    packInsight = await lookupCepInsight(text, autonomy);
  }

  const catalogSummary = buildCatalogSummary(products);
  const companyContextText = buildCompanyContextText();
  const agentPromptText = chosenAgent?.system_prompt || 'Você é um assistente comercial consultivo no WhatsApp.';
  let skillPromptText = '';
  try {
    const skillIds = chosenAgent?.skills || parseJsonSafe(chosenAgent?.skills_json, []);
    const storedSkills = getSetting('agent_skills_imported', []);
    const importedSkills = Array.isArray(storedSkills) ? storedSkills : [];
    skillPromptText = skillIds.map((id) => {
      const imported = importedSkills.find((skill) => skill.id === id);
      const instructions = AGENT_SKILL_INSTRUCTIONS[id] || imported?.instructions;
      return instructions ? `\n\nSkill ${id}: ${instructions}` : '';
    }).join('');
  } catch {}

  const availabilityText = await fetchAvailabilityPreview(autonomy);
  const hasPixKey = Boolean(getSetting('pix_config', {})?.key);
  const autonomousDirective = buildAutonomousDirective(autonomy, { hasPixKey, availabilityText });

  const crmText = `Catálogo:\n${catalogSummary}\nDossiê:\n${JSON.stringify(dossier)}`;
  const systemPrompt = `${agentPromptText}${companyContextText}${skillPromptText}
Responda em português do Brasil, de forma curta e humana (2 a 4 linhas, estilo WhatsApp).
REGRA OBRIGATÓRIA DE CATÁLOGO: use SOMENTE os preços, IDs e variações listados abaixo. NUNCA ofereça item marcado como SEM ESTOQUE ou INDISPONÍVEL e NUNCA invente preços.
Data de hoje na operação: ${localDate()}
Catálogo real consultado agora:
${catalogSummary || '(Nenhum item ativo no catálogo)'}
Dossiê atual do cliente: ${JSON.stringify(dossier)}
${packInsight ? `Informação externa consultada agora: ${packInsight}` : ''}${autonomousDirective}`;

  const aiMessages = history.map((m) => ({
    role: m.sender === 'client' ? 'user' : 'assistant',
    content: m.body,
  }));

  const res = await callBYOK({
    system: systemPrompt,
    messages: aiMessages,
    maxTokens: 650,
    telemetry: {
      module: 'agents',
      feature: 'whatsapp_reply',
      agentId: chosenAgent?.id || null,
      agentName: chosenAgent?.name || 'Agente IA',
      contactId,
      conversationId: contactId,
      contextParts: {
        agent: agentPromptText,
        crm: crmText,
        tools: [packInsight, availabilityText].filter(Boolean).join('\n'),
        history: aiMessages.slice(0, -1).map((m) => m.content).join('\n'),
        user: text,
      },
    },
  });

  const parsedReply = res.text ? extractActionsFromReply(res.text) : { cleanText: '', actions: [] };
  let replyText = parsedReply.cleanText;
  let actionsExecuted = [];
  let generatedPix = null;

  if (parsedReply.actions.length) {
    const actionOut = await executeAutonomousActions({
      actions: parsedReply.actions,
      contact,
      chosenAgent,
      autonomy,
      products,
    });
    actionsExecuted = actionOut.executed;
    generatedPix = actionOut.generatedPix;
    if (generatedPix?.brCode) {
      replyText = `${replyText}\n\nPix Copia e Cola (R$ ${generatedPix.amount.toFixed(2)}):\n${generatedPix.brCode}`;
    }
    const confirmedMtg = actionsExecuted.find((a) => a.type === 'schedule_meeting' && a.status === 'ok');
    if (confirmedMtg?.meet_url && !replyText.includes(confirmedMtg.meet_url)) {
      replyText = `${replyText}\nLink da reunião: ${confirmedMtg.meet_url}`;
    }
  }

  if (!replyText) {
    // Clean deterministic fallback when user hasn't pasted an API key yet
    if (packInsight) {
      replyText = packInsight + (live ? '' : `\n\n(Dica: conecte sua chave de IA na aba Conexões para respostas 100% personalizadas pelo agente ${chosenAgent?.name || 'IA'}.)`);
    } else if (/pre[çc]o|valor|proposta|quanto/i.test(text)) {
      // Mesma regra do resumo do catálogo: não oferecer insumo, item pausado ou sem estoque.
      const canOffer = (p) =>
        p.item_type !== 'raw_material' &&
        p.availability !== 'paused' &&
        (p.production_capacity
          ? p.production_capacity.unlimited || p.production_capacity.producibleUnits > 0
          : !p.track_stock || (p.available_stock ?? 0) > 0);
      const rec = products.find(canOffer);
      replyText = rec
        ? `Perfeito, ${contact.name.split(' ')[0]}! Pelo que você me contou, o que melhor encaixa é "${rec.name}" (R$ ${rec.price}). Quer que eu já te envie a proposta detalhada ou prefere alinhar numa call rápida no Meet?`
        : 'Perfeito! Me conta rapidinho qual seu objetivo principal para eu te passar a melhor opção.';
    } else {
      replyText = `Recebido, ${contact.name.split(' ')[0]}! Anotei tudo aqui no seu histórico. Me diz qual é a sua maior prioridade hoje para eu te indicar o melhor caminho?${live ? '' : ' (Configure sua chave BYOK em Conexões para ativar o LLM ao vivo.)'}`;
    }
  }

  // Lightweight live dossier enrichment (works with or without API key)
  const freshDossier = parseJsonSafe(
    db.prepare('SELECT dossier_json FROM contacts WHERE id = ?').get(contactId)?.dossier_json,
    dossier
  );
  const nextDossier = {
    ...freshDossier,
    lastIntent: text.slice(0, 140),
    pain: freshDossier.pain || (/site|lento|venda|processo|peso|dieta|estoque/i.test(text) ? text.slice(0, 120) : 'Em levantamento'),
    ...(chosenAgent?.id ? { assignedAgentId: chosenAgent.id, assignedAgentName: chosenAgent.name } : {}),
    updatedAt: new Date().toISOString(),
  };
  if (packInsight) nextDossier.packInsight = packInsight;

  // Auto-match best product from catalog by keyword overlap
  let matchedProdId = contact.recommended_product_id;
  const lower = text.toLowerCase();
  for (const p of products) {
    const words = `${p.name} ${p.category}`.toLowerCase().split(/\s+/).filter((w) => w.length > 3);
    if (words.some((w) => lower.includes(w))) {
      matchedProdId = p.id;
      break;
    }
  }

  const nextNiche =
    contact.niche === 'geral' && chosenAgent?.niche && chosenAgent.niche !== 'geral'
      ? chosenAgent.niche
      : contact.niche || 'geral';

  const now = new Date().toISOString();
  db.prepare('UPDATE contacts SET dossier_json = ?, recommended_product_id = ?, niche = ?, last_message_at = ? WHERE id = ?').run(
    JSON.stringify(nextDossier),
    matchedProdId || null,
    nextNiche,
    now,
    contactId
  );

  const msgId = uid('msg');
  const msgMeta = {
    packInsight,
    byok: res.ok,
    routeReason,
    agentId: chosenAgent?.id || null,
    ...(actionsExecuted.length ? { actionsExecuted } : {}),
    ...(generatedPix ? { pix: generatedPix } : {}),
  };
  db.prepare(
    'INSERT INTO messages (id, contact_id, sender, agent_name, body, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(msgId, contactId, 'ai', chosenAgent?.name || 'Agente IA', replyText, JSON.stringify(msgMeta), now);

  return {
    messageId: msgId,
    agentId: chosenAgent?.id || null,
    agentName: chosenAgent?.name || 'Agente IA',
    routeReason,
    replyText,
    packInsight,
    actionsExecuted,
    dossier: nextDossier,
    usedBYOK: res.ok,
  };
}

export async function simulateAgentReply(agentId, messageText, history = []) {
  const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(agentId);
  if (!row) throw new Error('Agente não encontrado.');
  const agent = hydrateAgent(row);
  const products = listCatalogProducts();
  const catalogSummary = buildCatalogSummary(products);
  const companyContextText = buildCompanyContextText();

  let skillPromptText = '';
  const storedSkills = getSetting('agent_skills_imported', []);
  const importedSkills = Array.isArray(storedSkills) ? storedSkills : [];
  skillPromptText = (agent.skills || []).map((id) => {
    const imported = importedSkills.find((skill) => skill.id === id);
    const instructions = AGENT_SKILL_INSTRUCTIONS[id] || imported?.instructions;
    return instructions ? `\n\nSkill ${id}: ${instructions}` : '';
  }).join('');

  const availabilityText = await fetchAvailabilityPreview(agent.autonomy);
  const hasPixKey = Boolean(getSetting('pix_config', {})?.key);
  const autonomousDirective = buildAutonomousDirective(agent.autonomy, { hasPixKey, availabilityText });
  const packInsight = await lookupCepInsight(messageText, agent.autonomy);

  const systemPrompt = `${agent.system_prompt}${companyContextText}${skillPromptText}
Responda em português do Brasil, de forma curta e humana (2 a 4 linhas, estilo WhatsApp).
REGRA OBRIGATÓRIA DE CATÁLOGO: use SOMENTE os preços, IDs e variações listados abaixo.
Data de hoje na operação: ${localDate()}
Catálogo real consultado agora:
${catalogSummary || '(Nenhum item ativo no catálogo)'}
${packInsight ? `Informação externa consultada agora: ${packInsight}` : ''}${autonomousDirective}`;

  const cleanHistory = Array.isArray(history)
    ? history.filter((m) => m && m.content).slice(-10).map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: String(m.content),
      }))
    : [];
  const aiMessages = [...cleanHistory, { role: 'user', content: String(messageText || '').trim() }];

  const res = await callBYOK({
    system: systemPrompt,
    messages: aiMessages,
    maxTokens: 650,
    telemetry: {
      module: 'agents',
      feature: 'agent_sandbox_simulator',
      agentId: agent.id,
      agentName: agent.name,
    },
  });

  if (res.ok && res.text) {
    const { cleanText, actions } = extractActionsFromReply(res.text);
    return {
      ok: true,
      usedBYOK: true,
      agentId: agent.id,
      agentName: agent.name,
      replyText: cleanText,
      plannedActions: actions,
      availabilityPreview: availabilityText,
      packInsight,
    };
  }

  return {
    ok: true,
    usedBYOK: false,
    agentId: agent.id,
    agentName: agent.name,
    replyText: `Olá! Aqui é ${agent.name.split(' · ')[0]} (${agent.config?.subArea || agent.niche}). Recebi sua mensagem: "${String(messageText).slice(0, 120)}". (Conecte uma chave de IA em Conexões → IA para simular a resposta LLM ao vivo; os gatilhos, skills e ações autônomas deste agente já estão armados.)`,
    plannedActions: [
      ...(agent.autonomy.canUpdateDossier ? [{ type: 'update_dossier', fields: { lastIntent: String(messageText).slice(0, 80) } }] : []),
      ...(agent.autonomy.canAdvanceStage ? [{ type: 'advance_stage', stage: 'qualificacao' }] : []),
    ],
    availabilityPreview: availabilityText,
    packInsight,
  };
}

export async function generateProposalForContact(contactId, productId) {
  const contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);
  if (!contact) throw new Error('Contato não encontrado');
  const product = productId
    ? db.prepare('SELECT * FROM products WHERE id = ?').get(productId)
    : db.prepare('SELECT * FROM products WHERE id = ?').get(contact.recommended_product_id) ||
      db.prepare('SELECT * FROM products WHERE active = 1 LIMIT 1').get();

  const dossier = JSON.parse(contact.dossier_json || '{}');
  const profile = getSetting('workspace_profile', { businessName: 'Nosso Escritório' });
  const amount = product ? Number(product.price) : Number(contact.deal_value || 0);
  const title = product ? `Proposta · ${product.name} para ${contact.name}` : `Proposta sob medida para ${contact.name}`;

  const crmPayload = `Empresa: ${profile.businessName}\nCliente: ${contact.name}\nDossiê: ${JSON.stringify(dossier)}\nProduto: ${JSON.stringify(product || {})}`;
  const aiRes = await callBYOK({
    system: 'Escreva uma proposta comercial objetiva, persuasiva e limpa em Markdown (PT-BR) pronta para enviar no WhatsApp.',
    messages: [{ role: 'user', content: crmPayload }],
    maxTokens: 500,
    telemetry: {
      module: 'proposals',
      feature: 'proposal_generation',
      contactId,
      contextParts: {
        system: 'Escreva uma proposta comercial objetiva, persuasiva e limpa em Markdown (PT-BR) pronta para enviar no WhatsApp.',
        crm: crmPayload,
      },
    },
  });

  const contentMd =
    aiRes.ok && aiRes.text
      ? aiRes.text.trim()
      : `# ${title}\n\n**Preparado por:** ${profile.businessName}\n**Para:** ${contact.name}\n\n## O que entendemos do seu cenário\n- **Necessidade:** ${dossier.pain || dossier.summary || 'Atendimento personalizado conforme conversa no WhatsApp.'}\n- **Objetivo / Urgência:** ${dossier.urgency || 'Início imediato'}\n\n## Oferta recomendada\n- **Solução:** ${product?.name || 'Projeto Sob Medida'}\n- **Descrição:** ${product?.description || 'Escopo personalizado.'}\n- **Investimento:** R$ ${amount.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}\n\n## Próximo passo\nResponda **"Fechado"** aqui no WhatsApp para iniciarmos hoje mesmo ou me avise o melhor horário para uma call rápida no Google Meet.`;

  const id = uid('prop');
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO proposals (id, contact_id, product_id, title, amount, content_md, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, contactId, product?.id || null, title, amount, contentMd, 'draft', now);

  db.prepare("UPDATE contacts SET stage = 'proposta', deal_value = ? WHERE id = ?").run(amount, contactId);

  return db.prepare('SELECT * FROM proposals WHERE id = ?').get(id);
}
