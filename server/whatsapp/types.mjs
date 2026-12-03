import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', '..', 'data');
const KEY_FILE = path.join(DATA_DIR, '.secret.key');

export const NORMALIZED_INSTANCE_STATES = Object.freeze([
  'CREATED',
  'INITIALIZING',
  'QR_REQUIRED',
  'AUTHENTICATING',
  'CONNECTED',
  'DEGRADED',
  'DISCONNECTED',
  'AWAITING_CONFIG',
  'RECONNECTING',
  'LOGGED_OUT',
  'ERROR',
  'STOPPED',
  'SUSPENDED',
]);

export const INSTANCE_STATE_LABELS_PT = Object.freeze({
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
});

export function mapRawStateToNormalized(raw) {
  const s = String(raw || '').toLowerCase();
  if (['connected', 'open', 'working', 'ready'].includes(s)) return 'CONNECTED';
  if (['qr', 'scan_qr_code', 'qr_required', 'qrcode'].includes(s)) return 'QR_REQUIRED';
  if (['connecting', 'starting', 'initializing'].includes(s)) return 'INITIALIZING';
  if (['authenticating', 'pairing'].includes(s)) return 'AUTHENTICATING';
  if (['reconnecting'].includes(s)) return 'RECONNECTING';
  if (['awaiting_config', 'unconfigured', 'pending_config', 'draft'].includes(s)) return 'AWAITING_CONFIG';
  if (['logged_out', 'loggedout'].includes(s)) return 'LOGGED_OUT';
  if (['stopped', 'paused'].includes(s)) return 'STOPPED';
  if (['suspended'].includes(s)) return 'SUSPENDED';
  if (['degraded'].includes(s)) return 'DEGRADED';
  if (['failed', 'error'].includes(s)) return 'ERROR';
  if (['created'].includes(s)) return 'CREATED';
  return 'DISCONNECTED';
}

export function createNormalizedMessage({
  id = `nmsg_${crypto.randomBytes(6).toString('hex')}`,
  tenantId,
  instanceId,
  provider,
  providerMessageId = null,
  conversationId = null,
  contactId = null,
  phone = null,
  contactName = null,
  direction = 'inbound',
  messageType = 'text',
  content = '',
  attachments = [],
  quotedMessageId = null,
  status = 'received',
  timestamp = new Date().toISOString(),
  metadata = {},
}) {
  return {
    id,
    tenantId,
    instanceId,
    provider,
    providerMessageId,
    dedupKey: providerMessageId ? `${tenantId}:${instanceId}:${providerMessageId}` : null,
    conversationId,
    contactId,
    phone: phone ? String(phone).replace(/\D/g, '') : null,
    contactName: contactName || null,
    direction,
    messageType,
    content: String(content || ''),
    attachments: Array.isArray(attachments) ? attachments : [],
    quotedMessageId,
    status,
    timestamp,
    metadata,
  };
}

function getMasterKey() {
  if (process.env.ZAPFLOW_MASTER_KEY && process.env.ZAPFLOW_MASTER_KEY.length === 64) {
    return Buffer.from(process.env.ZAPFLOW_MASTER_KEY, 'hex');
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(KEY_FILE)) {
    const raw = fs.readFileSync(KEY_FILE, 'utf8').trim();
    if (raw.length === 64) return Buffer.from(raw, 'hex');
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, key.toString('hex'), { mode: 0o600 });
  return key;
}

export function encryptJsonSecret(obj) {
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = typeof obj === 'string' ? obj : JSON.stringify(obj || {});
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

export function decryptJsonSecret(ciphertext) {
  if (!ciphertext || typeof ciphertext !== 'string') return {};
  if (!ciphertext.startsWith('enc:v1:')) {
    try {
      return JSON.parse(ciphertext);
    } catch {
      return {};
    }
  }
  const parts = ciphertext.split(':');
  if (parts.length !== 5) return {};
  try {
    const key = getMasterKey();
    const iv = Buffer.from(parts[2], 'base64');
    const tag = Buffer.from(parts[3], 'base64');
    const enc = Buffer.from(parts[4], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
  } catch {
    return {};
  }
}

export function cleanDigits(phone) {
  return String(phone || '').replace(/\D/g, '');
}
