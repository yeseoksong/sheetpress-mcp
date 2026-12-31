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
} from './decimal.js';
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
  createDatasetStore,
  estimateRowTokens,
  estimateTokenEconomics,
  buildFreeTierLimitHint,
  summarizeIngestCompact,
  summarizeAuditCompact,
  resolvePipelineRows,
  buildOpenAiToolSpecs,
  buildOpenApiSpec,
} from './pipeline.js';

export const TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'sheetpress_list_packs',
    description:
      'List all deterministic SheetPress document packs (9 built-in EN/KO templates + universal row_summary) at $0 LLM token cost.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: ['finance', 'education', 'events', 'operations', 'executive'] },
        locale: { type: 'string', enum: ['en', 'ko'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'sheetpress_ingest_normalize',
    description:
      'Cut context tokens up to 99%: parse CSV/TSV/JSON/Markdown/XLSX (or local input_path inside --out-dir so raw data never enters LLM context), auto-map EN/KO headers, flag duplicates/formula injection, and set compact=true to return a ~160-token digest + reusable dataset_ref handle.',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['auto', 'csv', 'tsv', 'json', 'markdown', 'xlsx'] },
        data: { description: 'Raw CSV/TSV/Markdown/JSON text, row object array, or base64 XLSX string.' },
        input_path: {
          type: 'string',
          description: 'Local filename inside pinned --out-dir / SHEETPRESS_OUT_DIR so the LLM never loads raw CSV/XLSX into context.',
        },
        compact: {
          type: 'boolean',
          description: 'Return a ~160-token schema digest + dataset_ref handle instead of echoing all normalized_rows (saves ~99% context tokens).',
        },
        pack_id: { type: 'string' },
        sheet_name: { type: 'string' },
        locale: { type: 'string', enum: ['auto', 'en', 'ko'] },
        number_locale: { type: 'string', enum: ['auto', 'en', 'ko', 'eu'] },
        strict: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'sheetpress_calc_audit',
    description:
      'Zero-drift BigInt fixed-point accounting audit (line totals, discounts, exclusive/inclusive VAT, reconciliation, rankings, grades, stddev, IQR outliers, duplicates). Pass dataset_ref to avoid echoing rows, and compact=true to return totals & anomalies only (~99% token savings).',
    inputSchema: {
      type: 'object',
      properties: {
        rows: { type: 'array', items: { type: 'object' } },
        dataset_ref: { type: 'string', description: 'Reusable handle returned by sheetpress_ingest_normalize.' },
        compact: { type: 'boolean', description: 'Return totals, stats, and anomalies only without echoing clean rows.' },
        pack_id: { type: 'string' },
        mapping: { type: 'object' },
        rules: { type: 'object' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'sheetpress_render_document',
    description:
      'Save ~4,200 output tokens per doc ($0 LLM render cost): render publication-grade HTML/PDF across 4 anti-AI-slop themes (classic, modern, futuristic, minimal) and 9 packs. Supports 1-call stateless pipeline (raw_data + calc_rules) or zero-context dataset_ref handles.',
    inputSchema: {
      type: 'object',
      properties: {
        pack_id: { type: 'string' },
        row: { type: 'object' },
        rows: { type: 'array', items: { type: 'object' } },
        dataset_ref: { type: 'string', description: 'Reusable handle from sheetpress_ingest_normalize or sheetpress_calc_audit.' },
        raw_data: { description: '1-call stateless pipeline: raw CSV/TSV/Markdown/JSON/base64-XLSX ingested and rendered without echoing rows.' },
        raw_format: { type: 'string', enum: ['auto', 'csv', 'tsv', 'json', 'markdown', 'xlsx'] },
        calc_rules: { type: 'object', description: 'Optional BigInt accounting/VAT rules applied before rendering in 1 call.' },
        compact: { type: 'boolean', description: 'Omit verbose row echoes and return concise output metadata + token_economics.' },
        brief: { type: 'object' },
        mode: { type: 'string', enum: ['per_row', 'combined_pdf'] },
        theme: { type: 'string', enum: ['auto', 'classic', 'modern', 'futuristic', 'minimal'] },
        preview_themes: { type: 'boolean' },
        format: { type: 'string', enum: ['html', 'pdf_base64'] },
        write_to_disk: { type: 'boolean' },
        filename: { type: 'string' },
        style_profile: { type: 'object' },
        reinforce: { type: 'boolean' },
        options: { type: 'object' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'sheetpress_export_bundle',
    description:
      'Export to pure-JS OOXML XLSX, BOM CSV/TSV, Google Sheets 2D values, and safe email drafts in 1 call (supports dataset_ref or raw_data + calc_rules to save ~99% context tokens; zero outbound sending).',
    inputSchema: {
      type: 'object',
      required: ['targets'],
      properties: {
        rows: { type: 'array', items: { type: 'object' } },
        dataset_ref: { type: 'string' },
        raw_data: { description: '1-call stateless pipeline: raw CSV/TSV/Markdown/JSON/base64-XLSX ingested and exported directly.' },
        raw_format: { type: 'string', enum: ['auto', 'csv', 'tsv', 'json', 'markdown', 'xlsx'] },
        calc_rules: { type: 'object' },
        compact: { type: 'boolean' },
        headers: { type: 'array', items: { type: 'string' } },
        pack_id: { type: 'string' },
        targets: {
          type: 'array',
          items: { type: 'string', enum: ['xlsx', 'csv', 'tsv', 'sheets_values', 'email_drafts'] },
        },
        sheet_name: { type: 'string' },
        csv_bom: { type: 'boolean' },
        email_options: { type: 'object' },
        write_to_disk: { type: 'boolean' },
        filename: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'sheetpress_style_profile',
    description:
      'Get, update, learn deterministic EN/KO aesthetic feedback (Style DNA), preview classic/modern/futuristic side-by-side, or reset the user taste profile at $0 LLM cost.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['get', 'set', 'learn_feedback', 'preview_matrix', 'reset'] },
        pack_id: { type: 'string' },
        category: { type: 'string', enum: ['finance', 'education', 'events', 'operations', 'executive'] },
        profile: { type: 'object' },
        feedback: { type: 'object' },
        row: { type: 'object' },
        brief: { type: 'object' },
        options: { type: 'object' },
      },
      additionalProperties: false,
    },
  },
]);
