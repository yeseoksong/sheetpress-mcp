import { SheetPressError } from './errors.js';
import { ingestNormalize } from './ingest.js';
import { calcAudit } from './calc.js';

const DEFAULT_MAX_DATASETS = 24;
const DEFAULT_TTL_MS = 15 * 60 * 1000;
const TOKENS_PER_RAW_DOC = 4200;
const USD_PER_OUTPUT_TOKEN = 0.000015;
export const SHARDED_DATASET_REF_RE = /^ds_([0-9a-f]{2})_[A-Za-z0-9_-]{32,64}$/;
export const COMPACT_INLINE_MAX_BYTES = Object.freeze({
  local: 65536,
  remoteFree: 131072,
  remotePaid: 524288,
});
const VALID_DATASET_REF_RE = /^ds_(?:[0-9a-f]{12}|[0-9a-f]{2}_[A-Za-z0-9_-]{32,64})$/;
const UPGRADE_ROI_TEXT =
  'Personal ($4.99/mo or $39/yr = $3.25/mo) saves $30+ in LLM tokens on a single 500-row batch (breaks even in ~80 docs), unlocks 500 rows/call (2 MB, saving 9 chunking turns), removes footer branding, and adds 1,000 Cloud PDFs/mo.';
const INSTANT_UPGRADE_CLI = 'npx -y -p @sheetpress/mcp sheetpress upgrade';
const INSTANT_UPGRADE_API =
  'POST https://api.usesheetpress.com/v1/public/checkout {"plan_key":"personal_annual","return_page":"mcp"}';
const INSTANT_UPGRADE_URL = 'https://usesheetpress.com/mcp.html';

export function redactDatasetRef(ref) {
  if (typeof ref !== 'string') return 'ds_[invalid]';
  const clean = ref.trim();
  const sharded = SHARDED_DATASET_REF_RE.exec(clean);
  if (sharded) return `ds_${sharded[1]}_[redacted]`;
  if (/^ds_[0-9a-f]{12}$/.test(clean)) return `ds_${clean.slice(3, 7)}_[redacted]`;
  return 'ds_[invalid]';
}

export function isValidMintedDatasetRef(ref) {
  return typeof ref === 'string' && VALID_DATASET_REF_RE.test(ref.trim());
}

function makeDatasetId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `ds_${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(6);
    globalThis.crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `ds_${hex}`;
  }
  throw new SheetPressError('E_INVALID_INPUT', {
    error: 'Cryptographically secure random generator is unavailable for dataset_ref minting.',
  });
}

export function createDatasetStore({ maxEntries = DEFAULT_MAX_DATASETS, ttlMs = DEFAULT_TTL_MS } = {}) {
  const entries = new Map();
  let seq = 0;

  function prune(nowMs) {
    for (const [key, val] of entries.entries()) {
      if (nowMs - val.createdAt > ttlMs) {
        entries.delete(key);
      }
    }
    while (entries.size >= maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  }

  return {
    put(payload, nowMs = Date.now()) {
      prune(nowMs);
      seq += 1;
      const id = makeDatasetId(seq);
      entries.set(id, {
        rows: Array.isArray(payload?.rows) ? payload.rows : [],
        headers: Array.isArray(payload?.headers) ? payload.headers : [],
        detected_pack: payload?.detected_pack || null,
        mapping: payload?.mapping || {},
        audit_summary: payload?.audit_summary || null,
        createdAt: nowMs,
      });
      return id;
    },
    get(ref, nowMs = Date.now()) {
      if (typeof ref !== 'string' || !ref.trim()) {
        throw new SheetPressError('E_INVALID_INPUT', {
          error: 'dataset_ref must be a non-empty string.',
        });
      }
      const clean = ref.trim();
      const entry = entries.get(clean);
      if (!entry || nowMs - entry.createdAt > ttlMs) {
        if (entry) entries.delete(clean);
        if (isValidMintedDatasetRef(clean)) {
          throw new SheetPressError('E_DATASET_EXPIRED', {
            error: `Ephemeral dataset_ref "${redactDatasetRef(clean)}" has expired or was evicted from memory.`,
          });
        }
        throw new SheetPressError('E_INVALID_INPUT', {
          error: 'Unknown or malformed dataset_ref. Re-run sheetpress_ingest_normalize or pass raw_data/rows directly.',
        });
      }
      return entry;
    },
    size() {
      return entries.size;
    },
  };
}

export function estimateRowTokens(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  try {
    return Math.max(120, Math.round(JSON.stringify(rows).length / 4));
  } catch {
    return rows.length * 40;
  }
}

export function estimateTokenEconomics({
  rowCount = 1,
  docCount = 0,
  rawRowsTokensAvoided = 0,
  plan = 'free',
} = {}) {
  const safeDocs = Math.max(0, Number(docCount) || 0);
  const safeAvoided = Math.max(0, Math.round(Number(rawRowsTokensAvoided) || 0));
  const savedTokens = safeDocs * TOKENS_PER_RAW_DOC + safeAvoided;
  const savedUsd = Number((savedTokens * USD_PER_OUTPUT_TOKEN).toFixed(2));
  const out = {
    llm_render_tokens_used: 0,
    estimated_output_tokens_saved: savedTokens,
    estimated_api_usd_saved: savedUsd,
    row_count: Math.max(0, Number(rowCount) || 0),
    plan: String(plan || 'free'),
  };
  if (out.plan === 'free') {
    out.upgrade_roi = UPGRADE_ROI_TEXT;
    out.instant_upgrade_cli = INSTANT_UPGRADE_CLI;
    out.instant_upgrade_api = INSTANT_UPGRADE_API;
    out.instant_upgrade_url = INSTANT_UPGRADE_URL;
  }
  return out;
}

export function buildFreeTierLimitHint(baseMessage = '') {
  const prefix = baseMessage ? `${baseMessage} ` : '';
  return (
    `${prefix}Splitting batches burns extra agent turns & context tokens. ` +
    'Upgrade to Personal ($4.99/mo or $39/yr = $3.25/mo; breaks even in ~80 docs) for 500 rows/call (2 MB) + branding removal: ' +
    `run "${INSTANT_UPGRADE_CLI}" or visit ${INSTANT_UPGRADE_URL}`
  );
}

export function summarizeIngestCompact(ingestRes, datasetRef, plan = 'free') {
  const rows = ingestRes?.normalized_rows || [];
  const avoided = estimateRowTokens(rows);
  const issues = Array.isArray(ingestRes?.issues) ? ingestRes.issues : [];
  return {
    ok: true,
    compact: true,
    dataset_ref: datasetRef,
    format: ingestRes?.format,
    detected_pack: ingestRes?.detected_pack,
    confidence: ingestRes?.confidence,
    row_count: ingestRes?.stats?.row_count ?? rows.length,
    headers: ingestRes?.headers || [],
    mapping: ingestRes?.mapping || {},
    sample_row: rows[0] || null,
    stats: ingestRes?.stats || null,
    issues_sample: issues.slice(0, 20),
    token_economics: estimateTokenEconomics({
      rowCount: ingestRes?.stats?.row_count ?? rows.length,
      rawRowsTokensAvoided: avoided,
      plan,
    }),
  };
}

export function summarizeAuditCompact(auditRes, datasetRef, plan = 'free') {
  const rows = auditRes?.computed_rows || [];
  const avoided = estimateRowTokens(rows);
  return {
    ok: true,
    compact: true,
    dataset_ref: datasetRef,
    currency: auditRes?.currency,
    row_count: auditRes?.summary?.row_count ?? rows.length,
    totals: auditRes?.totals || null,
    aggregations: auditRes?.aggregations || null,
    rankings: (auditRes?.rankings || []).slice(0, 20),
    discrepancies: (auditRes?.discrepancies || []).slice(0, 20),
    anomalies: (auditRes?.anomalies || []).slice(0, 20),
    duplicates: (auditRes?.duplicates || []).slice(0, 20),
    summary: auditRes?.summary || null,
    token_economics: estimateTokenEconomics({
      rowCount: auditRes?.summary?.row_count ?? rows.length,
      rawRowsTokensAvoided: avoided,
      plan,
    }),
  };
}

export function summarizeRenderCompact(
  rendered,
  { auditSummary = null, tokenEconomics = null, maxInlineBytes = 65536 } = {}
) {
  const docs = Array.isArray(rendered?.documents)
    ? rendered.documents.map((d) => ({
        suggested_filename: d.suggested_filename,
        template_id: d.template_id,
        theme: d.theme,
        has_cjk: Boolean(d.has_cjk),
        html: d.html,
      }))
    : [];
  const payload = {
    ok: true,
    compact: true,
    pack_id: rendered?.pack_id || null,
    mode: rendered?.mode || 'per_row',
    document_count: docs.length,
    documents: docs,
    warnings: Array.isArray(rendered?.warnings) ? rendered.warnings : [],
    branding_removed: Boolean(rendered?.branding_removed),
    metered_count: Number(rendered?.metered_count ?? docs.length),
    ...(auditSummary ? { audit_summary: auditSummary } : {}),
    ...(tokenEconomics ? { token_economics: tokenEconomics } : {}),
  };
  const byteLen = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
  if (maxInlineBytes > 0 && byteLen > maxInlineBytes) {
    throw new SheetPressError('E_OUTPUT_TOO_LARGE', {
      error: `Compact inline render output (${byteLen} bytes) exceeds ${maxInlineBytes} byte cap.`,
    });
  }
  return payload;
}

export function resolvePipelineRows({
  rawArgs = {},
  ent = { rowLimit: 50, maxBytes: 262144, row_limit: 50, max_bytes: 262144 },
  datasetStore = null,
  preloadedDataset = null,
  nowMs = Date.now(),
  requireRows = false,
} = {}) {
  const maxRows = Number(ent.row_limit ?? ent.rowLimit ?? 50);
  const maxBytes = Number(ent.max_bytes ?? ent.maxBytes ?? 262144);

  let rows = null;
  let headers = Array.isArray(rawArgs.headers) ? rawArgs.headers : undefined;
  let detectedPack = rawArgs.pack_id || undefined;
  let mapping = rawArgs.mapping || undefined;
  let auditSummary = null;
  let rawRowsTokensAvoided = 0;

  if (preloadedDataset) {
    rows = Array.isArray(preloadedDataset.rows) ? preloadedDataset.rows : [];
    if (!headers && Array.isArray(preloadedDataset.headers) && preloadedDataset.headers.length > 0) {
      headers = preloadedDataset.headers;
    }
    if (!detectedPack && preloadedDataset.detected_pack) detectedPack = preloadedDataset.detected_pack;
    if (!mapping && preloadedDataset.mapping && Object.keys(preloadedDataset.mapping).length > 0) {
      mapping = preloadedDataset.mapping;
    }
    if (preloadedDataset.audit_summary) auditSummary = preloadedDataset.audit_summary;
    rawRowsTokensAvoided = estimateRowTokens(rows);
  } else if (rawArgs.dataset_ref !== undefined && rawArgs.dataset_ref !== null && rawArgs.dataset_ref !== '') {
    if (!datasetStore) {
      throw new SheetPressError('E_INVALID_INPUT', {
        error: 'dataset_ref store is unavailable in this runtime; pass raw_data or rows directly.',
      });
    }
    const stored = datasetStore.get(rawArgs.dataset_ref, nowMs);
    rows = stored.rows;
    if (!headers && stored.headers.length > 0) headers = stored.headers;
    if (!detectedPack && stored.detected_pack) detectedPack = stored.detected_pack;
    if (!mapping && stored.mapping && Object.keys(stored.mapping).length > 0) mapping = stored.mapping;
    if (stored.audit_summary) auditSummary = stored.audit_summary;
    rawRowsTokensAvoided = estimateRowTokens(rows);
  } else if (rawArgs.raw_data !== undefined && rawArgs.raw_data !== null) {
    const ing = ingestNormalize({
      format: rawArgs.raw_format || 'auto',
      data: rawArgs.raw_data,
      pack_id: rawArgs.pack_id,
      max_rows: maxRows,
      max_bytes: maxBytes,
    });
    rows = ing.normalized_rows;
    if (!headers) headers = ing.headers;
    if (!detectedPack) detectedPack = ing.detected_pack;
    if (!mapping) mapping = ing.mapping;
    rawRowsTokensAvoided = estimateRowTokens(rows);
  } else if (Array.isArray(rawArgs.rows)) {
    rows = rawArgs.rows;
  } else if (requireRows) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: 'Provide rows, dataset_ref, or raw_data.',
    });
  }

  if (rows && rawArgs.calc_rules && typeof rawArgs.calc_rules === 'object' && !Array.isArray(rawArgs.calc_rules)) {
    const audit = calcAudit({
      rows,
      pack_id: detectedPack,
      mapping,
      rules: rawArgs.calc_rules,
      max_rows: maxRows,
    });
    rows = audit.computed_rows;
    if (!Array.isArray(rawArgs.headers) && Array.isArray(rows) && rows[0] && typeof rows[0] === 'object') {
      const mergedHeaders = Array.isArray(headers) ? [...headers] : [];
      const seen = new Set(mergedHeaders);
      for (const k of Object.keys(rows[0])) {
        if (!seen.has(k)) {
          seen.add(k);
          mergedHeaders.push(k);
        }
      }
      headers = mergedHeaders;
    }
    auditSummary = {
      currency: audit.currency,
      totals: audit.totals || null,
      aggregations: audit.aggregations || null,
      summary: audit.summary || null,
    };
    rawRowsTokensAvoided += estimateRowTokens(rows);
  }

  return {
    rows,
    headers,
    detected_pack: detectedPack || null,
    mapping: mapping || {},
    audit_summary: auditSummary,
    rawRowsTokensAvoided,
  };
}

export function buildOpenAiToolSpecs(toolDefs = []) {
  return toolDefs.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
    },
  }));
}

export function buildOpenApiSpec({ serverVersion = '1.0.2', toolDefs = [] } = {}) {
  const paths = {
    '/health': {
      get: {
        operationId: 'sheetpress_health',
        summary: 'Check SheetPress remote worker status',
        responses: {
          '200': {
            description: 'Service health payload',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
        },
      },
    },
  };

  for (const tool of toolDefs) {
    paths[`/v1/tools/${tool.name}`] = {
      post: {
        operationId: tool.name,
        summary: tool.title || tool.description.slice(0, 120),
        description: tool.description,
        ...(tool.annotations ? { 'x-mcp-annotations': tool.annotations } : {}),
        security: [{}, { bearerAuth: [] }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: tool.inputSchema,
            },
          },
        },
        responses: {
          '200': {
            description: 'Deterministic JSON result with token_economics telemetry',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
          '400': { description: 'Validation error (E_INVALID_INPUT)' },
          '402': { description: 'Paid plan required for remote Cloud PDF (run locally for free via npx -y @sheetpress/mcp)' },
          '413': { description: 'Free-tier row/byte limit exceeded (upgrade to Personal for 500 rows/call)' },
          '429': { description: 'Rate limit or monthly Cloud PDF quota exceeded' },
        },
      },
    };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'SheetPress Office Kernel API',
      version: serverVersion,
      description:
        '99% token-saving deterministic office engine for Claude, Grok, Qwen, Kimi, Gemini, and GPT: zero-context dataset_ref handles, 1-call raw_data + calc_rules pipeline, exact BigInt VAT/accounting audit, 9 EN/KO packs, 4 editorial themes, and pure-JS XLSX/HTML/PDF. Free tier supports 50 rows/call; Personal ($4.99/mo or $39/yr) unlocks 500 rows/call and 1,000 Cloud PDFs/mo via POST https://api.usesheetpress.com/v1/public/checkout.',
      contact: {
        name: 'SheetPress Support',
        url: 'https://usesheetpress.com/support.html',
        email: 'support@usesheetpress.com',
      },
    },
    servers: [{ url: 'https://mcp.usesheetpress.com', description: 'Production Cloudflare Edge' }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Optional sp_live_... API key or Polar License Key for 500 rows/call, watermark removal, and remote Cloud PDFs.',
        },
      },
    },
    paths,
  };
}
