# Testing

Date: 2026-12-01. Machine: macOS (Apple silicon), Node 24.14, npm 11. Linux/Windows not run; the server uses only
Node built-ins and spawns its child with `process.execPath`.

## 1. Fresh-folder battle test (as a new user's Claude would)

Copied the kit to a new temp folder outside the repo and ran everything with `env -i HOME=<temp> PATH=<system + node>`,
so no existing environment, `.env` or Claude config was visible.

| Step (from CLAUDE.md) | Result |
|---|---|
| `npm ci` | ok (~90 MB node database downloaded) |
| `node selftest.mjs --offline` | **9/9 PASS**: 7 offline tools, no duplicates, excluded tools absent, `search_nodes("webhook")` works, bundled sample workflow validates |
| `cp .env.example .env` (placeholders left in) + `node selftest.mjs` | placeholders treated as "not set": offline checks pass, the two backend checks FAIL with a clear message naming the missing variables (expected) |
| `.env.bogus` pointing at a dead local host + `node selftest.mjs --profile bogus` | cloud backend retries 3× then falls back and fails cleanly in ~4 s; authoring backend serves 29 tools; health-check reports the failure |

## 2. Bugs found and fixed while testing

- **The first self-test passed against a dead instance.** `n8n_health_check` returns `isError: false` with
  `{"success": false}` when it cannot connect; the test only looked at `isError`. It now reads the body.
- **Localhost instances are blocked** by the authoring backend's SSRF protection (`Localhost access is blocked in
  strict mode`). Documented `WEBHOOK_SECURITY_MODE=moderate|permissive` in `.env.example` and Troubleshooting.
- The authoring backend prints a telemetry notice; documented `N8N_MCP_TELEMETRY_DISABLED=true`.
- Unfilled `{{...}}` values in `.env` used to be sent as real URLs; they now count as unset.

## 3. Not tested here

- A live n8n instance (API key + instance MCP token). No live instance was
  used for this release; run `selftest.mjs` against your own instance after setup.
- `claude mcp add` registration and `apply-skills-overlay.mjs` against an installed skills pack.

## Also run on Linux (2026-12-07)

Ubuntu, Python 3.13, Node 22: `npm test` offline self-test 9/9.
