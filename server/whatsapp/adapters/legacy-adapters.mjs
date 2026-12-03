/**
 * Preserved Legacy/Third-Party WhatsApp Adapters: Evolution API, Z-API, UAZAPI.
 */

import { cleanDigits, createNormalizedMessage } from '../types.mjs';

export class EvolutionProviderAdapter {
  constructor({ fetchImpl = fetch } = {}) {
    this.provider = 'evolution';
    this.fetch = fetchImpl;
  }
  getCapabilities() {
    return {
      provider: 'evolution',
      official: false,
      requiresExternalServer: true,
      disclaimer: 'Evolution API é um gateway não oficial de terceiros.',
      supportsQRCode: true,
      supportsText: true,
      supportsMedia: true,
      supportsTemplates: false,
    };
  }
  async getStatus(_instance, creds = {}) {
    return { status: creds.url && creds.apiKey && creds.instancia ? 'CONNECTED' : 'DISCONNECTED', rawStatus: 'configured' };
  }
  async sendText(_instance, creds = {}, { phone, text }) {
    const digits = cleanDigits(phone);
    if (!creds.url || !creds.apiKey || !creds.instancia) {
      return { sent: false, provider: 'evolution', reason: 'Evolution API incompleta.' };
    }
    const base = String(creds.url).replace(/\/+$/, '');
    const resp = await this.fetch(`${base}/message/sendText/${encodeURIComponent(creds.instancia)}`, {
      method: 'POST',
      headers: { apikey: creds.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ number: digits, text: String(text) }),
      signal: AbortSignal.timeout(12000),
    });
    if (!resp.ok) return { sent: false, provider: 'evolution', reason: `Evolution HTTP ${resp.status}` };
    return { sent: true, provider: 'evolution', official: false };
  }
  normalizeWebhook(body, { tenantId, instanceId }) {
    const chat = String(body?.data?.key?.remoteJid || '');
    if (!chat || body?.data?.key?.fromMe || /@g\.us$|@broadcast$|@newsletter$/i.test(chat)) return [];
    const phone = cleanDigits(chat.split('@')[0]);
    const text = body?.data?.message?.conversation || body?.data?.message?.extendedTextMessage?.text || '';
    if (!phone || !text) return [];
    return [
      createNormalizedMessage({
        tenantId,
        instanceId,
        provider: 'evolution',
        providerMessageId: body?.data?.key?.id || null,
        phone,
        contactName: body?.data?.pushName || phone,
        direction: 'inbound',
        content: text,
      }),
    ];
  }
}

export class ZapiProviderAdapter {
  constructor({ fetchImpl = fetch } = {}) {
    this.provider = 'zapi';
    this.fetch = fetchImpl;
  }
  getCapabilities() {
    return {
      provider: 'zapi',
      official: false,
      requiresExternalServer: true,
      disclaimer: 'Z-API é um gateway não oficial em nuvem.',
      supportsQRCode: true,
      supportsText: true,
      supportsMedia: true,
      supportsTemplates: false,
    };
  }
  async getStatus(_instance, creds = {}) {
    return { status: creds.instancia && creds.token ? 'CONNECTED' : 'DISCONNECTED', rawStatus: 'configured' };
  }
  async sendText(_instance, creds = {}, { phone, text }) {
    const digits = cleanDigits(phone);
    if (!creds.instancia || !creds.token) return { sent: false, provider: 'zapi', reason: 'Z-API incompleta.' };
    const headers = { 'Content-Type': 'application/json' };
    if (creds.clientToken) headers['Client-Token'] = creds.clientToken;
    const resp = await this.fetch(
      `https://api.z-api.io/instances/${encodeURIComponent(creds.instancia)}/token/${encodeURIComponent(creds.token)}/send-text`,
      { method: 'POST', headers, body: JSON.stringify({ phone: digits, message: String(text) }), signal: AbortSignal.timeout(12000) }
    );
    if (!resp.ok) return { sent: false, provider: 'zapi', reason: `Z-API HTTP ${resp.status}` };
    return { sent: true, provider: 'zapi', official: false };
  }
  normalizeWebhook(body, { tenantId, instanceId }) {
    if (body?.fromMe || body?.isGroup) return [];
    const phone = cleanDigits(body?.phone || '');
    const text = body?.text?.message || '';
    if (!phone || !text) return [];
    return [
      createNormalizedMessage({
        tenantId,
        instanceId,
        provider: 'zapi',
        providerMessageId: body?.messageId || null,
        phone,
        contactName: body?.senderName || phone,
        direction: 'inbound',
        content: text,
      }),
    ];
  }
}

export class UazapiProviderAdapter {
  constructor({ fetchImpl = fetch } = {}) {
    this.provider = 'uazapi';
    this.fetch = fetchImpl;
  }
  getCapabilities() {
    return {
      provider: 'uazapi',
      official: false,
      requiresExternalServer: true,
      disclaimer: 'UAZAPI é um gateway não oficial.',
      supportsQRCode: true,
      supportsText: true,
      supportsMedia: true,
      supportsTemplates: false,
    };
  }
  async getStatus(_instance, creds = {}) {
    return { status: creds.url && creds.token ? 'CONNECTED' : 'DISCONNECTED', rawStatus: 'configured' };
  }
  async sendText(_instance, creds = {}, { phone, text }) {
    const digits = cleanDigits(phone);
    if (!creds.url || !creds.token) return { sent: false, provider: 'uazapi', reason: 'UAZAPI incompleta.' };
    const base = String(creds.url).replace(/\/+$/, '');
    const resp = await this.fetch(`${base}/send/text`, {
      method: 'POST',
      headers: { token: creds.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ number: digits, text: String(text) }),
      signal: AbortSignal.timeout(12000),
    });
    if (!resp.ok) return { sent: false, provider: 'uazapi', reason: `UAZAPI HTTP ${resp.status}` };
    return { sent: true, provider: 'uazapi', official: false };
  }
  normalizeWebhook(body, { tenantId, instanceId }) {
    if (body?.message?.fromMe || body?.message?.isGroup) return [];
    const phone = cleanDigits(body?.message?.chatid || body?.phone || '');
    const text = body?.message?.text || body?.body || '';
    if (!phone || !text) return [];
    return [
      createNormalizedMessage({
        tenantId,
        instanceId,
        provider: 'uazapi',
        providerMessageId: body?.message?.id || body?.id || null,
        phone,
        contactName: body?.message?.senderName || phone,
        direction: 'inbound',
        content: text,
      }),
    ];
  }
}
