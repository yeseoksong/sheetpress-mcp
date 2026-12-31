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
- Zero-LLM-cost deterministic execution with local OS Chrome PDF rendering
- 6 MCP tools: `sheetpress_list_packs`, `sheetpress_ingest_normalize`, `sheetpress_calc_audit`, `sheetpress_render_document`, `sheetpress_export_bundle`, `sheetpress_style_profile`
- 9 Packs and 4 anti-AI-slop themes (`classic`, `modern`, `futuristic`, `minimal`)
- Local `~/.sheetpress/style-profile.json` Style DNA learning (zero PII, 256 KB cap)
- Pure-JS `.xlsx`, CSV, TSV, and bundle exports via `fflate`

## Links
- Documentation & remote MCP (`https://mcp.usesheetpress.com/mcp`): https://usesheetpress.com/mcp.html
- Support: support@usesheetpress.com

## License
MIT
