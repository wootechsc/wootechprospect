#!/usr/bin/env node
/**
 * Dedicated Native Baileys Worker Process (apps/whatsapp-baileys/worker.mjs)
 *
 * - Runs completely independently of WAHA and Meta Cloud API.
 * - Registers itself in `whatsapp_provider_nodes` with periodic heartbeat.
 * - Claims and restores assigned Baileys sessions using exclusive fencing leases.
 * - Supports graceful shutdown (SIGTERM / SIGINT) releasing leases cleanly.
 */

import os from 'node:os';
import { db } from '../../server/db.mjs';
import { BaileysSessionManager, acquireSessionLease, deliverToInbox } from '../../server/whatsapp/baileys-session-manager.mjs';

const WORKER_ID = process.env.BAILEYS_WORKER_ID || `baileys_${os.hostname()}_${process.pid}`;
const MAX_SESSIONS = Number(process.env.BAILEYS_MAX_SESSIONS || 50);
const HEARTBEAT_MS = Number(process.env.BAILEYS_HEARTBEAT_MS || 20_000);

const manager = new BaileysSessionManager({
  onNormalizedMessage: deliverToInbox,
  workerId: WORKER_ID,
  onStatusChange: (st) => {
    try {
      db.prepare('UPDATE whatsapp_instances SET status = ?, raw_status = ?, last_error = ?, updated_at = ? WHERE id = ?').run(
        st.status,
        st.rawStatus || st.status,
        st.lastError || null,
        new Date().toISOString(),
        st.instanceId
      );
    } catch {}
  },
});

function registerHeartbeat() {
  const now = new Date().toISOString();
  const activeCount = manager.listActiveSessions().length;
  db.prepare(
    `INSERT INTO whatsapp_provider_nodes (id, provider, name, region, max_sessions, active_sessions, priority, status, last_heartbeat_at, created_at)
     VALUES (?, 'baileys', ?, ?, ?, ?, 100, 'online', ?, ?)
     ON CONFLICT(id) DO UPDATE SET active_sessions = excluded.active_sessions, status = 'online', last_heartbeat_at = excluded.last_heartbeat_at`
  ).run(WORKER_ID, WORKER_ID, process.env.WORKER_REGION || 'br-south', MAX_SESSIONS, activeCount, now, now);

  // Renew leases for all owned sessions
  for (const st of manager.listActiveSessions()) {
    acquireSessionLease({ instanceId: st.instanceId, tenantId: st.tenantId, workerId: WORKER_ID });
  }
}

async function restoreSavedSessions() {
  const rows = db
    .prepare("SELECT id, tenant_id FROM whatsapp_instances WHERE provider = 'baileys' AND status IN ('CONNECTED','RECONNECTING','INITIALIZING') LIMIT ?")
    .all(MAX_SESSIONS);
  for (const r of rows) {
    if (manager.hasSavedSession(r.tenant_id, r.id)) {
      await manager.startSession({ tenantId: r.tenant_id, instanceId: r.id });
    }
  }
}

if (process.argv[1]?.endsWith('worker.mjs')) {
  console.log(`[baileys-worker] Starting ${WORKER_ID} (maxSessions=${MAX_SESSIONS})`);
  registerHeartbeat();
  const timer = setInterval(registerHeartbeat, HEARTBEAT_MS);
  restoreSavedSessions().catch((err) => console.error('[baileys-worker] restore error:', err));

  const shutdown = async () => {
    console.log(`[baileys-worker] Graceful shutdown for ${WORKER_ID}...`);
    clearInterval(timer);
    await manager.gracefulShutdown();
    db.prepare("UPDATE whatsapp_provider_nodes SET status = 'offline', active_sessions = 0 WHERE id = ?").run(WORKER_ID);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

export { manager as baileysWorkerManager, registerHeartbeat };
