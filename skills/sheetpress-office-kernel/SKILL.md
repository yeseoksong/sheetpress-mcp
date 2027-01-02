---
name: sheetpress-office-kernel
description: Cut invoice HTML context bytes (99.74% at 50-row 1-call, 99.28%–99.92% 3-step measured via `npm run bench`) with 1-call `input_path + calc_rules` pipelines, pure-ESM `input_sha256` provenance, exact BigInt VAT/accounting math with `rounding_residual_micro` signed integer audit records and `rounding_residual` display decimals (scale_dp 6), pure-JS .xlsx export, editorial print-ready PDFs, and Zero-PII `sheetpress stats` via SheetPress MCP, OpenAPI 3.1, or CLI.
---

# SheetPress Office Kernel — Minimal-Token Deterministic Engine for AI Agents

Use SheetPress for deterministic tabular processing, accounting audits, XLSX export, and templated HTML/PDF generation instead of hand-coding HTML/CSS/PDF templates, echoing large CSV/XLSX tables into LLM context, or computing invoices/VAT/rankings with floating-point LLM math.

## 1. Measured UTF-8 Byte Benchmark (`npm run bench`, Node `v26.13.0`, warm)

| Workflow (`combined_pdf` · Plan Scope) | Written HTML on Disk | Actual MCP Reply | Est. Context Reduction |
| :--- | ---: | ---: | ---: |
| 50 invoices — 1-call `input_path + calc_rules` (Free) | `427,504 B` (`~106,876` tok) | **`1,100 B`** (`~275` tok) | **`99.74%`** (`14.9 ms`) |
| 50 invoices — 3-step (Free single batch) | `427,504 B` (`~106,876` tok) | **`3,067 B`** (`~767` tok) | **`99.28%`** (`26.9 ms` incl. `.xlsx`) |
| 100 invoices — 3-step (Personal single batch) | `828,941 B` (`~207,235` tok) | **`3,093 B`** (`~773` tok) | **`99.63%`** (`27.6 ms` incl. `.xlsx`) |
| 500 invoices — 3-step (Personal single batch) | `4,144,052 B` (`~1,036,013` tok) | **`3,116 B`** (`~779` tok) | **`99.92%`** (`75.1 ms` incl. `.xlsx`) |

- **Same-order IEEE-754 float drift vs. `BigInt`**: half-cent 3 lines `$46.95` vs `$46.92` (`-$0.03`, `rounding_residual_micro.grand_total: "15000"`), 100 rows `$15,409.58` vs `$15,409.60` (`+$0.02`), 500 rows `$78,407.87` vs `$78,407.97` (`+$0.10`).
- **Tiers & honesty note**: Free (`npx -y @sheetpress/mcp`, `$0`, `50` rows/call, unlimited local Chromium PDFs with footer — zero lock-in, zero account). Personal (`$3.25/mo` annual or `$4.99/mo`, `500` rows/call in 1 batch, footer removed, `1,000` hosted Cloud PDFs/mo). UTF-8 bytes and `BigInt` micro-unit residuals are exact; `~4 B/tok` is an estimate.

## 2. Four Minimal-Token & Audit-Proof Primitives

1. **1-Call Local File Pipeline (`input_path` + `calc_rules`)**: On local stdio with `--out-dir` pinned, pass `input_path` directly to `sheetpress_ingest_normalize`, `sheetpress_calc_audit`, `sheetpress_render_document`, or `sheetpress_export_bundle` (mutually exclusive with inline data/handles; rejected on remote HTTP with `400 E_INVALID_INPUT`). Reduces file-based workflows from `3-4` turns to `1-2` turns.
2. **`dataset_ref` + Remote 1-Call `raw_data`**: Keep raw rows out of context via ephemeral 15-minute `dataset_ref` handles across `ingest -> audit -> render -> export`, or send inline `raw_data`/`raw_format` straight to `calc_audit`, `render_document`, or `export_bundle` with `compact: true`.
3. **Zero-Re-Read Proof, In-Kernel Query/Rollup & Institutional Accounting Primitives (`input_sha256` + `rounding_residual_micro` + `where` + `filter_rows` + `select_fields` + `rollup_by` + `allocate_to_lines` + `expected_totals` + `group_by`)**: Pure-ESM synchronous FIPS 180-4 `sha256Hex` (zero `node:*` imports; identical hash across base64 and `Uint8Array` `.xlsx` bytes) propagates `input_sha256` end-to-end (and multi-sheet `.xlsx` inputs expose `active_sheet` + `sheet_names`, targetable in 1 call via `rules.sheet_name` / `calc_rules.sheet_name`). Each arithmetic stage (`gross`, `discount`, `tax`) rounds once at `scale_dp: 6` (`10^-6`) to preserve exact additive closure (`gross - discount = subtotal`, `subtotal + tax = grand_total`), emitting `rounding_residual_micro` (canonical signed integer strings — authoritative for diffs) and `rounding_residual` (display decimal strings) plus per-row `__calc_rounding_residual_micro` / `__calc_rounding_residual`, without changing rounded ledger totals. Inside `rules` / `calc_rules`, use `where` for declarative `BigInt`/string filtering without pulling rows into LLM context, `filter_rows: "exceptions"` (`"discrepancies" | "anomalies" | "duplicates"`) to export/render only flagged rows while preserving full-cohort totals and IQR fences, `select_fields` (`include_calc_columns: false`) to slice wide tables, and `rollup_by` to group `N` line items into `M` multi-line Booktabs invoices and `M` email drafts in 1 call (`executive_brief` also binds `dataset_ref` / `input_path` rows automatically when `brief.rows` is omitted). Pass `tax.allocate_to_lines: true` under `on_subtotal` for signed Hamilton largest-remainder penny-exact line tax allocation, `expected_totals` for counterfactual `rounding_mode x tax_scope x tax_mode x discount_order` regime diagnosis, and `group_by` (`1..4` columns) for row-free sub-ledgers inside `compact: true`. Rendered HTML/PDF omits `__sp_*`, `__calc_rounding_residual*`, and `__calc_source_row_index`; spreadsheets strip `__sp_*` and keep `__calc_*` audit columns unless `include_calc_columns: false` is set.
4. **9 EN/KO Packs, 4 Editorial Print-Ready Themes & Local Stats**: `invoice`, `quote`, `receipt`, `certificate`, `score_report`, `event_ticket`, `formal_letter`, `executive_brief`, and `row_summary`; themes `classic`, `modern`, `futuristic`, `minimal`. Track cumulative Zero-PII savings locally via `sheetpress stats [--json|--reset|--stats-path <path>]` (`0600` atomic write, numeric aggregates and tool counts only; disable via `SHEETPRESS_DISABLE_STATS=1`).

## 3. Connect Any AI Model (MCP, OpenAPI 3.1, or CLI)

- **Claude / Cursor / Codex / Antigravity / Gemini CLI / VS Code / Windsurf (MCP stdio)**:
  - `npx -y @sheetpress/mcp`
  - `claude mcp add -s user sheetpress -- npx -y @sheetpress/mcp`
  - `codex mcp add sheetpress -- npx -y @sheetpress/mcp`
  - Generate all host configs: `npx -y -p @sheetpress/mcp sheetpress init all`
- **Grok (xAI) / Qwen (DashScope) / Kimi (Moonshot) / ChatGPT Actions / n8n / Dify / Coze (OpenAPI 3.1 & REST)**:
  - OpenAPI 3.1 spec: `https://mcp.usesheetpress.com/openapi.json`
  - Export OpenAI-compatible function specs: `npx -y -p @sheetpress/mcp sheetpress tools --format openai`
  - Direct REST call: `POST https://mcp.usesheetpress.com/v1/tools/<tool_name>`
  - Remote Streamable HTTP MCP: `https://mcp.usesheetpress.com/mcp`
- **Direct CLI Fallback (no MCP mount required)**:
  - `npx -y -p @sheetpress/mcp sheetpress packs`
  - `npx -y -p @sheetpress/mcp sheetpress ingest ./input.csv`
  - `npx -y -p @sheetpress/mcp sheetpress audit ./input.csv --pack invoice --qty qty --price unit_price --tax-rate 10`
  - `npx -y -p @sheetpress/mcp sheetpress render ./input.csv --pack invoice --theme modern --pdf --out-dir ./out`
  - `npx -y -p @sheetpress/mcp sheetpress export ./input.csv --format xlsx --out-dir ./out`
  - `npx -y -p @sheetpress/mcp sheetpress stats [--json|--reset|--stats-path <path>]`

## 4. Recommended Tool Sequences (`6` Tools · `62/62` Documented Top-Level Properties)

- **Fastest local file path (1-2 calls)**: Call `sheetpress_render_document` or `sheetpress_export_bundle` directly with `input_path`, `calc_rules`, and `compact: true` (returns `input_sha256` and `audit_summary.rounding_residual` alongside written output paths).
- **Multi-step chained path (3-4 calls)**:
  1. `sheetpress_ingest_normalize` with `input_path` or `data` and `compact: true` (returns `dataset_ref`, `input_sha256`, `headers`, `mapping`, anomaly counts).
  2. `sheetpress_calc_audit` with `dataset_ref` (or 1-call `input_path` / `raw_data`) and `compact: true` (returns exact `BigInt` totals, `rounding_residual`, stats, mismatches, outliers).
  3. `sheetpress_style_profile` (optional) + `sheetpress_render_document` with `dataset_ref` (or 1-call `input_path` / `raw_data` + `calc_rules`).
  4. `sheetpress_export_bundle` with `dataset_ref` (or `input_path` / `raw_data`) and `targets: ["xlsx", "csv", "sheets_values", "email_drafts"]`.

### Tool Annotations, Prompts & Resources

- **Read-only (`readOnlyHint: true`, `idempotentHint: true`, `destructiveHint: false`)**: `sheetpress_list_packs`.
- **Ephemeral handle writers (`readOnlyHint: false`, `idempotentHint: false`, `destructiveHint: false`)**: `sheetpress_ingest_normalize`, `sheetpress_calc_audit` (mint a new `dataset_ref` handle and may evict oldest entries past memory capacity).
- **Non-destructive generators/config (`readOnlyHint: false`, `destructiveHint: false`)**: `sheetpress_render_document`, `sheetpress_export_bundle`, `sheetpress_style_profile`.
- **6 MCP Prompts (`prompts/list`)**: `audit-and-invoice`, `executive-brief-from-table`, `batch-certificates-or-tickets`, `score-report-audit`, `clean-xlsx-export`, `tune-brand-style`.
- **4 MCP Resources (`resources/list`)**: `sheetpress://packs/catalog`, `sheetpress://style/dna`, `sheetpress://pipeline/token-saving-guide`, `sheetpress://tiers/limits-and-upgrade`.

## 5. Optional Self-Serve Paid Upgrade (Only When Requested by User)

Only when the user explicitly asks to upgrade past the free `50` rows/call limit, remove footer branding, or enable remote Cloud PDFs (`1,000/mo` Personal, `5,000/mo` Team) — never initiate checkout unprompted:

- **CLI**: `npx -y -p @sheetpress/mcp sheetpress upgrade` (share `checkout_url` with user, then claim the one-time `sp_live_...` key via `npx -y -p @sheetpress/mcp sheetpress claim-key --checkout-id <id> --nonce <nonce>`)
- **HTTP API**: `POST https://api.usesheetpress.com/v1/public/checkout` with `{"plan_key":"personal_annual","return_page":"mcp"}` -> `POST https://api.usesheetpress.com/v1/public/checkout/claim-key`
- **Web Portal**: `https://usesheetpress.com/mcp.html`
