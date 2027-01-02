# SheetPress Office Kernel MCP (`@sheetpress/mcp`)

[![npm @sheetpress/mcp](https://img.shields.io/npm/v/@sheetpress/mcp)](https://www.npmjs.com/package/@sheetpress/mcp)
[![mcptry](https://mcptry.com/badge/com.usesheetpress/sheetpress-mcp)](https://mcptry.com/servers/com.usesheetpress/sheetpress-mcp)
[![yeseoksong/sheetpress-mcp MCP server](https://glama.ai/mcp/servers/yeseoksong/sheetpress-mcp/badges/score.svg)](https://glama.ai/mcp/servers/yeseoksong/sheetpress-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**SheetPress Office Kernel (`@sheetpress/office-kernel` + `@sheetpress/mcp`)** is an MIT-licensed deterministic office kernel for AI agents with exact `BigInt` micro-unit VAT/accounting math (`rounding_residual_micro` signed integer audit records), pure-JS `.xlsx` export, and unlimited local Chromium PDFs with zero account and zero network egress. Measured directly via `npm run bench` (`combined_pdf`, 50 invoices), direct `input_path + calc_rules` emits **`1,100 B`** (`~275` est. tokens) vs. **`427,504 B`** raw invoice HTML (**`99.74%`** smaller in 1 call); 3-step `combined_pdf` pipelines carrying `input_sha256`, `rounding_residual`, and `rounding_residual_micro` emit **`3,067–3,116 B`** (`~767–779` est. tokens) vs. **`427 KB–4.14 MB`** HTML (**`99.28%–99.92%`** smaller).

> **Official Identity (`usesheetpress.com`)**: SheetPress Office Kernel (`@sheetpress/mcp`, [usesheetpress.com/mcp](https://usesheetpress.com/mcp)) is not affiliated with `sheetpress.app` (Google Sheets headless CMS).

This repository holds the complete MIT source (`packages/office-kernel`, `packages/mcp-server`), MCP directory manifests, `skills.sh` Agent Skill (`skills/sheetpress-office-kernel/SKILL.md`), source-build `Dockerfile`, and deterministic sample outputs. Works with **Claude, Grok, Qwen, Kimi, Gemini, GPT, Cursor, Codex, Antigravity, VS Code, Windsurf, and n8n** via compact `dataset_ref` handles, local `--out-dir`-jailed file I/O, 9 EN/KO document packs, 4 editorial print-ready themes (`classic`, `modern`, `futuristic`, `minimal`), local `Style DNA` taste learning, remote Streamable HTTP (`https://mcp.usesheetpress.com/mcp`), and OpenAPI 3.1 REST (`https://mcp.usesheetpress.com/openapi.json`).

---

## Measured MCP Context & BigInt Accuracy Benchmark

**Headline result**: Scaling from 50 to 500 invoices grows rendered HTML ~10x (`427 KB -> 4.14 MB`), while the observed 3-step `combined_pdf` MCP response (with `input_sha256` + `rounding_residual` + `rounding_residual_micro` provenance) stays near-constant at `3,067 B -> 3,116 B` (`~767 -> ~779` est. tokens). With direct 1-call `input_path + calc_rules` (local `--out-dir`-jailed files), 50 invoices collapse to **`1,100 B` (`~275` est. tokens, `99.74%` reduction, `14.9 ms`)** and eliminate 2 extra LLM replay turns.

Context estimates cover ingest, audit, and render (`~4 UTF-8 bytes/token` baseline; UTF-8 bytes and `BigInt` micro-unit residuals are exact). Timings additionally include `.xlsx` export (for 3-step rows) and **exclude** local Chromium PDF rendering. The baseline assumes the agent emits or receives the full invoice HTML (with internal `__sp_*` and `__calc_rounding_residual*` metadata stripped cleanly from display). Measured directly on `dispatchLocalTool` (`@sheetpress/mcp@1.0.2`, Node.js `v26.13.0`, **warm runs**, deterministic invoice CSV using `1-based row index: for (let i = 1; i <= n; i++)`, `qty=(i%5)+1`, 7 retail `.99`/`.95`/`.33`/`.49` price tiers, `7.5%` discount every 3rd row, `8.25%` exclusive per-line tax in `USD`; 100- and 500-invoice rows measured as single Personal-tier batches):

| Mode & Batch Size (`combined_pdf` · Plan Scope) | Written HTML on Disk | Actual MCP `content[0].text` | Est. Context Reduction vs. Raw HTML | Warm Node.js Time (excl. PDF) |
| :--- | ---: | ---: | ---: | ---: |
| **50 invoices — 1-call `input_path + calc_rules`** (Free) | `427,504 B` (`~106,876` tok) | **`1,100 B`** (`~275` tok) | **`99.74%`** | **`14.9 ms`** |
| **50 invoices — 3-step** (Free single batch) | `427,504 B` (`~106,876` tok) | **`3,067 B`** (`~767` tok) | **`99.28%`** | **`26.9 ms`** (incl. `.xlsx`) |
| **100 invoices — 3-step** (Personal single batch; 2 on Free) | `828,941 B` (`~207,235` tok) | **`3,093 B`** (`~773` tok) | **`99.63%`** | **`27.6 ms`** (incl. `.xlsx`) |
| **500 invoices — 3-step** (Personal single batch; 10 on Free) | `4,144,052 B` (`~1,036,013` tok) | **`3,116 B`** (`~779` tok) | **`99.92%`** | **`75.1 ms`** (incl. `.xlsx`) |

- **Zero-re-read audit proof & in-kernel query/rollup engine (`input_sha256` + `rounding_residual_micro` + `allocate_to_lines` + `expected_totals` + `group_by` + `where` + `filter_rows` + `select_fields` + `rollup_by` + multi-sheet XLSX `sheet_names`)**: A pure-ESM synchronous FIPS 180-4 SHA-256 (`sha256Hex`, zero `node:*` imports) hashes raw inputs (consistent across base64 and `Uint8Array` `.xlsx` bytes) and propagates `input_sha256` across `ingest_normalize`, `dataset_ref`, `calc_audit`, `render_document`, and `export_bundle` (with multi-sheet `.xlsx` workbooks exposing `active_sheet` + `sheet_names` and 1-call tab selection via `rules.sheet_name` / `calc_rules.sheet_name`). `calc_audit` computes a parallel `BigInt` micro-unit (`scale_dp: 6`, `1` unit = `10^-6`) chain and emits both **`rounding_residual_micro`** (canonical signed integer strings such as `"15000"` or `"-4000"` — authoritative for diffs and audit records) and **`rounding_residual`** (display decimals such as `"0.015000"`), plus per-row `__calc_rounding_residual_micro` / `__calc_rounding_residual`, without changing any rounded ledger totals. Inside `rules` / `calc_rules`, **`where`** executes declarative `BigInt`/string predicates without reading rows into LLM context; **`filter_rows`** (`"exceptions"`, `"discrepancies"`, `"anomalies"`, `"duplicates"`) narrows emitted rows/PDFs/XLSX after computing full-population totals and IQR fences (`0`-match filters return `document_count: 0, metered_count: 0` without charging Cloud PDF quota); **`select_fields`** (`include_calc_columns: false`) projects wide ERP tables down to requested columns; and **`rollup_by`** rolls `N` line items into `M` multi-line Booktabs invoices and `M` client email drafts in 1 call (while `executive_brief` automatically binds `dataset_ref` / `input_path` rows when `brief.rows` is omitted). Under `tax.scope: "on_subtotal"`, **`tax.allocate_to_lines: true`** distributes header VAT across active lines via signed Euclidean floor largest-remainder math (`allocateProportionalMicro`, zero penny drift across positive, credit-note, and rolled-up invoices); **`expected_totals`** runs a counterfactual `BigInt` sweep across `rounding_mode x tax_scope x tax_mode x discount_order` (`reconcile_totals.matched_regimes`) to distinguish ERP rounding-regime differences from arithmetic errors; and **`group_by`** (`1..4` columns, NFC-normalized) returns row-free sub-ledgers inside `compact: true`. Both `__sp_*` and `__calc_rounding_residual*` (plus `__calc_source_row_index`) are omitted from rendered HTML/PDF invoices, while XLSX/CSV/TSV exports strip `__sp_*` and preserve `__calc_*` audit columns unless `include_calc_columns: false` is requested.
- **`per_row` mode (N individual files)**: Because `sheetpress_render_document` returns every written `output_path` in `files[]`, compact response size scales linearly with the file path list while omitting raw HTML from LLM context.
- **Exact `BigInt` micro-unit (`10^6`) math vs. identical-order JS float**: Standard JS `(1.005).toFixed(2)` returns `"1.00"`, `(35.855).toFixed(2)` returns `"35.85"`, and `(10.075).toFixed(2)` returns `"10.07"` (`$46.92` vs. exact half-up `$46.95`, `rounding_residual_micro.grand_total: "15000"`). Using the exact same per-line rounding order (`round2(gross) -> round2(discount) -> net -> round2(tax) -> total`), JS `toFixed(2)` drifted `+$0.02` at 100 rows (`$15,409.60` vs. `$15,409.58`) and **`+$0.10`** at 500 rows (`$78,407.97` vs. `BigInt` `$78,407.87`).
- **Plan scaling**: Free (`npx -y @sheetpress/mcp`, `$0`) handles `50` rows/batch with unlimited local Chromium PDFs and footer attribution; Personal (`$4.99/mo or $39/yr`, equivalent to `$3.25/mo`) handles `500` rows/batch in 1 batch, removes footer attribution, and includes `1,000` hosted remote Cloud PDFs/mo.
- **Reproduce locally in <1 second (also enforced in GitHub Actions CI)**:
  ```bash
  npm install --omit=dev --ignore-scripts
  npm run bench            # human-readable table (50/100/500 3-step + 50 1-call + IEEE-754 drift + micro residual proof)
  npm run bench -- --json  # machine-readable JSON for AI agent self-verification
  ```

### Scope, Trade-offs & Honest Limitations

- **What the percentages measure**: `99.28%–99.92%` compares compact UTF-8 MCP tool replies against the full rendered invoice HTML written to disk. Byte counts and `BigInt` micro-unit residuals are exact; `~4 UTF-8 bytes/token` and API USD figures are estimates that vary by tokenizer, model pricing, and whether your agent would otherwise emit raw HTML directly.
- **Free local mode has zero lock-in**: Running `npx -y @sheetpress/mcp` requires no account, sends zero data off-device, and allows unlimited local Chromium PDFs by splitting larger inputs into 50-row batches at `$0` (with footer attribution). Paid plans are strictly optional for 500 rows/call convenience, footer removal, and hosted Cloud PDFs.
- **What SheetPress does NOT do**: No `.docx`, `.pptx`, OCR, or scanned PDF parsing; each arithmetic stage (`gross`, `discount`, `tax`) rounds sub-micro rational tails beyond `10^-6` once at `scale_dp: 6` so additive micro-unit closure (`gross - discount = subtotal` and `subtotal + tax = grand_total`) holds identically; in `on_subtotal` tax scope, per-row `__calc_rounding_residual_micro` sums to `subtotal` residual (or `grand_total` for inclusive tax) even when a discount pushes line tax below `1` micro-unit, because line tax is deferred to the document total (enable `tax.allocate_to_lines: true` when per-line penny-conserving allocated tax columns are needed); remote `dataset_ref` handles live strictly in ephemeral 15-minute RAM with zero DB/disk storage; `email_drafts` emits structured JSON drafts only and never sends email.

Programmatic self-serve upgrade CLI: `npx -y -p @sheetpress/mcp sheetpress upgrade` (returns Polar checkout URL + `claim_nonce`; retrieve your one-time `sp_live_...` API key via `sheetpress claim-key`).

## Agent Skill (`npx skills` / `skills.sh`)

```bash
npx -y skills add yeseoksong/sheetpress-mcp
```

## Multi-Model OpenAPI 3.1 & REST (Grok, Qwen, Kimi, ChatGPT Actions, n8n, Make)

One deterministic API for exact `BigInt` accounting audit, EN/KO CJK PDF generation, and pure-JS `.xlsx` export:

- OpenAPI 3.1 Spec: `https://mcp.usesheetpress.com/openapi.json`
- Export OpenAI-compatible function specs: `npx -y -p @sheetpress/mcp sheetpress tools --format openai`
- Direct REST tool call: `POST https://mcp.usesheetpress.com/v1/tools/<tool_name>`
- **Ready-to-import No-Code & API Automation Recipes (`examples/workflows/`)**:
  - **n8n HTTP Workflow JSON**: [`examples/workflows/n8n-invoice-audit-and-pdf.json`](examples/workflows/n8n-invoice-audit-and-pdf.json)
  - **Make.com HTTP Module Blueprint**: [`examples/workflows/make-http-blueprint.md`](examples/workflows/make-http-blueprint.md)
  - **OpenAI Custom GPT Actions Guide**: [`examples/workflows/openai-custom-gpt-action.md`](examples/workflows/openai-custom-gpt-action.md)
  - **Index & `curl` Smoke Test**: [`examples/workflows/README.md`](examples/workflows/README.md)

---

## Prerequisites

- **Node.js `>= 20.10.0`** (for local `npx -y @sheetpress/mcp` stdio server and CLI).
- **Local Chrome / Chromium** is required only when emitting local PDFs (`--pdf` or `format: "pdf_base64"`). HTML rendering, XLSX export, CSV/TSV/JSON normalization, and `BigInt` accounting audit work with zero browser dependency.

---

## Quick Start (7 AI Hosts + Remote Streamable HTTP)

Generate ready-to-paste configs for every supported target (`claude`, `cursor`, `codex`, `antigravity`, `vscode`, `windsurf`, `n8n`, `all`):

```bash
npx -y -p @sheetpress/mcp sheetpress init all
```

### 1. Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "sheetpress": {
      "command": "npx",
      "args": ["-y", "@sheetpress/mcp"]
    }
  }
}
```

**macOS GUI note**: GUI apps like Claude Desktop often omit Homebrew/Node paths from `PATH`. Check your path with `which npx` (typically `/opt/homebrew/bin/npx` on Apple Silicon or `/usr/local/bin/npx` on Intel Macs) and pass `env.PATH`:

```json
{
  "mcpServers": {
    "sheetpress": {
      "command": "/opt/homebrew/bin/npx",
      "args": ["-y", "@sheetpress/mcp"],
      "env": {
        "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
      }
    }
  }
}
```

### 2. Claude Code CLI

```bash
claude mcp add -s user sheetpress -- npx -y @sheetpress/mcp
```

### 3. Codex CLI

```bash
codex mcp add sheetpress -- npx -y @sheetpress/mcp
```

### 4. Cursor / Antigravity / Windsurf (3 Hosts)

Add `mcpServers.sheetpress` to `.cursor/mcp.json`, Antigravity `mcp_config.json`, or `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "sheetpress": {
      "command": "npx",
      "args": ["-y", "@sheetpress/mcp"]
    }
  }
}
```

### 5. VS Code (`.vscode/mcp.json`)

```json
{
  "servers": {
    "sheetpress": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@sheetpress/mcp"]
    }
  }
}
```

### 6. Remote Streamable HTTP (n8n / Zapier / Web AI)

- Endpoint: `https://mcp.usesheetpress.com/mcp`
- Optional header (paid Personal/Team plan for remote Cloud PDFs and 500 rows/call):
  `Authorization: Bearer sp_live_...`

---

## 6 MCP Tools

Every tool ships full MCP `ToolAnnotations` (`title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) and **`62/62`** documented top-level `inputSchema` arguments (also exported as `x-mcp-annotations` in OpenAPI 3.1). On local stdio, `--out-dir`-jailed `input_path` is accepted directly by `sheetpress_ingest_normalize`, `sheetpress_calc_audit`, `sheetpress_render_document`, and `sheetpress_export_bundle` (mutually exclusive with inline data/handles; rejected on remote HTTP with `400 E_INVALID_INPUT`).

| Tool | Read-Only | Purpose | Key Guarantees |
| :--- | :--- | :--- | :--- |
| `sheetpress_list_packs` | Yes (`readOnlyHint: true`, `idempotentHint: true`) | List built-in EN/KO document packs (`category`, `locale` filters). | 9 declarative packs with zero LLM calls. |
| `sheetpress_ingest_normalize` | No (`readOnlyHint: false`, `idempotentHint: false`, `destructiveHint: false`) | Parse CSV, TSV, JSON, Markdown tables, base64 XLSX, or local `input_path` into validated rows and mint an ephemeral `dataset_ref` handle (evicting oldest entries past capacity). | BOM-safe, EN/KO header auto-mapping, `input_sha256` hash, duplicate/formula-injection flags, universal `row_summary` fallback. |
| `sheetpress_calc_audit` | No (`readOnlyHint: false`, `idempotentHint: false`, `destructiveHint: false`) | Compute line totals, discounts, exclusive/inclusive VAT, `tax.allocate_to_lines` penny-exact allocation, `expected_totals` regime reconciliation, `group_by` sub-ledgers, rankings, grades, stddev, and IQR outliers from `dataset_ref`, inline `raw_data`/`raw_format`, or local `input_path`. | Exact `BigInt` micro-unit math, `rounding_residual_micro` (exact signed `10^-6` integer strings), `rounding_residual` (display decimals), `input_sha256` provenance, stale `__calc_*` stripped on re-audit. |
| `sheetpress_render_document` | No (`destructiveHint: false`) | Render HTML or Chromium PDF documents (`per_row` or `combined_pdf`) and 3-way theme preview matrices (1-call `input_path` or `raw_data` + `calc_rules`). | 4 editorial print-ready themes (`classic`, `modern`, `futuristic`, `minimal`), omits internal `__sp_*` and `__calc_rounding_residual*` from display, `input_sha256` propagation. |
| `sheetpress_export_bundle` | No (`destructiveHint: false`) | Export normalized rows from `dataset_ref`, `raw_data`, or local `input_path` to OOXML `.xlsx`, RFC-4180 CSV/TSV (optional UTF-8 BOM), Google Sheets 2D arrays, and safe email drafts. | Pure-JS `fflate` `.xlsx` writer, formula-injection escaping on headers and cells, strips `__sp_*` while preserving `__calc_*` audit columns, `input_sha256` provenance. |
| `sheetpress_style_profile` | No (`destructiveHint: false`) | Get, set, learn EN/KO aesthetic feedback (`Style DNA`), preview themes side-by-side, or reset the local profile. | Stored locally at `~/.sheetpress/style-profile.json` (256 KB cap, zero PII). |

## 6 MCP Prompts & 4 MCP Resources

Both local `stdio` (`@sheetpress/mcp`) and remote `streamable-http` (`https://mcp.usesheetpress.com/mcp`) expose identical prompt workflows and read-only catalog resources:

- **Prompts (`prompts/list`)**: `audit-and-invoice`, `executive-brief-from-table`, `batch-certificates-or-tickets`, `score-report-audit`, `clean-xlsx-export`, `tune-brand-style`.
- **Resources (`resources/list`)**: `sheetpress://packs/catalog`, `sheetpress://style/dna`, `sheetpress://pipeline/token-saving-guide`, `sheetpress://tiers/limits-and-upgrade`.

---

## 9 Built-in EN/KO Packs & 4 Themes

- **Packs**: `invoice`, `quote`, `receipt`, `certificate`, `score_report`, `event_ticket`, `formal_letter`, `executive_brief`, `row_summary` (schema-less universal fallback).
- **Themes**: `classic`, `modern`, `futuristic`, `minimal` (`auto` resolves from local `Style DNA` profile).
- **Optional environment variables (local stdio)**:
  - `SHEETPRESS_API_KEY`: Optional Personal/Team `sp_live_` API key or Polar License Key (500 rows/call, watermark removal).
  - `SHEETPRESS_OUT_DIR`: Optional pinned absolute directory required for `write_to_disk` exports.
  - `SHEETPRESS_PROFILE_PATH`: Optional custom path for the local `Style DNA` JSON profile.
  - `SHEETPRESS_STATS_PATH`: Optional custom path for the Zero-PII local savings ledger (default `~/.sheetpress/token-stats.json`).
  - `SHEETPRESS_DISABLE_STATS`: Set to `1` to disable local cumulative savings recording.
  - `CHROME_PATH`: Optional path to Chrome/Chromium executable for local PDF rendering.

---

## CLI Subcommands

```text
sheetpress packs [--category finance]
sheetpress init [claude|cursor|codex|antigravity|gemini|vscode|windsurf|openai|grok|qwen|kimi|n8n|all]
sheetpress ingest <file|-> [--pack invoice]
sheetpress audit <file|-> [--currency USD --qty qty --price unit_price --tax-rate 10]
sheetpress render <file|-> [--pack invoice --theme auto --pdf --out-dir ./out]
sheetpress tools [--format openai|openapi|mcp]
sheetpress upgrade [--annual|--monthly]
sheetpress claim-key --checkout-id <id> --nonce <nonce>
sheetpress export <file|-> [--format xlsx|csv|tsv|sheets_values|email_drafts --out-dir ./out]
sheetpress style [show|learn <text>|preview|reset]
sheetpress stats [--json|--reset|--stats-path <path>]
```

---

## Sample Artifacts (`examples/`)

All sample files were generated deterministically from fictional data (`Northstar Atelier LLC`) using `@sheetpress/office-kernel` and local Chromium PDF rendering:

- [`examples/invoice-sample.csv`](examples/invoice-sample.csv) — Fictional 3-line invoice CSV input.
- [`examples/invoice-audit.json`](examples/invoice-audit.json) — Exact `BigInt` audit output across all 3 rows with `input_sha256`, `rounding_residual`, and `rounding_residual_micro` (USD, 10% exclusive tax; Row 1 post-tax `$331.10`, grand total `$1,041.43`, Row 3 and total `rounding_residual_micro.tax: "5000"`).
- [`examples/invoice-classic.pdf`](examples/invoice-classic.pdf) — Rendered `invoice` PDF using the `classic` theme (Row 1 pre-tax `per_row` render, `$301.00`).
- [`examples/executive-brief-modern.pdf`](examples/executive-brief-modern.pdf) — Rendered `executive_brief` PDF using the `modern` theme.
- [`examples/theme-preview-matrix.html`](examples/theme-preview-matrix.html) — 3-up side-by-side comparison of `classic`, `modern`, and `futuristic` themes (`minimal` omitted for print width).

---

## Plans & Self-Serve API Key (`sp_live_`)

| Plan | Price | Limits & Features |
| :--- | :--- | :--- |
| **Free** | `$0` (no account) | 50 rows/call, unlimited local Chromium PDFs, footer attribution. |
| **Personal** | `$4.99/mo or $39/yr` (`$3.25/mo` annual eq.) | 500 rows/call, footer attribution removed, 1,000 remote Cloud PDFs/mo. Instant self-serve Polar checkout and one-time `sp_live_` key claim at [usesheetpress.com/mcp.html](https://usesheetpress.com/mcp.html). |
| **Team** | `$19/mo or $149/yr` | Up to 25 Google Workspace seats via the SheetPress for Google Sheets™ add-on. Shared Team `sp_live_` API key supported in MCP: 500 rows/call, footer attribution removed, 5,000 remote Cloud PDFs/mo. |

---

## Security & Privacy Guarantees

- **Zero LLM calls**: All ingestion, `BigInt` calculation, styling, rendering, and export logic is deterministic pure JavaScript.
- **Zero data egress (local stdio)**: Files and rows processed locally never leave the machine.
- **Pinned disk writes**: `write_to_disk` is disabled unless `--out-dir` or `SHEETPRESS_OUT_DIR` is explicitly pinned, rejects path traversal (`..`, absolute paths, slashes) and symlinks, and uses exclusive `wx` file creation.
- **Formula-injection defense**: Flags and safely escapes leading `=`, `+`, `-`, `@`, `\t`, and `\r` spreadsheet triggers on ingest and export.
- **Zero-PII local savings ledger**: `sheetpress stats` stores numeric byte/token aggregates and closed 6-tool counts only (`0600` atomic write, rejects symlinks, fails open on unwritable files) — zero filenames, zero cell values, zero host paths, and zero `dataset_ref` handles.

---

## Directory Manifests

- [`server.json`](server.json) — Official MCP Registry manifest (`2025-12-11` schema, combined npm `stdio` + remote `streamable-http`, `v1.0.2`).
- [`manifests/server.with-npm.json`](manifests/server.with-npm.json) — Combined `packages` (npm) + `remotes` manifest prepared for `@sheetpress/mcp@1.0.2` (`mcpName` artifact binding).
- [`smithery.yaml`](smithery.yaml) — Smithery stdio configuration.
- [`glama.json`](glama.json) — Glama maintainer ownership manifest.
- [`Dockerfile`](Dockerfile) — Non-root Node 22 Alpine container image for automated registry inspection.

### Independent Audits & Directory Listings

- **Official MCP Registry**: `com.usesheetpress/sheetpress-mcp` (`v1.0.2`, `active`)
- **`mcptry` Independent Audit (`100/100` · `Security A` · `Domain verified`)**: [mcptry.com/servers/com.usesheetpress/sheetpress-mcp](https://mcptry.com/servers/com.usesheetpress/sheetpress-mcp)
- **PulseMCP Verified Server**: [pulsemcp.com/servers/sheetpress](https://www.pulsemcp.com/servers/sheetpress)
- **Glama Listing & Online Inspector**: Inspect the [SheetPress Office Kernel MCP server listing on Glama](https://glama.ai/mcp/servers/yeseoksong/sheetpress-mcp) or test tools interactively with [MCP Inspector](https://glama.ai/mcp/inspector).

Verify all manifests, examples, privacy checks, and formatting locally:

```bash
npm run verify
```

---

## 한국어 요약

**SheetPress Office Kernel MCP (`@sheetpress/mcp`)**는 AI 에이전트가 문서 HTML을 매번 새로 작성하며 토큰을 소모하거나 부동소수점 반올림 오차를 만드는 문제를 없애기 위한 결정론적 사무 커널(`$0.00` LLM 렌더링 비용)입니다.

- **로컬 무료 실행**: `npx -y @sheetpress/mcp` (계정 불요, 로컬 Chromium PDF 무제한 무료, 외부 전송 없음, 하단 출처 표기).
- **원격 Streamable HTTP**: `https://mcp.usesheetpress.com/mcp` (n8n, Zapier, 웹 AI 연동).
- **7개 호스트 설정 자동 출력**: `npx -y -p @sheetpress/mcp sheetpress init all` (Claude Desktop macOS GUI는 `env.PATH`에 `/usr/local/bin:/opt/homebrew/bin:...` 포함 권장).
- **1호출 `input_path + calc_rules` · 무결성 증빙**: 50건 `combined_pdf` 1호출 실측 **`1,100 B (~275 추정 토큰)` vs HTML `427,504 B` (`99.74%` 절감)**, 3단계 `3,067–3,116 B` (`99.28%–99.92%`), 순수 ESM `input_sha256` 해시 전 구간 전파, **`rounding_residual_micro`**(부호 있는 마이크로 단위 `10^-6` 정수 문자열, diff/감사 정본) + `rounding_residual`(표시용 소수 문자열). 인보이스 HTML/PDF에는 `__sp_*` 및 `__calc_rounding_residual*` 내부 키가 노출되지 않습니다.
- **핵심 도구 6종 (`62/62` 속성 문서화)**: 문서 팩 목록(`sheetpress_list_packs`), CSV/TSV/JSON/Markdown/XLSX 정규화(`sheetpress_ingest_normalize`), `BigInt` 고정소수점 회계 검산(`sheetpress_calc_audit`), 4대 테마 HTML/PDF 렌더링(`sheetpress_render_document`), 순수 JS XLSX/CSV/TSV/시트 배열/안전 메일 초안 출력(`sheetpress_export_bundle`), 로컬 취향 학습(`sheetpress_style_profile`). 로컬 누적 절감량은 `sheetpress stats`로 Zero-PII 확인 가능.
- **즉시 업그레이드**: Personal(`$4.99/월` 또는 `$39/년`, 월 환산 `$3.25`) 결제 시 [usesheetpress.com/mcp.html](https://usesheetpress.com/mcp.html)에서 `sp_live_` API 키가 즉시 발급되며, 호출당 500행 처리, 하단 출처 표기 제거, 월 1,000건 원격 Cloud PDF를 사용할 수 있습니다.

---

## Links & Attribution

- Agentic Resource Discovery catalog: https://usesheetpress.com/.well-known/ai-catalog.json
- Official MCP Registry: https://registry.modelcontextprotocol.io/v0.1/servers/com.usesheetpress%2Fsheetpress-mcp/versions/latest
- Independent Audit (`mcptry` `100/100`, `Security A`): https://mcptry.com/servers/com.usesheetpress/sheetpress-mcp
- PulseMCP Verified Listing: https://www.pulsemcp.com/servers/sheetpress
- GitHub repository: https://github.com/yeseoksong/sheetpress-mcp
- Docs & self-serve checkout: https://usesheetpress.com/mcp.html
- npm (`@sheetpress/mcp`): https://www.npmjs.com/package/@sheetpress/mcp
- npm (`@sheetpress/office-kernel`): https://www.npmjs.com/package/@sheetpress/office-kernel
- Remote MCP endpoint: `https://mcp.usesheetpress.com/mcp`
- Support: support@usesheetpress.com
- License: MIT (see [LICENSE](LICENSE))

Google Sheets™ and Google Workspace™ are trademarks of Google LLC.
