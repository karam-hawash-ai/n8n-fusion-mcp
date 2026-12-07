# Installing n8n Fusion MCP (instructions for Claude Code)

You are setting this kit up for the user. Work through the steps in order. Ask the user only for the
values marked ASK. Never print a key back to the user, never put one in a commit, a log or a chat
summary. Do not create, change, execute or delete any n8n workflow during setup.

## 1. Check prerequisites

- `node -v` must be **18.17 or newer**. If Node is missing or older, tell the user and stop
  (suggest https://nodejs.org or their package manager).
- `claude --version` should work (it is how the server gets registered).
- Note the OS: on Windows use PowerShell equivalents of the shell commands below.

## 2. Install dependencies

In this folder: `npm ci`. It downloads ~90 MB (the offline node database, ~150 MB on disk); allow a few minutes.
If it fails with `EBUSY` on `nodes.db`, an older copy of this server is running: ask the user to quit
other Claude Code windows and retry.

## 3. Run the offline smoke test

`node selftest.mjs --offline` must end with `RESULT: PASS` (9 checks, 7 tools). It needs no keys and no n8n instance.
If it fails, read the `[fusion]` lines on stderr, fix, and re-run before going on.

## 4. Ask for the user's n8n details (all optional)

Ask: "Do you want to connect your own n8n instance now? You can also use only the offline tools."

If yes, ASK for each, one at a time, and explain where to find it:

1. **n8n base URL** — the address they open n8n at, no trailing slash
   (e.g. `https://example.app.n8n.cloud`). → `N8N_API_URL`
2. **n8n API key** — n8n › Settings › n8n API › Create an API key. → `N8N_API_KEY`
3. **n8n MCP token** — n8n › Settings › Instance-level MCP › enable it, then copy the access token.
   → `N8N_CLOUD_MCP_TOKEN`. Set `N8N_CLOUD_MCP_URL` to `<base URL>/mcp-server/http` unless the
   settings page shows a different server URL, in which case use that.

Copy `.env.example` to `.env` and write the values in (replace the `{{...}}` placeholders). Leave a
placeholder in place for anything the user skipped; the server treats `{{...}}` as "not set".
If the user has several instances, write `.env.<name>` per instance and use `--profile <name>` below.

## 5. Run the full test (only if they gave values)

`node selftest.mjs` (add `--profile <name>` if used). It makes read-only calls only. A backend the user
skipped shows `SKIP`, not `FAIL`. With both backends the tool count is usually 40–90 (it varies by version).
- Expect `RESULT: PASS`. A failing `public API backend configured` check means the URL or API key is
  wrong; a failing `instance MCP backend connected` means the MCP URL/token is wrong or instance MCP is
  disabled. Show the user the failing check (not the key) and ask them to re-check that value.

## 6. Register with Claude Code

Use the absolute path of `n8n-fusion-mcp.mjs` in this folder:

```bash
claude mcp add --scope user n8n-mcp -- node "<absolute path>/n8n-fusion-mcp.mjs"
```

Append `--profile <name>` after the script path if a profile is used. If `echo $CLAUDE_CONFIG_DIR`
is non-empty, mention that a launcher without that variable keeps a separate registry and offer to run
the same command with `env -u CLAUDE_CONFIG_DIR` too (PowerShell: clear it with
`Remove-Item Env:CLAUDE_CONFIG_DIR` in a separate shell first). If an `n8n-mcp` entry already exists (often
the plain community server, which this one replaces and includes), ask before replacing it
(`claude mcp remove n8n-mcp --scope user` first).

## 7. Install the bundled skill

Copy `skills/n8n-fusion/` into the user's skills folder (create it first):
`mkdir -p "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills" && cp -R skills/n8n-fusion "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/"`.
Windows PowerShell: `$d = if ($env:CLAUDE_CONFIG_DIR) { "$env:CLAUDE_CONFIG_DIR\skills" } else { "$env:USERPROFILE\.claude\skills" }; New-Item -ItemType Directory -Force $d | Out-Null; Copy-Item -Recurse skills\n8n-fusion $d`.
Ask first if a folder with that name already exists.

## 8. Optional: the community n8n skills pack

Ask whether they want the community skills pack (https://github.com/czlonkowski/n8n-skills). If yes,
follow that repo's install instructions for **plain skills** (not the plugin install), then run:

```bash
node apply-skills-overlay.mjs "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/using-n8n-mcp-skills/SKILL.md"
```

## 9. Report back

Tell the user, briefly:
- the smoke-test result and (if run) the full-test result with the tool count,
- the exact `claude mcp add` line you ran,
- that they must **restart Claude Code** and check `/mcp` shows `n8n-mcp` connected,
- that keys live only in `.env` in this folder, and to rotate them there.
