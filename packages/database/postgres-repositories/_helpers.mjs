/** Shared helpers for PostgreSQL repositories. */

export function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    // JSONB string scalars arrive already decoded (e.g. 'hello'), and legacy
    // TEXT settings may hold raw non-JSON strings; both round-trip as-is.
    return value;
  }
}

export function jsonParam(value, fallback = {}) {
  const resolved = value === undefined || value === null ? fallback : value;
  return JSON.stringify(resolved);
}

export function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '');
}

export function toCents(amount) {
  const n = Number(amount || 0);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function nowIso() {
  return new Date().toISOString();
}

export function toDateOrNull(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Builds an `AND` clause from defined filters; returns { clause, params }. */
export function buildFilters(filters) {
  const clauses = [];
  const params = [];
  for (const [column, value] of Object.entries(filters)) {
    if (value === undefined || value === null || value === '') continue;
    params.push(value);
    clauses.push(`${column} = $${params.length}`);
  }
  return { clause: clauses.length ? ` AND ${clauses.join(' AND ')}` : '', params };
}

/** Parses a JSONB column into `field` while preserving the raw column. */
export function expandJson(row, column, field) {
  if (!row) return row;
  return { ...row, [field]: parseJson(row[column], field === 'tags' ? [] : {}) };
}
