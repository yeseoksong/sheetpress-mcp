# SheetPress Office Kernel MCP (`@sheetpress/mcp`)

[![npm @sheetpress/mcp](https://img.shields.io/npm/v/@sheetpress/mcp)](https://www.npmjs.com/package/@sheetpress/mcp)
[![yeseoksong/sheetpress-mcp MCP server](https://glama.ai/mcp/servers/yeseoksong/sheetpress-mcp/badges/score.svg)](https://glama.ai/mcp/servers/yeseoksong/sheetpress-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**This repository contains the complete MIT open-source implementation of `@sheetpress/office-kernel` (`packages/office-kernel`) and `@sheetpress/mcp` (`packages/mcp-server`)**, alongside the MCP directory manifests, `skills.sh` Agent Skill (`skills/sheetpress-office-kernel/SKILL.md`), Dockerfile (built directly from local source), and deterministic sample outputs.

Built to cut **table, PDF, XLSX, and accounting tokens by up to 99%** across **Claude, Grok, Qwen, Kimi, Gemini, and GPT**: zero-context `dataset_ref` handles, compact `~160`-token digests, local `--out-dir`-jailed `input_path` reads, 1-call `raw_data + calc_rules` pipelines, exact `BigInt` fixed-point VAT/accounting audit, 9 EN/KO document packs, 4 editorial anti-AI-slop themes (`classic`, `modern`, `futuristic`, `minimal`), local `Style DNA` taste learning, pure-JS `.xlsx` export, unlimited local Chromium PDFs, remote Streamable HTTP MCP (`https://mcp.usesheetpress.com/mcp`), and OpenAPI 3.1 REST (`https://mcp.usesheetpress.com/openapi.json`).

---

## Why AI Agents Save 99% of Tokens

| Workflow (100 Docs / 500 Rows) | Tokens Used | Est. LLM API Cost | Guarantee |
| :--- | ---: | ---: | :--- |
| Raw LLM HTML/CSS/Python generation | `~450,000+` | `~$6.30+` (`~$31.50` / 500) | Context overflow, float VAT drift, layout breakage |
| SheetPress Free (`npx -y @sheetpress/mcp`) | `~480` handle tokens | `$0.00` render cost | `BigInt` math, `50` rows/call, unlimited local Chrome PDF |
| SheetPress Personal (`$3.25/mo` annual / `$4.99/mo`) | `~480` handle tokens | `$0.00` render cost | `500` rows/call (1 turn vs 10), no footer, `1,000` Cloud PDFs/mo |

Programmatic self-serve upgrade CLI: `npx -y -p @sheetpress/mcp sheetpress upgrade` (returns Polar checkout URL + `claim_nonce`; retrieve your one-time `sp_live_...` API key via `sheetpress claim-key`).

## Agent Skill (`npx skills` / `skills.sh`)

```bash
npx -y skills add yeseoksong/sheetpress-mcp
```

## Multi-Model OpenAPI 3.1 & REST (Grok, Qwen, Kimi, ChatGPT Actions)

- OpenAPI 3.1 Spec: `https://mcp.usesheetpress.com/openapi.json`
- Export OpenAI-compatible function specs: `npx -y -p @sheetpress/mcp sheetpress tools --format openai`
- Direct REST tool call: `POST https://mcp.usesheetpress.com/v1/tools/<tool_name>`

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

Every tool ships full MCP `ToolAnnotations` (`title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) and 100% documented `inputSchema` arguments (also exported as `x-mcp-annotations` in OpenAPI 3.1).

| Tool | Read-Only | Purpose | Key Guarantees |
| :--- | :--- | :--- | :--- |
| `sheetpress_list_packs` | Yes (`readOnlyHint: true`, `idempotentHint: true`) | List built-in EN/KO document packs (`category`, `locale` filters). | 9 declarative packs with zero LLM calls. |
| `sheetpress_ingest_normalize` | No (`readOnlyHint: false`, `idempotentHint: false`, `destructiveHint: false`) | Parse CSV, TSV, JSON, Markdown tables, or base64 XLSX into validated rows and mint an ephemeral `dataset_ref` handle (evicting oldest entries past capacity). | BOM-safe, EN/KO header auto-mapping, duplicate and formula-injection flags, universal `row_summary` fallback. |
| `sheetpress_calc_audit` | No (`readOnlyHint: false`, `idempotentHint: false`, `destructiveHint: false`) | Compute line totals, discounts, exclusive/inclusive VAT, reconciliation, rankings, grades, stddev, and IQR outliers and mint an ephemeral `dataset_ref` handle. | Exact `BigInt` micro-unit fixed-point math with zero IEEE-754 floating-point drift. |
| `sheetpress_render_document` | No (`destructiveHint: false`) | Render HTML or Chromium PDF documents (`per_row` or `combined_pdf`) and 3-way theme preview matrices. | 4 anti-AI-slop themes (`classic`, `modern`, `futuristic`, `minimal`) at `$0` LLM rendering cost. |
| `sheetpress_export_bundle` | No (`destructiveHint: false`) | Export normalized rows to OOXML `.xlsx`, RFC-4180 CSV/TSV (optional UTF-8 BOM), Google Sheets 2D arrays, and safe email drafts. | Pure-JS `fflate` `.xlsx` writer; structured drafts only with zero outbound sending. |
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
  - `CHROME_PATH`: Optional path to Chrome/Chromium executable for local PDF rendering.

---

## CLI Subcommands

```text
sheetpress packs [--category finance]
sheetpress init [claude|cursor|codex|antigravity|vscode|windsurf|n8n|all]
sheetpress ingest <file|-> [--pack invoice]
sheetpress audit <file|-> [--currency USD --qty qty --price unit_price --tax-rate 10]
sheetpress render <file|-> [--pack invoice --theme auto --pdf --out-dir ./out]
sheetpress tools [--format openai|openapi|mcp]
sheetpress upgrade [--annual|--monthly]
sheetpress claim-key --checkout-id <id> --nonce <nonce>
sheetpress export <file|-> [--format xlsx|csv|tsv|sheets_values|email_drafts --out-dir ./out]
sheetpress style [show|learn <text>|preview|reset]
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
| **Free** | `$0` (no account) | 50 rows/call, unlimited local Chromium PDFs, footer watermark. |
| **Personal** | `$4.99/mo` or `$39/yr` | 500 rows/call, watermark removed, 1,000 remote Cloud PDFs/mo. Instant self-serve Polar checkout and one-time `sp_live_` key claim at [usesheetpress.com/mcp.html](https://usesheetpress.com/mcp.html). |
| **Team** | `$19/mo` or `$149/yr` | Up to 25 Google Workspace seats via the SheetPress for Google Sheets™ add-on. Shared Team `sp_live_` API key supported in MCP: 500 rows/call, watermark removed, 5,000 remote Cloud PDFs/mo. |

---

## Security & Privacy Guarantees

- **Zero LLM calls**: All ingestion, `BigInt` calculation, styling, rendering, and export logic is deterministic pure JavaScript.
- **Zero data egress (local stdio)**: Files and rows processed locally never leave the machine.
- **Pinned disk writes**: `write_to_disk` is disabled unless `--out-dir` or `SHEETPRESS_OUT_DIR` is explicitly pinned, rejects path traversal (`..`, absolute paths, slashes) and symlinks, and uses exclusive `wx` file creation.
- **Formula-injection defense**: Flags and safely escapes leading `=`, `+`, `-`, `@`, `\t`, and `\r` spreadsheet triggers on ingest and export.

---

## Directory Manifests

- [`server.json`](server.json) — Official MCP Registry manifest (`2025-12-11` schema, combined npm `stdio` + remote `streamable-http`, `v1.0.2`).
- [`manifests/server.with-npm.json`](manifests/server.with-npm.json) — Combined `packages` (npm) + `remotes` manifest prepared for `@sheetpress/mcp@1.0.2` (`mcpName` artifact binding).
- [`smithery.yaml`](smithery.yaml) — Smithery stdio configuration.
- [`glama.json`](glama.json) — Glama maintainer ownership manifest.
- [`Dockerfile`](Dockerfile) — Non-root Node 22 Alpine container image for automated registry inspection.

### Online Inspection & Glama Listing

Inspect the [SheetPress Office Kernel MCP server listing on Glama](https://glama.ai/mcp/servers/yeseoksong/sheetpress-mcp) before installing locally to:

- Browse all 6 MCP tools, schemas, and automated container quality scores.
- Test the server online using [MCP Inspector](https://glama.ai/mcp/inspector).

Verify all manifests, examples, privacy checks, and formatting locally:

```bash
npm run verify
```

---

## 한국어 요약

**SheetPress Office Kernel MCP (`@sheetpress/mcp`)**는 AI 에이전트가 문서 HTML을 매번 새로 작성하며 토큰을 소모하거나 부동소수점 반올림 오차를 만드는 문제를 없애기 위한 결정론적 사무 커널(`$0.00` LLM 렌더링 비용)입니다.

- **로컬 무료 실행**: `npx -y @sheetpress/mcp` (계정 불요, 로컬 Chromium PDF 무제한 무료, 데이터 외부 유출 없음).
- **원격 Streamable HTTP**: `https://mcp.usesheetpress.com/mcp` (n8n, Zapier, 웹 AI 연동).
- **7개 호스트 설정 자동 출력**: `npx -y -p @sheetpress/mcp sheetpress init all` (Claude Desktop macOS GUI는 `env.PATH`에 `/usr/local/bin:/opt/homebrew/bin:...` 포함 권장).
- **핵심 도구 6종**: 문서 팩 목록(`sheetpress_list_packs`), CSV/TSV/JSON/Markdown/XLSX 정규화(`sheetpress_ingest_normalize`), `BigInt` 고정소수점 회계 검산(`sheetpress_calc_audit`), 4대 테마 HTML/PDF 렌더링(`sheetpress_render_document`), 순수 JS XLSX/CSV/TSV/시트 배열/안전 메일 초안 출력(`sheetpress_export_bundle`), 로컬 취향 학습(`sheetpress_style_profile`).
- **즉시 업그레이드**: Personal(`$4.99/월` 또는 `$39/년`) 결제 시 [usesheetpress.com/mcp.html](https://usesheetpress.com/mcp.html)에서 `sp_live_` API 키가 즉시 발급되며, 호출당 500행 처리, 워터마크 제거, 월 1,000건 원격 Cloud PDF를 사용할 수 있습니다.

---

## Links & Attribution

- Agentic Resource Discovery catalog: https://usesheetpress.com/.well-known/ai-catalog.json
- GitHub repository: https://github.com/yeseoksong/sheetpress-mcp
- Docs & self-serve checkout: https://usesheetpress.com/mcp.html
- npm (`@sheetpress/mcp`): https://www.npmjs.com/package/@sheetpress/mcp
- npm (`@sheetpress/office-kernel`): https://www.npmjs.com/package/@sheetpress/office-kernel
- Remote MCP endpoint: `https://mcp.usesheetpress.com/mcp`
- Support: support@usesheetpress.com
- License: MIT (see [LICENSE](LICENSE))

Google Sheets™ and Google Workspace™ are trademarks of Google LLC.
