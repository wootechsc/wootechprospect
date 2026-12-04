import { query, queryOne, withTenantTransaction } from '../pg-pool.mjs';
import { parseJson } from './_helpers.mjs';

/** Reads a tenant setting and JSON-parses it (string values round-trip). */
export async function getSetting(tenantId, key, fallback = null) {
  const row = await queryOne(
    'SELECT value_json FROM tenant_settings WHERE tenant_id = $1 AND key = $2',
    [tenantId, key],
    { tenantId }
  );
  if (!row) return fallback;
  return parseJson(row.value_json, fallback);
}

/** Upserts a tenant setting. Accepts any JSON-serializable value (including strings). */
export async function setSetting(tenantId, key, value) {
  // JSONB requires valid JSON; JSON.stringify also round-trips plain strings
  // (getSetting parses them back to the original string).
  const serialized = JSON.stringify(value === undefined ? null : value);
  await query(
    `INSERT INTO tenant_settings (tenant_id, key, value_json, updated_at)
     VALUES ($1, $2, $3::jsonb, NOW())
     ON CONFLICT (tenant_id, key)
     DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
    [tenantId, key, serialized],
    { tenantId }
  );
  return value;
}

export async function deleteSetting(tenantId, key) {
  return withTenantTransaction(tenantId, async (client) => {
    const { rowCount } = await client.query('DELETE FROM tenant_settings WHERE tenant_id = $1 AND key = $2', [tenantId, key]);
    return rowCount > 0;
  });
}

/** Returns `{ [key]: parsedValue }` for a tenant. */
export async function getSettings(tenantId) {
  const rows = await query('SELECT key, value_json FROM tenant_settings WHERE tenant_id = $1', [tenantId], { tenantId });
  const out = {};
  for (const row of rows) out[row.key] = parseJson(row.value_json, null);
  return out;
}

export const settingsRepository = {
  getSetting,
  setSetting,
  deleteSetting,
  getSettings,
};
