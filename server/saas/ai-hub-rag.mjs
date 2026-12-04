/**
 * AI Hub Multi-Tenant, RAG Knowledge Base & Agent Tool Policy Guard
 *
 * - Strictly isolates documents, chunks, embeddings, and AI credentials by `tenant_id`.
 * - Deletion invalidates all chunks and embeddings immediately.
 * - Tool Policy Guard enforces permissions, tenant context, approval rules for sensitive actions,
 *   and blocks SQL/shell injection attempts.
 */

import { db, uid } from '../db.mjs';
import { resolveAuthorizedTenant, logSaasAudit } from './tenancy.mjs';
import { hasPermission, requirePermission } from './rbac.mjs';

db.exec(`
  CREATE TABLE IF NOT EXISTS saas_knowledge_documents (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    title TEXT NOT NULL,
    source_type TEXT NOT NULL DEFAULT 'markdown',
    version INTEGER NOT NULL DEFAULT 1,
    content_hash TEXT,
    status TEXT NOT NULL DEFAULT 'indexed',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS saas_knowledge_chunks (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    document_id TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    content TEXT NOT NULL,
    vector_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_rag_docs_tenant ON saas_knowledge_documents(tenant_id, status);
  CREATE INDEX IF NOT EXISTS idx_rag_chunks_tenant ON saas_knowledge_chunks(tenant_id, document_id);
`);

// Lightweight deterministic 64-dim bag-of-trigrams embedding for local/test RAG
// (In PostgreSQL production, pairs with pgvector vector(1536) via pgVectorSearch)
export function computeLocalEmbedding(text, dims = 64) {
  const vec = new Array(dims).fill(0);
  const norm = String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = norm.split(' ').filter((t) => t.length >= 2);
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    vec[Math.abs(h) % dims] += 1;
  }
  const mag = Math.sqrt(vec.reduce((a, b) => a + b * b, 0)) || 1;
  return vec.map((v) => Number((v / mag).toFixed(5)));
}

function cosineSimilarity(a, b) {
  let dot = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) dot += a[i] * b[i];
  return dot;
}

export function chunkText(text, chunkSize = 500, overlap = 80) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  const chunks = [];
  let pos = 0;
  while (pos < clean.length) {
    chunks.push(clean.slice(pos, pos + chunkSize).trim());
    if (pos + chunkSize >= clean.length) break;
    pos += Math.max(1, chunkSize - overlap);
  }
  return chunks.filter(Boolean);
}

export function indexKnowledgeDocument({ tenantId, title, content, sourceType = 'markdown', actorUserId = null }) {
  const cleanTitle = String(title || '').trim();
  const cleanContent = String(content || '').trim();
  if (!cleanTitle || !cleanContent) throw new Error('Título e conteúdo são obrigatórios.');

  const docId = uid('kdoc');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO saas_knowledge_documents (id, tenant_id, title, source_type, version, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 'indexed', ?, ?)`
  ).run(docId, tenantId, cleanTitle.slice(0, 200), sourceType, now, now);

  const chunks = chunkText(cleanContent);
  const stmt = db.prepare(
    `INSERT INTO saas_knowledge_chunks (id, tenant_id, document_id, chunk_index, content, vector_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  chunks.forEach((c, idx) => {
    stmt.run(uid('kchk'), tenantId, docId, idx, c, JSON.stringify(computeLocalEmbedding(c)), now);
  });

  logSaasAudit({
    tenantId,
    actorUserId,
    action: 'rag.document.indexed',
    resource: 'knowledge_document',
    resourceId: docId,
    metadata: { chunksCount: chunks.length, sourceType },
  });

  return { documentId: docId, title: cleanTitle, chunksCount: chunks.length };
}

export function searchKnowledgeBase({ tenantId, query, limit = 5 }) {
  const qVec = computeLocalEmbedding(query);
  // STRICT tenant_id isolation: Tenant A NEVER sees Tenant B's chunks/embeddings!
  const rows = db
    .prepare(
      `SELECT c.id, c.document_id, d.title as document_title, c.chunk_index, c.content, c.vector_json
       FROM saas_knowledge_chunks c
       JOIN saas_knowledge_documents d ON d.id = c.document_id
       WHERE c.tenant_id = ? AND d.tenant_id = ?`
    )
    .all(tenantId, tenantId);

  return rows
    .map((r) => ({
      chunkId: r.id,
      documentId: r.document_id,
      citation: `${r.document_title}#${r.chunk_index + 1}`,
      content: r.content,
      score: Number(cosineSimilarity(qVec, JSON.parse(r.vector_json || '[]')).toFixed(4)),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(20, Number(limit) || 5)));
}

export function deleteKnowledgeDocument({ tenantId, documentId, actorUserId = null }) {
  db.prepare('DELETE FROM saas_knowledge_chunks WHERE tenant_id = ? AND document_id = ?').run(tenantId, documentId);
  const info = db.prepare('DELETE FROM saas_knowledge_documents WHERE tenant_id = ? AND id = ?').run(tenantId, documentId);
  logSaasAudit({
    tenantId,
    actorUserId,
    action: 'rag.document.deleted',
    resource: 'knowledge_document',
    resourceId: documentId,
  });
  return { deleted: info.changes > 0, documentId };
}

// ----------------------------------------------------------------------------
// Agent Tool Policy Guard (Deny-by-Default + Prompt Injection Protection)
// ----------------------------------------------------------------------------
export const AGENT_TOOL_POLICIES = {
  lookup_contact: { permission: 'contacts.read', requiresApproval: false },
  lookup_catalog: { permission: 'catalog.read', requiresApproval: false },
  search_knowledge: { permission: 'agents.read', requiresApproval: false },
  move_deal_stage: { permission: 'contacts.update', requiresApproval: false },
  create_charge: { permission: 'finance.manage', requiresApproval: true },
  delete_contact: { permission: 'contacts.delete', requiresApproval: true },
};

const FORBIDDEN_TOOL_RE = /(sql|exec|shell|bash|eval|drop\s+table|rm\s+-rf)/i;

export function executeAgentToolSafely({ tenantId, actorRole, toolName, args = {}, approved = false }) {
  if (!toolName || FORBIDDEN_TOOL_RE.test(String(toolName))) {
    return { allowed: false, code: 'TOOL_FORBIDDEN', error: 'Ferramenta proibida por política de segurança.' };
  }
  const policy = AGENT_TOOL_POLICIES[toolName];
  if (!policy) {
    return { allowed: false, code: 'UNKNOWN_TOOL', error: `Ferramenta '${toolName}' não autorizada.` };
  }
  if (!hasPermission(actorRole, policy.permission)) {
    return { allowed: false, code: 'FORBIDDEN_PERMISSION', error: `Agente sem permissão (${policy.permission}) para executar '${toolName}'.` };
  }
  if (policy.requiresApproval && !approved) {
    return {
      allowed: false,
      code: 'APPROVAL_REQUIRED',
      error: `Ação sensível '${toolName}' exige aprovação humana explícita.`,
    };
  }

  // Execute safe tenant-scoped tool
  if (toolName === 'search_knowledge') {
    return { allowed: true, result: searchKnowledgeBase({ tenantId, query: String(args.query || ''), limit: 3 }) };
  }
  if (toolName === 'lookup_contact') {
    const items = db
      .prepare('SELECT id, name, phone, stage FROM contacts WHERE tenant_id = ? LIMIT 10')
      .all(tenantId);
    return { allowed: true, result: items };
  }
  return { allowed: true, result: { executed: toolName, tenantId } };
}

export function registerAiHubRagRoutes(app) {
  const attachTenant = async (req, res, next) => {
    try {
      const requestedTenantId = req.headers['x-tenant-id'] || req.query?.tenantId || null;
      const resolved = await resolveAuthorizedTenant(req.authUser, requestedTenantId);
      if (!resolved.ok) return res.status(resolved.status).json({ error: resolved.error, code: resolved.code });
      req.tenant = resolved.tenant;
      req.tenantMembership = resolved.membership;
      return next();
    } catch (err) {
      return next(err);
    }
  };

  app.get('/api/saas/knowledge/documents', attachTenant, requirePermission('agents.read'), (req, res) => {
    const docs = db
      .prepare('SELECT * FROM saas_knowledge_documents WHERE tenant_id = ? ORDER BY created_at DESC')
      .all(req.tenant.id);
    res.json({ ok: true, documents: docs });
  });

  app.post('/api/saas/knowledge/documents', attachTenant, requirePermission('agents.update'), (req, res) => {
    try {
      const out = indexKnowledgeDocument({
        tenantId: req.tenant.id,
        title: req.body?.title,
        content: req.body?.content,
        sourceType: req.body?.sourceType || 'markdown',
        actorUserId: req.authUser?.id,
      });
      res.status(201).json({ ok: true, ...out });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/saas/knowledge/search', attachTenant, requirePermission('agents.read'), (req, res) => {
    const results = searchKnowledgeBase({
      tenantId: req.tenant.id,
      query: String(req.body?.query || ''),
      limit: Number(req.body?.limit) || 5,
    });
    res.json({ ok: true, results });
  });

  app.delete('/api/saas/knowledge/documents/:id', attachTenant, requirePermission('agents.update'), (req, res) => {
    const out = deleteKnowledgeDocument({
      tenantId: req.tenant.id,
      documentId: req.params.id,
      actorUserId: req.authUser?.id,
    });
    res.json({ ok: true, ...out });
  });
}
