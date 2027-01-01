# B2B & No-Code Automation Recipes (`examples/workflows/`)

SheetPress provides `BigInt`-exact accounting audit, EN/KO CJK PDF generation, and pure-JS `.xlsx` export through one deterministic REST/OpenAPI 3.1 API (`https://mcp.usesheetpress.com/openapi.json`) and MCP endpoint (`https://mcp.usesheetpress.com/mcp`).

| Target Platform | Recipe File | Auth Required to Start | What It Runs |
| :--- | :--- | :--- | :--- |
| **n8n** | [`n8n-invoice-audit-and-pdf.json`](n8n-invoice-audit-and-pdf.json) | None for HTML/XLSX/Audit; Bearer key for Cloud PDF | Importable 5-node workflow: CSV -> BigInt Audit (`dataset_ref`) -> Combined Render + XLSX Export |
| **Make.com** | [`make-http-blueprint.md`](make-http-blueprint.md) | None for HTML/XLSX/Audit; Bearer key for Cloud PDF | 3 HTTP modules + `toBinary(..., "base64")` attachment mapping + `Idempotency-Key` retry safety |
| **OpenAI Custom GPT** | [`openai-custom-gpt-action.md`](openai-custom-gpt-action.md) | None for Free tier; Bearer key for 500 rows / Cloud PDF | One-URL OpenAPI 3.1 import + anti-hallucination system instructions |

---

## Verified 3-Step `curl` Smoke Test (Free Tier, Zero Auth)

Test the exact same `dataset_ref` chain used by n8n and Make directly from your terminal:

```bash
# 1) Exact BigInt VAT audit + mint 15-minute ephemeral dataset_ref
AUDIT=$(curl -sS -X POST https://mcp.usesheetpress.com/v1/tools/sheetpress_calc_audit \
  -H 'Content-Type: application/json' \
  -d '{
    "raw_data": "Invoice No,Client Name,Qty,Unit Price\nINV-001,Northstar Atelier LLC,2,150.50\nINV-002,Northstar Atelier LLC,3,99.95\n",
    "raw_format": "csv",
    "pack_id": "invoice",
    "compact": true,
    "rules": { "currency": "USD", "line_math": true, "tax": { "rate_pct": 10, "mode": "exclusive" } }
  }')
echo "$AUDIT"

# 2) Pass dataset_ref to render HTML (switch format to "pdf_base64" + Bearer API key for Cloud PDF)
REF=$(printf '%s' "$AUDIT" | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).dataset_ref)")
curl -sS -X POST https://mcp.usesheetpress.com/v1/tools/sheetpress_render_document \
  -H 'Content-Type: application/json' \
  -d "{\"dataset_ref\":\"$REF\",\"pack_id\":\"invoice\",\"mode\":\"combined_pdf\",\"theme\":\"classic\",\"format\":\"html\",\"compact\":true}"

# 3) Export pure-JS .xlsx + RFC-4180 CSV from the same audited dataset_ref
curl -sS -X POST https://mcp.usesheetpress.com/v1/tools/sheetpress_export_bundle \
  -H 'Content-Type: application/json' \
  -d "{\"dataset_ref\":\"$REF\",\"pack_id\":\"invoice\",\"targets\":[\"xlsx\",\"csv\"]}"
```

---

## Remote Cloud PDF Operational Bounds

| Guardrail | Limit | Notes |
| :--- | :--- | :--- |
| Max documents per remote PDF call (`per_row`) | `25` docs | Split larger batches or run local `npx -y @sheetpress/mcp` for unlimited batches |
| Max pages per PDF document | `50` pages | Enforced post-render; oversized outputs fail closed (`E_OUTPUT_TOO_LARGE`) without truncation |
| Max total pages per remote PDF call | `50` pages | Enforced pre-render (row count) and post-render (exact PDF page count) |
| Remote PDF batch timeout | `25,000 ms` | `0` automatic server retries; send `Idempotency-Key` for safe client retries |
| Ephemeral `dataset_ref` TTL | `15 min` | RAM-only Durable Object coordinator — zero permanent storage of customer rows |
