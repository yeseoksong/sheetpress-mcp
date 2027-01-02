import { SheetPressError } from './errors.js';
import { ingestNormalize } from './ingest.js';
import { calcAudit } from './calc.js';

const DEFAULT_MAX_DATASETS = 24;
const DEFAULT_TTL_MS = 15 * 60 * 1000;
const USD_PER_OUTPUT_TOKEN = 0.000015;
const UTF8_ENCODER = new TextEncoder();
export const SHARDED_DATASET_REF_RE = /^ds_([0-9a-f]{2})_[A-Za-z0-9_-]{32,64}$/;
export const COMPACT_INLINE_MAX_BYTES = Object.freeze({
  local: 65536,
  remoteFree: 131072,
  remotePaid: 524288,
});
const VALID_DATASET_REF_RE = /^ds_(?:[0-9a-f]{12}|[0-9a-f]{2}_[A-Za-z0-9_-]{32,64})$/;
const INSTANT_UPGRADE_CLI = 'npx -y -p @sheetpress/mcp sheetpress upgrade';
const INSTANT_UPGRADE_URL = 'https://usesheetpress.com/mcp.html';

export function utf8ByteLength(value) {
  if (typeof value === 'string') return UTF8_ENCODER.encode(value).byteLength;
  if (value instanceof Uint8Array) return value.byteLength;
  if (value == null) return 0;
  try {
    return UTF8_ENCODER.encode(JSON.stringify(value)).byteLength;
  } catch {
    return 0;
  }
}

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
        input_sha256: payload?.input_sha256 || null,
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
  const bytes = utf8ByteLength(rows);
  if (bytes > 0) return Math.round(bytes / 4);
  return rows.length * 40;
}

export function deriveContextSavings(baselineBytes, replyBytes) {
  const safeBaseline = Math.max(0, Math.round(Number(baselineBytes) || 0));
  const safeReply = Math.max(0, Math.round(Number(replyBytes) || 0));
  if (safeBaseline <= 0) {
    return {
      estimated_output_tokens_saved: 0,
      estimated_api_usd_saved: 0,
      context_reduction_pct: 0,
    };
  }
  const netBytes = Math.max(0, safeBaseline - safeReply);
  const savedTokens = Math.round(netBytes / 4);
  return {
    estimated_output_tokens_saved: savedTokens,
    estimated_api_usd_saved: Number((savedTokens * USD_PER_OUTPUT_TOKEN).toFixed(2)),
    context_reduction_pct: Number((Math.max(0, 1 - safeReply / safeBaseline) * 100).toFixed(2)),
  };
}

export function bundleArtifactBytes(bundle) {
  if (!bundle || typeof bundle !== 'object') {
    return { xlsxBytes: 0, textBytes: 0, writtenBytes: 0, omittedInlineBytes: 0 };
  }
  const xlsxB64 = typeof bundle.xlsx_base64 === 'string' ? bundle.xlsx_base64 : '';
  let xlsxBytes = 0;
  if (xlsxB64.length > 0) {
    const pad = xlsxB64.endsWith('==') ? 2 : xlsxB64.endsWith('=') ? 1 : 0;
    xlsxBytes = Math.max(0, Math.floor((xlsxB64.length * 3) / 4) - pad);
  }
  const csvBytes = typeof bundle.csv === 'string' ? utf8ByteLength(bundle.csv) : 0;
  const tsvBytes = typeof bundle.tsv === 'string' ? utf8ByteLength(bundle.tsv) : 0;
  const textBytes = csvBytes + tsvBytes;
  return {
    xlsxBytes,
    textBytes,
    writtenBytes: xlsxBytes + textBytes,
    omittedInlineBytes: (xlsxB64 ? utf8ByteLength(xlsxB64) : 0) + textBytes,
  };
}

const COMPACT_CELL_MAX_CHARS = 256;
const COMPACT_SAMPLE_MAX_BYTES = 4096;

function truncateCompactValue(val, depth = 0) {
  if (typeof val === 'string') {
    if (val.length <= COMPACT_CELL_MAX_CHARS) return val;
    const head = val.slice(0, COMPACT_CELL_MAX_CHARS);
    const droppedBytes = Math.max(1, utf8ByteLength(val) - utf8ByteLength(head));
    return `${head}...[+${droppedBytes} bytes]`;
  }
  if (depth >= 3 || val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) {
    return val.slice(0, 20).map((item) => truncateCompactValue(item, depth + 1));
  }
  const out = {};
  const keys = Object.keys(val);
  for (let i = 0; i < keys.length && i < 64; i++) {
    const k = keys[i];
    out[k] = truncateCompactValue(val[k], depth + 1);
  }
  if (keys.length > 64) {
    out.__truncated_keys = keys.length - 64;
  }
  return out;
}

function boundCompactSampleRow(row) {
  if (!row || typeof row !== 'object') return null;
  const truncated = truncateCompactValue(row, 0);
  if (utf8ByteLength(truncated) <= COMPACT_SAMPLE_MAX_BYTES) return truncated;
  const markerReserve = utf8ByteLength(',"__truncated":true');
  const compact = {};
  for (const [k, v] of Object.entries(truncated)) {
    compact[k] = v;
    if (utf8ByteLength(compact) + markerReserve > COMPACT_SAMPLE_MAX_BYTES) {
      delete compact[k];
      compact.__truncated = true;
      break;
    }
  }
  return utf8ByteLength(compact) <= COMPACT_SAMPLE_MAX_BYTES ? compact : { __truncated: true };
}

export function estimateTokenEconomics({
  rowCount = 1,
  rawRowsTokensAvoided = 0,
  artifactBytes = 0,
  inlineTextBytes = null,
  omittedBytes = 0,
  pdfBytes = 0,
  deliveredInline = false,
  plan = 'free',
} = {}) {
  const safeArtifactBytes = Math.max(0, Math.round(Number(artifactBytes) || 0));
  const safeInlineTextBytes = inlineTextBytes === null || inlineTextBytes === undefined
    ? null
    : Math.max(0, Math.round(Number(inlineTextBytes) || 0));
  const safeOmittedBytes = Math.max(0, Math.round(Number(omittedBytes) || 0));
  const safePdfBytes = Math.max(0, Math.round(Number(pdfBytes) || 0));
  const safeAvoidedTokens = Math.max(0, Math.round(Number(rawRowsTokensAvoided) || 0));
  const baselineBytes = safeOmittedBytes > 0 ? safeOmittedBytes : safeArtifactBytes;

  let savedTokens = 0;
  if (deliveredInline) {
    // Inline outputs still save LLM output generation tokens for text/HTML the kernel generated,
    // excluding binary ZIP payloads (xlsx) that an LLM cannot directly emit, and NEVER claiming
    // context-window reduction because the artifact is returned inline.
    const generatableBytes = safeInlineTextBytes !== null ? safeInlineTextBytes : safeArtifactBytes;
    savedTokens = generatableBytes > 0
      ? Math.round(generatableBytes / 4)
      : safeAvoidedTokens;
  } else if (baselineBytes > 0) {
    savedTokens = Math.round(baselineBytes / 4);
  } else if (safeAvoidedTokens > 0) {
    savedTokens = safeAvoidedTokens;
  }

  const savedUsd = Number((savedTokens * USD_PER_OUTPUT_TOKEN).toFixed(2));
  const out = {
    method: 'measured_utf8_bytes',
    llm_render_tokens_used: 0,
    estimated_output_tokens_saved: savedTokens,
    estimated_api_usd_saved: savedUsd,
    row_count: Math.max(0, Number(rowCount) || 0),
    plan: String(plan || 'free'),
  };
  if (safeArtifactBytes > 0) out.artifact_bytes = safeArtifactBytes;
  if (safePdfBytes > 0) out.pdf_bytes = safePdfBytes;
  if (safeOmittedBytes > 0 && safeOmittedBytes !== safeArtifactBytes) {
    out.omitted_payload_bytes = safeOmittedBytes;
  }
  if (deliveredInline) out.delivered_inline = true;
  return out;
}

export function finalizeTokenEconomics(payload) {
  if (!payload || typeof payload !== 'object' || !payload.token_economics || typeof payload.token_economics !== 'object') {
    const text = JSON.stringify(payload);
    return { payload, text, bytes: utf8ByteLength(text), iterations: 0 };
  }
  const te = { ...payload.token_economics };
  const artifactBytes = Math.max(0, Math.round(Number(te.artifact_bytes) || 0));
  const omittedBytes = Math.max(0, Math.round(Number(te.omitted_payload_bytes) || 0));
  const deliveredInline = Boolean(te.delivered_inline);
  const baselineBytes = omittedBytes > 0 ? omittedBytes : artifactBytes;
  const outPayload = { ...payload, token_economics: te };

  const applyState = (n) => {
    te.reply_bytes = n;
    if (!deliveredInline && baselineBytes > 0) {
      const derived = deriveContextSavings(baselineBytes, n);
      te.estimated_output_tokens_saved = derived.estimated_output_tokens_saved;
      te.estimated_api_usd_saved = derived.estimated_api_usd_saved;
      te.context_reduction_pct = derived.context_reduction_pct;
    }
    const serialized = JSON.stringify(outPayload);
    return { serialized, len: utf8ByteLength(serialized) };
  };

  te.reply_bytes = 0;
  if (!deliveredInline && baselineBytes > 0) {
    te.context_reduction_pct = 0;
  }
  let current = utf8ByteLength(JSON.stringify(outPayload));
  let maxSeen = current;
  let iterations = 0;

  // Fast fixed-point search (<= 4 passes); converges with 0 padding for >99.9% of payloads
  for (let pass = 0; pass < 4; pass++) {
    iterations += 1;
    const { serialized, len } = applyState(current);
    if (len > maxSeen) maxSeen = len;
    if (len === current) {
      return { payload: outPayload, text: serialized, bytes: len, iterations };
    }
    current = len;
  }

  // Deterministic oscillation resolution (<= 3 passes, total <= 7):
  // Pick N >= maxSeen with L(N) <= N, then pad (N - L(N)) valid JSON trailing spaces
  // so utf8ByteLength(text) === N === reply_bytes AND every derived metric is 100% exact for N.
  let target = maxSeen;
  for (let pass = 0; pass < 3; pass++) {
    iterations += 1;
    const { serialized, len } = applyState(target);
    if (len <= target) {
      const padded = len < target ? `${serialized}${' '.repeat(target - len)}` : serialized;
      return { payload: outPayload, text: padded, bytes: target, iterations };
    }
    target = len;
  }
  const finalState = applyState(target);
  const pad = Math.max(0, target - finalState.len);
  const finalText = pad > 0 ? `${finalState.serialized}${' '.repeat(pad)}` : finalState.serialized;
  return { payload: outPayload, text: finalText, bytes: utf8ByteLength(finalText), iterations };
}

export function buildFreeTierLimitHint(baseMessage = '') {
  const prefix = baseMessage ? `${baseMessage} ` : '';
  return (
    `${prefix}Free tier processes up to 50 rows/call (256 KB) locally at $0 with unlimited local Chromium PDFs, so you can split inputs into 50-row batches. ` +
    'If you want 500 rows/call (2 MB), footer attribution removal, and 1,000 hosted Cloud PDFs/mo, Personal is $4.99/mo or $39/yr: ' +
    `run "${INSTANT_UPGRADE_CLI}" or see ${INSTANT_UPGRADE_URL}`
  );
}

export function summarizeIngestCompact(ingestRes, datasetRef, plan = 'free') {
  const rows = ingestRes?.normalized_rows || [];
  const omittedBytes = utf8ByteLength(rows);
  const issues = Array.isArray(ingestRes?.issues) ? ingestRes.issues : [];
  return {
    ok: true,
    compact: true,
    dataset_ref: datasetRef,
    ...(ingestRes?.input_sha256 ? { input_sha256: ingestRes.input_sha256 } : {}),
    ...(ingestRes?.active_sheet ? { active_sheet: ingestRes.active_sheet } : {}),
    ...(Array.isArray(ingestRes?.sheet_names) ? { sheet_names: ingestRes.sheet_names } : {}),
    format: ingestRes?.format,
    detected_pack: ingestRes?.detected_pack,
    confidence: ingestRes?.confidence,
    row_count: ingestRes?.stats?.row_count ?? rows.length,
    headers: ingestRes?.headers || [],
    mapping: ingestRes?.mapping || {},
    sample_row: boundCompactSampleRow(rows[0] || null),
    stats: ingestRes?.stats || null,
    issues_sample: issues.slice(0, 20).map((item) => truncateCompactValue(item, 0)),
    token_economics: estimateTokenEconomics({
      rowCount: ingestRes?.stats?.row_count ?? rows.length,
      omittedBytes,
      plan,
    }),
  };
}

const COMPACT_MAX_GROUPS = 50;

export function derivePostAuditHeaders(baseHeaders, computedRows, rules = null) {
  const rewritesSchema = Boolean(
    rules &&
      typeof rules === 'object' &&
      (rules.select_fields !== undefined || rules.include_calc_columns === false || rules.rollup_by !== undefined)
  );
  const merged = rewritesSchema
    ? []
    : (Array.isArray(baseHeaders) ? baseHeaders.filter((h) => !String(h).startsWith('__sp_')) : []);
  const seen = new Set(merged);
  if (Array.isArray(computedRows) && computedRows.length > 0) {
    for (const r of computedRows) {
      if (!r || typeof r !== 'object') continue;
      for (const k of Object.keys(r)) {
        if (!k.startsWith('__sp_') && !seen.has(k)) {
          seen.add(k);
          merged.push(k);
        }
      }
    }
  } else if (rewritesSchema && Array.isArray(rules?.select_fields)) {
    for (const col of rules.select_fields) {
      if (typeof col === 'string' && col.trim() && !seen.has(col)) {
        seen.add(col);
        merged.push(col);
      }
    }
  }
  return merged;
}

export function summarizeAuditCompact(auditRes, datasetRef, plan = 'free', inputSha256 = null) {
  const rows = auditRes?.computed_rows || [];
  const omittedBytes = utf8ByteLength(rows);
  const groups = Array.isArray(auditRes?.groups) ? auditRes.groups : null;
  return {
    ok: true,
    compact: true,
    dataset_ref: datasetRef,
    ...(inputSha256 ? { input_sha256: inputSha256 } : {}),
    currency: auditRes?.currency,
    row_count: auditRes?.summary?.row_count ?? rows.length,
    ...(auditRes?.summary?.emitted_row_count !== undefined
      ? { emitted_row_count: auditRes.summary.emitted_row_count }
      : {}),
    totals: auditRes?.totals || null,
    rounding_residual: auditRes?.rounding_residual || null,
    rounding_residual_micro: auditRes?.rounding_residual_micro || null,
    ...(auditRes?.reconcile_totals ? { reconcile_totals: auditRes.reconcile_totals } : {}),
    ...(groups
      ? {
          groups: groups.slice(0, COMPACT_MAX_GROUPS).map((item) => truncateCompactValue(item, 0)),
          groups_total_count: groups.length,
          ...(groups.length > COMPACT_MAX_GROUPS ? { groups_truncated: true } : {}),
        }
      : {}),
    aggregations: auditRes?.aggregations || null,
    rankings: (auditRes?.rankings || []).slice(0, 20).map((item) => truncateCompactValue(item, 0)),
    discrepancies: (auditRes?.discrepancies || []).slice(0, 20).map((item) => truncateCompactValue(item, 0)),
    anomalies: (auditRes?.anomalies || []).slice(0, 20).map((item) => truncateCompactValue(item, 0)),
    duplicates: (auditRes?.duplicates || []).slice(0, 20).map((item) => truncateCompactValue(item, 0)),
    summary: auditRes?.summary || null,
    token_economics: estimateTokenEconomics({
      rowCount: auditRes?.summary?.row_count ?? rows.length,
      omittedBytes,
      plan,
    }),
  };
}

export function summarizeRenderCompact(
  rendered,
  { auditSummary = null, tokenEconomics = null, inputSha256 = null, maxInlineBytes = 65536 } = {}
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
    ...(inputSha256 ? { input_sha256: inputSha256 } : {}),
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
  const finalized = finalizeTokenEconomics(payload);
  if (maxInlineBytes > 0 && finalized.bytes > maxInlineBytes) {
    throw new SheetPressError('E_OUTPUT_TOO_LARGE', {
      error: `Compact inline render output (${finalized.bytes} bytes) exceeds ${maxInlineBytes} byte cap.`,
      hint: 'Retry with write_to_disk=true (and --out-dir) to keep replies under the compact cap.',
      details: { actual_bytes: finalized.bytes, max_bytes: maxInlineBytes },
    });
  }
  return finalized.payload;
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
  let inputSha256 = null;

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
    if (preloadedDataset.input_sha256) inputSha256 = preloadedDataset.input_sha256;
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
    if (stored.input_sha256) inputSha256 = stored.input_sha256;
    rawRowsTokensAvoided = estimateRowTokens(rows);
  } else if (rawArgs.raw_data !== undefined && rawArgs.raw_data !== null) {
    const inputSheetName = rawArgs.rules?.sheet_name ?? rawArgs.calc_rules?.sheet_name ?? undefined;
    const ing = ingestNormalize({
      format: rawArgs.raw_format || 'auto',
      data: rawArgs.raw_data,
      pack_id: rawArgs.pack_id,
      ...(inputSheetName !== undefined ? { sheet_name: inputSheetName } : {}),
      max_rows: maxRows,
      max_bytes: maxBytes,
    });
    rows = ing.normalized_rows;
    if (!headers) headers = ing.headers;
    if (!detectedPack) detectedPack = ing.detected_pack;
    if (!mapping) mapping = ing.mapping;
    if (ing.input_sha256) inputSha256 = ing.input_sha256;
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
    if (!Array.isArray(rawArgs.headers)) {
      headers = derivePostAuditHeaders(headers, rows, rawArgs.calc_rules);
    }
    const auditGroups = Array.isArray(audit.groups) ? audit.groups : null;
    auditSummary = {
      currency: audit.currency,
      totals: audit.totals || null,
      rounding_residual: audit.rounding_residual || null,
      rounding_residual_micro: audit.rounding_residual_micro || null,
      ...(audit.reconcile_totals ? { reconcile_totals: audit.reconcile_totals } : {}),
      ...(auditGroups
        ? {
            groups: auditGroups.slice(0, COMPACT_MAX_GROUPS).map((item) => truncateCompactValue(item, 0)),
            groups_total_count: auditGroups.length,
            ...(auditGroups.length > COMPACT_MAX_GROUPS ? { groups_truncated: true } : {}),
          }
        : {}),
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
    input_sha256: inputSha256 || null,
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
        'Deterministic MIT office kernel for AI agents (MCP and REST): row-free dataset_ref handles, 1-call raw_data + calc_rules pipelines, multi-sheet XLSX tab discovery (sheet_names / calc_rules.sheet_name), declarative BigInt/string where filters, population-preserving filter_rows exception isolation, select_fields column projection, rollup_by multi-line master-detail invoice grouping, exact BigInt micro-unit VAT/accounting audit with input_sha256 provenance, rounding_residual_micro integer audit records (scale_dp 6), Hamilton penny-exact tax allocation, counterfactual rounding-regime reconciliation, and group_by sub-ledgers, plus 9 EN/KO document packs, 4 editorial themes, and pure-JS XLSX/HTML and print-ready HTML for PDF. Free supports 50 rows/call; Personal ($4.99/mo or $39/yr) unlocks 500 rows/call, footer removal, and 1,000 hosted Cloud PDFs/mo. Docs: https://usesheetpress.com/mcp.html',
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
