# Make.com HTTP Integration Blueprint (SheetPress REST API)

Connect Make.com scenarios (Google Sheets, Airtable, Stripe/Polar webhooks, Gmail, Slack) directly to SheetPress's live REST API (`https://mcp.usesheetpress.com/v1/tools/<tool_name>`) for exact `BigInt` accounting audit, CJK/EN PDF rendering, and pure-JS `.xlsx` export in a single workflow.

No custom app approval is needed — use Make's built-in **HTTP > Make a request** module.

---

## Scenario Architecture (3 HTTP Modules)

1. **Trigger**: Webhook, Google Sheets ("Watch Rows"), or Schedule.
2. **Module 1 — BigInt Audit (`sheetpress_calc_audit`)**: Normalizes CSV/JSON rows, computes exact `BigInt` line totals/VAT/discounts, and returns a 15-minute RAM-only `dataset_ref` handle.
3. **Module 2 — Render Document (`sheetpress_render_document`)**: Passes `dataset_ref` to generate `html` (Free tier) or `pdf_base64` (Personal/Team Cloud PDF, EN/KO CJK supported).
4. **Module 3 — Export Workbook (`sheetpress_export_bundle`)**: Reuses the same `dataset_ref` to produce `xlsx_base64` and RFC-4180 `csv`.

---

## Module 1: `POST /v1/tools/sheetpress_calc_audit`

- **URL**: `https://mcp.usesheetpress.com/v1/tools/sheetpress_calc_audit`
- **Method**: `POST`
- **Headers**:
  - `Content-Type`: `application/json`
  - `Authorization`: `Bearer <YOUR_SHEETPRESS_API_KEY>` *(optional; omit for Free tier up to 50 rows/call)*
- **Body type**: `Raw` (`JSON (application/json)`)
- **Parse response**: `Yes`
- **Request content**:

```json
{
  "raw_data": "Invoice No,Client Name,Qty,Unit Price\nINV-2027-0101,Northstar Atelier LLC,2,150.50\nINV-2027-0102,Northstar Atelier LLC,3,99.95\n",
  "raw_format": "csv",
  "pack_id": "invoice",
  "compact": true,
  "rules": {
    "currency": "USD",
    "line_math": true,
    "tax": {
      "rate_pct": 10,
      "mode": "exclusive"
    }
  }
}
```

- **Key outputs to map downstream**:
  - `data.dataset_ref` — 15-minute ephemeral handle (pass to Modules 2 & 3 without resending rows)
  - `data.totals.grand_total` — exact `BigInt` grand total string (e.g. `"660.94"`)
  - `data.summary.discrepancy_count` — use in a Make Router filter (`= 0`) to halt billing if row totals disagree

---

## Module 2: `POST /v1/tools/sheetpress_render_document`

- **URL**: `https://mcp.usesheetpress.com/v1/tools/sheetpress_render_document`
- **Method**: `POST`
- **Headers**:
  - `Content-Type`: `application/json`
  - `Authorization`: `Bearer <YOUR_SHEETPRESS_API_KEY>` *(required for `format: "pdf_base64"`)*
  - `Idempotency-Key`: `make-{{scenario.executionId}}` *(prevents duplicate Cloud PDF charges on retry)*
- **Body type**: `Raw` (`JSON (application/json)`)
- **Parse response**: `Yes`
- **Request content**:

```json
{
  "dataset_ref": "{{1.data.dataset_ref}}",
  "pack_id": "invoice",
  "mode": "combined_pdf",
  "theme": "classic",
  "format": "pdf_base64"
}
```

> **Free-tier dry run**: Set `"format": "html"` and omit `Authorization` to verify the full workflow at `$0`.

### Converting `pdf_base64` to a Binary Attachment in Make

In your downstream Gmail, Slack, or Google Drive Upload module:

- **File name**: `invoice-batch.pdf`
- **Data**: `{{toBinary(2.data.results[1].pdf_base64; "base64")}}` *(Make arrays are 1-indexed)*

---

## Module 3 (Optional): `POST /v1/tools/sheetpress_export_bundle`

- **URL**: `https://mcp.usesheetpress.com/v1/tools/sheetpress_export_bundle`
- **Method**: `POST`
- **Headers**: `Content-Type: application/json` (plus optional `Authorization`)
- **Request content**:

```json
{
  "dataset_ref": "{{1.data.dataset_ref}}",
  "pack_id": "invoice",
  "targets": ["xlsx", "csv"]
}
```

- **Binary XLSX expression**: `{{toBinary(3.data.xlsx_base64; "base64")}}` with filename `invoice-audit.xlsx`.

---

## Remote Cloud PDF Limits & Reliability Tips

- **Remote Cloud PDF safety caps**: up to `25` documents per call (`per_row`), `50` pages per document, `50` total pages per call (`combined_pdf` or `per_row`), `25s` total batch timeout, `0` automatic server retries.
- Always pass a deterministic `Idempotency-Key` header on `pdf_base64` requests so Make retries replay the cached PDF safely within 15 minutes without double-metering.
- Need `>50` pages per batch or unlimited `$0` local PDFs? Run `@sheetpress/mcp` locally via `npx -y @sheetpress/mcp`.
