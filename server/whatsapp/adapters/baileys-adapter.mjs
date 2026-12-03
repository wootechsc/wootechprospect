/**
 * Native Baileys Provider Adapter (wraps BaileysSessionManager)
 * 100% independent of WAHA and Meta Cloud API.
 */

import { defaultBaileysManager } from '../baileys-session-manager.mjs';

export class BaileysProviderAdapter {
  constructor({ manager = defaultBaileysManager } = {}) {
    this.provider = 'baileys';
    this.manager = manager;
  }

  getCapabilities() {
    return {
      provider: 'baileys',
      official: false,
      native: true,
      requiresExternalServer: false,
      disclaimer: 'Baileys é uma integração nativa não oficial sujeita a mudanças, restrições e bloqueios do WhatsApp.',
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

  async createInstance(instance) {
    return {
      externalSessionId: `baileys_${instance.tenant_id}_${instance.id}`,
      status: 'CREATED',
      rawStatus: 'created',
    };
  }

  async startInstance(instance, _creds = {}, opts = {}) {
    return this.manager.startSession({
      tenantId: instance.tenant_id,
      instanceId: instance.id,
      socketFactory: opts.socketFactory,
    });
  }

  async stopInstance(instance) {
    return this.manager.stopSession(instance.id, { clearAuth: false });
  }

  async restartInstance(instance, creds = {}, opts = {}) {
    await this.manager.stopSession(instance.id, { clearAuth: false });
    return this.startInstance(instance, creds, opts);
  }

  async deleteInstance(instance) {
    await this.manager.stopSession(instance.id, { clearAuth: true });
    return { deleted: true };
  }

  async getQRCode(instance) {
    const st = this.manager.getSessionStatus(instance.id);
    return { qrDataUrl: st.qrDataUrl || null, status: st.status };
  }

  async getStatus(instance) {
    return this.manager.getSessionStatus(instance.id);
  }

  async sendText(instance, _creds, { phone, text }) {
    return this.manager.sendText(instance.id, phone, text);
  }

  async getHealth() {
    return {
      ok: true,
      workerId: this.manager.workerId,
      activeSessions: this.manager.listActiveSessions().length,
    };
  }
}
