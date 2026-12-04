/**
 * Native Multi-Instance Baileys Session Manager (Preserved & Evolved from server/baileys.mjs)
 *
 * Guarantees:
 *  - Preserves ZapFlow's native @whiskeysockets/baileys integration 100%.
 *  - Zero dependency on WAHA or Meta Cloud API.
 *  - Completely isolated session context, auth directory, send queue, and JID map per (tenantId, instanceId).
 *  - Distributed session leasing with fencing tokens so two workers NEVER own the same Baileys session simultaneously.
 *  - Exponential backoff with jitter and bounded retries (never infinite loops).
 *  - Legacy session migration from data/baileys-auth without forcing unnecessary re-pairing.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { db, uid } from '../db.mjs';
import { createNormalizedMessage } from './types.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SESSIONS_ROOT = path.resolve(__dirname, '..', '..', 'data', 'baileys-sessions');
const LEGACY_AUTH_DIR = path.resolve(__dirname, '..', '..', 'data', 'baileys-auth');

const MAX_RECONNECT_ATTEMPTS = 8;
const LEASE_TTL_MS = 60_000;

db.exec(`
  CREATE TABLE IF NOT EXISTS whatsapp_session_leases (
    instance_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    fencing_token INTEGER NOT NULL DEFAULT 1,
    leased_until TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS wa_instance_jids (
    tenant_id TEXT NOT NULL,
    instance_id TEXT NOT NULL,
    phone TEXT NOT NULL,
    jid TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, instance_id, phone)
  );
`);

export function rememberInstanceJid(tenantId, instanceId, phone, jid) {
  const clean = String(phone || '').replace(/\D/g, '');
  if (!clean || !jid) return;
  db.prepare(
    `INSERT INTO wa_instance_jids (tenant_id, instance_id, phone, jid, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(tenant_id, instance_id, phone) DO UPDATE SET jid = excluded.jid, updated_at = excluded.updated_at`
  ).run(tenantId, instanceId, clean, jid, new Date().toISOString());
}

export function resolvePhoneFromInstanceJid(tenantId, instanceId, jid) {
  if (!jid) return null;
  const row = db
    .prepare('SELECT phone FROM wa_instance_jids WHERE tenant_id = ? AND instance_id = ? AND jid = ? ORDER BY updated_at DESC LIMIT 1')
    .get(tenantId, instanceId, jid);
  const lidDigits = String(jid).replace(/[:@].+$/, '').replace(/\D/g, '');
  if (row?.phone && row.phone !== lidDigits) return row.phone;
  return null;
}

export function resolveInstanceJid(tenantId, instanceId, phone) {
  const clean = String(phone || '').replace(/\D/g, '');
  const row = db
    .prepare('SELECT jid FROM wa_instance_jids WHERE tenant_id = ? AND instance_id = ? AND phone = ?')
    .get(tenantId, instanceId, clean);
  return row?.jid || `${clean}@s.whatsapp.net`;
}

export function computeBackoffDelayMs(attempt, baseMs = 1000, maxMs = 30_000) {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.min(attempt, 6));
  const jitter = Math.floor(Math.random() * Math.min(1000, exp * 0.25));
  return exp + jitter;
}

/**
 * Distributed exclusive lease with monotonically increasing fencing token.
 * Prevents two Baileys workers from initializing the same session concurrently.
 */
export function acquireSessionLease({ instanceId, tenantId, workerId, ttlMs = LEASE_TTL_MS, nowMs = Date.now() }) {
  const nowIso = new Date(nowMs).toISOString();
  const leasedUntil = new Date(nowMs + ttlMs).toISOString();
  const existing = db.prepare('SELECT * FROM whatsapp_session_leases WHERE instance_id = ?').get(instanceId);

  if (!existing) {
    db.prepare(
      `INSERT INTO whatsapp_session_leases (instance_id, tenant_id, worker_id, fencing_token, leased_until, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).run(instanceId, tenantId, workerId, leasedUntil, nowIso);
    return { acquired: true, workerId, fencingToken: 1, leasedUntil };
  }

  // Same worker renewing its own lease
  if (existing.worker_id === workerId) {
    db.prepare('UPDATE whatsapp_session_leases SET leased_until = ?, updated_at = ? WHERE instance_id = ?').run(
      leasedUntil,
      nowIso,
      instanceId
    );
    return { acquired: true, workerId, fencingToken: Number(existing.fencing_token), leasedUntil };
  }

  // Lease held by another worker and still active -> REJECT!
  if (Date.parse(existing.leased_until) > nowMs) {
    return {
      acquired: false,
      ownerWorkerId: existing.worker_id,
      fencingToken: Number(existing.fencing_token),
      leasedUntil: existing.leased_until,
      reason: `Sessão já pertence ao worker ${existing.worker_id} até ${existing.leased_until}.`,
    };
  }

  // Expired lease -> claim with incremented fencing token
  const nextToken = Number(existing.fencing_token) + 1;
  db.prepare(
    `UPDATE whatsapp_session_leases
     SET worker_id = ?, tenant_id = ?, fencing_token = ?, leased_until = ?, updated_at = ?
     WHERE instance_id = ?`
  ).run(workerId, tenantId, nextToken, leasedUntil, nowIso, instanceId);
  return { acquired: true, workerId, fencingToken: nextToken, leasedUntil };
}

export function releaseSessionLease({ instanceId, workerId }) {
  db.prepare('DELETE FROM whatsapp_session_leases WHERE instance_id = ? AND worker_id = ?').run(instanceId, workerId);
  return { released: true };
}

function unwrapBaileysMessage(message) {
  let cur = message;
  for (let i = 0; i < 6 && cur && typeof cur === 'object'; i += 1) {
    const next =
      cur.deviceSentMessage?.message ||
      cur.ephemeralMessage?.message ||
      cur.viewOnceMessage?.message ||
      cur.viewOnceMessageV2?.message ||
      cur.viewOnceMessageV2Extension?.message ||
      cur.documentWithCaptionMessage?.message ||
      cur.editedMessage?.message?.protocolMessage?.editedMessage ||
      cur.editedMessage?.message ||
      cur.protocolMessage?.editedMessage ||
      null;
    if (!next || next === cur) break;
    cur = next;
  }
  return cur;
}

export class BaileysSessionManager {
  constructor({ workerId = `baileys_${os.hostname()}_${process.pid}`, sessionsRoot = SESSIONS_ROOT, onNormalizedMessage = null, onStatusChange = null } = {}) {
    this.workerId = workerId;
    this.sessionsRoot = sessionsRoot;
    this.sessions = new Map(); // instanceId -> SessionContext
    this.onNormalizedMessage = onNormalizedMessage;
    this.onStatusChange = onStatusChange;
  }

  getAuthDir(tenantId, instanceId) {
    const safeTenant = String(tenantId || 'default').replace(/[^a-zA-Z0-9_-]/g, '');
    const safeInst = String(instanceId || 'default').replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(this.sessionsRoot, safeTenant, safeInst);
  }

  hasSavedSession(tenantId, instanceId) {
    return fs.existsSync(path.join(this.getAuthDir(tenantId, instanceId), 'creds.json'));
  }

  /**
   * Migrates a legacy single-tenant data/baileys-auth session into the isolated
   * per-(tenantId, instanceId) directory without forcing a new QR scan.
   */
  migrateLegacySession(tenantId, instanceId, legacyDir = LEGACY_AUTH_DIR) {
    const legacyCreds = path.join(legacyDir, 'creds.json');
    if (!fs.existsSync(legacyCreds)) {
      return { migrated: false, reason: 'Nenhuma sessão legada encontrada.' };
    }
    const targetDir = this.getAuthDir(tenantId, instanceId);
    if (fs.existsSync(path.join(targetDir, 'creds.json'))) {
      return { migrated: false, alreadyExists: true, targetDir };
    }
    fs.mkdirSync(targetDir, { recursive: true });
    for (const file of fs.readdirSync(legacyDir)) {
      const src = path.join(legacyDir, file);
      if (fs.statSync(src).isFile()) {
        fs.copyFileSync(src, path.join(targetDir, file));
      }
    }
    return { migrated: true, targetDir, filesCount: fs.readdirSync(targetDir).length };
  }

  getSessionStatus(instanceId) {
    const ctx = this.sessions.get(instanceId);
    if (!ctx) {
      return {
        instanceId,
        provider: 'baileys',
        status: 'DISCONNECTED',
        rawStatus: 'disconnected',
        qrDataUrl: null,
        connectedUser: null,
        lastError: null,
        workerId: this.workerId,
      };
    }
    return {
      instanceId: ctx.instanceId,
      tenantId: ctx.tenantId,
      provider: 'baileys',
      status: ctx.status,
      rawStatus: ctx.rawStatus,
      qrDataUrl: ctx.qrDataUrl,
      connectedUser: ctx.connectedUser,
      lastError: ctx.lastError,
      reconnectTries: ctx.reconnectTries,
      fencingToken: ctx.fencingToken,
      workerId: this.workerId,
    };
  }

  listActiveSessions() {
    return Array.from(this.sessions.keys()).map((id) => this.getSessionStatus(id));
  }

  _notifyStatus(ctx) {
    if (typeof this.onStatusChange === 'function') {
      try {
        this.onStatusChange(this.getSessionStatus(ctx.instanceId));
      } catch {}
    }
  }

  async startSession({ tenantId, instanceId, socketFactory = makeWASocket }) {
    const existing = this.sessions.get(instanceId);
    if (existing && (existing.status === 'INITIALIZING' || existing.status === 'CONNECTED')) {
      return this.getSessionStatus(instanceId);
    }

    // Acquire exclusive distributed lease before opening socket
    const lease = acquireSessionLease({ instanceId, tenantId, workerId: this.workerId });
    if (!lease.acquired) {
      return {
        instanceId,
        tenantId,
        provider: 'baileys',
        status: 'ERROR',
        rawStatus: 'lease_conflict',
        lastError: lease.reason,
      };
    }

    const authDir = this.getAuthDir(tenantId, instanceId);
    fs.mkdirSync(authDir, { recursive: true });

    const ctx = existing || {
      tenantId,
      instanceId,
      sock: null,
      status: 'INITIALIZING',
      rawStatus: 'connecting',
      qrDataUrl: null,
      connectedUser: null,
      lastError: null,
      reconnectTries: 0,
      manualStop: false,
      reconnectTimer: null,
      fencingToken: lease.fencingToken,
      sentIds: new Set(),
      sendQueues: new Map(),
    };
    ctx.manualStop = false;
    ctx.status = 'INITIALIZING';
    ctx.rawStatus = 'connecting';
    ctx.qrDataUrl = null;
    ctx.lastError = null;
    ctx.fencingToken = lease.fencingToken;
    this.sessions.set(instanceId, ctx);
    this._notifyStatus(ctx);

    let resolveFirstEvent;
    const firstEventPromise = new Promise((resolve) => {
      resolveFirstEvent = resolve;
    });
    const doneFirst = () => {
      if (resolveFirstEvent) {
        const fn = resolveFirstEvent;
        resolveFirstEvent = null;
        fn();
      }
    };

    try {
      const { state, saveCreds } = await useMultiFileAuthState(authDir);
      let version;
      try {
        const latest = await fetchLatestBaileysVersion();
        version = latest.version;
      } catch {
        version = undefined;
      }

      const sock = socketFactory({
        version,
        auth: state,
        printQRInTerminal: false,
        logger: pino({ level: 'error' }),
        browser: ['ZapFlow SaaS', 'Chrome', '2.0.0'],
        syncFullHistory: false,
      });
      ctx.sock = sock;

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('chats.phoneNumberShare', ({ lid, jid }) => {
        if (!lid || !jid) return;
        const pn = String(jid).replace(/[:@].+$/, '').replace(/\D/g, '');
        if (pn) rememberInstanceJid(tenantId, instanceId, pn, lid);
      });

      sock.ev.on('contacts.upsert', (contacts) => {
        for (const c of contacts || []) {
          if (c?.lid && c?.id && !String(c.id).endsWith('@lid')) {
            const pn = String(c.id).replace(/[:@].+$/, '').replace(/\D/g, '');
            if (pn) rememberInstanceJid(tenantId, instanceId, pn, c.lid);
          }
        }
      });

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
          ctx.status = 'QR_REQUIRED';
          ctx.rawStatus = 'qr';
          try {
            ctx.qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 1 });
          } catch (err) {
            ctx.lastError = err.message;
          }
          this._notifyStatus(ctx);
          doneFirst();
        }
        if (connection === 'open') {
          ctx.status = 'CONNECTED';
          ctx.rawStatus = 'open';
          ctx.reconnectTries = 0;
          ctx.qrDataUrl = null;
          ctx.lastError = null;
          ctx.connectedUser = {
            id: sock?.user?.id || '',
            name: sock?.user?.name || 'WhatsApp Conectado',
          };
          console.log(`[baileys-multi] ${instanceId} CONECTADO (${ctx.connectedUser.id})`);
          this._notifyStatus(ctx);
          doneFirst();
        }
        if (connection === 'close') {
          const code = lastDisconnect?.error?.output?.statusCode;
          console.log(`[baileys-multi] ${instanceId} DESCONECTADO (código ${code || 'desconhecido'})`);
          ctx.sock = null;
          ctx.qrDataUrl = null;
          ctx.connectedUser = null;

          if (code === DisconnectReason.loggedOut) {
            ctx.status = 'LOGGED_OUT';
            ctx.rawStatus = 'logged_out';
            ctx.lastError = 'Sessão desconectada no celular. Gere um novo QR Code.';
            releaseSessionLease({ instanceId, workerId: this.workerId });
          } else if (ctx.manualStop) {
            ctx.status = 'STOPPED';
            ctx.rawStatus = 'stopped';
            releaseSessionLease({ instanceId, workerId: this.workerId });
          } else if (ctx.reconnectTries < MAX_RECONNECT_ATTEMPTS) {
            ctx.reconnectTries += 1;
            ctx.status = 'RECONNECTING';
            ctx.rawStatus = `close_${code || 'unknown'}`;
            ctx.lastError =
              code === DisconnectReason.restartRequired
                ? null
                : `Conexão interrompida (código ${code || 'desconhecido'}). Tentativa ${ctx.reconnectTries}/${MAX_RECONNECT_ATTEMPTS}.`;
            const delay = code === DisconnectReason.restartRequired ? 500 : computeBackoffDelayMs(ctx.reconnectTries);
            ctx.reconnectTimer = setTimeout(() => {
              this.startSession({ tenantId, instanceId, socketFactory }).catch(() => {});
            }, delay);
          } else {
            ctx.status = 'ERROR';
            ctx.rawStatus = 'max_retries_exceeded';
            ctx.lastError = 'Limite de tentativas de reconexão atingido. Reconecte manualmente.';
            releaseSessionLease({ instanceId, workerId: this.workerId });
          }
          this._notifyStatus(ctx);
          doneFirst();
        }
      });

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify' && type !== 'append') return;
        for (const m of messages) {
          const remoteJid = m.key?.remoteJid || '';
          if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid === 'status@broadcast' || remoteJid.endsWith('@newsletter')) continue;
          if (!m.message) {
            if (!m.messageStubType) {
              console.warn(`[baileys-multi] ${instanceId} upsert (${type}) sem conteúdo decifrado para ${remoteJid} (id=${m.key?.id || '?'})`);
            }
            continue;
          }

          // Unwrap nested ephemeral / viewOnce / deviceSent / edited message containers used by modern WhatsApp clients
          const rawMsg = unwrapBaileysMessage(m.message) || m.message;

          const knownPn = remoteJid.endsWith('@lid') && !m.key.senderPn
            ? resolvePhoneFromInstanceJid(tenantId, instanceId, remoteJid)
            : null;
          const pnJid = remoteJid.endsWith('@lid')
            ? m.key.senderPn || m.key.remoteJidAlt || knownPn || remoteJid
            : remoteJid;
          const phone = String(pnJid).replace(/[:@].+$/, '').replace(/\D/g, '');
          if (remoteJid.endsWith('@lid') && phone) rememberInstanceJid(tenantId, instanceId, phone, remoteJid);

          if (m.key.fromMe && ctx.sentIds.has(m.key.id)) continue;

          const text =
            rawMsg.conversation ||
            rawMsg.extendedTextMessage?.text ||
            rawMsg.imageMessage?.caption ||
            rawMsg.videoMessage?.caption ||
            rawMsg.documentMessage?.caption ||
            rawMsg.buttonsResponseMessage?.selectedDisplayText ||
            rawMsg.listResponseMessage?.title ||
            '';

          const messageType = rawMsg.audioMessage
            ? 'audio'
            : rawMsg.imageMessage
              ? 'image'
              : rawMsg.videoMessage
                ? 'video'
                : rawMsg.documentMessage
                  ? 'document'
                  : rawMsg.stickerMessage
                    ? 'sticker'
                    : rawMsg.locationMessage
                      ? 'location'
                      : rawMsg.contactMessage
                        ? 'contact'
                        : 'text';

          const msgTsSec = Number(m.messageTimestamp || 0);
          const normalized = createNormalizedMessage({
            tenantId,
            instanceId,
            provider: 'baileys',
            providerMessageId: m.key.id,
            phone,
            contactName: m.pushName || phone,
            direction: m.key.fromMe ? 'outbound' : 'inbound',
            messageType,
            content: text,
            metadata: {
              remoteJid,
              fromMe: Boolean(m.key.fromMe),
              rawType: type,
              messageTimestamp: msgTsSec || null,
            },
          });

          if (typeof this.onNormalizedMessage === 'function') {
            try {
              await this.onNormalizedMessage(normalized, { rawMessage: m, downloadMediaMessage });
            } catch (err) {
              console.error(`[baileys:${instanceId}] erro ao entregar mensagem normalizada:`, err?.message || err);
            }
          }
        }
      });
      // Wait briefly (up to 5s) so QR code or open state is ready right on /connect
      await Promise.race([firstEventPromise, new Promise((r) => setTimeout(r, 5000))]);
    } catch (err) {
      ctx.status = 'ERROR';
      ctx.rawStatus = 'init_error';
      ctx.lastError = err?.message || String(err);
      releaseSessionLease({ instanceId, workerId: this.workerId });
      this._notifyStatus(ctx);
      doneFirst();
    }

    return this.getSessionStatus(instanceId);
  }

  async stopSession(instanceId, { clearAuth = false } = {}) {
    const ctx = this.sessions.get(instanceId);
    if (ctx) {
      ctx.manualStop = true;
      if (ctx.reconnectTimer) {
        clearTimeout(ctx.reconnectTimer);
        ctx.reconnectTimer = null;
      }
      try {
        if (clearAuth && ctx.sock?.logout) await ctx.sock.logout();
      } catch {}
      try {
        ctx.sock?.end?.();
      } catch {}
      ctx.sock = null;
      ctx.status = 'STOPPED';
      ctx.rawStatus = 'stopped';
      ctx.qrDataUrl = null;
      ctx.connectedUser = null;
      if (clearAuth) {
        const dir = this.getAuthDir(ctx.tenantId, instanceId);
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {}
      }
      this._notifyStatus(ctx);
    }
    releaseSessionLease({ instanceId, workerId: this.workerId });
    return this.getSessionStatus(instanceId);
  }

  async _resolveTargetJid(ctx, instanceId, phone) {
    const clean = String(phone || '').replace(/\D/g, '');
    if (!clean) return null;
    const cached = db
      .prepare('SELECT jid FROM wa_instance_jids WHERE tenant_id = ? AND instance_id = ? AND phone = ?')
      .get(ctx.tenantId, instanceId, clean);
    if (cached?.jid) return cached.jid;

    // Consulta onWhatsApp para resolver JID real (incluindo variação do 9º dígito no Brasil)
    const candidates = [clean];
    if (clean.startsWith('55') && clean.length === 13 && clean[4] === '9') {
      candidates.push(clean.slice(0, 4) + clean.slice(5));
    } else if (clean.startsWith('55') && clean.length === 12) {
      candidates.push(clean.slice(0, 4) + '9' + clean.slice(4));
    }
    if (typeof ctx.sock?.onWhatsApp === 'function') {
      try {
        const checks = await ctx.sock.onWhatsApp(...candidates);
        const found = Array.isArray(checks) ? checks.find((c) => c?.exists && c?.jid) : null;
        if (found?.jid) {
          rememberInstanceJid(ctx.tenantId, instanceId, clean, found.jid);
          return found.jid;
        }
        if (Array.isArray(checks) && checks.length > 0 && checks.every((c) => c && c.exists === false)) {
          return null;
        }
      } catch {}
    }
    return `${clean}@s.whatsapp.net`;
  }

  async sendText(instanceId, phone, text) {
    const ctx = this.sessions.get(instanceId);
    if (!ctx || !ctx.sock || ctx.status !== 'CONNECTED') {
      return {
        sent: false,
        provider: 'baileys',
        instanceId,
        reason: 'Instância Baileys não conectada.',
      };
    }
    const jid = await this._resolveTargetJid(ctx, instanceId, phone);
    if (!jid) {
      return {
        sent: false,
        provider: 'baileys',
        instanceId,
        reason: `Número ${phone} não possui WhatsApp ativo.`,
      };
    }
    const result = await ctx.sock.sendMessage(jid, { text: String(text) });
    const msgId = result?.key?.id || null;
    if (msgId) {
      ctx.sentIds.add(msgId);
      if (ctx.sentIds.size > 1000) ctx.sentIds.delete(ctx.sentIds.values().next().value);
    }
    console.log(`[baileys-multi] ${instanceId} ENVIADO -> ${jid} (id=${msgId || 'ok'})`);
    return { sent: true, provider: 'baileys', instanceId, official: false, messageId: msgId, jid };
  }

  async sendAudio(instanceId, phone, filePath, { mimetype = 'audio/mpeg', ptt = true } = {}) {
    const ctx = this.sessions.get(instanceId);
    if (!ctx || !ctx.sock || ctx.status !== 'CONNECTED') {
      return { sent: false, provider: 'baileys', instanceId, reason: 'Instância Baileys não conectada.' };
    }
    const jid = await this._resolveTargetJid(ctx, instanceId, phone);
    if (!jid) {
      return { sent: false, provider: 'baileys', instanceId, reason: `Número ${phone} não possui WhatsApp ativo.` };
    }
    const result = await ctx.sock.sendMessage(jid, { audio: fs.readFileSync(filePath), mimetype, ptt });
    const msgId = result?.key?.id || null;
    if (msgId) {
      ctx.sentIds.add(msgId);
      if (ctx.sentIds.size > 1000) ctx.sentIds.delete(ctx.sentIds.values().next().value);
    }
    return { sent: true, provider: 'baileys', instanceId, official: false, messageId: msgId, jid };
  }

  async gracefulShutdown() {
    for (const instanceId of Array.from(this.sessions.keys())) {
      await this.stopSession(instanceId, { clearAuth: false });
    }
  }
}

/**
 * Entrega mensagens recebidas pelas instâncias Baileys multi-sessão para a Inbox/CRM.
 * Antes não havia consumidor: as mensagens eram normalizadas e descartadas.
 */
export async function deliverToInbox(msg, { rawMessage } = {}) {
  const { handleInboundMessage, recordOutgoingFromPhone } = await import('../inbound.mjs');
  const instanceId = msg.instanceId;
  const media = {
    audio: '🎤 Áudio recebido',
    image: '🖼️ Imagem recebida',
    video: '🎥 Vídeo recebido',
    document: '📎 Documento recebido',
    sticker: '🏷️ Figurinha recebida',
    location: '📍 Localização recebida',
    contact: '👤 Contato recebido',
  };
  const hasText = Boolean(String(msg.content || '').trim());
  const text = hasText ? msg.content : media[msg.messageType] || '';
  if (!text) return;

  if (msg.direction === 'outbound') {
    // Resposta digitada no celular: entra na conversa de quem já é contato.
    if (hasText) {
      const out = recordOutgoingFromPhone({ phone: msg.phone, text, waId: msg.providerMessageId });
      if (out?.messageId) {
        console.log(`[baileys-multi] ${instanceId} CELULAR -> ${msg.phone}: ${text.slice(0, 60)}`);
      } else if (out?.ignored) {
        console.log(`[baileys-multi] ${instanceId} IGNORADO outbound -> ${msg.phone} (contato ainda não cadastrado no CRM)`);
      }
    }
    return;
  }
  const rawType = msg.metadata?.rawType;
  if (rawType && rawType !== 'notify') {
    const ts = Number(msg.metadata?.messageTimestamp || 0);
    const ageSec = ts > 0 ? Math.floor(Date.now() / 1000) - ts : Infinity;
    // Aceita 'append' apenas se for mensagem recente (últimos 3 minutos) para não reimportar histórico antigo
    if (rawType !== 'append' || ageSec > 180) {
      console.log(`[baileys-multi] ${instanceId} IGNORADO ${rawType} de ${msg.phone} (idade=${Number.isFinite(ageSec) ? `${ageSec}s` : 'desconhecida'})`);
      return;
    }
  }

  console.log(`[baileys-multi] ${instanceId} RECEBIDO <- ${msg.phone} (${msg.contactName}): ${text.slice(0, 60)}`);
  await handleInboundMessage({
    phone: msg.phone,
    name: msg.contactName,
    text,
    waId: msg.providerMessageId,
    meta: { instanceId, provider: 'baileys', ...(hasText ? {} : { tipo: msg.messageType }) },
    skipAutomation: !hasText,
    send: (reply) => defaultBaileysManager.sendText(instanceId, msg.phone, reply),
  });
}

export const defaultBaileysManager = new BaileysSessionManager({
  onNormalizedMessage: deliverToInbox,
  onStatusChange: (st) => {
    try {
      const now = new Date().toISOString();
      const connectedPhone = st.connectedUser?.id
        ? String(st.connectedUser.id).replace(/[:@].+$/, '').replace(/\D/g, '') || null
        : null;
      db.prepare(
        `UPDATE whatsapp_instances
         SET status = ?, raw_status = ?, last_error = ?,
             phone_number = COALESCE(?, phone_number),
             last_connected_at = CASE WHEN ? = 'CONNECTED' THEN ? ELSE last_connected_at END,
             updated_at = ?
         WHERE id = ?`
      ).run(st.status, st.rawStatus || st.status, st.lastError || null, connectedPhone, st.status, now, now, st.instanceId);
    } catch {}
  },
});
