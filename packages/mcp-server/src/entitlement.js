import { TIERS } from '@sheetpress/office-kernel';

const CACHE_TTL_MS = 60 * 60 * 1000; // 1h
const GRACE_TTL_MS = 24 * 60 * 60 * 1000; // 24h on 5xx/timeout only
const DEFAULT_API_BASE = 'https://api.usesheetpress.com';

const defaultCache = new Map();

function freeEntitlement() {
  return {
    plan: 'free',
    status: 'active',
    branding_removed: false,
    row_limit: TIERS.free.rowLimit,
    max_bytes: TIERS.free.maxBytes,
    cloud_pdf_limit: 0,
    stale_grace: false,
  };
}

function stripTrailingSlashes(raw) {
  let end = raw.length;
  while (end > 0 && raw.charCodeAt(end - 1) === 47) end -= 1;
  return end === raw.length ? raw : raw.slice(0, end);
}

export async function resolveLocalEntitlement({
  apiKey = process.env.SHEETPRESS_API_KEY || '',
  apiBaseUrl = process.env.SHEETPRESS_API_BASE || DEFAULT_API_BASE,
  fetchImpl = fetch,
  nowMs = Date.now(),
  cache = defaultCache,
} = {}) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) return freeEntitlement();

  const cached = cache.get(cleanKey);
  if (cached && nowMs - cached.ts < CACHE_TTL_MS) {
    return { ...cached.entitlement, stale_grace: false };
  }

  let res;
  try {
    res = await fetchImpl(`${stripTrailingSlashes(String(apiBaseUrl))}/v1/keys/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: cleanKey }),
    });
  } catch {
    if (cached && cached.entitlement.plan !== 'free' && nowMs - cached.ts < GRACE_TTL_MS) {
      return { ...cached.entitlement, stale_grace: true };
    }
    return freeEntitlement();
  }

  if (res.status === 401 || res.status === 403) {
    cache.delete(cleanKey);
    return freeEntitlement();
  }
  if (!res.ok) {
    if (cached && cached.entitlement.plan !== 'free' && nowMs - cached.ts < GRACE_TTL_MS) {
      return { ...cached.entitlement, stale_grace: true };
    }
    return freeEntitlement();
  }

  let data;
  try {
    data = await res.json();
  } catch {
    return freeEntitlement();
  }
  if (!data || !data.ok) {
    cache.delete(cleanKey);
    return freeEntitlement();
  }
  const ent = {
    plan: data.plan || 'free',
    status: data.status || 'active',
    branding_removed: Boolean(data.branding_removed),
    row_limit: Number(data.row_limit || TIERS.free.rowLimit),
    max_bytes: Number(data.max_bytes || TIERS.free.maxBytes),
    cloud_pdf_limit: Number(data.cloud_pdf_limit || 0),
    stale_grace: false,
  };
  cache.set(cleanKey, { ts: nowMs, entitlement: ent });
  return ent;
}
