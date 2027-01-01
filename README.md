# SheetPress Office Kernel MCP (`@sheetpress/mcp`)

[![npm @sheetpress/mcp](https://img.shields.io/npm/v/@sheetpress/mcp)](https://www.npmjs.com/package/@sheetpress/mcp)
[![mcptry](https://mcptry.com/badge/com.usesheetpress/sheetpress-mcp)](https://mcptry.com/servers/com.usesheetpress/sheetpress-mcp)
[![yeseoksong/sheetpress-mcp MCP server](https://glama.ai/mcp/servers/yeseoksong/sheetpress-mcp/badges/score.svg)](https://glama.ai/mcp/servers/yeseoksong/sheetpress-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**SheetPress Office Kernel (`@sheetpress/office-kernel` + `@sheetpress/mcp`)** is an MIT-licensed deterministic office kernel for AI agents with exact `BigInt` VAT/accounting math, pure-JS `.xlsx` export, and unlimited local Chromium PDFs at `$0` LLM rendering cost. With direct `input_path + calc_rules` (`combined_pdf`, 50 invoices), it cuts estimated invoice HTML context by **`99.79%`** (`972 B` / `~243` est. tokens vs. `454,821 B` raw HTML in 1 call); 3-step `combined_pdf` pipelines carrying `input_sha256` and `rounding_residual` cut context by **`99.38%–99.94%`** (`2,812–2,851 B` / `~703–713` est. tokens vs. `454 KB–4.42 MB` HTML).

> **Official Identity (`usesheetpress.com`)**: SheetPress Office Kernel (`@sheetpress/mcp`, [usesheetpress.com/mcp](https://usesheetpress.com/mcp)) is not affiliated with `sheetpress.app` (Google Sheets headless CMS).

This repository holds the complete MIT source (`packages/office-kernel`, `packages/mcp-server`), MCP directory manifests, `skills.sh` Agent Skill (`skills/sheetpress-office-kernel/SKILL.md`), source-build `Dockerfile`, and deterministic sample outputs. Works with **Claude, Grok, Qwen, Kimi, Gemini, GPT, Cursor, Codex, Antigravity, VS Code, Windsurf, and n8n** via compact `dataset_ref` handles (`~130–215` est. tokens/call), local `--out-dir`-jailed file I/O, 9 EN/KO document packs, 4 anti-AI-slop editorial themes (`classic`, `modern`, `futuristic`, `minimal`), local `Style DNA` taste learning, remote Streamable HTTP (`https://mcp.usesheetpress.com/mcp`), and OpenAPI 3.1 REST (`https://mcp.usesheetpress.com/openapi.json`).

---

## Measured MCP Context & BigInt Accuracy Benchmark

**Headline result**: Scaling from 50 to 500 invoices grows rendered HTML ~10x (`454 KB -> 4.42 MB`), while the observed 3-step `combined_pdf` MCP response (with `input_sha256` + `rounding_residual` provenance) stays near-constant at `2,812 B -> 2,851 B` (`~703 -> ~713` est. tokens). With direct 1-call `input_path + calc_rules` (local `--out-dir`-jailed files), 50 invoices collapse to **`972 B` (`~243` est. tokens, `99.79%` reduction, `14.0 ms`)** and eliminate 2 extra LLM replay turns.

Context estimates cover ingest, audit, and render (`~4 UTF-8 bytes/token` baseline). Timings additionally include `.xlsx` export (for 3-step rows) and **exclude** local Chromium PDF rendering. The baseline assumes the agent emits or receives the full invoice HTML. Measured directly on `dispatchLocalTool` (`@sheetpress/mcp@1.0.2`, Node.js `v26.13.0`, **warm runs**, deterministic invoice CSV using `1-based row index: for (let i = 1; i <= n; i++)`, `qty=(i%5)+1`, 7 retail `.99`/`.95`/`.33`/`.49` price tiers, `7.5%` discount every 3rd row, `8.25%` exclusive per-line tax in `USD`; 100- and 500-invoice rows measured as single Personal-tier batches):

| Mode & Batch Size (`combined_pdf` · Plan Scope) | Written HTML on Disk | Actual MCP `content[0].text` | Est. Context Reduction vs. Raw HTML | Warm Node.js Time (excl. PDF) |
| :--- | ---: | ---: | ---: | ---: |
| **50 invoices — 1-call `input_path + calc_rules`** (Free) | `454,821 B` (`~113,705` tok) | **`972 B`** (`~243` tok) | **`99.79%`** | **`14.0 ms`** |
| **50 invoices — 3-step** (Free single batch) | `454,821 B` (`~113,705` tok) | **`2,812 B`** (`~703` tok) | **`99.38%`** | **`24.2 ms`** (incl. `.xlsx`) |
| **100 invoices — 3-step** (Personal single batch; 2 on Free) | `883,574 B` (`~220,894` tok) | **`2,841 B`** (`~710` tok) | **`99.68%`** | **`26.4 ms`** (incl. `.xlsx`) |
| **500 invoices — 3-step** (Personal single batch; 10 on Free) | `4,417,224 B` (`~1,104,306` tok) | **`2,851 B`** (`~713` tok) | **`99.94%`** | **`58.7 ms`** (incl. `.xlsx`) |

- **Zero-re-read audit proof (`input_sha256` + `rounding_residual`)**: A pure-ESM synchronous FIPS 180-4 SHA-256 (`sha256Hex`, zero `node:*` imports) hashes raw inputs (consistent across base64 and `Uint8Array` `.xlsx` bytes) and propagates `input_sha256` across `ingest_normalize`, `dataset_ref`, `calc_audit`, `render_document`, and `export_bundle`. `calc_audit` also computes a parallel unrounded `BigInt` micro-unit (`scale_dp: 6`) chain and exposes `rounding_residual` (`rounded - unrounded_micro`) on totals (`gross`, `discount`, `subtotal`, `tax`, `grand_total`) plus per-row `__calc_rounding_residual`, without altering any rounded ledger figures.
- **`per_row` mode (N individual files)**: Because `sheetpress_render_document` returns every written `output_path` in `files[]`, compact response size scales linearly with the file path list while omitting raw HTML from LLM context.
- **Exact `BigInt` micro-unit (`10^6`) math vs. identical-order JS float**: Standard JS `(1.005).toFixed(2)` returns `"1.00"`, `(35.855).toFixed(2)` returns `"35.85"`, and `(10.075).toFixed(2)` returns `"10.07"` (`$46.92` vs. exact half-up `$46.95`). Using the exact same per-line rounding order (`round2(gross) -> round2(discount) -> net -> round2(tax) -> total`), JS `toFixed(2)` drifted `+$0.02` at 100 rows (`$15,409.60` vs. `$15,409.58`) and **`+$0.10`** at 500 rows (`$78,407.97` vs. `BigInt` `$78,407.87`).
- **Plan scaling**: Free (`npx -y @sheetpress/mcp`, `$0`) handles `50` rows/batch with unlimited local Chromium PDFs and footer attribution; Personal (`$4.99/mo or $39/yr`, equivalent to `$3.25/mo`) handles `500` rows/batch in 1 batch, removes footer attribution, and includes `1,000` remote Cloud PDFs/mo.
- **Reproduce locally in <1 second (also enforced in GitHub Actions CI)**:
  ```bash
  npm install --omit=dev --ignore-scripts
  npm run bench            # human-readable table (50/100/500 3-step + 50 1-call + IEEE-754 drift)
  npm run bench -- --json  # machine-readable JSON for AI agent self-verification
  ```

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
| `sheetpress_calc_audit` | No (`readOnlyHint: false`, `idempotentHint: false`, `destructiveHint: false`) | Compute line totals, discounts, exclusive/inclusive VAT, reconciliation, rankings, grades, stddev, and IQR outliers from `dataset_ref`, inline `raw_data`/`raw_format`, or local `input_path`. | Exact `BigInt` micro-unit math, `rounding_residual` (`scale_dp: 6`), `input_sha256` provenance, zero IEEE-754 drift. |
| `sheetpress_render_document` | No (`destructiveHint: false`) | Render HTML or Chromium PDF documents (`per_row` or `combined_pdf`) and 3-way theme preview matrices (1-call `input_path` or `raw_data` + `calc_rules`). | 4 anti-AI-slop themes (`classic`, `modern`, `futuristic`, `minimal`), `input_sha256` propagation, `$0` LLM rendering cost. |
| `sheetpress_export_bundle` | No (`destructiveHint: false`) | Export normalized rows from `dataset_ref`, `raw_data`, or local `input_path` to OOXML `.xlsx`, RFC-4180 CSV/TSV (optional UTF-8 BOM), Google Sheets 2D arrays, and safe email drafts. | Pure-JS `fflate` `.xlsx` writer, `input_sha256` provenance; structured drafts only with zero outbound sending. |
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
- [`examples/invoice-audit.json`](examples/invoice-audit.json) — Exact `BigInt` audit output across all 3 rows (USD, 10% exclusive tax; Row 1 post-tax `$331.10`, grand total `$1,041.43`).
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
- **1호출 `input_path + calc_rules` · 무결성 증빙**: 50건 `combined_pdf` 1호출 실측 **`972 B (~243 추정 토큰)` vs HTML `454,821 B` (`99.79%` 절감)**, 순수 ESM `input_sha256` 해시 전 구간 전파 및 `BigInt` 마이크로 단위(`scale_dp: 6`) `rounding_residual` 잔차 노출.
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
