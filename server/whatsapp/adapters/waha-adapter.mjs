/**
 * WAHA Complementary Provider Adapter (Optional, Multi-Server, REST + Webhooks)
 * Documentation: https://waha.devlike.pro/
 *
 * Strictly independent from native Baileys.
 * Never required for ZapFlow to boot or operate Baileys/Meta instances.
 * Never exposes WAHA admin API keys to the browser.
 */

import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { cleanDigits, createNormalizedMessage, mapRawStateToNormalized } from '../types.mjs';

export function buildWahaSessionName(tenantId, instanceId) {
  const t = String(tenantId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const i = String(instanceId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return `tenant_${t}_instance_${i}`;
}

export class WahaProviderAdapter {
  constructor({ fetchImpl = fetch } = {}) {
    this.provider = 'waha';
    this.fetch = fetchImpl;
  }

  getCapabilities() {
    return {
      provider: 'waha',
      official: false,
      requiresExternalServer: true,
      disclaimer: 'WAHA é uma integração não oficial e opcional. Sujeita a limites da edição contratada e políticas do WhatsApp.',
      supportsQRCode: true,
      supportsPairingCode: true,
      supportsText: true,
      supportsMedia: true,
      supportsAudio: true,
      supportsDocument: true,
      supportsLocation: true,
      supportsContact: true,
      supportsTemplates: false,
      supportsMarkAsRead: true,
    };
  }

  _headers(creds = {}) {
    const h = { 'Content-Type': 'application/json' };
    const apiKey = creds.apiKey || process.env.WAHA_API_KEY || '';
    if (apiKey) h['X-Api-Key'] = apiKey;
    return h;
  }

  _baseUrl(creds = {}) {
    const url = String(creds.baseUrl || creds.url || process.env.WAHA_BASE_URL || '').trim().replace(/\/+$/, '');
    if (!url) throw new Error('Servidor WAHA não configurado. Cadastre um servidor WAHA no Mega Admin, informe a URL na instância ou defina WAHA_BASE_URL na stack.');
    return url;
  }

  async _request(url, options, creds = {}) {
    try {
      return await this.fetch(url, options);
    } catch (err) {
      const base = String(creds.baseUrl || creds.url || process.env.WAHA_BASE_URL || '').trim();
      const causeMsg = err?.cause?.code || err?.name || err?.message || 'erro de rede';
      const friendly =
        err?.name === 'TimeoutError'
          ? `Tempo esgotado ao comunicar com o servidor WAHA (${base}). Verifique se o serviço está ativo e acessível.`
          : `Não foi possível alcançar o servidor WAHA (${base}) [${causeMsg}]. Verifique se o container/serviço WAHA está em execução e se a URL está correta.`;
      throw Object.assign(new Error(friendly), { statusCode: 502, code: 'WAHA_UNREACHABLE' });
    }
  }

  async createInstance(instance, creds = {}) {
    const base = this._baseUrl(creds);
    let sessionName = instance.external_session_id || buildWahaSessionName(instance.tenant_id, instance.id);
    const buildBody = (name) => ({
      name,
      start: true,
      config: {
        metadata: {
          tenantId: instance.tenant_id,
          instanceId: instance.id,
        },
        webhooks: creds.webhookUrl
          ? [
              {
                url: creds.webhookUrl,
                events: ['message', 'message.ack', 'session.status'],
                hmac: creds.webhookSecret ? { key: creds.webhookSecret } : undefined,
              },
            ]
          : [],
      },
    });
    let resp = await this._request(
      `${base}/api/sessions`,
      {
        method: 'POST',
        headers: this._headers(creds),
        body: JSON.stringify(buildBody(sessionName)),
        signal: AbortSignal.timeout(12000),
      },
      creds
    );
    let json = await resp.json().catch(() => ({}));
    // WAHA Core (edição gratuita) só aceita a sessão 'default'
    const errText = String(json?.message || json?.error || '');
    if (
      !resp.ok &&
      resp.status !== 409 &&
      sessionName !== 'default' &&
      (resp.status === 422 || /only.*default|core/i.test(errText))
    ) {
      sessionName = 'default';
      resp = await this._request(
        `${base}/api/sessions`,
        {
          method: 'POST',
          headers: this._headers(creds),
          body: JSON.stringify(buildBody('default')),
          signal: AbortSignal.timeout(12000),
        },
        creds
      );
      json = await resp.json().catch(() => ({}));
    }
    if (!resp.ok && resp.status !== 409) {
      throw Object.assign(new Error(json?.message || `Servidor WAHA retornou HTTP ${resp.status} ao criar sessão.`), {
        statusCode: resp.status === 401 || resp.status === 403 ? 401 : 502,
      });
    }
    return {
      externalSessionId: sessionName,
      status: mapRawStateToNormalized(json?.status || 'starting'),
      rawStatus: json?.status || 'STARTING',
    };
  }

  async startInstance(instance, creds = {}) {
    // Ensure session exists on WAHA server (idempotent, 409 means already created)
    const created = await this.createInstance(instance, creds);
    const base = this._baseUrl(creds);
    const session = created?.externalSessionId || instance.external_session_id || buildWahaSessionName(instance.tenant_id, instance.id);
    const effectiveInst = { ...instance, external_session_id: session };
    const resp = await this._request(
      `${base}/api/sessions/${encodeURIComponent(session)}/start`,
      {
        method: 'POST',
        headers: this._headers(creds),
        signal: AbortSignal.timeout(12000),
      },
      creds
    );
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok && resp.status !== 409 && resp.status !== 422) {
      throw Object.assign(new Error(json?.message || `Servidor WAHA retornou HTTP ${resp.status} ao iniciar sessão.`), {
        statusCode: 502,
      });
    }
    let qrDataUrl = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const qrOut = await this.getQRCode(effectiveInst, creds);
        if (qrOut?.qrDataUrl) {
          qrDataUrl = qrOut.qrDataUrl;
          break;
        }
        const st = await this.getStatus(effectiveInst, creds);
        if (st?.status === 'CONNECTED') {
          return {
            externalSessionId: session,
            status: 'CONNECTED',
            rawStatus: st.rawStatus || 'WORKING',
            qrDataUrl: null,
          };
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 900));
    }
    return {
      externalSessionId: session,
      status: qrDataUrl ? 'QR_REQUIRED' : mapRawStateToNormalized(json?.status || 'starting'),
      rawStatus: json?.status || 'STARTING',
      qrDataUrl,
    };
  }

  async stopInstance(instance, creds = {}) {
    const base = this._baseUrl(creds);
    const session = instance.external_session_id || buildWahaSessionName(instance.tenant_id, instance.id);
    const resp = await this.fetch(`${base}/api/sessions/${encodeURIComponent(session)}/stop`, {
      method: 'POST',
      headers: this._headers(creds),
      signal: AbortSignal.timeout(12000),
    });
    if (!resp.ok) throw new Error(`WAHA stop HTTP ${resp.status}`);
    return { status: 'STOPPED', rawStatus: 'STOPPED' };
  }

  async restartInstance(instance, creds = {}) {
    const base = this._baseUrl(creds);
    const session = instance.external_session_id || buildWahaSessionName(instance.tenant_id, instance.id);
    const resp = await this.fetch(`${base}/api/sessions/${encodeURIComponent(session)}/restart`, {
      method: 'POST',
      headers: this._headers(creds),
      signal: AbortSignal.timeout(12000),
    });
    if (!resp.ok) throw new Error(`WAHA restart HTTP ${resp.status}`);
    return { status: 'INITIALIZING', rawStatus: 'RESTARTING' };
  }

  async deleteInstance(instance, creds = {}) {
    const base = this._baseUrl(creds);
    const session = instance.external_session_id || buildWahaSessionName(instance.tenant_id, instance.id);
    const resp = await this.fetch(`${base}/api/sessions/${encodeURIComponent(session)}`, {
      method: 'DELETE',
      headers: this._headers(creds),
      signal: AbortSignal.timeout(12000),
    });
    if (!resp.ok && resp.status !== 404) throw new Error(`WAHA delete HTTP ${resp.status}`);
    return { deleted: true };
  }

  async getQRCode(instance, creds = {}) {
    const base = this._baseUrl(creds);
    const session = instance.external_session_id || buildWahaSessionName(instance.tenant_id, instance.id);
    const resp = await this.fetch(`${base}/api/${encodeURIComponent(session)}/auth/qr?format=raw`, {
      method: 'GET',
      headers: this._headers(creds),
      signal: AbortSignal.timeout(12000),
    });
    if (resp.ok) {
      const ct = resp.headers.get('content-type') || '';
      if (ct.includes('image/')) {
        const buf = Buffer.from(await resp.arrayBuffer());
        return { qr: null, qrDataUrl: `data:${ct.split(';')[0]};base64,${buf.toString('base64')}`, status: 'QR_REQUIRED' };
      }
      const json = await resp.json().catch(() => ({}));
      const rawQr = json?.value || json?.qr || null;
      if (rawQr) {
        const qrDataUrl = await QRCode.toDataURL(rawQr, { width: 280, margin: 1 });
        return { qr: rawQr, qrDataUrl, status: 'QR_REQUIRED' };
      }
    }
    // Fallback para imagem PNG direta (/api/{session}/auth/qr?format=image)
    const imgResp = await this.fetch(`${base}/api/${encodeURIComponent(session)}/auth/qr?format=image`, {
      method: 'GET',
      headers: this._headers(creds),
      signal: AbortSignal.timeout(12000),
    });
    if (imgResp.ok && (imgResp.headers.get('content-type') || '').includes('image/')) {
      const buf = Buffer.from(await imgResp.arrayBuffer());
      const mime = imgResp.headers.get('content-type').split(';')[0];
      return { qr: null, qrDataUrl: `data:${mime};base64,${buf.toString('base64')}`, status: 'QR_REQUIRED' };
    }
    return { qr: null, qrDataUrl: null, status: 'INITIALIZING' };
  }

  async getStatus(instance, creds = {}) {
    const base = this._baseUrl(creds);
    const session = instance.external_session_id || buildWahaSessionName(instance.tenant_id, instance.id);
    const resp = await this.fetch(`${base}/api/sessions/${encodeURIComponent(session)}`, {
      method: 'GET',
      headers: this._headers(creds),
      signal: AbortSignal.timeout(10000),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) return { status: 'DISCONNECTED', rawStatus: `http_${resp.status}` };
    return {
      status: mapRawStateToNormalized(json?.status),
      rawStatus: json?.status || 'UNKNOWN',
      me: json?.me || null,
    };
  }

  async sendText(instance, creds = {}, { phone, text }) {
    const digits = cleanDigits(phone);
    if (!digits || !text) return { sent: false, provider: 'waha', reason: 'Telefone ou texto ausente.' };
    const base = this._baseUrl(creds);
    const session = instance.external_session_id || creds.session || buildWahaSessionName(instance.tenant_id, instance.id);
    const resp = await this.fetch(`${base}/api/sendText`, {
      method: 'POST',
      headers: this._headers(creds),
      body: JSON.stringify({ session, chatId: `${digits}@c.us`, text: String(text) }),
      signal: AbortSignal.timeout(12000),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) return { sent: false, provider: 'waha', reason: json?.message || `WAHA HTTP ${resp.status}` };
    return { sent: true, provider: 'waha', official: false, messageId: json?.id || json?._data?.id?.id || null };
  }

  async sendMedia(instance, creds = {}, { phone, mediaUrl, caption = '', mimetype = 'image/jpeg', filename = 'file' }) {
    const digits = cleanDigits(phone);
    const base = this._baseUrl(creds);
    const session = instance.external_session_id || creds.session || buildWahaSessionName(instance.tenant_id, instance.id);
    const resp = await this.fetch(`${base}/api/sendImage`, {
      method: 'POST',
      headers: this._headers(creds),
      body: JSON.stringify({ session, chatId: `${digits}@c.us`, file: { url: mediaUrl, mimetype, filename }, caption }),
      signal: AbortSignal.timeout(15000),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) return { sent: false, provider: 'waha', reason: json?.message || `WAHA media HTTP ${resp.status}` };
    return { sent: true, provider: 'waha', official: false, messageId: json?.id || null };
  }

  // --- Consultas de contato (somente leitura, nenhuma mensagem enviada) ---
  async checkExists(session, phone, creds = {}) {
    const base = this._baseUrl(creds);
    const params = new URLSearchParams({ phone: cleanDigits(phone), session });
    const resp = await this._request(
      `${base}/api/contacts/check-exists?${params}`,
      { method: 'GET', headers: this._headers(creds), signal: AbortSignal.timeout(12000) },
      creds
    );
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw Object.assign(new Error(`Consulta de contato retornou HTTP ${resp.status}.`), {
        statusCode: 502,
        code: 'WHATSAPP_CHECK_FAILED',
        httpStatus: resp.status,
      });
    }
    return { numberExists: Boolean(json?.numberExists), chatId: json?.chatId || '' };
  }

  async getContact(session, chatId, creds = {}) {
    const base = this._baseUrl(creds);
    const params = new URLSearchParams({ session, contactId: chatId });
    const resp = await this._request(
      `${base}/api/contacts?${params}`,
      { method: 'GET', headers: this._headers(creds), signal: AbortSignal.timeout(12000) },
      creds
    );
    if (!resp.ok) return null;
    const json = await resp.json().catch(() => null);
    if (!json || typeof json !== 'object') return null; // corpo vazio = fora da store
    return {
      name: json.name || '',
      pushname: json.pushname || json.pushName || '',
    };
  }

  async getProfilePicture(session, chatId, creds = {}) {
    const base = this._baseUrl(creds);
    const params = new URLSearchParams({ session, contactId: chatId });
    const resp = await this._request(
      `${base}/api/contacts/profile-picture?${params}`,
      { method: 'GET', headers: this._headers(creds), signal: AbortSignal.timeout(12000) },
      creds
    );
    if (!resp.ok) return '';
    const json = await resp.json().catch(() => ({}));
    // URL volátil/assinada: nunca gravar nem expor no front (proxy no backend).
    return typeof json?.profilePictureURL === 'string' ? json.profilePictureURL : '';
  }

  async getHealth(creds = {}) {
    try {
      const base = this._baseUrl(creds);
      const resp = await this.fetch(`${base}/api/server/status`, {
        headers: this._headers(creds),
        signal: AbortSignal.timeout(5000),
      });
      return { ok: resp.ok, status: resp.status };
    } catch (err) {
      return { ok: false, error: err?.message || 'WAHA unreachable' };
    }
  }

  verifyWebhookSignature(rawBody, signatureHeader, secret) {
    if (!secret) return true;
    if (!signatureHeader) return false;
    const expected = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
    const a = Buffer.from(String(signatureHeader));
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  normalizeWebhook(body, { tenantId, instanceId }) {
    if (!body || typeof body !== 'object') return [];
    if (body.event === 'message' && body.payload) {
      const p = body.payload;
      const jid = String(p.from || '');
      const isDirect = jid.endsWith('@c.us') || jid.endsWith('@s.whatsapp.net');
      if (!isDirect || p.fromMe || !p.body) return [];
      const phone = cleanDigits(jid.split('@')[0]);
      return [
        createNormalizedMessage({
          tenantId,
          instanceId,
          provider: 'waha',
          providerMessageId: p.id || null,
          phone,
          contactName: p._data?.notifyName || p._data?.pushName || phone,
          direction: 'inbound',
          messageType: p.hasMedia ? 'media' : 'text',
          content: String(p.body || ''),
          metadata: { session: body.session, event: body.event },
        }),
      ];
    }
    return [];
  }
}
