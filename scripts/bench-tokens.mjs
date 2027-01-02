#!/usr/bin/env node
/**
 * 1-second reproducible benchmark for SheetPress Office Kernel (@sheetpress/mcp).
 *
 * Independently verifies two claims directly on `dispatchLocalTool`:
 * 1) Actual UTF-8 bytes of 3-step `combined_pdf` compact MCP replies vs. rendered HTML on disk
 *    (50 rows on Free single batch; 100 and 500 rows on Personal single batch; zero promo bloat;
 *     exact `reply_bytes` byte-for-byte self-consistency).
 * 2) Exact BigInt micro-unit (10^6) accounting vs. identical-order JS IEEE-754 `Number.toFixed(2)`
 *    on half-cent boundaries and 100/500-invoice retail datasets.
 *
 * Emits zero host paths, zero secrets, and zero OS emojis; cleans up temp files automatically.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { createDatasetStore, calcAudit, formatMicroDecimal } from '../packages/office-kernel/src/index.js';
import { dispatchLocalTool } from '../packages/mcp-server/src/server.js';

const FREE_ENT = Object.freeze({
  plan: 'free',
  status: 'active',
  branding_removed: false,
  row_limit: 50,
  max_bytes: 262144,
  cloud_pdf_limit: 0,
  stale_grace: false,
});

const PERSONAL_ENT = Object.freeze({
  plan: 'personal',
  status: 'active',
  branding_removed: true,
  row_limit: 500,
  max_bytes: 2097152,
  cloud_pdf_limit: 1000,
  stale_grace: false,
});

const RETAIL_PRICES = Object.freeze([19.99, 29.95, 49.9, 14.33, 99.99, 7.15, 125.49]);
const PROMO_KEYS = Object.freeze([
  'upgrade_roi',
  'instant_upgrade_cli',
  'instant_upgrade_api',
  'instant_upgrade_url',
]);
const PROMO_TEXT_RE = /sheetpress upgrade|usesheetpress\.com\/mcp\.html|\$4\.99/i;
const SIGNED_INT_RE = /^-?(?:0|[1-9][0-9]*)$/;
const RESIDUAL_FIELDS = Object.freeze(['gross', 'discount', 'subtotal', 'tax', 'grand_total']);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function assertResidualMicroParity(displayObj, microObj, label) {
  assert.equal(displayObj?.scale_dp, 6, `missing rounding_residual.scale_dp for ${label}`);
  assert.equal(microObj?.scale_dp, 6, `missing rounding_residual_micro.scale_dp for ${label}`);
  for (const field of RESIDUAL_FIELDS) {
    assert.equal(typeof microObj[field], 'string', `rounding_residual_micro.${field} must be a string for ${label}`);
    assert.notEqual(microObj[field], '-0', `rounding_residual_micro.${field} must not be -0 for ${label}`);
    assert.match(microObj[field], SIGNED_INT_RE, `non-canonical rounding_residual_micro.${field} for ${label}`);
    assert.equal(
      formatMicroDecimal(BigInt(microObj[field]), 6),
      displayObj[field],
      `rounding_residual_micro.${field} display mismatch for ${label}`
    );
  }
  assert.equal(
    BigInt(microObj.subtotal) + BigInt(microObj.tax),
    BigInt(microObj.grand_total),
    `rounding_residual_micro identity subtotal+tax=grand_total failed for ${label}`
  );
}

function redactBenchError(err, tmpDir = '') {
  const code = typeof err?.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(err.code)
    ? err.code
    : 'E_BENCH_FAILED';
  const stage = typeof err?.stage === 'string' ? err.stage : 'run';
  let msg = err instanceof Error ? err.message : String(err);
  for (const [needle, repl] of [
    [tmpDir, '<tmp>'],
    [ROOT, '<repo>'],
    [os.homedir(), '~'],
  ]) {
    if (needle) msg = msg.split(needle).join(repl);
  }
  msg = msg.replace(/\/Users\/[^\s'"]+/g, '<path>').replace(/[A-Za-z]:\\Users\\[^\s'"]+/g, '<path>');
  return { stage, code, detail: msg.slice(0, 120) };
}

function round2Float(x) {
  return Number(x.toFixed(2));
}

function buildDeterministicInvoices(count) {
  const lines = ['invoice_no,client_name,item_description,qty,unit_price,discount_pct'];
  let fDiscount = 0;
  let fSubtotal = 0;
  let fTax = 0;
  let fGrand = 0;
  for (let i = 1; i <= count; i++) {
    const qty = (i % 5) + 1;
    const price = RETAIL_PRICES[i % RETAIL_PRICES.length];
    const discPct = i % 3 === 0 ? 7.5 : 0;
    lines.push(
      `INV-${String(i).padStart(4, '0')},Northstar Atelier LLC,Service Line ${i},${qty},${price.toFixed(2)},${discPct}`
    );
    const gross = round2Float(qty * price);
    const discount = round2Float(gross * (discPct / 100));
    const net = round2Float(gross - discount);
    const tax = round2Float(net * 0.0825);
    const total = round2Float(net + tax);
    fDiscount = round2Float(fDiscount + discount);
    fSubtotal = round2Float(fSubtotal + net);
    fTax = round2Float(fTax + tax);
    fGrand = round2Float(fGrand + total);
  }
  return {
    csv: lines.join('\n') + '\n',
    jsFloat: {
      discount: fDiscount.toFixed(2),
      subtotal: fSubtotal.toFixed(2),
      tax: fTax.toFixed(2),
      grand_total: fGrand.toFixed(2),
    },
  };
}

function hasPromoFields(te) {
  if (!te || typeof te !== 'object') return false;
  return PROMO_KEYS.some((k) => Object.hasOwn(te, k));
}

async function runSingleBatch(outDir, { rows, ent, tag }) {
  const { csv, jsFloat } = buildDeterministicInvoices(rows);
  const csvName = `bench_${tag}_${rows}.csv`;
  fs.writeFileSync(path.join(outDir, csvName), csv, 'utf8');
  const store = createDatasetStore();
  const t0 = performance.now();

  const ingRes = await dispatchLocalTool(
    'sheetpress_ingest_normalize',
    { input_path: csvName, pack_id: 'invoice', compact: true },
    { outDir, datasetStore: store, entitlement: ent }
  );
  assert.ok(!ingRes.isError, `ingest failed for ${rows} rows`);
  const ingText = ingRes.content[0].text;
  const ing = JSON.parse(ingText);

  const auditRes = await dispatchLocalTool(
    'sheetpress_calc_audit',
    {
      dataset_ref: ing.dataset_ref,
      pack_id: 'invoice',
      compact: true,
      rules: {
        currency: 'USD',
        line_fields: { qty: 'qty', unit_price: 'unit_price', discount_pct: 'discount_pct' },
        tax: { rate_pct: 8.25, mode: 'exclusive' },
      },
    },
    { outDir, datasetStore: store, entitlement: ent }
  );
  assert.ok(!auditRes.isError, `audit failed for ${rows} rows`);
  const auditText = auditRes.content[0].text;
  const audit = JSON.parse(auditText);

  const renderRes = await dispatchLocalTool(
    'sheetpress_render_document',
    {
      dataset_ref: audit.dataset_ref,
      pack_id: 'invoice',
      mode: 'combined_pdf',
      theme: 'modern',
      format: 'html',
      write_to_disk: true,
      compact: true,
      filename: `bench_${tag}_${rows}_html`,
    },
    { outDir, datasetStore: store, entitlement: ent }
  );
  assert.ok(!renderRes.isError, `render failed for ${rows} rows`);
  const renderText = renderRes.content[0].text;
  const rendered = JSON.parse(renderText);

  const exportRes = await dispatchLocalTool(
    'sheetpress_export_bundle',
    {
      dataset_ref: audit.dataset_ref,
      pack_id: 'invoice',
      targets: ['xlsx'],
      write_to_disk: true,
      compact: true,
      filename: `bench_${tag}_${rows}_export`,
    },
    { outDir, datasetStore: store, entitlement: ent }
  );
  assert.ok(!exportRes.isError, `export failed for ${rows} rows`);
  const exportText = exportRes.content[0].text;
  const exported = JSON.parse(exportText);

  const elapsedMs = Number((performance.now() - t0).toFixed(1));
  const htmlBytes = fs.statSync(rendered.files[0].output_path).size;
  const xlsxBytes = fs.statSync(exported.written.xlsx).size;

  const ingBytes = Buffer.byteLength(ingText, 'utf8');
  const auditBytes = Buffer.byteLength(auditText, 'utf8');
  const renderBytes = Buffer.byteLength(renderText, 'utf8');
  const exportBytes = Buffer.byteLength(exportText, 'utf8');
  const threeStepBytes = ingBytes + auditBytes + renderBytes;

  const replyExactMatch =
    ing.token_economics?.reply_bytes === ingBytes &&
    audit.token_economics?.reply_bytes === auditBytes &&
    rendered.token_economics?.reply_bytes === renderBytes &&
    exported.token_economics?.reply_bytes === exportBytes &&
    rendered.token_economics?.artifact_bytes === htmlBytes;

  const promoPresent =
    hasPromoFields(ing.token_economics) ||
    hasPromoFields(audit.token_economics) ||
    hasPromoFields(rendered.token_economics) ||
    hasPromoFields(exported.token_economics) ||
    PROMO_TEXT_RE.test(ingText) ||
    PROMO_TEXT_RE.test(auditText) ||
    PROMO_TEXT_RE.test(renderText) ||
    PROMO_TEXT_RE.test(exportText);

  const reductionPct = Number(((1 - threeStepBytes / htmlBytes) * 100).toFixed(2));
  assert.equal(replyExactMatch, true, `reply_bytes self-consistency failed for ${rows} rows`);
  assert.equal(promoPresent, false, `promo fields must be omitted on normal ${rows}-row calls`);
  assert.match(String(ing.input_sha256 || ''), /^[0-9a-f]{64}$/, `missing input_sha256 on ingest for ${rows} rows`);
  assert.equal(audit.input_sha256, ing.input_sha256, `input_sha256 mismatch on audit for ${rows} rows`);
  assert.equal(rendered.input_sha256, ing.input_sha256, `input_sha256 mismatch on render for ${rows} rows`);
  assert.equal(exported.input_sha256, ing.input_sha256, `input_sha256 mismatch on export for ${rows} rows`);
  assert.equal(audit.rounding_residual?.scale_dp, 6, `missing rounding_residual.scale_dp for ${rows} rows`);
  assertResidualMicroParity(audit.rounding_residual, audit.rounding_residual_micro, `${rows} rows`);

  return {
    rows,
    plan_scope: ent.plan === 'free' ? 'free_single_batch' : 'personal_single_batch',
    input_sha256: ing.input_sha256,
    html_bytes: htmlBytes,
    html_est_tokens: Math.round(htmlBytes / 4),
    mcp_3step_bytes: threeStepBytes,
    mcp_3step_est_tokens: Math.round(threeStepBytes / 4),
    mcp_step_bytes: { ingest: ingBytes, calc_audit: auditBytes, render_html: renderBytes, export_xlsx: exportBytes },
    context_reduction_pct: reductionPct,
    xlsx_bytes: xlsxBytes,
    warm_ms_incl_xlsx_excl_pdf: elapsedMs,
    reply_bytes_exact_match: replyExactMatch,
    promo_fields_present: promoPresent,
    bigint_totals: audit.totals,
    rounding_residual: audit.rounding_residual,
    rounding_residual_micro: audit.rounding_residual_micro,
    js_float_control: jsFloat,
  };
}

async function runOneCallInputPath(outDir, { rows, ent, refBatch }) {
  const csvName = `bench_run_${rows}.csv`;
  const t0 = performance.now();
  const renderRes = await dispatchLocalTool(
    'sheetpress_render_document',
    {
      input_path: csvName,
      pack_id: 'invoice',
      calc_rules: {
        currency: 'USD',
        line_fields: { qty: 'qty', unit_price: 'unit_price', discount_pct: 'discount_pct' },
        tax: { rate_pct: 8.25, mode: 'exclusive' },
      },
      mode: 'combined_pdf',
      theme: 'modern',
      format: 'html',
      write_to_disk: true,
      compact: true,
      filename: `bench_onecall_${rows}_html`,
    },
    { outDir, datasetStore: createDatasetStore(), entitlement: ent }
  );
  assert.ok(!renderRes.isError, `1-call input_path render failed for ${rows} rows`);
  const renderText = renderRes.content[0].text;
  const rendered = JSON.parse(renderText);
  const elapsedMs = Number((performance.now() - t0).toFixed(1));
  const htmlBytes = fs.statSync(rendered.files[0].output_path).size;
  const replyBytes = Buffer.byteLength(renderText, 'utf8');
  const replyExactMatch =
    rendered.token_economics?.reply_bytes === replyBytes &&
    rendered.token_economics?.artifact_bytes === htmlBytes;
  const promoPresent = hasPromoFields(rendered.token_economics) || PROMO_TEXT_RE.test(renderText);
  const reductionPct = Number(((1 - replyBytes / htmlBytes) * 100).toFixed(2));

  assert.equal(replyExactMatch, true, `1-call reply_bytes mismatch for ${rows} rows`);
  assert.equal(promoPresent, false, `1-call promo fields must be omitted for ${rows} rows`);
  assert.equal(rendered.input_sha256, refBatch.input_sha256, `1-call input_sha256 mismatch for ${rows} rows`);
  assert.deepEqual(rendered.audit_summary?.totals, refBatch.bigint_totals, `1-call totals mismatch for ${rows} rows`);
  assert.deepEqual(rendered.audit_summary?.rounding_residual, refBatch.rounding_residual, `1-call rounding_residual mismatch for ${rows} rows`);
  assert.deepEqual(rendered.audit_summary?.rounding_residual_micro, refBatch.rounding_residual_micro, `1-call rounding_residual_micro mismatch for ${rows} rows`);
  assertResidualMicroParity(
    rendered.audit_summary?.rounding_residual,
    rendered.audit_summary?.rounding_residual_micro,
    `1-call ${rows} rows`
  );
  assert.ok(reductionPct >= 99.7, `expected 1-call reduction >= 99.7%, got ${reductionPct}%`);

  return {
    rows,
    html_bytes: htmlBytes,
    mcp_1call_bytes: replyBytes,
    mcp_1call_est_tokens: Math.round(replyBytes / 4),
    context_reduction_pct: reductionPct,
    warm_ms_excl_pdf: elapsedMs,
    input_sha256_match: rendered.input_sha256 === refBatch.input_sha256,
    reply_bytes_exact_match: replyExactMatch,
    promo_fields_present: promoPresent,
  };
}

export async function runBenchmark() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-bench-'));
  try {
    // Warm up V8 JIT on a 10-row batch before timing
    await runSingleBatch(tmpDir, { rows: 10, ent: FREE_ENT, tag: 'warmup' });

    const b50 = await runSingleBatch(tmpDir, { rows: 50, ent: FREE_ENT, tag: 'run' });
    const b100 = await runSingleBatch(tmpDir, { rows: 100, ent: PERSONAL_ENT, tag: 'run' });
    const b500 = await runSingleBatch(tmpDir, { rows: 500, ent: PERSONAL_ENT, tag: 'run' });
    const oneCall50 = await runOneCallInputPath(tmpDir, { rows: 50, ent: FREE_ENT, refBatch: b50 });

    // Classic 3-line half-cent IEEE-754 drift verification
    const halfCentAudit = calcAudit({
      rows: [
        { item: 'A', qty: 1, unit_price: '1.005' },
        { item: 'B', qty: 1, unit_price: '35.855' },
        { item: 'C', qty: 1, unit_price: '10.075' },
      ],
      rules: { currency: 'USD', line_fields: { qty: 'qty', unit_price: 'unit_price' } },
    });
    const jsHalfCentSum = (
      Number((1.005).toFixed(2)) +
      Number((35.855).toFixed(2)) +
      Number((10.075).toFixed(2))
    ).toFixed(2);

    const drift100 = (Number(b100.js_float_control.grand_total) - Number(b100.bigint_totals.grand_total)).toFixed(2);
    const drift500 = (Number(b500.js_float_control.grand_total) - Number(b500.bigint_totals.grand_total)).toFixed(2);

    assert.equal(halfCentAudit.totals.grand_total, '46.95', 'BigInt half-cent 3-line check');
    assertResidualMicroParity(halfCentAudit.rounding_residual, halfCentAudit.rounding_residual_micro, 'half-cent 3-line');
    assert.equal(halfCentAudit.rounding_residual_micro.grand_total, '15000', 'BigInt half-cent micro residual check');
    for (let i = 0; i < 3; i++) {
      assert.equal(halfCentAudit.computed_rows[i].__calc_rounding_residual_micro, '5000', `half-cent row ${i} micro residual check`);
    }
    assert.equal(jsHalfCentSum, '46.92', 'JS float half-cent control check');
    assert.equal(b100.bigint_totals.grand_total, '15409.58', 'BigInt 100-row total check');
    assert.equal(b100.js_float_control.grand_total, '15409.60', 'JS float 100-row drift check');
    assert.equal(b500.bigint_totals.grand_total, '78407.87', 'BigInt 500-row total check');
    assert.equal(b500.js_float_control.grand_total, '78407.97', 'JS float 500-row drift check');
    assert.equal(b50.html_bytes, 427504, '50-row clean HTML baseline must stay un-inflated at 427504 B');

    return {
      ok: true,
      node_version: process.version,
      token_baseline: '~4 UTF-8 bytes/token (excludes local Chromium PDF render time)',
      batches: [b50, b100, b500],
      one_call_input_path_50: oneCall50,
      float_drift: {
        half_cent_3line: {
          bigint_total: halfCentAudit.totals.grand_total,
          rounding_residual: halfCentAudit.rounding_residual.grand_total,
          rounding_residual_micro: halfCentAudit.rounding_residual_micro.grand_total,
          js_float_total: jsHalfCentSum,
          drift_usd: (Number(jsHalfCentSum) - Number(halfCentAudit.totals.grand_total)).toFixed(2),
        },
        batch_100: {
          bigint_grand_total: b100.bigint_totals.grand_total,
          js_float_grand_total: b100.js_float_control.grand_total,
          drift_usd: `+${drift100}`,
        },
        batch_500: {
          bigint_grand_total: b500.bigint_totals.grand_total,
          js_float_grand_total: b500.js_float_control.grand_total,
          drift_usd: `+${drift500}`,
        },
      },
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function formatTable(report) {
  const lines = [
    `SheetPress Reproducible Token & BigInt Benchmark (${report.node_version})`,
    `Baseline: ${report.token_baseline}`,
    '',
    'Rows | Plan Scope            | HTML on Disk          | 3-Step MCP Reply      | Reduction | Warm ms (incl. .xlsx)',
    '-----+-----------------------+-----------------------+-----------------------+-----------+----------------------',
  ];
  for (const b of report.batches) {
    lines.push(
      `${String(b.rows).padStart(4)} | ${b.plan_scope.padEnd(21)} | ` +
      `${String(b.html_bytes).padStart(9)} B (~${String(b.html_est_tokens).padStart(6)}t) | ` +
      `${String(b.mcp_3step_bytes).padStart(5)} B (~${String(b.mcp_3step_est_tokens).padStart(4)}t) | ` +
      `${String(b.context_reduction_pct.toFixed(2)).padStart(8)}% | ${String(b.warm_ms_incl_xlsx_excl_pdf).padStart(6)} ms`
    );
  }
  const oc = report.one_call_input_path_50;
  lines.push(
    '',
    `1-Call input_path + calc_rules (${oc.rows} rows, Free): ${oc.mcp_1call_bytes} B (~${oc.mcp_1call_est_tokens}t) vs ${oc.html_bytes} B HTML -> ${oc.context_reduction_pct.toFixed(2)}% saved (${oc.warm_ms_excl_pdf} ms, sha256_match=${oc.input_sha256_match})`,
    '',
    'Same-Order IEEE-754 Float vs. BigInt Micro-Unit Control:',
    `- Half-cent 3 lines (1.005 + 35.855 + 10.075): BigInt $${report.float_drift.half_cent_3line.bigint_total} vs JS float $${report.float_drift.half_cent_3line.js_float_total} (drift ${report.float_drift.half_cent_3line.drift_usd})`,
    `- 100 invoices (8.25% tax, 7.5% disc/3rd row): BigInt $${report.float_drift.batch_100.bigint_grand_total} vs JS float $${report.float_drift.batch_100.js_float_grand_total} (drift ${report.float_drift.batch_100.drift_usd})`,
    `- 500 invoices (8.25% tax, 7.5% disc/3rd row): BigInt $${report.float_drift.batch_500.bigint_grand_total} vs JS float $${report.float_drift.batch_500.js_float_grand_total} (drift ${report.float_drift.batch_500.drift_usd})`,
    '',
    'Micro-Unit Audit Record Proof (scale_dp=6, authoritative signed integer strings):',
    `- Half-cent 3 lines: rounding_residual=${report.float_drift.half_cent_3line.rounding_residual}, rounding_residual_micro=${report.float_drift.half_cent_3line.rounding_residual_micro} (per-row 5000 x 3)`,
    'Note: UTF-8 byte counts and BigInt micro-unit residuals are exact; ~4 UTF-8 bytes/token is an estimate.',
    '',
    '[BENCH PASS] reply_bytes exact 0-byte match on all steps; rounding_residual_micro exact parity; 0 promotional fields on normal calls.'
  );
  return lines.join('\n') + '\n';
}

const isMain = Boolean(
  process.argv[1] &&
  (() => {
    try {
      return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
    } catch {
      return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
    }
  })()
);
if (isMain) {
  const jsonMode = process.argv.includes('--json');
  runBenchmark()
    .then((report) => {
      process.stdout.write(jsonMode ? `${JSON.stringify(report, null, 2)}\n` : formatTable(report));
    })
    .catch((err) => {
      const safe = redactBenchError(err);
      process.stderr.write(`[BENCH FAIL] ${JSON.stringify({ stage: safe.stage, code: safe.code })}\n`);
      process.exit(1);
    });
}
