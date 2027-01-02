# @sheetpress/mcp

Local zero-server-cost stdio MCP server and CLI powered by `@sheetpress/office-kernel`.

## Quick Start
```bash
npx -y @sheetpress/mcp
```

Configure MCP clients (Claude Desktop, Cursor, Gemini CLI, etc.) with `sheetpress-mcp` over stdio, or use the CLI directly:
```bash
npx -y -p @sheetpress/mcp sheetpress init
npx -y -p @sheetpress/mcp sheetpress style get
npx -y -p @sheetpress/mcp sheetpress audit data.csv
```

## Capabilities
- Zero-LLM-cost deterministic execution with local OS Chrome PDF rendering (zero account, zero network egress locally)
- 6 MCP tools: `sheetpress_list_packs`, `sheetpress_ingest_normalize`, `sheetpress_calc_audit`, `sheetpress_render_document`, `sheetpress_export_bundle`, `sheetpress_style_profile`
- Exact `BigInt` audit & row-free query primitives: `input_sha256`, `rounding_residual` display decimals, `rounding_residual_micro` signed micro-unit integer strings (`scale_dp: 6`), Hamilton penny-exact `tax.allocate_to_lines`, `expected_totals` rounding-regime diagnosis, compact `group_by` sub-ledgers, declarative `where` + population-preserving `filter_rows` exception isolation, `select_fields` projection, `rollup_by` multi-line master-detail invoice grouping, and multi-sheet XLSX tab discovery (`sheet_names` / `calc_rules.sheet_name`)
- 9 Packs and 4 editorial print-ready themes (`classic`, `modern`, `futuristic`, `minimal`)
- Local `~/.sheetpress/style-profile.json` Style DNA learning (zero PII, 256 KB cap)
- Pure-JS `.xlsx`, CSV, TSV, and bundle exports via `fflate`

## Links
- Documentation & remote MCP (`https://mcp.usesheetpress.com/mcp`): https://usesheetpress.com/mcp.html
- Support: support@usesheetpress.com

## License
MIT
