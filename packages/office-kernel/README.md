# @sheetpress/office-kernel

Zero-LLM-cost deterministic office kernel in pure ESM (zero `node:*` imports in `src/`).

## Features
- 6 MCP tool definitions: `sheetpress_list_packs`, `sheetpress_ingest_normalize`, `sheetpress_calc_audit`, `sheetpress_render_document`, `sheetpress_export_bundle`, `sheetpress_style_profile`
- 9 declarative Packs: `invoice`, `quote`, `receipt`, `certificate`, `score_report`, `event_ticket`, `formal_letter`, `executive_brief`, and schema-less `row_summary`
- Exact `BigInt` micro-unit arithmetic (`calcAudit` + `allocateProportionalMicro`) with `rounding_residual_micro` signed integer audit records (`scale_dp: 6`), `rounding_residual` display decimals, Hamilton penny-exact `tax.allocate_to_lines`, counterfactual `expected_totals` rounding/VAT regime diagnosis, and row-free `group_by` sub-ledgers
- 4 editorial print-ready themes (`classic`, `modern`, `futuristic`, `minimal`) plus local `Style DNA` preference learning
- Zero lock-in MIT core: runs completely locally with zero account and zero network egress
- Pure-JS streaming-bounded `fflate` `.xlsx`, CSV, TSV, and Google Sheets bundle export (`exportBundle`)

## Links
- Documentation: https://usesheetpress.com/mcp.html
- Support: support@usesheetpress.com

## License
MIT
