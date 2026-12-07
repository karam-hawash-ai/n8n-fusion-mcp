# n8n Fusion MCP

> Give this repo's URL to Claude Code and say: **set this up for me.**

One MCP server that gives Claude Code **every useful n8n tool in one place**: it fuses the community
[`n8n-mcp`](https://github.com/czlonkowski/n8n-mcp) server (build, validate and surgically edit workflows,
offline docs for 800+ nodes, templates) with **your own n8n instance's MCP server** (execute, publish,
version history, auto-filled credentials) and exposes a single curated toolset with no duplicate names.

Running both servers side by side gives Claude ~15 tools with the same name and two competing ways to
build a workflow. This server keeps one of each, picks the better backend for every job, and is a
single line in your Claude Code config.

## What it does

| Backend | How it connects | What it is used for |
|---|---|---|
| **Authoring** — `n8n-mcp` (npm, runs locally) | stdio child process | Build / validate / diff workflows, node search and docs (offline database), templates, credentials, audit |
| **Runtime** — your instance's MCP (`/mcp-server/http`) | Streamable HTTP, SSE fallback | Execute and test runs, publish / unpublish / archive, version history and restore, pinned test data, projects / folders / tags, `explore_node_resources` (fills in the right credential and resource for a node) |

Routing rules:

1. Every authoring-backend tool is exposed. It is canonical.
2. Every runtime tool is exposed **except** a small exclude list (duplicates, and the competing
   "build workflow from SDK code" path), listed in `CLOUD_EXCLUDE` in `n8n-fusion-mcp.mjs`.
3. On any remaining name clash, the authoring backend wins.

The merge happens at startup from whatever each backend advertises, so new upstream tools show up
without code changes. The exact number varies with the `n8n-mcp` and n8n versions (roughly 40–90 tools with both backends connected).
Each backend is optional: with no keys at all you still get the offline authoring tools.

## Short example

After setup, in any Claude Code session:

> "Build me an n8n workflow that receives a webhook, looks the email up in my Google Sheet and posts
> a Slack message if it's new. Validate it, then publish it."

Claude searches nodes and validates offline, creates the workflow through the API, uses
`explore_node_resources` to wire your existing Google and Slack credentials, runs a test with pinned
data, and publishes it, all through this one server.

## Requirements

- Node.js **18.17 or newer** (`node -v`)
- Claude Code
- For the live tools: an n8n instance (n8n Cloud or self-hosted, recent version) where you can
  create an API key and enable the instance-level MCP server. Not needed for the offline tools.
- About 150 MB of disk after install (~90 MB download; the authoring backend ships a prebuilt node database).

Works on macOS, Linux and Windows.

## What you will be asked for

| Value | Where to find it | Needed for |
|---|---|---|
| n8n base URL | the address you open n8n at, e.g. `https://example.app.n8n.cloud` | both live backends |
| n8n API key | n8n › Settings › n8n API › Create an API key | workflow CRUD, executions, data tables |
| n8n MCP token | n8n › Settings › Instance-level MCP › enable, copy the token | execute, publish, history, credentials auto-fill |

All three are optional; skip them to use the offline tools only. They are stored only in `.env`
inside this folder (gitignored).

## Manual setup (if you are not using Claude Code to install it)

```bash
git clone <this repo URL> n8n-fusion-mcp
cd n8n-fusion-mcp
npm ci                       # first install is slow: ~90 MB node database
node selftest.mjs --offline  # expect: RESULT: PASS (no keys needed)
cp .env.example .env         # fill in the three values (or leave them for later)
node selftest.mjs            # expect: RESULT: PASS with both backends connected
claude mcp add --scope user n8n-mcp -- node "$(pwd)/n8n-fusion-mcp.mjs"
mkdir -p "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"
cp -R skills/n8n-fusion "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/"
```

On Windows PowerShell use `Copy-Item .env.example .env` and
`claude mcp add --scope user n8n-mcp -- node "$PWD\n8n-fusion-mcp.mjs"`.

Restart Claude Code, then run `/mcp`: `n8n-mcp` should show as connected.

### The bundled skill

`skills/n8n-fusion/SKILL.md` tells Claude which backend owns which job and which tools fire real
nodes. Copy it into your skills folder:
`mkdir -p "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills" && cp -R skills/n8n-fusion "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/"`.

### Optional: the community n8n skills pack

The community [`czlonkowski/n8n-skills`](https://github.com/czlonkowski/n8n-skills) pack teaches Claude
how to use these tools well. It is written for the authoring backend alone, so it claims there is no
`execute_workflow` tool. After installing the pack, run the overlay once to correct that and document
the runtime tools:

```bash
node apply-skills-overlay.mjs "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/using-n8n-mcp-skills/SKILL.md"
```

It is idempotent; re-run it after every pack upgrade.

### Several n8n instances

`--profile <name>` loads `.env.<name>` instead of `.env`:

```bash
claude mcp add --scope user n8n-work -- node /abs/path/n8n-fusion-mcp.mjs --profile work
node selftest.mjs --profile work
```

The profile can also come from the `N8N_FUSION_PROFILE` environment variable (the flag wins). If
`.env.<name>` is missing, the server falls back to `.env` and logs a warning on stderr. The server logs
which host it talks to (never the keys) on stderr at startup. `call.mjs` accepts `--profile` too.

The server registers as `n8n-mcp` (the same name the community skills and hooks expect). If you already
have the plain community server registered under that name, this replaces it: it includes all its tools.

## Useful commands

| Command | What it does |
|---|---|
| `node selftest.mjs --offline` | Smoke test, no instance needed: toolset checks + validates `scripts/sample-workflow.json` |
| `node selftest.mjs [--profile X]` | Full test: merged toolset + one read-only call into each configured backend (backends you left unset are skipped) |
| `node call.mjs <tool> '<json>'` | Run one tool through a fresh server process, e.g. `node call.mjs search_nodes '{"query":"slack"}'` |
| `node apply-skills-overlay.mjs <SKILL.md>` | Patch the installed n8n-skills router skill for this server |

## Troubleshooting

- **`/mcp` shows n8n-mcp failed.** Run `node selftest.mjs` in this folder; its stderr shows which
  backend failed and why. Use an absolute path in `claude mcp add`.
- **Only 7 tools, no `n8n_*` tools.** `N8N_API_URL` / `N8N_API_KEY` are missing or still the
  `{{...}}` placeholders in `.env`.
- **No `execute_workflow` / `explore_node_resources`.** The instance MCP is not connected: check that
  instance-level MCP is enabled in n8n and that `N8N_CLOUD_MCP_URL` ends in `/mcp-server/http`.
- **`SSRF protection: Localhost access is blocked`.** Your n8n runs on localhost or a private IP.
  Set `WEBHOOK_SECURITY_MODE=moderate` (localhost) or `permissive` (private LAN) in `.env`.
- **Telemetry.** The authoring backend sends anonymous usage stats by default; set
  `N8N_MCP_TELEMETRY_DISABLED=true` in `.env` to turn it off.
- **Changed a key but nothing changed.** The MCP host keeps one long-lived server process. Restart
  Claude Code (or test with `node selftest.mjs`, which starts a fresh one).
- **Every `n8n_*` call returns `NO_RESPONSE` but `curl` works.** Your host has a broken IPv6 route;
  the server already forces IPv4-first for both processes. Make sure you run the bundled
  `n8n-fusion-mcp.mjs` and not `npx n8n-mcp` directly.
- **`npm ci` fails with `EBUSY` on `nodes.db` (Windows).** A running server holds the database open.
  Quit Claude Code, then re-run.
- **Two Claude configs.** If you launch Claude Code with a custom `CLAUDE_CONFIG_DIR`, that is a
  separate MCP registry: run `claude mcp add` once in each.

## Upgrading the authoring backend

`npm install n8n-mcp@<version>`, then `node selftest.mjs --offline` and `node selftest.mjs`. The authoring
backend runs as its own child process, so it may bring its own copy of `@modelcontextprotocol/sdk`; that does
not clash with the server's copy. Watch for removed tools or new required fields in the self-test output.

## Credits and license

MIT (see `LICENSE`). The authoring backend is [`czlonkowski/n8n-mcp`](https://github.com/czlonkowski/n8n-mcp)
(MIT), installed from npm, not bundled.
