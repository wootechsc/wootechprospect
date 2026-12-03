/**
 * Official WhatsApp Cloud API (Meta) Adapter
 * Documentation: https://developers.facebook.com/docs/whatsapp/cloud-api/
 */

import crypto from 'node:crypto';
import { cleanDigits, createNormalizedMessage } from '../types.mjs';

export class MetaProviderAdapter {
  constructor({ fetchImpl = fetch, apiVersion = process.env.META_GRAPH_API_VERSION || 'v21.0' } = {}) {
    this.provider = 'meta';
    this.fetch = fetchImpl;
    this.apiVersion = apiVersion;
  }

  getCapabilities() {
    return {
      provider: 'meta',
      official: true,
      requiresExternalServer: false,
      disclaimer: 'API Oficial da Meta (WhatsApp Business Platform). Requer WABA e templates aprovados fora da janela de 24h.',
      supportsQRCode: false,
      supportsPairingCode: false,
      supportsText: true,
      supportsMedia: true,
      supportsAudio: true,
      supportsDocument: true,
      supportsLocation: true,
      supportsContact: true,
      supportsTemplates: true,
      supportsMarkAsRead: true,
    };
  }

  async getStatus(_instance, creds = {}) {
    const configured = Boolean(creds.phoneNumberId && creds.token);
    return {
      status: configured ? 'CONNECTED' : 'DISCONNECTED',
      rawStatus: configured ? 'configured' : 'missing_credentials',
    };
  }

  async sendText(_instance, creds = {}, { phone, text }) {
    const digits = cleanDigits(phone);
    if (!digits || !text) return { sent: false, provider: 'meta', reason: 'Telefone ou mensagem vazios.' };
    if (!creds.phoneNumberId || !creds.token) {
      return { sent: false, provider: 'meta', reason: 'Phone Number ID ou Token da Meta ausente.' };
    }
    const resp = await this.fetch(
      `https://graph.facebook.com/${this.apiVersion}/${encodeURIComponent(creds.phoneNumberId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.token}`,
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
      }
    );
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return { sent: false, provider: 'meta', official: true, reason: json?.error?.message || `Meta HTTP ${resp.status}` };
    }
    return { sent: true, provider: 'meta', official: true, messageId: json?.messages?.[0]?.id || null };
  }

  async sendTemplate(_instance, creds = {}, { phone, templateName, languageCode = 'pt_BR', components = [] }) {
    const digits = cleanDigits(phone);
    if (!creds.phoneNumberId || !creds.token) {
      return { sent: false, provider: 'meta', reason: 'Credenciais Meta ausentes.' };
    }
    const resp = await this.fetch(
      `https://graph.facebook.com/${this.apiVersion}/${encodeURIComponent(creds.phoneNumberId)}/messages`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${creds.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: digits,
          type: 'template',
          template: { name: templateName, language: { code: languageCode }, components },
        }),
        signal: AbortSignal.timeout(12000),
      }
    );
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) return { sent: false, provider: 'meta', official: true, reason: json?.error?.message || `Meta HTTP ${resp.status}` };
    return { sent: true, provider: 'meta', official: true, messageId: json?.messages?.[0]?.id || null };
  }

  verifyWebhookSignature(rawBody, signatureHeader, appSecret) {
    if (!appSecret || !signatureHeader) return false;
    const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
    const a = Buffer.from(String(signatureHeader));
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  normalizeWebhook(body, { tenantId, instanceId }) {
    const out = [];
    if (!Array.isArray(body?.entry)) return out;
    for (const entry of body.entry) {
      for (const change of entry.changes || []) {
        const val = change.value || {};
        const contacts = val.contacts || [];
        for (const msg of val.messages || []) {
          const from = cleanDigits(msg.from);
          const text = msg.text?.body || msg.button?.text || msg.interactive?.button_reply?.title || '';
          if (!from || !text) continue;
          const contactName = contacts.find((c) => cleanDigits(c.wa_id) === from)?.profile?.name || from;
          out.push(
            createNormalizedMessage({
              tenantId,
              instanceId,
              provider: 'meta',
              providerMessageId: msg.id || null,
              phone: from,
              contactName,
              direction: 'inbound',
              messageType: msg.type || 'text',
              content: text,
              metadata: { wabaPhoneNumberId: val.metadata?.phone_number_id || null },
            })
          );
        }
      }
    }
    return out;
  }
}
