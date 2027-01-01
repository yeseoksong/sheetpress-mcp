#!/usr/bin/env node
/**
 * Deterministic end-to-end stdio MCP smoke test for `@sheetpress/mcp`.
 * Exercises the exact unauthenticated sandbox startup path used by Glama and CI:
 * initialize -> tools/list (exact 6) -> prompts/list (6) -> resources/list (4)
 * -> all 6 tools: list_packs, ingest_normalize, calc_audit, render_document, export_bundle, style_profile.
 *
 * Diagnostic contract: emits ONLY fixed error codes and safe bounded metadata
 * (never prints raw stderr, host paths, tokens, or raw server response bodies).
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN_PATH = path.join(ROOT, 'packages', 'mcp-server', 'bin', 'sheetpress-mcp.js');
const TIMEOUT_MS = 15_000;
const MAX_FRAME_BYTES = 2 * 1024 * 1024;
const MAX_STDERR_BYTES = 65_536;
const SAFE_ERROR_CODE_RE = /^E_[A-Z0-9_]{2,40}$/;

const EXPECTED_TOOL_NAMES = Object.freeze([
  'sheetpress_list_packs',
  'sheetpress_ingest_normalize',
  'sheetpress_calc_audit',
  'sheetpress_render_document',
  'sheetpress_export_bundle',
  'sheetpress_style_profile',
]);

const ENV_ALLOWLIST = Object.freeze([
  'PATH',
  'HOME',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'TZ',
  'NODE_ENV',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
]);

function createCleanEnv() {
  const env = {};
  for (const key of ENV_ALLOWLIST) {
    if (typeof process.env[key] === 'string' && process.env[key].length > 0) {
      env[key] = process.env[key];
    }
  }
  return env;
}

class SmokeError extends Error {
  constructor(code, meta = '') {
    super(meta ? `${code} (${meta})` : code);
    this.code = code;
  }
}

export async function runSmoke({ binPath = BIN_PATH, cwd = ROOT } = {}) {
  const child = spawn(process.execPath, [binPath], {
    cwd,
    env: createCleanEnv(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdoutBuf = Buffer.alloc(0);
  let stderrBytes = 0;
  let stderrOverflow = false;
  const pending = new Map();
  let nextId = 1;
  let fatalErr = null;

  function failAllPending(err, terminateChild = false) {
    if (!fatalErr) fatalErr = err;
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
    if (terminateChild && child.exitCode === null) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore if already exited
      }
    }
  }

  child.stderr.on('data', (chunk) => {
    const len = Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(String(chunk), 'utf8');
    if (stderrBytes < MAX_STDERR_BYTES) {
      stderrBytes = Math.min(MAX_STDERR_BYTES, stderrBytes + len);
    }
    if (stderrBytes >= MAX_STDERR_BYTES) {
      stderrOverflow = true;
    }
  });

  child.on('error', () => {
    failAllPending(new SmokeError('E_SMOKE_CHILD_SPAWN_ERROR'), true);
  });

  child.stdin.on('error', () => {
    failAllPending(new SmokeError('E_SMOKE_STDIN_ERROR'), true);
  });

  child.stdout.on('data', (chunk) => {
    if (fatalErr) return;
    const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    if (stdoutBuf.byteLength + bufChunk.byteLength > MAX_FRAME_BYTES) {
      stdoutBuf = Buffer.alloc(0);
      failAllPending(new SmokeError('E_SMOKE_FRAME_OVERFLOW', `limit=${MAX_FRAME_BYTES}`), true);
      return;
    }
    stdoutBuf = Buffer.concat([stdoutBuf, bufChunk]);
    let nl = stdoutBuf.indexOf(0x0a);
    while (nl !== -1) {
      const lineBuf = stdoutBuf.subarray(0, nl);
      stdoutBuf = stdoutBuf.subarray(nl + 1);
      if (lineBuf.byteLength > MAX_FRAME_BYTES) {
        stdoutBuf = Buffer.alloc(0);
        failAllPending(new SmokeError('E_SMOKE_FRAME_OVERFLOW', `limit=${MAX_FRAME_BYTES}`), true);
        return;
      }
      const line = lineBuf.toString('utf8').trim();
      if (line.length > 0) {
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          failAllPending(new SmokeError('E_SMOKE_INVALID_JSONRPC_FRAME', `bytes=${lineBuf.byteLength}`), true);
          return;
        }
        if (msg && Object.hasOwn(msg, 'id') && pending.has(msg.id)) {
          const entry = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) {
            const rpcCode = Number.isInteger(msg.error.code) ? msg.error.code : 'INVALID';
            entry.reject(new SmokeError('E_SMOKE_JSONRPC_ERROR', `rpc_code=${rpcCode}`));
          } else {
            entry.resolve(msg.result);
          }
        }
      }
      nl = stdoutBuf.indexOf(0x0a);
    }
  });

  child.on('exit', (code, signal) => {
    if (pending.size > 0) {
      const exitMeta = `code=${Number.isInteger(code) ? code : 'null'} signal=${signal || 'none'} stderr_bytes=${stderrBytes}${stderrOverflow ? '+' : ''}`;
      failAllPending(new SmokeError('E_SMOKE_EARLY_EXIT', exitMeta));
    }
  });

  function sendRequest(method, params) {
    if (fatalErr) return Promise.reject(fatalErr);
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new SmokeError('E_SMOKE_TIMEOUT', `method=${method} timeout_ms=${TIMEOUT_MS} stderr_bytes=${stderrBytes}`));
      }, TIMEOUT_MS);
      pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      const frame = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
      child.stdin.write(frame);
    });
  }

  function sendNotification(method, params) {
    if (fatalErr || child.stdin.destroyed) return;
    const frame = JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n';
    child.stdin.write(frame);
  }

  function parseToolJson(callResult, toolName) {
    if (!Array.isArray(callResult?.content) || callResult.content.length === 0) {
      throw new SmokeError('E_SMOKE_MISSING_CONTENT', `tool=${toolName}`);
    }
    const text = callResult.content[0]?.text;
    if (typeof text !== 'string') {
      throw new SmokeError('E_SMOKE_NON_STRING_CONTENT', `tool=${toolName}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new SmokeError('E_SMOKE_INVALID_TOOL_JSON', `tool=${toolName}`);
    }
    if (callResult?.isError === true) {
      const rawCode = typeof parsed?.error_code === 'string' ? parsed.error_code : '';
      const safeCode = SAFE_ERROR_CODE_RE.test(rawCode) ? rawCode : 'UNKNOWN';
      throw new SmokeError('E_SMOKE_TOOL_ERROR', `tool=${toolName} code=${safeCode}`);
    }
    return parsed;
  }

  try {
    // 1. Handshake
    const init = await sendRequest('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'sheetpress-ci-smoke', version: '1.0.0' },
    });
    assert.ok(typeof init?.serverInfo?.name === 'string' && init.serverInfo.name.length > 0, 'E_SMOKE_SERVER_INFO');
    assert.equal(init.serverInfo.version, '1.0.2', 'E_SMOKE_SERVER_VERSION');
    sendNotification('notifications/initialized', {});

    // 2. Discovery surfaces (exact 6 unique tools, 6 prompts, 4 resources)
    const { tools } = await sendRequest('tools/list', {});
    assert.equal(tools.length, EXPECTED_TOOL_NAMES.length, 'E_SMOKE_TOOL_COUNT');
    const seenToolNames = new Set();
    for (const tool of tools) {
      assert.ok(typeof tool.name === 'string' && !seenToolNames.has(tool.name), 'E_SMOKE_TOOL_NAME_UNIQUE');
      seenToolNames.add(tool.name);
      assert.ok(typeof tool.title === 'string' && tool.title.length > 0, 'E_SMOKE_TOOL_TITLE');
      assert.ok(tool.annotations && typeof tool.annotations === 'object', 'E_SMOKE_TOOL_ANNOTATIONS');
      if (tool.name === 'sheetpress_list_packs') {
        assert.equal(tool.annotations.readOnlyHint, true, 'E_SMOKE_READONLY_HINT');
      } else {
        assert.equal(tool.annotations.destructiveHint, false, 'E_SMOKE_DESTRUCTIVE_HINT');
      }
    }
    for (const expectedName of EXPECTED_TOOL_NAMES) {
      assert.ok(seenToolNames.has(expectedName), 'E_SMOKE_TOOL_MISSING');
    }

    const { prompts } = await sendRequest('prompts/list', {});
    assert.equal(prompts.length, 6, 'E_SMOKE_PROMPT_COUNT');

    const { resources } = await sendRequest('resources/list', {});
    assert.equal(resources.length, 4, 'E_SMOKE_RESOURCE_COUNT');

    // 3. End-to-end tool pipeline covering all 6 MCP tools
    const packsRes = parseToolJson(
      await sendRequest('tools/call', { name: 'sheetpress_list_packs', arguments: {} }),
      'sheetpress_list_packs'
    );
    assert.equal(packsRes.packs.length, 9, 'E_SMOKE_PACK_COUNT');

    const styleRes = parseToolJson(
      await sendRequest('tools/call', { name: 'sheetpress_style_profile', arguments: { action: 'get' } }),
      'sheetpress_style_profile'
    );
    assert.equal(styleRes.ok, true, 'E_SMOKE_STYLE_OK');
    assert.ok(styleRes.profile && typeof styleRes.profile === 'object', 'E_SMOKE_STYLE_PROFILE');

    const csv = [
      'invoice_no,item,qty,unit_price',
      'INV-001,Widget A,1,1.005',
      'INV-002,Widget B,1,35.855',
      'INV-003,Widget C,1,10.075',
    ].join('\n');

    const ingestRes = parseToolJson(
      await sendRequest('tools/call', {
        name: 'sheetpress_ingest_normalize',
        arguments: { data: csv, format: 'csv', compact: true },
      }),
      'sheetpress_ingest_normalize'
    );
    assert.match(ingestRes.dataset_ref, /^ds_[a-f0-9]{12}$/, 'E_SMOKE_INGEST_REF');
    assert.equal(ingestRes.row_count, 3, 'E_SMOKE_INGEST_ROWS');

    const auditRes = parseToolJson(
      await sendRequest('tools/call', {
        name: 'sheetpress_calc_audit',
        arguments: {
          dataset_ref: ingestRes.dataset_ref,
          rules: { line_math: true, tax: { rate_pct: 10, mode: 'exclusive' } },
          compact: true,
        },
      }),
      'sheetpress_calc_audit'
    );
    assert.match(auditRes.dataset_ref, /^ds_[a-f0-9]{12}$/, 'E_SMOKE_AUDIT_REF');
    assert.equal(auditRes.totals.gross, '46.95', 'E_SMOKE_AUDIT_GROSS');
    assert.equal(auditRes.totals.tax, '4.70', 'E_SMOKE_AUDIT_TAX');
    assert.equal(auditRes.totals.grand_total, '51.65', 'E_SMOKE_AUDIT_TOTAL');

    const renderRes = parseToolJson(
      await sendRequest('tools/call', {
        name: 'sheetpress_render_document',
        arguments: {
          dataset_ref: auditRes.dataset_ref,
          pack_id: 'invoice',
          format: 'html',
          mode: 'combined_pdf',
          compact: true,
        },
      }),
      'sheetpress_render_document'
    );
    assert.equal(renderRes.token_economics?.llm_render_tokens_used, 0, 'E_SMOKE_RENDER_TOKENS');

    const exportRes = parseToolJson(
      await sendRequest('tools/call', {
        name: 'sheetpress_export_bundle',
        arguments: {
          dataset_ref: auditRes.dataset_ref,
          targets: ['csv', 'xlsx'],
          compact: true,
        },
      }),
      'sheetpress_export_bundle'
    );
    assert.equal(typeof exportRes.csv, 'string', 'E_SMOKE_EXPORT_CSV');
    assert.ok(exportRes.csv.includes('INV-001'), 'E_SMOKE_EXPORT_CSV_CONTENT');
    assert.equal(typeof exportRes.xlsx_base64, 'string', 'E_SMOKE_EXPORT_XLSX');
    assert.equal(
      Buffer.from(exportRes.xlsx_base64, 'base64').subarray(0, 2).toString('ascii'),
      'PK',
      'E_SMOKE_EXPORT_XLSX_MAGIC'
    );

    process.stdout.write(
      `[MCP SMOKE PASS] version=${init.serverInfo.version}: 6/6 tools invoked, 6 prompts, 4 resources, 9 packs, BigInt total=${auditRes.totals.grand_total}, render_tokens=${renderRes.token_economics.llm_render_tokens_used}.\n`
    );
  } finally {
    failAllPending(new SmokeError('E_SMOKE_SHUTDOWN'));
    if (!child.stdin.destroyed) child.stdin.end();
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const killTimer = setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
          resolve();
        }, 1500);
        killTimer.unref();
        child.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runSmoke().catch((err) => {
    const out =
      err instanceof SmokeError
        ? err.message
        : err?.code === 'ERR_ASSERTION' && typeof err.message === 'string' && SAFE_ERROR_CODE_RE.test(err.message)
          ? err.message
          : 'E_SMOKE_ASSERTION_FAILED';
    process.stderr.write(`[MCP SMOKE FAIL] ${out}\n`);
    process.exit(1);
  });
}
