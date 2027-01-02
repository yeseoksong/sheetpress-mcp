export {
  TIERS,
  ERROR_CODES,
  SheetPressError,
  toMcpErrorResult,
} from './errors.js';
export {
  listPacks,
  getPack,
  validatePack,
  getAutoDetectPacks,
} from './packs/index.js';
export {
  stripBom,
  parseDelimitedRows,
  parseDelimited,
  parseMarkdownTable,
  formatDelimitedCell,
  stringifyDelimited,
} from './csv.js';
export {
  escapeXml,
  readXlsxFirstSheet,
  writeXlsxBytes,
} from './ooxml.js';
export {
  containsCjk,
  isFormulaTrigger,
  ingestNormalize,
} from './ingest.js';
export {
  MICRO_SCALE,
  MICRO_DP,
  CURRENCY_DP,
  divRoundBigInt,
  parseMicroDecimal,
  mulRoundMicro,
  roundScaled,
  formatMicroDecimal,
  bigIntSqrt,
  percentileLinearR7,
  allocateProportionalMicro,
} from './decimal.js';
export { sha256Hex } from './sha256.js';
export { calcAudit } from './calc.js';
export {
  THEMES,
  DENSITIES,
  TYPO_SCALES,
  CATEGORIES,
  MAX_PROFILE_BYTES,
  MAX_LOGO_DECODED_BYTES,
  MAX_FOOTER_CHARS,
  MAX_SIGNATURE_CHARS,
  MAX_SEAL_CHARS,
  estimateBase64Bytes,
  validateLogoDataUri,
  defaultStyleProfile,
  validateStyleProfile,
  getThemeTokens,
  resolveStyle,
  learnStyleFeedback,
} from './style.js';
export {
  escapeHtml,
  renderThemePreviewMatrix,
  renderDocumentHtml,
} from './render.js';
export {
  escapeSpreadsheetCell,
  exportBundle,
} from './export.js';
export {
  SHARDED_DATASET_REF_RE,
  COMPACT_INLINE_MAX_BYTES,
  utf8ByteLength,
  deriveContextSavings,
  bundleArtifactBytes,
  createDatasetStore,
  redactDatasetRef,
  isValidMintedDatasetRef,
  estimateRowTokens,
  estimateTokenEconomics,
  finalizeTokenEconomics,
  buildFreeTierLimitHint,
  summarizeIngestCompact,
  summarizeAuditCompact,
  summarizeRenderCompact,
  derivePostAuditHeaders,
  resolvePipelineRows,
  buildOpenAiToolSpecs,
  buildOpenApiSpec,
} from './pipeline.js';
export {
  MCP_PROMPTS,
  getMcpPrompt,
  MCP_RESOURCES,
  readMcpResource,
} from './mcp-catalog.js';

export const TOOL_DEFINITIONS = Object.freeze([
  Object.freeze({
    name: 'sheetpress_list_packs',
    title: 'List Document Packs',
    description:
      'List all deterministic SheetPress document packs (9 built-in EN/KO templates + universal row_summary) at $0 LLM token cost.',
    annotations: Object.freeze({
      title: 'List Document Packs',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    }),
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: ['finance', 'education', 'events', 'operations', 'executive'],
          description: 'Optional pack category filter (finance, education, events, operations, or executive).',
        },
        locale: {
          type: 'string',
          enum: ['en', 'ko'],
          description: 'Optional language filter for pack metadata (en or ko).',
        },
      },
      additionalProperties: false,
    },
  }),
  Object.freeze({
    name: 'sheetpress_ingest_normalize',
    title: 'Ingest and Normalize Tabular Data',
    description:
      'Parse CSV, TSV, JSON, Markdown, or XLSX tables (or read a local input_path inside --out-dir directly from disk), auto-map EN/KO headers, flag duplicates and unsafe spreadsheet formula prefixes, and set compact=true to return a concise schema digest and reusable dataset_ref handle.',
    annotations: Object.freeze({
      title: 'Ingest and Normalize Tabular Data',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    }),
    inputSchema: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          enum: ['auto', 'csv', 'tsv', 'json', 'markdown', 'xlsx'],
          description: 'Input table format (auto-detected by default, or csv, tsv, json, markdown, xlsx).',
        },
        data: {
          anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'object' } }],
          description: 'Raw CSV/TSV/Markdown/JSON text, row object array, or base64 XLSX string.',
        },
        input_path: {
          type: 'string',
          description: 'Relative filename inside pinned --out-dir / SHEETPRESS_OUT_DIR to read local CSV or XLSX files directly from disk.',
        },
        compact: {
          type: 'boolean',
          description: 'Return a concise schema digest and dataset_ref handle instead of echoing all normalized_rows into context.',
        },
        pack_id: {
          type: 'string',
          description: 'Optional target pack ID (e.g. invoice, quote, receipt, certificate, score_report, event_ticket, formal_letter, executive_brief, row_summary) for header mapping.',
        },
        sheet_name: {
          type: 'string',
          description: 'Optional worksheet tab name to read when parsing multi-sheet XLSX inputs (defaults to first sheet).',
        },
        locale: {
          type: 'string',
          enum: ['auto', 'en', 'ko'],
          description: 'Header matching locale preference (auto, en, or ko).',
        },
        number_locale: {
          type: 'string',
          enum: ['auto', 'en', 'ko', 'eu'],
          description: 'Numeric decimal/thousands separator convention (auto, en, ko, or eu).',
        },
        strict: {
          type: 'boolean',
          description: 'Reject ambiguous locale numbers or missing required pack fields instead of recording warnings.',
        },
      },
      additionalProperties: false,
    },
  }),
  Object.freeze({
    name: 'sheetpress_calc_audit',
    title: 'Audit Spreadsheet and VAT Math',
    description:
      'Zero-drift BigInt fixed-point accounting audit (line totals, discounts, exclusive/inclusive VAT, rounding_residual display decimals and rounding_residual_micro exact signed micro-unit integer strings at scale_dp 6, reconciliation, rankings, grades, stddev, IQR outliers, duplicates, and input_sha256 provenance). Supports direct input_path (stdio --out-dir), 1-call raw_data, or dataset_ref handles; set compact=true to return totals, residuals, and anomalies without echoing clean rows.',
    annotations: Object.freeze({
      title: 'Audit Spreadsheet and VAT Math',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    }),
    inputSchema: {
      type: 'object',
      properties: {
        rows: {
          type: 'array',
          items: { type: 'object' },
          description: 'Normalized row objects to audit when dataset_ref, raw_data, and input_path are omitted.',
        },
        dataset_ref: {
          type: 'string',
          description: 'Reusable handle returned by sheetpress_ingest_normalize.',
        },
        input_path: {
          type: 'string',
          description: 'Relative filename inside pinned --out-dir / SHEETPRESS_OUT_DIR to audit CSV, TSV, JSON, Markdown, or XLSX directly from disk in 1 call.',
        },
        raw_data: {
          anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'object' } }],
          description: '1-call stateless pipeline: raw CSV/TSV/Markdown/JSON/base64-XLSX parsed and audited directly.',
        },
        raw_format: {
          type: 'string',
          enum: ['auto', 'csv', 'tsv', 'json', 'markdown', 'xlsx'],
          description: 'Format of raw_data or input_path in 1-call audit mode (auto, csv, tsv, json, markdown, or xlsx).',
        },
        compact: {
          type: 'boolean',
          description: 'Return totals, stats, and anomalies only without echoing clean rows.',
        },
        pack_id: {
          type: 'string',
          description: 'Optional pack ID providing default field mappings for currency, quantity, unit price, and totals.',
        },
        mapping: {
          type: 'object',
          description: 'Optional column mapping overrides linking canonical fields (e.g. qty, unit_price, tax_rate, total, score) to source headers.',
        },
        rules: {
          type: 'object',
          description: 'Optional BigInt audit rules object (currency, line_fields or line_math auto-detection, where declarative BigInt/string row filters, filter_rows population-preserving exception isolation, select_fields column projection, rollup_by master-detail invoice grouping, sheet_name multi-sheet XLSX tab selector, tax rate_pct with allocate_to_lines Hamilton distribution, expected_totals counterfactual regime diagnosis, group_by sub-ledgers, reconcile, ranking, outlier IQR checks).',
        },
      },
      additionalProperties: false,
    },
  }),
  Object.freeze({
    name: 'sheetpress_render_document',
    title: 'Render Editorial HTML or PDF Document',
    description:
      'Render publication-grade HTML or PDF documents across 4 editorial themes (classic, modern, futuristic, minimal) and 9 packs at $0 render cost. Supports 1-call input_path (stdio --out-dir) or raw_data + calc_rules pipelines, or compact dataset_ref handles.',
    annotations: Object.freeze({
      title: 'Render Editorial HTML or PDF Document',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    }),
    inputSchema: {
      type: 'object',
      properties: {
        pack_id: {
          type: 'string',
          description: 'Document pack ID to render (invoice, quote, receipt, certificate, score_report, event_ticket, formal_letter, executive_brief, or row_summary).',
        },
        row: {
          type: 'object',
          description: 'Single record object to render one standalone document when rows, dataset_ref, and raw_data are omitted.',
        },
        rows: {
          type: 'array',
          items: { type: 'object' },
          description: 'Array of record objects to render in batch (per_row or combined_pdf) when dataset_ref and raw_data are omitted.',
        },
        dataset_ref: {
          type: 'string',
          description: 'Reusable handle from sheetpress_ingest_normalize or sheetpress_calc_audit.',
        },
        input_path: {
          type: 'string',
          description: 'Relative filename inside pinned --out-dir / SHEETPRESS_OUT_DIR to read CSV, TSV, JSON, Markdown, or XLSX directly from disk in 1 call.',
        },
        raw_data: {
          anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'object' } }],
          description: '1-call stateless pipeline: raw CSV/TSV/Markdown/JSON/base64-XLSX ingested and rendered without echoing rows.',
        },
        raw_format: {
          type: 'string',
          enum: ['auto', 'csv', 'tsv', 'json', 'markdown', 'xlsx'],
          description: 'Format of raw_data or input_path in 1-call stateless pipeline mode (auto, csv, tsv, json, markdown, or xlsx).',
        },
        calc_rules: {
          type: 'object',
          description: 'Optional BigInt accounting, VAT, where/filter_rows query, rollup_by multi-line invoice grouping, or sheet_name rules applied before rendering in 1 call.',
        },
        compact: {
          type: 'boolean',
          description: 'Omit verbose row echoes and return concise output metadata + token_economics.',
        },
        brief: {
          type: 'object',
          description: 'Optional document header/meta fields for executive_brief or cover summaries (title, subtitle, author, date, highlights, sections).',
        },
        mode: {
          type: 'string',
          enum: ['per_row', 'combined_pdf'],
          description: 'Batch output layout: per_row emits one document per row; combined_pdf merges all rendered pages into a single multi-page document.',
        },
        theme: {
          type: 'string',
          enum: ['auto', 'classic', 'modern', 'futuristic', 'minimal'],
          description: 'Editorial theme selection (auto resolves from Style DNA, or classic, modern, futuristic, minimal).',
        },
        preview_themes: {
          type: 'boolean',
          description: 'Render a side-by-side HTML comparison matrix of classic, modern, and futuristic themes instead of a single theme.',
        },
        format: {
          type: 'string',
          enum: ['html', 'pdf_base64'],
          description: 'Output representation: html returns deterministic HTML; pdf_base64 renders print-ready PDF via local Chromium or paid remote Cloud PDF.',
        },
        write_to_disk: {
          type: 'boolean',
          description: 'Local stdio only: write new HTML or PDF files inside pinned --out-dir / SHEETPRESS_OUT_DIR without overwriting existing files.',
        },
        filename: {
          type: 'string',
          description: 'Optional base output filename (without path separators) when rendering a single document or writing to --out-dir.',
        },
        style_profile: {
          type: 'object',
          description: 'Optional inline Style DNA profile JSON applied in place of saved local style preferences for this render.',
        },
        reinforce: {
          type: 'boolean',
          description: 'Local stdio only: record the chosen theme usage count in local Style DNA preferences (defaults to true).',
        },
        options: {
          type: 'object',
          description: 'Optional layout and branding settings (paper_size A4/Letter, orientation, density, primary_hex, footer_text, signature, seal_text, logo_data_uri).',
        },
      },
      additionalProperties: false,
    },
  }),
  Object.freeze({
    name: 'sheetpress_export_bundle',
    title: 'Export XLSX, CSV, Sheets Values, and Email Drafts',
    description:
      'Export to pure-JS OOXML XLSX, BOM CSV/TSV, Google Sheets 2D values, and safe email drafts in 1 call (supports direct input_path in stdio --out-dir, dataset_ref, or raw_data + calc_rules to keep exported files out of model context; zero outbound sending).',
    annotations: Object.freeze({
      title: 'Export XLSX, CSV, Sheets Values, and Email Drafts',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    }),
    inputSchema: {
      type: 'object',
      required: ['targets'],
      properties: {
        rows: {
          type: 'array',
          items: { type: 'object' },
          description: 'Row objects to export when dataset_ref and raw_data are omitted.',
        },
        dataset_ref: {
          type: 'string',
          description: 'Reusable handle returned by sheetpress_ingest_normalize or sheetpress_calc_audit.',
        },
        input_path: {
          type: 'string',
          description: 'Relative filename inside pinned --out-dir / SHEETPRESS_OUT_DIR to export CSV, TSV, JSON, Markdown, or XLSX directly from disk in 1 call.',
        },
        raw_data: {
          anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'object' } }],
          description: '1-call stateless pipeline: raw CSV/TSV/Markdown/JSON/base64-XLSX ingested and exported directly.',
        },
        raw_format: {
          type: 'string',
          enum: ['auto', 'csv', 'tsv', 'json', 'markdown', 'xlsx'],
          description: 'Format of raw_data or input_path in 1-call stateless export mode (auto, csv, tsv, json, markdown, or xlsx).',
        },
        calc_rules: {
          type: 'object',
          description: 'Optional BigInt accounting, VAT, where/filter_rows/select_fields projection, rollup_by grouping, or sheet_name input tab rules applied before exporting.',
        },
        compact: {
          type: 'boolean',
          description: 'Omit verbose inline row echoes when returning export metadata and token_economics.',
        },
        headers: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional ordered list of column header names to include in exported XLSX, CSV, TSV, or Sheets arrays.',
        },
        pack_id: {
          type: 'string',
          description: 'Optional pack ID used for default column ordering and email draft subject/body templates.',
        },
        targets: {
          type: 'array',
          items: { type: 'string', enum: ['xlsx', 'csv', 'tsv', 'sheets_values', 'email_drafts'] },
          description: 'One or more export formats to generate in a single call (xlsx, csv, tsv, sheets_values, email_drafts).',
        },
        sheet_name: {
          type: 'string',
          description: 'Worksheet tab title for generated OOXML XLSX output (defaults to Sheet1 or pack name).',
        },
        csv_bom: {
          type: 'boolean',
          description: 'Prepend UTF-8 byte order mark (BOM) to CSV output so Excel opens Korean/CJK characters cleanly (defaults to true).',
        },
        email_options: {
          type: 'object',
          description: 'Optional structured draft template settings (to_field, subject_template, body_template, cc); produces JSON drafts only with zero outbound sending.',
        },
        write_to_disk: {
          type: 'boolean',
          description: 'Local stdio only: write exported .xlsx/.csv/.tsv files exclusively inside pinned --out-dir / SHEETPRESS_OUT_DIR.',
        },
        filename: {
          type: 'string',
          description: 'Optional base filename (without path separators) for local --out-dir disk exports.',
        },
      },
      additionalProperties: false,
    },
  }),
  Object.freeze({
    name: 'sheetpress_style_profile',
    title: 'Manage Local Style DNA and Theme Preview',
    description:
      'Get, update, learn deterministic EN/KO aesthetic feedback (Style DNA), preview classic/modern/futuristic side-by-side, or reset the user taste profile at $0 LLM cost.',
    annotations: Object.freeze({
      title: 'Manage Local Style DNA and Theme Preview',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    }),
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['get', 'set', 'learn_feedback', 'preview_matrix', 'reset'],
          description: 'Style DNA operation: get current profile, set validated profile JSON, learn_feedback from EN/KO text, preview_matrix across themes, or reset defaults.',
        },
        pack_id: {
          type: 'string',
          description: 'Optional document pack ID used to resolve effective theme tokens or render preview_matrix.',
        },
        category: {
          type: 'string',
          enum: ['finance', 'education', 'events', 'operations', 'executive'],
          description: 'Optional document category scope (finance, education, events, operations, executive) when applying learn_feedback.',
        },
        profile: {
          type: 'object',
          description: 'Validated Style DNA profile object supplied for set (or stateless remote get/learn_feedback).',
        },
        feedback: {
          type: 'object',
          description: 'Deterministic EN/KO feedback object (e.g. { text: "more compact classic serif", preferred_theme, density, primary_hex }) for learn_feedback.',
        },
        row: {
          type: 'object',
          description: 'Optional sample record object used when rendering action="preview_matrix".',
        },
        brief: {
          type: 'object',
          description: 'Optional executive brief metadata used when rendering action="preview_matrix" for executive_brief.',
        },
        options: {
          type: 'object',
          description: 'Optional rendering options (paper_size, density, primary_hex) passed to action="preview_matrix".',
        },
      },
      additionalProperties: false,
    },
  }),
]);
