import crypto from 'node:crypto';
import { db } from './db.mjs';
import { isPostgresBackend } from '../packages/database/config.mjs';
import {
  hashPassword,
  verifyPassword,
  hasAnyUser,
  findUserById,
  findUserByEmail,
  createUser,
  updateUserPassword,
  findPasswordResetByTokenHash,
  consumePasswordReset,
  createSession as createSessionRecord,
  findSessionUserByToken,
  deleteSessionByToken,
  deleteUserSessions,
  countActiveSessions,
  getAppSetting,
  setAppSetting,
  logAuthAudit,
  listAuthAudit,
  verifyApiKeyHash,
  listTrackingAllowedOrigins,
  sha256,
} from './auth-store.mjs';

const SESSION_COOKIE = 'zapflow_sid';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

if (!isPostgresBackend()) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL DEFAULT 'admin',
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      ip TEXT,
      user_agent TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_audit_log (
      id TEXT PRIMARY KEY,
      event TEXT NOT NULL,
      email TEXT,
      ip TEXT,
      user_agent TEXT,
      detail TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_password_resets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_auth_sessions_token ON auth_sessions(token_hash);
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
  `);
}

export { hashPassword, verifyPassword, hasAnyUser };

export function validatePasswordStrength(password) {
  const s = String(password || '');
  if (s.length < 8) return 'A senha precisa ter pelo menos 8 caracteres.';
  if (s.length > 128) return 'A senha excede o limite máximo de 128 caracteres.';
  if (!/[A-Za-zÀ-ÿ]/.test(s) || !/\d/.test(s)) {
    return 'A senha precisa conter pelo menos uma letra e um número.';
  }
  return null;
}

function getClientIp(req) {
  // req.ip respeita o 'trust proxy' do Express. Ler o primeiro item do
  // X-Forwarded-For deixava qualquer um trocar de "IP" a cada tentativa e
  // driblar o limite de login.
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function isHttpsRequest(req) {
  return Boolean(req.secure || String(req.headers['x-forwarded-proto'] || '').toLowerCase().includes('https'));
}

function setSessionCookie(req, res, rawToken) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isHttpsRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isHttpsRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

async function logAudit(event, req, email = null, detail = null) {
  try {
    await logAuthAudit({
      event,
      email: email || null,
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'],
      detail,
    });
  } catch {}
}

async function createSession(userId, req) {
  const { rawToken } = await createSessionRecord({
    userId,
    ip: getClientIp(req),
    userAgent: req.headers['user-agent'],
  });
  return rawToken;
}

export async function getSessionUser(req) {
  const cookies = parseCookies(req);
  const rawToken = cookies[SESSION_COOKIE];
  if (!rawToken) return null;
  return findSessionUserByToken(rawToken);
}

// --- In-memory Sliding Window Rate Limiters ---
function createRateLimiter({ windowMs, max }) {
  const hits = new Map();
  return (req, res, next) => {
    const ip = getClientIp(req);
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter((ts) => now - ts < windowMs);
    if (arr.length >= max) {
      const retrySec = Math.max(1, Math.ceil((windowMs - (now - arr[0])) / 1000));
      res.setHeader('Retry-After', String(retrySec));
      return res.status(429).json({
        error: `Muitas tentativas. Aguarde ${retrySec}s antes de tentar novamente.`,
        retryAfterSeconds: retrySec,
      });
    }
    arr.push(now);
    hits.set(ip, arr);
    if (hits.size > 5000) {
      for (const [k, v] of hits.entries()) {
        if (!v.length || now - v[v.length - 1] >= windowMs) hits.delete(k);
      }
    }
    return next();
  };
}

const authRateLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });
const apiRateLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 400 });
// O /mcp fica fora da /api; sem limite, dava para testar tokens sem parar.
export const mcpRateLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 120 });

// --- Security Headers Middleware ---
export function securityHeadersMiddleware(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  res.setHeader('X-XSS-Protection', '0');
  if (isHttpsRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "img-src 'self' data: blob: https:",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "script-src 'self' 'unsafe-inline'",
      "connect-src 'self' https: ws: wss:",
      "media-src 'self' blob: data:",
    ].join('; ')
  );
  next();
}

// --- Strict Origin-Checked CORS (no wildcard '*') ---
function isAllowedOrigin(origin, req) {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    const reqHost = String(req.headers.host || '').toLowerCase();
    if (u.host.toLowerCase() === reqHost) return true;
    const configuredUrl = String(process.env.APP_URL || '').trim();
    if (configuredUrl) {
      try {
        if (new URL(configuredUrl).origin === u.origin) return true;
      } catch {}
    }
    // Antes também liberava qualquer origem em localhost ou rede privada: qualquer outro app
    // ou página nessas origens lia a API e mandava POST com a sessão do admin.
    // Acesso pela rede local continua funcionando, porque a origem é o mesmo host da requisição.
    return false;
  } catch {
    return false;
  }
}

// Origem cadastrada em algum site ativo do Rastreamento (campo "origens permitidas").
async function isTrackingSiteOrigin(origin) {
  try {
    const rows = await listTrackingAllowedOrigins();
    return rows.some((allowed) => String(allowed || '').split(/[,\s]+/).includes(origin));
  } catch {
    return false;
  }
}

export async function strictCorsMiddleware(req, res, next) {
  const origin = req.headers.origin;
  // /t/collect recebe eventos do SDK instalado nos sites dos clientes (outra origem). Sem estes
  // cabeçalhos o navegador barra o envio. Só para origens cadastradas, e sem cookie (sem credenciais):
  // a rota é pública e não dá acesso ao painel.
  if (req.path === '/t/collect' && origin && (await isTrackingSiteOrigin(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-ZapFlow-Signature, X-ZapFlow-Timestamp');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
    if (req.method === 'OPTIONS') return res.status(204).end();
    return next();
  }
  if (origin && isAllowedOrigin(origin, req)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  return next();
}

// --- Bearer API Key / MCP Token verification ---
async function verifyBearerToken(req) {
  const auth = String(req.headers.authorization || '');
  if (!auth.startsWith('Bearer ')) return false;
  const raw = auth.slice(7).trim();
  if (!raw) return false;

  // Check MCP token
  const mcpToken = String((await getAppSetting('mcp_token', '')) || '');
  if (mcpToken && raw.length === mcpToken.length) {
    try {
      if (crypto.timingSafeEqual(Buffer.from(raw), Buffer.from(mcpToken))) return true;
    } catch {}
  }

  // Check saved API keys table (garimpo_api_keys)
  try {
    const row = await verifyApiKeyHash(sha256(raw));
    if (row) return true;
  } catch {}
  return false;
}

// Public API allowlist (strictly minimal!)
const PUBLIC_API_PATHS = new Set([
  '/api/health',
  '/api/health/db',
  '/api/auth/status',
  '/api/auth/setup',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/reset-password',
  '/api/auth/reset-password/validate',
  '/api/whatsapp/webhook',
  '/api/integrations/google-calendar/callback',
  '/api/saas/branding/resolve',
]);

export function requireAuthMiddleware(req, res, next) {
  // As rotas do Express não diferenciam maiúsculas: /API/bootstrap cai em /api/bootstrap.
  // O filtro precisa enxergar o caminho do mesmo jeito, senão /API/... passa sem login.
  const path = req.path.toLowerCase();
  if (!path.startsWith('/api/')) return next();
  if (PUBLIC_API_PATHS.has(path)) return next();
  if (path.startsWith('/api/v1/whatsapp/webhooks/') || path.startsWith('/api/saas/billing/webhooks/')) return next();

  const handle = async () => {
    // 1) Bearer API Key / MCP token (stateless, no CSRF needed) — só na API pública /api/v1.
    // Antes valia em toda a /api: um token de integração vazado virava acesso de admin.
    if (path.startsWith('/api/v1/') && (await verifyBearerToken(req))) {
      req.authType = 'bearer';
      return next();
    }

    // 2) HttpOnly session cookie
    const user = await getSessionUser(req);
    if (!user) {
      return res.status(401).json({
        error: 'Autenticação necessária para acessar este recurso.',
        code: 'AUTH_REQUIRED',
      });
    }

    // 3) CSRF Origin check on state-changing cookie requests
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin && !isAllowedOrigin(origin, req)) {
        await logAudit('csrf_blocked', req, user.email, `Origin rejeitada: ${origin}`);
        return res.status(403).json({ error: 'Origem da requisição bloqueada por proteção CSRF.' });
      }
    }

    req.authUser = user;
    req.authType = 'session';
    return next();
  };

  // Check API rate limit on all API requests
  return apiRateLimiter(req, res, () => {
    handle().catch(next);
  });
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// --- Register Auth Routes ---
export function registerAuthRoutes(app) {
  // Estas rotas são registradas antes do requireAuthMiddleware, então
  // req.authUser ainda não existe aqui: lê a sessão direto do cookie.
  app.use('/api/auth', wrap(async (req, _res, next) => {
    if (!req.authUser) {
      const user = await getSessionUser(req);
      if (user) req.authUser = user;
    }
    next();
  }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/auth/status', wrap(async (req, res) => {
    const initialized = await hasAnyUser();
    const user = initialized ? await getSessionUser(req) : null;
    const sessionsCount = user ? await countActiveSessions(user.id) : 0;
    res.json({
      initialized,
      authenticated: Boolean(user),
      user: user
        ? {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
            platform_role: user.platform_role || 'user',
            reseller_id: user.reseller_id || null,
          }
        : null,
      security: {
        https: isHttpsRequest(req),
        sessionsCount,
      },
    });
  }));

  // First-run account creation + optional initial Company Profile (LOCKED permanently after 1st user!)
  app.post('/api/auth/setup', authRateLimiter, wrap(async (req, res) => {
    if (await hasAnyUser()) {
      await logAudit('setup_blocked', req, req.body?.email, 'Tentativa de setup em instância já inicializada');
      return res.status(403).json({ error: 'Esta instalação já possui uma conta administradora. Faça login.' });
    }

    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!name || name.length < 2) {
      return res.status(400).json({ error: 'Informe seu nome completo.' });
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Informe um e-mail válido.' });
    }
    const pwdErr = validatePasswordStrength(password);
    if (pwdErr) return res.status(400).json({ error: pwdErr });

    const now = new Date().toISOString();
    const user = await createUser({
      name,
      email,
      passwordHash: hashPassword(password),
      role: 'admin',
    });

    // Sync operator profile in system_config
    const sysCfg = (await getAppSetting('system_config', {})) || {};
    await setAppSetting('system_config', {
      ...sysCfg,
      operatorName: name.slice(0, 120),
      operatorEmail: email.slice(0, 160),
    });

    // Save initial Company Profile if provided during onboarding!
    if (req.body?.companyProfile && typeof req.body.companyProfile === 'object') {
      const cp = req.body.companyProfile;
      const cleanList = (val) => {
        if (Array.isArray(val)) return val.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 80);
        if (typeof val === 'string') return val.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 80);
        return [];
      };
      await setAppSetting('company_profile', {
        companyName: String(cp.companyName || '').trim().slice(0, 120),
        segment: String(cp.segment || '').trim().slice(0, 120),
        whatWeDo: String(cp.whatWeDo || '').trim().slice(0, 1200),
        whoWeServe: String(cp.whoWeServe || '').trim().slice(0, 1000),
        differentials: String(cp.differentials || '').trim().slice(0, 1000),
        toneOfVoice: String(cp.toneOfVoice || '').trim().slice(0, 500),
        blacklist: cleanList(cp.blacklist),
        forbiddenJargon: cleanList(cp.forbiddenJargon),
        serviceRules: String(cp.serviceRules || '').trim().slice(0, 1200),
        businessHours: String(cp.businessHours || '').trim().slice(0, 240),
        updatedAt: now,
      });
    }

    const token = await createSession(user.id, req);
    setSessionCookie(req, res, token);
    await logAudit('setup', req, email, 'Conta administradora criada');
    return res.json({ ok: true, user: { id: user.id, name, email, role: 'admin' } });
  }));

  app.post('/api/auth/login', authRateLimiter, wrap(async (req, res) => {
    if (!(await hasAnyUser())) {
      return res.status(400).json({ error: 'Nenhuma conta cadastrada ainda. Crie a conta inicial.' });
    }
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const user = await findUserByEmail(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      await logAudit('login_fail', req, email, 'Credenciais inválidas');
      return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
    }
    const token = await createSession(user.id, req);
    setSessionCookie(req, res, token);
    await logAudit('login_ok', req, user.email, 'Login realizado');
    return res.json({
      ok: true,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        platform_role: user.platform_role || 'user',
        reseller_id: user.reseller_id || null,
      },
    });
  }));

  app.post('/api/auth/logout', wrap(async (req, res) => {
    const cookies = parseCookies(req);
    const rawToken = cookies[SESSION_COOKIE];
    if (rawToken) {
      await deleteSessionByToken(rawToken);
    }
    clearSessionCookie(req, res);
    await logAudit('logout', req, req.authUser?.email || null, 'Sessão encerrada');
    return res.json({ ok: true });
  }));

  // Reset de senha por link único: o token (32 bytes aleatórios) é gerado pela
  // operação e entregue ao dono por canal privado; no banco fica só o hash
  // SHA-256, com TTL curto e uso único. Não existe "pedir reset" público —
  // sem token válido nada acontece, e a resposta não revela se a conta existe.
  const parseResetToken = (req, res) => {
    const origin = req.headers.origin;
    if (origin && !isAllowedOrigin(origin, req)) {
      res.status(403).json({ error: 'Origem da requisição bloqueada por proteção CSRF.' });
      return null;
    }
    const token = String(req.body?.token || '').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(token)) {
      res.status(400).json({ error: 'Link de redefinição inválido ou expirado. Solicite um novo link.' });
      return null;
    }
    return token;
  };

  app.post('/api/auth/reset-password/validate', authRateLimiter, wrap(async (req, res) => {
    const token = parseResetToken(req, res);
    if (!token) return;
    const reset = await findPasswordResetByTokenHash(sha256(token));
    if (!reset) {
      return res.status(400).json({ error: 'Link de redefinição inválido ou expirado. Solicite um novo link.' });
    }
    return res.json({ ok: true, valid: true, expiresAt: reset.expires_at });
  }));

  app.post('/api/auth/reset-password', authRateLimiter, wrap(async (req, res) => {
    const token = parseResetToken(req, res);
    if (!token) return;
    const newPassword = String(req.body?.newPassword || '');
    const pwdErr = validatePasswordStrength(newPassword);
    if (pwdErr) return res.status(400).json({ error: pwdErr });
    const result = await consumePasswordReset({
      tokenHash: sha256(token),
      passwordHash: hashPassword(newPassword),
    });
    if (!result) {
      await logAudit('password_reset_fail', req, null, 'Token inválido, expirado ou já usado');
      return res.status(400).json({ error: 'Link de redefinição inválido ou expirado. Solicite um novo link.' });
    }
    clearSessionCookie(req, res);
    await logAudit('password_reset', req, result.email, 'Senha redefinida por link único; sessões revogadas');
    return res.json({ ok: true });
  }));

  app.post('/api/auth/logout-all', wrap(async (req, res) => {
    if (!req.authUser) return res.status(401).json({ error: 'Não autenticado.' });
    await deleteUserSessions(req.authUser.id);
    clearSessionCookie(req, res);
    await logAudit('logout_all', req, req.authUser.email, 'Todas as sessões encerradas');
    return res.json({ ok: true });
  }));

  app.post('/api/auth/change-password', authRateLimiter, wrap(async (req, res) => {
    if (!req.authUser) return res.status(401).json({ error: 'Não autenticado.' });
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    const user = await findUserById(req.authUser.id);
    if (!user || !verifyPassword(currentPassword, user.password_hash)) {
      return res.status(401).json({ error: 'Senha atual incorreta.' });
    }
    const pwdErr = validatePasswordStrength(newPassword);
    if (pwdErr) return res.status(400).json({ error: pwdErr });

    await updateUserPassword(user.id, hashPassword(newPassword));
    // Revoke all other sessions
    await deleteUserSessions(user.id, { exceptSessionId: req.authUser.sessionId || null });
    await logAudit('password_change', req, user.email, 'Senha alterada e outras sessões revogadas');
    return res.json({ ok: true });
  }));

  app.get('/api/auth/audit', wrap(async (req, res) => {
    if (!req.authUser) return res.status(401).json({ error: 'Não autenticado.' });
    const items = await listAuthAudit(30);
    return res.json({ items });
  }));
}
