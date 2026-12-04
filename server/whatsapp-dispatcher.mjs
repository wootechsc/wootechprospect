import crypto from 'crypto';
import { db, getSetting, setSetting } from './db.mjs';
import { getDecryptedConnectionConfig } from './garimpo-system.mjs';
import { sendWhatsAppText as sendBaileysText, getWhatsAppStatus } from './baileys.mjs';
import { defaultBaileysManager } from './whatsapp/baileys-session-manager.mjs';

export async function sendWhatsAppAudioUnified(phone, filePath, opts = {}) {
  const digits = cleanDigits(phone);
  if (!digits || !filePath) return { sent: false, sentViaWhatsApp: false, reason: 'Telefone ou áudio inválidos.' };
  let target = null;
  const active = defaultBaileysManager.listActiveSessions().filter((s) => s.status === 'CONNECTED');
  if (opts.instanceId) target = active.find((s) => s.instanceId === opts.instanceId) || null;
  if (!target) target = active[0] || null;
  if (target) {
    const result = await defaultBaileysManager.sendAudio(target.instanceId, digits, filePath, opts);
    return { ...result, sent: Boolean(result.sent), sentViaWhatsApp: Boolean(result.sent), waId: result.messageId || null };
  }
  const { sendWhatsAppAudio: sendLegacyAudio } = await import('./baileys.mjs');
  const result = await sendLegacyAudio(digits, filePath);
  return { ...result, sent: Boolean(result.sentViaWhatsApp), provider: 'baileys' };
}

// Segredo do webhook: vai na URL cadastrada no gateway (?token=) ou no header X-ZapFlow-Token.
// Sem ele (ou sem a assinatura da Meta), qualquer um que alcançasse o servidor injetava mensagens
// e fazia o número conectado responder para qualquer telefone.
export function getWebhookToken() {
  let t = String(getSetting('webhook_token', '') || '');
  if (!t) {
    t = 'zwh_' + crypto.randomBytes(20).toString('hex');
    setSetting('webhook_token', t);
  }
  return t;
}

function hasValidWebhookToken(req) {
  const provided = String(req.query?.token || req.headers['x-zapflow-token'] || '');
  const t = getWebhookToken();
  const a = Buffer.from(provided);
  const b = Buffer.from(t);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function cleanDigits(phone) {
  return String(phone || '').replace(/\D/g, '');
}

export function getActiveWhatsAppProvider() {
  const store = getSetting('garimpo_connections', {}) || {};
  const explicit = store.active?.whatsapp;
  if (explicit) return explicit;
  const metaCfg = getDecryptedConnectionConfig('whatsapp', 'meta');
  if (metaCfg.phoneNumberId && metaCfg.token) return 'meta';
  return 'baileys';
}

export async function sendWhatsAppTextUnified(phone, text, opts = {}) {
  const digits = cleanDigits(phone);
  if (!digits || !text) return { sent: false, reason: 'Telefone ou mensagem vazios.' };

  // 0. Se o envio escolheu uma instância específica na Central de Instâncias, respeita ela primeiro
  //    (não deixa um provedor legado em Conexões interceptar o disparo).
  if (opts.instanceId) {
    const instRow = db.prepare('SELECT id, tenant_id, provider, status FROM whatsapp_instances WHERE id = ?').get(opts.instanceId);
    if (instRow) {
      if (instRow.provider !== 'baileys') {
        const { defaultProviderManager } = await import('./whatsapp/provider-manager.mjs');
        const provRes = await defaultProviderManager.sendText({
          tenantId: instRow.tenant_id,
          instanceId: instRow.id,
          phone: digits,
          text,
        });
        return {
          ...provRes,
          sent: Boolean(provRes?.sent),
          sentViaWhatsApp: Boolean(provRes?.sent),
          waId: provRes?.messageId || null,
        };
      }
      const multiRes = await defaultBaileysManager.sendText(instRow.id, digits, text);
      return {
        ...multiRes,
        sent: Boolean(multiRes?.sent),
        sentViaWhatsApp: Boolean(multiRes?.sent),
        waId: multiRes?.messageId || null,
        provider: 'baileys',
        official: false,
      };
    }
  }

  const provider = getActiveWhatsAppProvider();

  if (provider === 'meta') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    if (!cfg.phoneNumberId || !cfg.token) {
      return { sent: false, provider: 'meta', reason: 'API Oficial da Meta não configurada (Phone Number ID ou Token ausente).' };
    }
    try {
      const resp = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(cfg.phoneNumberId)}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: digits,
          type: 'text',
          text: { preview_url: false, body: String(text) },
        }),
        signal: AbortSignal.timeout(12000),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        return {
          sent: false,
          provider: 'meta',
          reason: json?.error?.message || `Meta Cloud API HTTP ${resp.status}`,
        };
      }
      return { sent: true, provider: 'meta', official: true, messageId: json?.messages?.[0]?.id || null };
    } catch (err) {
      return { sent: false, provider: 'meta', reason: err?.message || 'Erro de rede na Meta Cloud API.' };
    }
  }

  if (provider === 'evolution') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'evolution');
    if (!cfg.url || !cfg.apiKey || !cfg.instancia) {
      return { sent: false, provider: 'evolution', reason: 'Evolution API incompleta.' };
    }
    try {
      const base = cfg.url.replace(/\/+$/, '');
      const resp = await fetch(`${base}/message/sendText/${encodeURIComponent(cfg.instancia)}`, {
        method: 'POST',
        headers: { apikey: cfg.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ number: digits, text: String(text) }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) return { sent: false, provider: 'evolution', reason: `Evolution HTTP ${resp.status}` };
      return { sent: true, provider: 'evolution', official: false };
    } catch (err) {
      return { sent: false, provider: 'evolution', reason: err?.message || 'Erro Evolution API' };
    }
  }

  if (provider === 'zapi') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'zapi');
    if (!cfg.instancia || !cfg.token) {
      return { sent: false, provider: 'zapi', reason: 'Z-API incompleta.' };
    }
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.clientToken) headers['Client-Token'] = cfg.clientToken;
      const resp = await fetch(
        `https://api.z-api.io/instances/${encodeURIComponent(cfg.instancia)}/token/${encodeURIComponent(cfg.token)}/send-text`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ phone: digits, message: String(text) }),
          signal: AbortSignal.timeout(12000),
        }
      );
      if (!resp.ok) return { sent: false, provider: 'zapi', reason: `Z-API HTTP ${resp.status}` };
      return { sent: true, provider: 'zapi', official: false };
    } catch (err) {
      return { sent: false, provider: 'zapi', reason: err?.message || 'Erro Z-API' };
    }
  }

  if (provider === 'uazapi') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'uazapi');
    if (!cfg.url || !cfg.token) {
      return { sent: false, provider: 'uazapi', reason: 'UAZAPI incompleta.' };
    }
    try {
      const base = cfg.url.replace(/\/+$/, '');
      const resp = await fetch(`${base}/send/text`, {
        method: 'POST',
        headers: { token: cfg.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ number: digits, text: String(text) }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) return { sent: false, provider: 'uazapi', reason: `UAZAPI HTTP ${resp.status}` };
      return { sent: true, provider: 'uazapi', official: false };
    } catch (err) {
      return { sent: false, provider: 'uazapi', reason: err?.message || 'Erro UAZAPI' };
    }
  }

  if (provider === 'waha') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'waha');
    if (!cfg.url) {
      return { sent: false, provider: 'waha', reason: 'WAHA não configurado.' };
    }
    try {
      const base = cfg.url.replace(/\/+$/, '');
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.apiKey) headers['X-Api-Key'] = cfg.apiKey;
      const resp = await fetch(`${base}/api/sendText`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          session: cfg.session || 'default',
          chatId: `${digits}@c.us`,
          text: String(text),
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) return { sent: false, provider: 'waha', reason: `WAHA HTTP ${resp.status}` };
      return { sent: true, provider: 'waha', official: false };
    } catch (err) {
      return { sent: false, provider: 'waha', reason: err?.message || 'Erro WAHA' };
    }
  }

  // 1. Tenta enviar pela instância selecionada ou pela instância conectada na Central de Instâncias
  if (opts.instanceId) {
    const instRow = db.prepare('SELECT id, tenant_id, provider, status FROM whatsapp_instances WHERE id = ?').get(opts.instanceId);
    if (instRow && instRow.provider !== 'baileys') {
      const { defaultProviderManager } = await import('./whatsapp/provider-manager.mjs');
      const provRes = await defaultProviderManager.sendText({
        tenantId: instRow.tenant_id,
        instanceId: instRow.id,
        phone: digits,
        text,
      });
      return {
        ...provRes,
        sent: Boolean(provRes?.sent),
        sentViaWhatsApp: Boolean(provRes?.sent),
        waId: provRes?.messageId || null,
      };
    }
  }

  const activeSessions = defaultBaileysManager.listActiveSessions().filter((s) => s.status === 'CONNECTED');
  if (activeSessions.length > 0) {
    let targetSession = opts.instanceId ? activeSessions.find((s) => s.instanceId === opts.instanceId) : null;
    if (!targetSession) {
      // Prefere a instância que já trocou mensagem com este número
      try {
        const lastRow = db
          .prepare(
            `SELECT json_extract(m.meta_json, '$.instanceId') as instId
             FROM messages m
             JOIN contacts c ON c.id = m.contact_id
             WHERE c.phone = ? AND json_extract(m.meta_json, '$.instanceId') IS NOT NULL
             ORDER BY m.created_at DESC LIMIT 1`
          )
          .get(digits);
        if (lastRow?.instId) {
          targetSession = activeSessions.find((s) => s.instanceId === lastRow.instId) || null;
        }
      } catch {}
    }
    targetSession = targetSession || activeSessions[0];
    try {
      const multiRes = await defaultBaileysManager.sendText(targetSession.instanceId, digits, text);
      if (multiRes?.sent) {
        return {
          ...multiRes,
          sent: true,
          sentViaWhatsApp: true,
          waId: multiRes.messageId || null,
          provider: 'baileys',
          official: false,
        };
      }
      return {
        ...multiRes,
        sent: false,
        sentViaWhatsApp: false,
        provider: 'baileys',
        official: false,
      };
    } catch (err) {
      console.error(`[whatsapp-dispatcher] falha ao enviar via instância ${targetSession.instanceId}:`, err?.message || err);
      return {
        sent: false,
        sentViaWhatsApp: false,
        provider: 'baileys',
        reason: err?.message || 'Erro ao enviar via Baileys.',
      };
    }
  }

  // 2. Fallback: Baileys legado (sessão única)
  const res = await sendBaileysText(phone, text, opts);
  return { ...res, sent: Boolean(res.sentViaWhatsApp), provider: 'baileys', official: false };
}

export function getWhatsAppStatusUnified() {
  const base = getWhatsAppStatus();
  const activeProvider = getActiveWhatsAppProvider();
  if (activeProvider === 'meta') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    const configured = Boolean(cfg.phoneNumberId && cfg.token);
    return {
      ...base,
      activeProvider: 'meta',
      official: true,
      status: configured ? 'connected' : 'disconnected',
      connectedUser: configured ? { id: cfg.phoneNumberId, name: `Meta Cloud API (${cfg.phoneNumberId})` } : null,
    };
  }
  if (base.status !== 'connected') {
    const activeMulti = defaultBaileysManager.listActiveSessions().find((s) => s.status === 'CONNECTED');
    if (activeMulti) {
      return {
        ...base,
        activeProvider: 'baileys',
        official: false,
        status: 'connected',
        connectedUser: activeMulti.connectedUser || { id: activeMulti.instanceId, name: 'WhatsApp Conectado' },
      };
    }
  }
  return {
    ...base,
    activeProvider,
    official: false,
  };
}

export function registerWhatsAppWebhookRoutes(app, { onIncomingMessage }) {
  // Official Meta Cloud API Webhook Verification
  app.get('/api/whatsapp/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    if (mode === 'subscribe' && cfg.verifyToken && token === cfg.verifyToken) {
      return res.status(200).send(String(challenge || ''));
    }
    return res.status(403).json({ error: 'Verify token inválido para o webhook da Meta.' });
  });

  // URL do webhook com o token, para o painel (rota autenticada: só a /api/whatsapp/webhook é pública).
  app.get('/api/whatsapp/webhook-info', (req, res) => {
    res.json({ ok: true, token: getWebhookToken(), path: '/api/whatsapp/webhook' });
  });

  // Official Meta Cloud API Webhook Receiver (+ generic JSON webhook for Evolution/Z-API/WAHA)
  app.post('/api/whatsapp/webhook', async (req, res) => {
    try {
      const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
      const sig = req.headers['x-hub-signature-256'];
      // Aceita a assinatura da Meta (com o App Secret configurado) OU o token do webhook. Antes, sem o
      // header de assinatura, nada era conferido.
      let signedByMeta = false;
      if (cfg.appSecret && sig && req.body) {
        const expected = 'sha256=' + crypto.createHmac('sha256', cfg.appSecret).update(req.rawBody || Buffer.from(JSON.stringify(req.body))).digest('hex');
        if (String(sig).length !== expected.length || !crypto.timingSafeEqual(Buffer.from(String(sig)), Buffer.from(expected))) {
          return res.status(401).json({ error: 'Assinatura X-Hub-Signature-256 inválida.' });
        }
        signedByMeta = true;
      }
      if (!signedByMeta && !hasValidWebhookToken(req)) {
        return res.status(401).json({ error: 'Webhook sem assinatura da Meta e sem token válido. Use a URL mostrada em Conexões → WhatsApp.' });
      }

      const body = req.body || {};
      // 1) Official Meta Cloud API payload
      if (Array.isArray(body.entry)) {
        for (const entry of body.entry) {
          for (const change of entry.changes || []) {
            const val = change.value || {};
            const contacts = val.contacts || [];
            for (const msg of val.messages || []) {
              const from = cleanDigits(msg.from);
              const text = msg.text?.body || msg.button?.text || msg.interactive?.button_reply?.title || '';
              if (!from || !text) continue;
              const contactName = contacts.find((c) => cleanDigits(c.wa_id) === from)?.profile?.name || from;
              if (typeof onIncomingMessage === 'function') {
                await onIncomingMessage({ phone: from, name: contactName, text, waId: msg.id, provider: 'meta' });
              }
            }
          }
        }
        return res.status(200).json({ ok: true, provider: 'meta' });
      }

      // 2) WAHA (qualquer motor: WEBJS, NOWEB, GOWS):
      //    { event: 'message', session, payload: { id, from: '5566...@c.us', fromMe, body } }
      //    https://waha.devlike.pro/docs/how-to/events/
      if (typeof body.event === 'string' && body.payload && typeof body.payload === 'object') {
        const p = body.payload;
        const jid = String(p.from || '');
        // @lid não traz o número do cliente; grupos e status não são conversa de atendimento.
        const direct = jid.endsWith('@c.us') || jid.endsWith('@s.whatsapp.net');
        if (body.event === 'message' && !p.fromMe && direct && p.body && typeof onIncomingMessage === 'function') {
          const phone = cleanDigits(jid.split('@')[0]);
          await onIncomingMessage({
            phone,
            name: p._data?.notifyName || p._data?.pushName || phone,
            text: String(p.body),
            waId: p.id,
            provider: 'waha',
          });
        }
        return res.status(200).json({ ok: true, provider: 'waha' });
      }

      // 3) Generic webhook payload (Evolution / Z-API / UAZAPI)
      const phone = cleanDigits(body.phone || body.from || body.data?.key?.remoteJid || '');
      const text =
        body.text?.message ||
        body.message?.conversation ||
        body.data?.message?.conversation ||
        body.data?.message?.extendedTextMessage?.text ||
        body.body ||
        '';
      // Grupo, status, canal e mensagem que o próprio número mandou não são atendimento:
      // responder geraria conversa em laço ou a IA falando dentro de grupo.
      const chat = String(body.data?.key?.remoteJid || body.message?.chatid || body.chatId || body.phone || body.from || '');
      const fromMe = Boolean(body.fromMe || body.data?.key?.fromMe || body.message?.fromMe);
      const notChat = Boolean(body.isGroup || body.message?.isGroup) || /@g\.us$|@broadcast$|@newsletter$|-group$/i.test(chat);
      if (!fromMe && !notChat && phone && text && typeof onIncomingMessage === 'function') {
        await onIncomingMessage({
          phone,
          name: body.pushName || body.senderName || phone,
          text: String(text),
          waId: body.data?.key?.id || body.messageId || body.id || undefined,
          provider: getActiveWhatsAppProvider(),
        });
      }
      return res.status(200).json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: err?.message || 'Erro ao processar webhook do WhatsApp.' });
    }
  });
}
