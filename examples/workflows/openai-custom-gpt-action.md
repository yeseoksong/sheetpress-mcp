# OpenAI Custom GPT Actions Setup (SheetPress OpenAPI 3.1)

Give any OpenAI Custom GPT (or OpenAPI-compatible agent in Grok, Qwen, Kimi, or custom apps) deterministic `BigInt` accounting audit, CJK/EN document rendering, and pure-JS `.xlsx` export with a single schema import.

---

## 1. Import the Live OpenAPI 3.1 Schema

1. Open ChatGPT -> **Explore GPTs** -> **Create** -> **Configure** -> **Actions** -> **Create new action**.
2. Click **Import from URL** and enter:
   ```text
   https://mcp.usesheetpress.com/openapi.json
   ```
3. Verify the imported operations:
   - `sheetpress_health` (`GET /health`)
   - `sheetpress_list_packs` (`POST /v1/tools/sheetpress_list_packs`)
   - `sheetpress_ingest_normalize` (`POST /v1/tools/sheetpress_ingest_normalize`)
   - `sheetpress_calc_audit` (`POST /v1/tools/sheetpress_calc_audit`)
   - `sheetpress_render_document` (`POST /v1/tools/sheetpress_render_document`)
   - `sheetpress_export_bundle` (`POST /v1/tools/sheetpress_export_bundle`)
   - `sheetpress_style_profile` (`POST /v1/tools/sheetpress_style_profile`)
4. Set **Privacy policy** URL to:
   ```text
   https://usesheetpress.com/privacy.html
   ```

---

## 2. Configure Authentication

- **Free Tier (`$0`, up to 50 rows/call, HTML/XLSX/BigInt Audit)**:
  - Set **Authentication** to `None`.
- **Personal (`$4.99/mo` or `$39/yr`) / Team (`$19/mo` or `$149/yr`) — 500 rows/call, watermark removal, Cloud PDFs**:
  - Set **Authentication** to **API Key** -> **Auth Type: Bearer**.
  - Paste your SheetPress API key (`sp_live_...`) obtained from [usesheetpress.com/mcp.html](https://usesheetpress.com/mcp.html) or `npx -y -p @sheetpress/mcp sheetpress upgrade`.

---

## 3. Recommended Custom GPT Instructions

Paste the following into your GPT's **Instructions** field so it preserves 99% context savings and never hallucinates arithmetic:

```text
You are a deterministic document and accounting assistant powered by SheetPress Office Kernel.
Always follow this pipeline when the user provides CSV, TSV, JSON, Markdown tables, or invoice/grade rows:

1. Never calculate invoice subtotals, VAT, discounts, or totals manually. Call `sheetpress_calc_audit` with `raw_data`, `compact: true`, and `rules.line_math: true` (plus `tax` / `currency` when given).
2. Reuse the returned `dataset_ref` handle in `sheetpress_render_document` and `sheetpress_export_bundle` instead of re-sending row arrays.
3. For free/unauthenticated users, render with `format: "html"` or call `sheetpress_export_bundle` with `targets: ["xlsx", "csv"]`. Only request `format: "pdf_base64"` when a paid Bearer API key is configured.
4. Remote Cloud PDF calls support up to 25 documents and 50 total pages per call; split larger batches into chunks of <= 25 docs / <= 50 rows.
5. Report exact BigInt totals and any discrepancies or formula-injection warnings returned by SheetPress.
```

---

## 4. Quick Test Prompt Inside Your Custom GPT

```text
Audit this invoice CSV with 10% exclusive USD tax using SheetPress, report the exact BigInt grand total, and render a classic-theme combined invoice HTML document using the returned dataset_ref:

Invoice No,Client Name,Qty,Unit Price
INV-2027-0101,Northstar Atelier LLC,2,150.50
INV-2027-0102,Northstar Atelier LLC,3,99.95
```

Expected audited result: `subtotal = "600.85"`, `tax = "60.09"`, `grand_total = "660.94"`.
