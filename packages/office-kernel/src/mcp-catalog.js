import { TIERS } from './errors.js';
import { listPacks } from './packs/index.js';
import { THEMES, DENSITIES, TYPO_SCALES } from './style.js';

/**
 * Pure-ESM MCP Prompts (6) & Resources (4) catalog shared identically by
 * local stdio `@sheetpress/mcp` and remote Cloudflare Worker `sheetpress-mcp-worker`.
 */
export const MCP_PROMPTS = Object.freeze([
  Object.freeze({
    name: 'audit-and-invoice',
    description: 'Ingest raw sales/billing data, run BigInt VAT/subtotal audit, and render clean invoices in minimal tokens.',
    arguments: Object.freeze([
      Object.freeze({ name: 'currency', description: 'ISO currency code (e.g. USD, KRW)', required: false }),
      Object.freeze({ name: 'tax_rate_pct', description: 'VAT/tax percentage (e.g. 10)', required: false }),
      Object.freeze({ name: 'theme', description: 'classic, modern, futuristic, minimal, or auto', required: false }),
    ]),
  }),
  Object.freeze({
    name: 'executive-brief-from-table',
    description: 'Audit a table via BigInt statistics and produce an editorial executive brief.',
    arguments: Object.freeze([
      Object.freeze({ name: 'title', description: 'Brief title', required: false }),
      Object.freeze({ name: 'theme', description: 'classic, modern, futuristic, minimal, or auto', required: false }),
    ]),
  }),
  Object.freeze({
    name: 'batch-certificates-or-tickets',
    description: 'Generate batch certificates or event tickets from CSV/TSV/Sheets rows with zero LLM HTML tokens.',
    arguments: Object.freeze([
      Object.freeze({ name: 'pack_id', description: 'certificate or event_ticket', required: false }),
      Object.freeze({ name: 'theme', description: 'classic, modern, futuristic, minimal, or auto', required: false }),
    ]),
  }),
  Object.freeze({
    name: 'score-report-audit',
    description: 'Compute exact rankings, grades, stddev, and outliers then render student/candidate score reports.',
    arguments: Object.freeze([
      Object.freeze({ name: 'locale', description: 'en or ko', required: false }),
    ]),
  }),
  Object.freeze({
    name: 'clean-xlsx-export',
    description: 'Normalize messy CSV/Markdown/XLSX input and export sanitized OOXML XLSX + BOM CSV without echoing rows.',
    arguments: Object.freeze([
      Object.freeze({ name: 'sheet_name', description: 'Target worksheet tab name', required: false }),
    ]),
  }),
  Object.freeze({
    name: 'tune-brand-style',
    description: 'Preview classic, modern, and futuristic themes side-by-side and record user Style DNA preferences.',
    arguments: Object.freeze([
      Object.freeze({ name: 'pack_id', description: 'Template pack ID to preview', required: false }),
      Object.freeze({ name: 'feedback', description: 'Natural-language EN/KO style feedback', required: false }),
    ]),
  }),
]);

const PROMPT_BUILDERS = Object.freeze({
  'audit-and-invoice': (a) => ({
    description: 'Exact BigInt audit + deterministic invoice rendering workflow.',
    text:
      `Use SheetPress to audit and invoice the provided data with minimal context tokens. ` +
      `Prefer a 1-call sheetpress_render_document(pack_id="invoice", raw_data=..., calc_rules={currency:"${a.currency || 'USD'}",tax:{rate_pct:"${a.tax_rate_pct || '10'}",mode:"exclusive"}}, theme="${a.theme || 'auto'}", compact=true), ` +
      `or chain sheetpress_ingest_normalize(compact=true) -> sheetpress_calc_audit(dataset_ref=..., compact=true) -> sheetpress_render_document(dataset_ref=..., compact=true). ` +
      `Never compute totals in free-form LLM math or echo full row arrays.`,
  }),
  'executive-brief-from-table': (a) => ({
    description: 'Audit tabular data and render an editorial executive brief.',
    text:
      `Use SheetPress to turn the supplied table into an executive brief. ` +
      `Call sheetpress_ingest_normalize(compact=true) -> sheetpress_calc_audit(dataset_ref=..., compact=true) to get exact totals/outliers, ` +
      `then call sheetpress_render_document(pack_id="executive_brief", dataset_ref=..., brief={title:"${a.title || 'Executive Brief'}"}, theme="${a.theme || 'auto'}", compact=true).`,
  }),
  'batch-certificates-or-tickets': (a) => ({
    description: 'Batch render certificates or event tickets at $0 LLM rendering cost.',
    text:
      `Pass the attendee/recipient rows directly into sheetpress_render_document(pack_id="${a.pack_id || 'certificate'}", raw_data=..., theme="${a.theme || 'auto'}", compact=true). ` +
      `Locally pass write_to_disk=true with --out-dir to write HTML/PDF files directly to disk.`,
  }),
  'score-report-audit': (a) => ({
    description: 'Deterministic grade/ranking audit and report rendering.',
    text:
      `Call sheetpress_ingest_normalize(locale="${a.locale || 'auto'}", compact=true) -> sheetpress_calc_audit(dataset_ref=..., pack_id="score_report", compact=true) ` +
      `to compute exact rankings, stddev, and IQR outliers, then render via sheetpress_render_document(pack_id="score_report", dataset_ref=..., compact=true).`,
  }),
  'clean-xlsx-export': (a) => ({
    description: 'Sanitize messy tables into clean OOXML XLSX and UTF-8 BOM CSV.',
    text:
      `Call sheetpress_export_bundle(raw_data=..., targets=["xlsx","csv"], sheet_name="${a.sheet_name || 'Export'}", csv_bom=true, compact=true) ` +
      `to neutralize unsafe spreadsheet formula prefixes, fix locale numbers, and return download-ready outputs without echoing clean rows.`,
  }),
  'tune-brand-style': (a) => ({
    description: 'Compare SheetPress themes and learn deterministic Style DNA feedback.',
    text:
      `Call sheetpress_style_profile(action="preview_matrix", pack_id="${a.pack_id || 'invoice'}") to show classic, modern, and futuristic side-by-side. ` +
      `Then apply feedback "${a.feedback || 'more refined and compact'}" using sheetpress_style_profile(action="learn_feedback", pack_id="${a.pack_id || 'invoice'}", feedback={text:"..."}).`,
  }),
});

export function getMcpPrompt(name, rawArgs = {}) {
  const builder = typeof name === 'string' && Object.prototype.hasOwnProperty.call(PROMPT_BUILDERS, name)
    ? PROMPT_BUILDERS[name]
    : null;
  if (!builder) return null;
  const safeArgs = {};
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    for (const [k, v] of Object.entries(rawArgs)) {
      if (typeof v === 'string') {
        safeArgs[k] = v.replace(/[\r\n"]/g, ' ').trim().slice(0, 120);
      }
    }
  }
  const built = builder(safeArgs);
  return {
    description: built.description,
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: built.text,
        },
      },
    ],
  };
}

export const MCP_RESOURCES = Object.freeze([
  Object.freeze({
    uri: 'sheetpress://packs/catalog',
    name: 'SheetPress Document Packs Catalog',
    description: 'Compact metadata list of all 9 deterministic EN/KO document packs.',
    mimeType: 'application/json',
  }),
  Object.freeze({
    uri: 'sheetpress://style/dna',
    name: 'SheetPress Style DNA Schema',
    description: 'Supported themes, densities, typography scales, and deterministic feedback knobs.',
    mimeType: 'application/json',
  }),
  // URI intentionally frozen (`token-saving-guide`) for existing MCP client compatibility.
  Object.freeze({
    uri: 'sheetpress://pipeline/token-saving-guide',
    name: 'SheetPress Minimal-Context Pipeline Guide',
    description: 'Concise playbook for 1-call raw_data + calc_rules pipelines, dataset_ref handles, compact=true, and audit provenance.',
    mimeType: 'text/markdown',
  }),
  Object.freeze({
    uri: 'sheetpress://tiers/limits-and-upgrade',
    name: 'SheetPress Tier Limits & Programmatic Upgrade',
    description: 'Row/byte/Cloud PDF caps per tier and self-serve upgrade commands.',
    mimeType: 'application/json',
  }),
]);

export function readMcpResource(uri) {
  if (uri === 'sheetpress://packs/catalog') {
    const packs = listPacks().map((p) => ({
      id: p.id,
      category: p.category,
      name_en: p.name_en,
      name_ko: p.name_ko,
      layout_archetype: p.layout_archetype,
      accent_hex: p.accent_hex,
    }));
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify({ count: packs.length, packs }),
        },
      ],
    };
  }
  if (uri === 'sheetpress://style/dna') {
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify({
            themes: THEMES,
            densities: DENSITIES,
            typo_scales: TYPO_SCALES,
            supported_actions: ['get', 'set', 'learn_feedback', 'preview_matrix', 'reset'],
          }),
        },
      ],
    };
  }
  if (uri === 'sheetpress://pipeline/token-saving-guide') {
    const guide = [
      '# SheetPress Minimal-Context Pipeline Guide',
      '',
      '1. **1-Call Stateless Pipeline (Lowest latency & safest fallback)**:',
      '   Pass `raw_data` + optional `calc_rules` directly to `sheetpress_render_document` or `sheetpress_export_bundle` with `compact: true`.',
      '2. **Multi-Step Zero-Echo Pipeline**:',
      '   `sheetpress_ingest_normalize(compact: true)` -> returns `dataset_ref` digest.',
      '   Pass `dataset_ref` to `sheetpress_calc_audit(compact: true)` -> `sheetpress_render_document(compact: true)` or `sheetpress_export_bundle`.',
      '3. **Expiry Recovery (`E_DATASET_EXPIRED`)**:',
      '   Remote `dataset_ref` handles live strictly in ephemeral RAM (15-min TTL, zero DB/disk storage). On `E_DATASET_EXPIRED`, retry in 1 call with `raw_data` (+ `calc_rules`).',
      '4. **Local File Mode (`@sheetpress/mcp`)**:',
      '   Start with `--out-dir <dir>` and pass `input_path` + `write_to_disk: true` + `compact: true` so neither raw rows nor rendered HTML/PDF bloat context.',
      '5. **Audit Verification Without Re-Reading Rows**:',
      '   Check `input_sha256` alongside `rounding_residual_micro` (exact signed `10^-6` integer strings; authoritative for diffs) and `rounding_residual` (display decimal strings).',
      '6. **In-Kernel Filtering, Exception Reports, Multi-Line Rollups & Multi-Sheet XLSX**:',
      '   Inside `rules` or `calc_rules`, use `where` (declarative `BigInt`/string predicates), `filter_rows: "exceptions"` (narrows output to flagged rows while keeping full-cohort totals and IQR fences), `select_fields` (`include_calc_columns: false` for clean business exports), `rollup_by` (rolls N line items into M multi-line invoices and M email drafts), and `sheet_name` (targets a specific tab from `sheet_names` in multi-sheet `.xlsx` workbooks).',
    ].join('\n');
    return {
      contents: [
        {
          uri,
          mimeType: 'text/markdown',
          text: guide,
        },
      ],
    };
  }
  if (uri === 'sheetpress://tiers/limits-and-upgrade') {
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify({
            tiers: TIERS,
            local_stdio: 'npx -y @sheetpress/mcp',
            upgrade_cli: 'npx -y -p @sheetpress/mcp sheetpress upgrade',
            checkout_api: 'https://api.usesheetpress.com/v1/public/checkout',
            docs_url: 'https://usesheetpress.com/mcp.html',
          }),
        },
      ],
    };
  }
  return null;
}
