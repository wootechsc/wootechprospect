/**
 * Garante que:
 * 1) sendWhatsAppTextUnified respeita opts.instanceId mesmo quando outro provedor global está ativo em Conexões.
 * 2) BaileysSessionManager desembrulha containers aninhados (ex.: deviceSentMessage -> ephemeralMessage -> extendedTextMessage).
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { db, setSetting } = await import('../server/db.mjs');
await import('../server/whatsapp/provider-manager.mjs');
const { BaileysSessionManager, defaultBaileysManager } = await import('../server/whatsapp/baileys-session-manager.mjs');
const { sendWhatsAppTextUnified, sendWhatsAppAudioUnified } = await import('../server/whatsapp-dispatcher.mjs');

// 1. Roteamento por instanceId explícita mesmo com provedor legado ativo
setSetting('garimpo_connections', { active: { whatsapp: 'waha' }, providers: {} });
const instId = 'inst_test_ddd47';
const now = new Date().toISOString();
db.prepare(
  `INSERT INTO whatsapp_instances (id, tenant_id, name, provider, phone_number, status, raw_status, created_at, updated_at)
   VALUES (?, 'ten_default', 'Paulo', 'baileys', '554792701014', 'CONNECTED', 'open', ?, ?)`
).run(instId, now, now);

const sentCalls = [];
defaultBaileysManager.sessions.set(instId, {
  tenantId: 'ten_default',
  instanceId: instId,
  status: 'CONNECTED',
  rawStatus: 'open',
  sentIds: new Set(),
  sock: {
    onWhatsApp: async (p) => [{ exists: true, jid: `${p}@s.whatsapp.net` }],
    sendMessage: async (jid, content) => {
      sentCalls.push({ jid, content });
      return { key: { id: 'wa_msg_test_1' } };
    },
  },
});

try {
  const res = await sendWhatsAppTextUnified('5548988003260', 'oi', { instanceId: instId });
  assert.equal(res.sent, true);
  assert.equal(res.sentViaWhatsApp, true);
  assert.equal(res.provider, 'baileys');
  assert.equal(res.instanceId, instId);
  assert.equal(sentCalls.length, 1);
  assert.equal(sentCalls[0].jid, '5548988003260@s.whatsapp.net');
  assert.deepEqual(sentCalls[0].content, { text: 'oi' });
  const audioDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zapflow-audio-'));
  const audioFile = path.join(audioDir, 'test.mp3');
  fs.writeFileSync(audioFile, Buffer.from('fake-audio'));
  const audioRes = await sendWhatsAppAudioUnified('5548988003260', audioFile, { instanceId: instId });
  assert.equal(audioRes.sent, true, 'áudio deve usar a instância multi-sessão selecionada');
  assert.equal(sentCalls.length, 2);
  assert.equal(sentCalls[1].content.mimetype, 'audio/mpeg');
  fs.rmSync(audioDir, { recursive: true, force: true });
} finally {
  defaultBaileysManager.sessions.delete(instId);
}

// 2. Desembrulho de containers aninhados no BaileysSessionManager
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zapflow-baileys-unwrap-'));
const received = [];
const mgr = new BaileysSessionManager({
  workerId: 'test-unwrap-worker',
  sessionsRoot: tmpDir,
  onNormalizedMessage: async (msg) => {
    received.push(msg);
  },
});

let mockSock = null;
try {
  await mgr.startSession({
    tenantId: 'ten_default',
    instanceId: 'inst_unwrap_1',
    socketFactory: () => {
      mockSock = {
        ev: new EventEmitter(),
        user: { id: '554792701014:20@s.whatsapp.net', name: 'Paulo' },
        end: () => {},
      };
      setTimeout(() => mockSock.ev.emit('connection.update', { connection: 'open' }), 10);
      return mockSock;
    },
  });

  await mockSock.ev.emit('messages.upsert', {
    type: 'notify',
    messages: [
      {
        key: { id: 'wamid.nested.1', remoteJid: '5548988003260@s.whatsapp.net', fromMe: false },
        pushName: 'Paulo SC',
        messageTimestamp: Math.floor(Date.now() / 1000),
        message: {
          deviceSentMessage: {
            message: {
              ephemeralMessage: {
                message: {
                  extendedTextMessage: { text: 'oi' },
                },
              },
            },
          },
        },
      },
    ],
  });

  // Aguarda listener async
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(received.length, 1);
  assert.equal(received[0].phone, '5548988003260');
  assert.equal(received[0].content, 'oi');
  assert.equal(received[0].direction, 'inbound');
} finally {
  await mgr.stopSession('inst_unwrap_1', { clearAuth: false });
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log('✅ Roteamento por instanceId e desembrulho aninhado do Baileys validados.');
