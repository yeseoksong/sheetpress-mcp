#!/usr/bin/env node
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  TOOL_DEFINITIONS,
  listPacks,
  ingestNormalize,
  calcAudit,
  renderDocumentHtml,
  renderThemePreviewMatrix,
  exportBundle,
  defaultStyleProfile,
  learnStyleFeedback,
  toMcpErrorResult,
  buildOpenAiToolSpecs,
  buildOpenApiSpec,
} from '@sheetpress/office-kernel';
import { loadStyleProfile, saveStyleProfile } from '../src/profile-store.js';
import {
  loadTokenStats,
  resetTokenStats,
  buildStatsReport,
  formatStatsText,
} from '../src/savings-ledger.js';
import { renderLocalPdf, writeExclusiveFile } from '../src/local-pdf.js';

const DEFAULT_API_BASE = 'https://api.usesheetpress.com';

export async function requestAgentUpgradeCheckout({
  planKey = 'personal_annual',
  apiBaseUrl = process.env.SHEETPRESS_API_BASE || DEFAULT_API_BASE,
  fetchImpl = fetch,
} = {}) {
  const cleanPlan = planKey === 'personal_monthly' ? 'personal_monthly' : 'personal_annual';
  const base = String(apiBaseUrl || DEFAULT_API_BASE).replace(/\/+$/, '');
  const res = await fetchImpl(`${base}/v1/public/checkout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ plan_key: cleanPlan, return_page: 'mcp' }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || `Checkout creation failed (HTTP ${res.status})`);
  }
  return {
    ok: true,
    plan_key: data.plan_key,
    amount_cents: data.amount,
    currency: data.currency,
    checkout_url: data.checkout_url,
    checkout_id: data.checkout_id,
    claim_nonce: data.claim_nonce,
    token_arbitrage:
      'Local MIT Free tier stays $0 with 50 rows/call and unlimited local Chromium PDFs (footer attribution). Measured via `npm run bench`, 50-invoice combined_pdf HTML is 427,504 B vs 1,100 B compact 1-call MCP reply (exact UTF-8 bytes; ~4 B/tok is an estimate); actual USD savings depend on your model pricing and whether raw HTML would otherwise be generated. Personal ($4.99/mo or $39/yr) unlocks 500 rows/call (2 MB), footer removal, and 1,000 hosted Cloud PDFs/mo.',
    next_step_claim_command: `npx -y -p @sheetpress/mcp sheetpress claim-key --checkout-id ${data.checkout_id} --nonce ${data.claim_nonce}`,
  };
}

export async function claimAgentCheckoutKey({
  checkoutId,
  claimNonce,
  apiBaseUrl = process.env.SHEETPRESS_API_BASE || DEFAULT_API_BASE,
  fetchImpl = fetch,
} = {}) {
  if (!checkoutId || !claimNonce) {
    throw new Error('Both --checkout-id and --nonce are required.');
  }
  const base = String(apiBaseUrl || DEFAULT_API_BASE).replace(/\/+$/, '');
  const res = await fetchImpl(`${base}/v1/public/checkout/claim-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ checkout_id: checkoutId, claim_nonce: claimNonce }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Key claim failed (HTTP ${res.status})`);
  }
  if (data.status === 'claimed' && data.api_key) {
    return {
      ...data,
      setup_hint: 'export SHEETPRESS_API_KEY="<value from api_key field above>"',
    };
  }
  return data;
}

function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks)));
    process.stdin.on('error', reject);
  });
}

function getFlag(args, name, fallback = undefined) {
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  return fallback;
}

function hasFlag(args, name) {
  return args.includes(name);
}

async function readInputArg(arg) {
  if (!arg || arg === '-') {
    const buf = await readStdin();
    return { text: buf.toString('utf8'), bytes: new Uint8Array(buf) };
  }
  const buf = fs.readFileSync(arg);
  return { text: buf.toString('utf8'), bytes: new Uint8Array(buf), isXlsx: /\.xlsx$/i.test(arg) };
}

function formatInitSnippets(target) {
  const localJson = JSON.stringify({
    mcpServers: {
      sheetpress: {
        command: 'npx',
        args: ['-y', '@sheetpress/mcp'],
      },
    },
  }, null, 2);

  const sections = {
    claude: `## Claude Desktop (~/.config/claude/claude_desktop_config.json)\n${localJson}`,
    cursor: `## Cursor (.cursor/mcp.json)\n${localJson}`,
    codex: `## Codex (config.toml)\n[mcp_servers.sheetpress]\ncommand = "npx"\nargs = ["-y", "@sheetpress/mcp"]`,
    antigravity: `## Antigravity (mcp_config.json)\n${localJson}`,
    gemini: `## Gemini CLI (~/.gemini/settings.json)\n${localJson}`,
    vscode: `## VS Code (.vscode/mcp.json)\n${JSON.stringify({ servers: { sheetpress: { type: 'stdio', command: 'npx', args: ['-y', '@sheetpress/mcp'] } } }, null, 2)}`,
    windsurf: `## Windsurf (~/.codeium/windsurf/mcp_config.json)\n${localJson}`,
    openai: `## ChatGPT Custom GPT Actions / OpenAI Function Calling\nOpenAPI 3.1 Spec: https://mcp.usesheetpress.com/openapi.json\nFunction specs JSON: npx -y -p @sheetpress/mcp sheetpress tools --format openai`,
    grok: `## Grok (xAI API — api.x.ai OpenAI-compatible tools)\n1. Export tools: npx -y -p @sheetpress/mcp sheetpress tools --format openai\n2. Route tool calls to: POST https://mcp.usesheetpress.com/v1/tools/<tool_name>\n3. Optional paid key header: Authorization: Bearer <SHEETPRESS_API_KEY>`,
    qwen: `## Qwen (DashScope OpenAI-compatible tools / MCP)\nOpenAPI 3.1 Spec: https://mcp.usesheetpress.com/openapi.json\nREST Tool Endpoint: POST https://mcp.usesheetpress.com/v1/tools/<tool_name>\nMCP Streamable HTTP: https://mcp.usesheetpress.com/mcp`,
    kimi: `## Kimi (Moonshot API — api.moonshot.cn OpenAI-compatible tools)\n1. Export tools: npx -y -p @sheetpress/mcp sheetpress tools --format openai\n2. Route tool calls to: POST https://mcp.usesheetpress.com/v1/tools/<tool_name>\n3. Optional paid key header: Authorization: Bearer <SHEETPRESS_API_KEY>`,
    n8n: `## n8n / Zapier / Dify / Coze / Remote Streamable HTTP\nMCP URL: https://mcp.usesheetpress.com/mcp\nOpenAPI 3.1: https://mcp.usesheetpress.com/openapi.json\nHeader (optional paid key): Authorization: Bearer <SHEETPRESS_OR_POLAR_KEY>`,
  };

  if (!target || target === 'all') {
    return Object.values(sections).join('\n\n') + '\n';
  }
  return (sections[target.toLowerCase()] || Object.values(sections).join('\n\n')) + '\n';
}

export async function runCli(argv = process.argv.slice(2)) {
  const cmd = argv[0] || 'help';

  if (cmd === 'packs') {
    process.stdout.write(JSON.stringify(listPacks({ category: getFlag(argv, '--category') }), null, 2) + '\n');
    return;
  }

  if (cmd === 'init') {
    process.stdout.write(formatInitSnippets(argv[1] || 'all'));
    return;
  }

  if (cmd === 'tools') {
    const fmt = String(getFlag(argv, '--format', 'openai')).toLowerCase();
    if (fmt === 'openapi') {
      process.stdout.write(JSON.stringify(buildOpenApiSpec({ serverVersion: '1.0.2', toolDefs: TOOL_DEFINITIONS }), null, 2) + '\n');
      return;
    }
    if (fmt === 'mcp') {
      process.stdout.write(JSON.stringify(TOOL_DEFINITIONS, null, 2) + '\n');
      return;
    }
    process.stdout.write(JSON.stringify(buildOpenAiToolSpecs(TOOL_DEFINITIONS), null, 2) + '\n');
    return;
  }

  if (cmd === 'upgrade') {
    const planKey = hasFlag(argv, '--monthly') ? 'personal_monthly' : 'personal_annual';
    const out = await requestAgentUpgradeCheckout({ planKey });
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }

  if (cmd === 'claim-key') {
    const out = await claimAgentCheckoutKey({
      checkoutId: getFlag(argv, '--checkout-id'),
      claimNonce: getFlag(argv, '--nonce'),
    });
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }

  if (cmd === 'ingest') {
    const inp = await readInputArg(argv[1]);
    const res = ingestNormalize({
      format: inp.isXlsx ? 'xlsx' : (getFlag(argv, '--format', 'auto')),
      data: inp.isXlsx ? inp.bytes : inp.text,
      pack_id: getFlag(argv, '--pack'),
    });
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    return;
  }

  if (cmd === 'audit') {
    const inp = await readInputArg(argv[1]);
    const normalized = ingestNormalize({
      format: inp.isXlsx ? 'xlsx' : (getFlag(argv, '--format', 'auto')),
      data: inp.isXlsx ? inp.bytes : inp.text,
      pack_id: getFlag(argv, '--pack'),
    });
    const qty = getFlag(argv, '--qty');
    const price = getFlag(argv, '--price');
    const taxRate = getFlag(argv, '--tax-rate');
    const res = calcAudit({
      rows: normalized.normalized_rows,
      pack_id: normalized.detected_pack,
      rules: {
        currency: getFlag(argv, '--currency', 'USD'),
        ...(qty && price ? { line_fields: { qty, unit_price: price } } : {}),
        ...(taxRate ? { tax: { rate_pct: taxRate, mode: getFlag(argv, '--tax-mode', 'exclusive'), scope: getFlag(argv, '--tax-scope', 'per_line') } } : {}),
      },
    });
    process.stdout.write(JSON.stringify({
      ...res,
      ...(normalized.input_sha256 ? { input_sha256: normalized.input_sha256 } : {}),
    }, null, 2) + '\n');
    return;
  }

  if (cmd === 'render') {
    const inp = await readInputArg(argv[1]);
    const normalized = ingestNormalize({
      format: inp.isXlsx ? 'xlsx' : (getFlag(argv, '--format', 'auto')),
      data: inp.isXlsx ? inp.bytes : inp.text,
      pack_id: getFlag(argv, '--pack'),
    });
    const outDir = getFlag(argv, '--out-dir', process.env.SHEETPRESS_OUT_DIR || null);
    const profile = loadStyleProfile();
    if (hasFlag(argv, '--preview-themes')) {
      const matrix = renderThemePreviewMatrix({
        pack_id: normalized.detected_pack,
        row: normalized.normalized_rows[0],
      });
      if (outDir) {
        const outPath = writeExclusiveFile(outDir, 'theme-preview.html', '.html', matrix.html);
        process.stdout.write(JSON.stringify({ ok: true, output_path: outPath }) + '\n');
      } else {
        process.stdout.write(matrix.html);
      }
      return;
    }

    const rendered = renderDocumentHtml({
      pack_id: getFlag(argv, '--pack', normalized.detected_pack),
      rows: normalized.normalized_rows,
      theme: getFlag(argv, '--theme', 'auto'),
      style_profile: profile,
      options: { headless_csp: hasFlag(argv, '--pdf') },
    });
    if (hasFlag(argv, '--pdf')) {
      const doc = rendered.documents[0];
      const out = await renderLocalPdf({
        html: doc.html,
        outRoot: outDir,
        filename: getFlag(argv, '--out', doc.suggested_filename),
      });
      process.stdout.write(JSON.stringify(out, null, 2) + '\n');
      return;
    }
    process.stdout.write(rendered.documents[0].html);
    return;
  }

  if (cmd === 'export') {
    const inp = await readInputArg(argv[1]);
    const normalized = ingestNormalize({
      format: inp.isXlsx ? 'xlsx' : 'auto',
      data: inp.isXlsx ? inp.bytes : inp.text,
    });
    const fmt = getFlag(argv, '--format', 'xlsx');
    const outDir = getFlag(argv, '--out-dir', process.env.SHEETPRESS_OUT_DIR || null);
    const bundle = exportBundle({
      rows: normalized.normalized_rows,
      headers: normalized.headers,
      targets: [fmt],
    });
    if (outDir && fmt === 'xlsx') {
      const p = writeExclusiveFile(outDir, getFlag(argv, '--out', 'export.xlsx'), '.xlsx', Buffer.from(bundle.xlsx_base64, 'base64'));
      process.stdout.write(JSON.stringify({ ok: true, output_path: p }) + '\n');
      return;
    }
    process.stdout.write(JSON.stringify(bundle, null, 2) + '\n');
    return;
  }

  if (cmd === 'style') {
    const sub = argv[1] || 'show';
    if (sub === 'reset') {
      process.stdout.write(JSON.stringify(saveStyleProfile(defaultStyleProfile()), null, 2) + '\n');
      return;
    }
    if (sub === 'learn') {
      const text = argv.slice(2).join(' ');
      const updated = learnStyleFeedback(loadStyleProfile(), { text, category: getFlag(argv, '--category') });
      saveStyleProfile(updated.profile);
      process.stdout.write(JSON.stringify(updated, null, 2) + '\n');
      return;
    }
    if (sub === 'preview') {
      process.stdout.write(renderThemePreviewMatrix({ pack_id: getFlag(argv, '--pack', 'invoice') }).html);
      return;
    }
    process.stdout.write(JSON.stringify(loadStyleProfile(), null, 2) + '\n');
    return;
  }

  if (cmd === 'stats') {
    const statsPath = getFlag(argv, '--stats-path');
    const stats = hasFlag(argv, '--reset') ? resetTokenStats(statsPath) : loadTokenStats(statsPath);
    const report = buildStatsReport(stats);
    process.stdout.write(hasFlag(argv, '--json') ? JSON.stringify(report, null, 2) + '\n' : formatStatsText(report));
    return;
  }

  process.stdout.write(
    'SheetPress Office Kernel CLI\n' +
    'Usage:\n' +
    '  sheetpress packs [--category finance]\n' +
    '  sheetpress init [claude|cursor|codex|antigravity|gemini|vscode|windsurf|openai|grok|qwen|kimi|n8n|all]\n' +
    '  sheetpress tools [--format openai|openapi|mcp]\n' +
    '  sheetpress upgrade [--annual|--monthly]\n' +
    '  sheetpress claim-key --checkout-id <id> --nonce <nonce>\n' +
    '  sheetpress ingest <file|-> [--pack invoice]\n' +
    '  sheetpress audit <file|-> [--currency USD --qty qty --price unit_price --tax-rate 10]\n' +
    '  sheetpress render <file|-> [--pack invoice --theme auto --pdf --out-dir ./out]\n' +
    '  sheetpress export <file|-> [--format xlsx|csv|tsv|sheets_values|email_drafts --out-dir ./out]\n' +
    '  sheetpress style [show|learn <text>|preview|reset]\n' +
    '  sheetpress stats [--json|--reset|--stats-path <path>]\n'
  );
}

const isDirectEntry = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isDirectEntry) {
  runCli().catch((err) => {
    const mapped = toMcpErrorResult(err);
    process.stderr.write(mapped.content[0].text + '\n');
    process.exit(1);
  });
}
