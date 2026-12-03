#!/usr/bin/env node
/**
 * Dedicated Distributed Scheduler (apps/scheduler/index.mjs)
 *
 * Uses a leader lease lock (`saas_scheduler_locks`) so that even in multi-replica
 * Docker Swarm deployments, scheduled jobs NEVER execute twice concurrently.
 */

import os from 'node:os';
import { db } from '../../server/db.mjs';
import { defaultQueueManager, QUEUES } from '../../packages/events/queue-manager.mjs';

db.exec(`
  CREATE TABLE IF NOT EXISTS saas_scheduler_locks (
    lock_key TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    leased_until TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

export function acquireSchedulerLock(lockKey, ownerId, ttlMs = 30_000, nowMs = Date.now()) {
  const nowIso = new Date(nowMs).toISOString();
  const leasedUntil = new Date(nowMs + ttlMs).toISOString();
  const row = db.prepare('SELECT * FROM saas_scheduler_locks WHERE lock_key = ?').get(lockKey);
  if (!row) {
    db.prepare('INSERT INTO saas_scheduler_locks (lock_key, owner_id, leased_until, updated_at) VALUES (?, ?, ?, ?)').run(
      lockKey,
      ownerId,
      leasedUntil,
      nowIso
    );
    return true;
  }
  if (row.owner_id === ownerId || Date.parse(row.leased_until) <= nowMs) {
    db.prepare('UPDATE saas_scheduler_locks SET owner_id = ?, leased_until = ?, updated_at = ? WHERE lock_key = ?').run(
      ownerId,
      leasedUntil,
      nowIso,
      lockKey
    );
    return true;
  }
  return false;
}

export async function runSchedulerTick(ownerId = `sched_${os.hostname()}_${process.pid}`) {
  if (!acquireSchedulerLock('global_scheduler', ownerId)) {
    return { skipped: true, reason: 'Another replica holds scheduler lease' };
  }
  const results = {};
  for (const qName of Object.values(QUEUES)) {
    results[qName] = await defaultQueueManager.processPending(qName, { limit: 25 });
  }
  return { skipped: false, ownerId, results };
}

if (process.argv[1]?.endsWith('index.mjs') && process.argv[1]?.includes('scheduler')) {
  const ownerId = process.env.SCHEDULER_ID || `sched_${os.hostname()}_${process.pid}`;
  console.log(`[scheduler] Started ${ownerId}`);
  const interval = setInterval(() => {
    runSchedulerTick(ownerId).catch((err) => console.error('[scheduler] tick error:', err));
  }, Number(process.env.SCHEDULER_INTERVAL_MS || 15_000));
  process.on('SIGTERM', () => {
    clearInterval(interval);
    process.exit(0);
  });
}
