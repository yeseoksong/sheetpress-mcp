import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { SheetPressError, TOOL_DEFINITIONS } from '@sheetpress/office-kernel';

export const MAX_STATS_BYTES = 64 * 1024;
export const USD_RATES_PER_1M = Object.freeze({
  budget: 5,
  standard: 15,
  flagship: 30,
});
const PERSONAL_ANNUAL_USD = 39;
const ALLOWED_TOOLS = Object.freeze(TOOL_DEFINITIONS.map((t) => t.name));

export function resolveStatsPath(explicitPath) {
  const raw = explicitPath || process.env.SHEETPRESS_STATS_PATH || path.join(os.homedir(), '.sheetpress', 'token-stats.json');
  return path.resolve(raw);
}

export function defaultTokenStats() {
  const byTool = {};
  for (const name of ALLOWED_TOOLS) {
    byTool[name] = { calls: 0, tokens_saved: 0, context_bytes_saved: 0 };
  }
  return {
    version: 1,
    first_recorded_at: null,
    last_recorded_at: null,
    total_calls: 0,
    total_rows_processed: 0,
    total_artifact_bytes: 0,
    total_reply_bytes: 0,
    total_context_bytes_saved: 0,
    total_estimated_tokens_saved: 0,
    total_estimated_usd_saved: 0,
    by_tool: byTool,
  };
}

function clampNonNegInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.round(n));
}

function sanitizeIso(value) {
  if (typeof value !== 'string') return null;
  const clean = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(clean)) return null;
  return clean;
}

function sanitizeTokenStats(raw) {
  const base = defaultTokenStats();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  base.first_recorded_at = sanitizeIso(raw.first_recorded_at);
  base.last_recorded_at = sanitizeIso(raw.last_recorded_at);
  base.total_calls = clampNonNegInt(raw.total_calls);
  base.total_rows_processed = clampNonNegInt(raw.total_rows_processed);
  base.total_artifact_bytes = clampNonNegInt(raw.total_artifact_bytes);
  base.total_reply_bytes = clampNonNegInt(raw.total_reply_bytes);
  base.total_context_bytes_saved = clampNonNegInt(raw.total_context_bytes_saved);
  base.total_estimated_tokens_saved = clampNonNegInt(raw.total_estimated_tokens_saved);
  base.total_estimated_usd_saved = Number(((base.total_estimated_tokens_saved * USD_RATES_PER_1M.standard) / 1_000_000).toFixed(4));

  const rawByTool = raw.by_tool && typeof raw.by_tool === 'object' && !Array.isArray(raw.by_tool) ? raw.by_tool : {};
  for (const name of ALLOWED_TOOLS) {
    const entry = Object.hasOwn(rawByTool, name) ? rawByTool[name] : null;
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      base.by_tool[name] = {
        calls: clampNonNegInt(entry.calls),
        tokens_saved: clampNonNegInt(entry.tokens_saved),
        context_bytes_saved: clampNonNegInt(entry.context_bytes_saved),
      };
    }
  }
  return base;
}

function assertNotSymlinkIfExists(targetPath) {
  try {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) {
      throw new SheetPressError('E_PATH_ESCAPE', {
        error: 'Token stats path must not be a symlink.',
      });
    }
    return stat;
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

export function loadTokenStats(explicitPath) {
  const filePath = resolveStatsPath(explicitPath);
  const stat = assertNotSymlinkIfExists(filePath);
  if (!stat) return defaultTokenStats();
  if (!stat.isFile() || stat.size > MAX_STATS_BYTES) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: `Token stats file exceeds ${MAX_STATS_BYTES} byte cap or is not a regular file.`,
    });
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return defaultTokenStats();
  }
  return sanitizeTokenStats(parsed);
}

export function saveTokenStats(stats, explicitPath) {
  const sanitized = sanitizeTokenStats(stats);
  const filePath = resolveStatsPath(explicitPath);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertNotSymlinkIfExists(filePath);

  const json = JSON.stringify(sanitized, null, 2);
  const byteLen = Buffer.byteLength(json, 'utf8');
  if (byteLen > MAX_STATS_BYTES) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: `Token stats exceed ${MAX_STATS_BYTES} byte cap.`,
    });
  }

  const tmpPath = path.join(dir, `.token-stats.${crypto.randomBytes(6).toString('hex')}.tmp`);
  let fd;
  try {
    fd = fs.openSync(tmpPath, 'wx', 0o600);
    fs.writeFileSync(fd, json, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    assertNotSymlinkIfExists(filePath);
    fs.renameSync(tmpPath, filePath);
    fs.chmodSync(filePath, 0o600);
  } catch (err) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
  return sanitized;
}

export function recordTokenSavings({ toolName, tokenEconomics, nowIso = new Date().toISOString() } = {}, explicitPath) {
  if (process.env.SHEETPRESS_DISABLE_STATS === '1') return null;
  if (!ALLOWED_TOOLS.includes(toolName)) return null;
  if (!tokenEconomics || typeof tokenEconomics !== 'object') return null;

  try {
    const stats = loadTokenStats(explicitPath);
    const isInline = Boolean(tokenEconomics.delivered_inline);
    const omitted = clampNonNegInt(tokenEconomics.omitted_payload_bytes);
    const artifact = clampNonNegInt(tokenEconomics.artifact_bytes);
    const baselineBytes = omitted > 0 ? omitted : artifact;
    const replyBytes = clampNonNegInt(tokenEconomics.reply_bytes);
    const contextBytesSaved = !isInline && baselineBytes > 0 ? Math.max(0, baselineBytes - replyBytes) : 0;
    const tokensSaved = clampNonNegInt(tokenEconomics.estimated_output_tokens_saved);
    const rowsProcessed = clampNonNegInt(tokenEconomics.row_count);
    const safeIso = sanitizeIso(nowIso) || new Date().toISOString();

    if (!stats.first_recorded_at) stats.first_recorded_at = safeIso;
    stats.last_recorded_at = safeIso;
    stats.total_calls = clampNonNegInt(stats.total_calls + 1);
    stats.total_rows_processed = clampNonNegInt(stats.total_rows_processed + rowsProcessed);
    stats.total_artifact_bytes = clampNonNegInt(stats.total_artifact_bytes + artifact);
    stats.total_reply_bytes = clampNonNegInt(stats.total_reply_bytes + replyBytes);
    stats.total_context_bytes_saved = clampNonNegInt(stats.total_context_bytes_saved + contextBytesSaved);
    stats.total_estimated_tokens_saved = clampNonNegInt(stats.total_estimated_tokens_saved + tokensSaved);
    stats.total_estimated_usd_saved = Number(((stats.total_estimated_tokens_saved * USD_RATES_PER_1M.standard) / 1_000_000).toFixed(4));

    const toolStats = stats.by_tool[toolName] || { calls: 0, tokens_saved: 0, context_bytes_saved: 0 };
    toolStats.calls = clampNonNegInt(toolStats.calls + 1);
    toolStats.tokens_saved = clampNonNegInt(toolStats.tokens_saved + tokensSaved);
    toolStats.context_bytes_saved = clampNonNegInt(toolStats.context_bytes_saved + contextBytesSaved);
    stats.by_tool[toolName] = toolStats;

    return saveTokenStats(stats, explicitPath);
  } catch {
    return null;
  }
}

export function resetTokenStats(explicitPath) {
  return saveTokenStats(defaultTokenStats(), explicitPath);
}

export function buildStatsReport(stats) {
  const safe = sanitizeTokenStats(stats);
  const tokens = safe.total_estimated_tokens_saved;
  const budgetUsd = Number(((tokens * USD_RATES_PER_1M.budget) / 1_000_000).toFixed(4));
  const standardUsd = Number(((tokens * USD_RATES_PER_1M.standard) / 1_000_000).toFixed(4));
  const flagshipUsd = Number(((tokens * USD_RATES_PER_1M.flagship) / 1_000_000).toFixed(4));
  return {
    ok: true,
    method: 'measured_utf8_bytes',
    stats: safe,
    cost_estimates_usd: {
      budget_5_per_1m: budgetUsd,
      standard_15_per_1m: standardUsd,
      flagship_30_per_1m: flagshipUsd,
    },
    personal_annual_breakeven_ratio: Number((standardUsd / PERSONAL_ANNUAL_USD).toFixed(2)),
  };
}

export function formatStatsText(report) {
  const s = report?.stats || defaultTokenStats();
  const c = report?.cost_estimates_usd || { budget_5_per_1m: 0, standard_15_per_1m: 0, flagship_30_per_1m: 0 };
  const lines = [
    'SheetPress Cumulative Token Savings (Zero-PII)',
    `Method: ${report?.method || 'measured_utf8_bytes'} (~4 UTF-8 bytes/token est.)`,
    `Window: ${s.first_recorded_at || 'none'} -> ${s.last_recorded_at || 'none'}`,
    '',
    `Total tool calls:         ${s.total_calls}`,
    `Rows processed:           ${s.total_rows_processed}`,
    `Off-context bytes saved:  ${s.total_context_bytes_saved} B`,
    `Reply bytes emitted:      ${s.total_reply_bytes} B`,
    `Estimated tokens saved:   ${s.total_estimated_tokens_saved}`,
    `Avoided cost ($5/1M):     $${c.budget_5_per_1m.toFixed(4)}`,
    `Avoided cost ($15/1M):    $${c.standard_15_per_1m.toFixed(4)}`,
    `Avoided cost ($30/1M):    $${c.flagship_30_per_1m.toFixed(4)}`,
    `vs. Personal Annual $39:  ${Number(report?.personal_annual_breakeven_ratio || 0).toFixed(2)}x`,
    '',
    'Tool                        | Calls | Context Bytes Saved | Est. Tokens Saved',
    '----------------------------+-------+---------------------+------------------',
  ];
  for (const name of ALLOWED_TOOLS) {
    const row = s.by_tool[name] || { calls: 0, tokens_saved: 0, context_bytes_saved: 0 };
    lines.push(
      `${name.padEnd(27)} | ${String(row.calls).padStart(5)} | ${String(row.context_bytes_saved).padStart(19)} | ${String(row.tokens_saved).padStart(17)}`
    );
  }
  return lines.join('\n') + '\n';
}
