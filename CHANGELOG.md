# Changelog

## 1.1.0 — 2026-12-01 (first public kit)
- One stdio MCP server fusing the community `n8n-mcp` (authoring) with the n8n instance MCP (runtime);
  de-duplicated toolset, authoring backend wins every name clash.
- `.env` (or `.env.<profile>`) next to the server is the source of truth; `--profile` for several instances.
- New: `--no-env-file` and `selftest.mjs --offline` smoke test that needs no instance and no keys.
- New: unfilled `{{...}}` placeholders in `.env` count as "not set".
- Fixed: the full self-test now fails when `n8n_health_check` reports `success: false` (it used to pass).
- New: bundled `n8n-fusion` skill; documented `WEBHOOK_SECURITY_MODE` (localhost instances) and
  `N8N_MCP_TELEMETRY_DISABLED`.
