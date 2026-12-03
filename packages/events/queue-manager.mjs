/**
 * Durable Queue & Transactional Outbox Manager
 *
 * - Uses BullMQ + Redis/Valkey when REDIS_URL is configured and `bullmq` is installed.
 * - Uses SQLite-backed durable queue (`saas_job_queue` + `saas_job_dlq`) as guaranteed
 *   persistent fallback so jobs survive worker restarts even in standalone mode.
 * - Supports tenant-scoped queues, idempotency keys, retries with backoff, and DLQ.
 */

import { db, uid } from '../../server/db.mjs';

db.exec(`
  CREATE TABLE IF NOT EXISTS saas_job_queue (
    id TEXT PRIMARY KEY,
    queue_name TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    job_name TEXT NOT NULL,
    idempotency_key TEXT,
    payload_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'waiting',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    run_after TEXT NOT NULL,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (queue_name, tenant_id, idempotency_key)
  );

  CREATE TABLE IF NOT EXISTS saas_job_dlq (
    id TEXT PRIMARY KEY,
    original_job_id TEXT NOT NULL,
    queue_name TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    job_name TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    error_message TEXT,
    failed_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS domain_outbox_events (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    published INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    published_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_jobs_pending ON saas_job_queue(queue_name, status, run_after);
  CREATE INDEX IF NOT EXISTS idx_outbox_unpublished ON domain_outbox_events(published, created_at);
`);

export const QUEUES = Object.freeze({
  MESSAGES: 'whatsapp-messages',
  WEBHOOKS_IN: 'webhooks-inbound',
  WEBHOOKS_OUT: 'webhooks-outbound',
  FOLLOWUP: 'followup-sequences',
  AUTOMATIONS: 'workflow-automations',
  AI_AGENTS: 'ai-agent-runs',
  NOTIFICATIONS: 'notifications',
  BILLING: 'billing-reconciliation',
  DOCUMENTS: 'rag-documents',
});

export class DurableQueueManager {
  constructor() {
    this.handlers = new Map();
    this.bullQueues = new Map();
  }

  async _getBullQueue(queueName) {
    if (!process.env.REDIS_URL) return null;
    if (this.bullQueues.has(queueName)) return this.bullQueues.get(queueName);
    const bull = await import('bullmq').catch(() => null);
    if (!bull) return null;
    const q = new bull.Queue(queueName, { connection: { url: process.env.REDIS_URL } });
    this.bullQueues.set(queueName, q);
    return q;
  }

  registerHandler(queueName, fn) {
    this.handlers.set(queueName, fn);
  }

  enqueue({ queueName, tenantId, jobName, payload = {}, idempotencyKey = null, delayMs = 0, maxAttempts = 3 }) {
    if (idempotencyKey) {
      const existing = db
        .prepare('SELECT id, status FROM saas_job_queue WHERE queue_name = ? AND tenant_id = ? AND idempotency_key = ?')
        .get(queueName, tenantId, idempotencyKey);
      if (existing) {
        return { enqueued: false, duplicate: true, jobId: existing.id, status: existing.status };
      }
    }
    const id = uid('job');
    const now = new Date();
    const runAfter = new Date(now.getTime() + Math.max(0, Number(delayMs) || 0)).toISOString();
    db.prepare(
      `INSERT INTO saas_job_queue (id, queue_name, tenant_id, job_name, idempotency_key, payload_json, status, attempts, max_attempts, run_after, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'waiting', 0, ?, ?, ?, ?)`
    ).run(id, queueName, tenantId, jobName, idempotencyKey, JSON.stringify(payload), maxAttempts, runAfter, now.toISOString(), now.toISOString());

    // Mirror to BullMQ if REDIS_URL is active
    this._getBullQueue(queueName)
      .then((q) => {
        if (q) q.add(jobName, { jobId: id, tenantId, payload }, { delay: delayMs, attempts: maxAttempts, jobId: idempotencyKey || id }).catch(() => {});
      })
      .catch(() => {});

    return { enqueued: true, duplicate: false, jobId: id, status: 'waiting' };
  }

  /**
   * Processes due jobs for `queueName` persistently.
   * Failed jobs retry with backoff until `max_attempts`, then move to `saas_job_dlq`.
   */
  async processPending(queueName, { limit = 25 } = {}) {
    const handler = this.handlers.get(queueName);
    if (!handler) return { processed: 0, succeeded: 0, failed: 0 };
    const nowIso = new Date().toISOString();
    const due = db
      .prepare(
        `SELECT * FROM saas_job_queue
         WHERE queue_name = ? AND status IN ('waiting', 'retrying') AND run_after <= ?
         ORDER BY run_after ASC LIMIT ?`
      )
      .all(queueName, nowIso, limit);

    let succeeded = 0;
    let failed = 0;

    for (const job of due) {
      const attempt = Number(job.attempts) + 1;
      db.prepare("UPDATE saas_job_queue SET status = 'active', attempts = ?, updated_at = ? WHERE id = ?").run(
        attempt,
        new Date().toISOString(),
        job.id
      );
      try {
        await handler({
          id: job.id,
          queueName: job.queue_name,
          tenantId: job.tenant_id,
          jobName: job.job_name,
          payload: JSON.parse(job.payload_json || '{}'),
          attempt,
        });
        db.prepare("UPDATE saas_job_queue SET status = 'completed', last_error = NULL, updated_at = ? WHERE id = ?").run(
          new Date().toISOString(),
          job.id
        );
        succeeded += 1;
      } catch (err) {
        failed += 1;
        const errMsg = String(err?.message || err).slice(0, 500);
        if (attempt >= Number(job.max_attempts)) {
          db.prepare("UPDATE saas_job_queue SET status = 'dead', last_error = ?, updated_at = ? WHERE id = ?").run(
            errMsg,
            new Date().toISOString(),
            job.id
          );
          db.prepare(
            `INSERT INTO saas_job_dlq (id, original_job_id, queue_name, tenant_id, job_name, payload_json, error_message, failed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(uid('dlq'), job.id, job.queue_name, job.tenant_id, job.job_name, job.payload_json, errMsg, new Date().toISOString());
        } else {
          const nextRun = new Date(Date.now() + 1000 * 2 ** attempt).toISOString();
          db.prepare("UPDATE saas_job_queue SET status = 'retrying', run_after = ?, last_error = ?, updated_at = ? WHERE id = ?").run(
            nextRun,
            errMsg,
            new Date().toISOString(),
            job.id
          );
        }
      }
    }

    return { processed: due.length, succeeded, failed };
  }

  recordOutboxEvent({ tenantId, eventType, payload = {} }) {
    const id = uid('evt');
    db.prepare(
      'INSERT INTO domain_outbox_events (id, tenant_id, event_type, payload_json, published, created_at) VALUES (?, ?, ?, ?, 0, ?)'
    ).run(id, tenantId, eventType, JSON.stringify(payload), new Date().toISOString());
    return id;
  }

  getQueueStats() {
    const rows = db.prepare('SELECT queue_name, status, COUNT(*) as c FROM saas_job_queue GROUP BY queue_name, status').all();
    const dlqCount = Number(db.prepare('SELECT COUNT(*) as c FROM saas_job_dlq').get()?.c || 0);
    return { byQueueStatus: rows, dlqCount };
  }
}

export const defaultQueueManager = new DurableQueueManager();
