#!/usr/bin/env node
/**
 * n8n-fusion-mcp
 *
 * A single stdio MCP server that fronts TWO upstream MCP backends and
 * re-exposes a curated, de-duplicated toolset:
 *
 *   - Backend A ("cz")    : czlonkowski n8n-mcp via stdio (canonical for
 *                           build / validate / diff / authoring).
 *   - Backend B ("cloud") : official n8n cloud MCP via Streamable HTTP
 *                           (falls back to SSE), for execution / runtime
 *                           features that cz does not cover.
 *
 * Routing rules:
 *   - Every cz tool is exposed and routed to cz (cz is canonical).
 *   - Cloud tools are exposed EXCEPT an explicit exclude set (duplicates /
 *     inferior / competing authoring path).
 *   - On any remaining name collision, cz wins (the cloud tool is skipped).
 *
 * CRITICAL: stdout is the MCP protocol channel. NEVER write to stdout for
 * diagnostics. All logging goes to stderr via console.error. Secrets are
 * never logged.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import dns from 'node:dns';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Everything this server needs (.env, the cz backend in node_modules) lives
// next to this file. Resolve from the script's own location so the checkout
// works from any path, on any machine, regardless of the host's cwd.
const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Network hardening
// ---------------------------------------------------------------------------
// Some hosts (and constrained/dual-stack networks) advertise AAAA records
// whose IPv6 path silently blackholes, causing the global fetch (undici) used
// by the HTTP/SSE client transports to hang until UND_ERR_CONNECT_TIMEOUT.
// Prefer IPv4 and shorten the Happy-Eyeballs attempt timeout so the IPv4
// connection wins quickly. Happy-Eyeballs stays enabled, so IPv6-only hosts
// still work.
try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  /* older runtimes: ignore */
}
try {
  if (net.setDefaultAutoSelectFamilyAttemptTimeout) {
    net.setDefaultAutoSelectFamilyAttemptTimeout(500);
  }
} catch {
  /* ignore */
}

// ---------------------------------------------------------------------------
// Credentials: .env next to this script is the source of truth
// ---------------------------------------------------------------------------
// The n8n creds MAY also be set in ~/.claude.json under mcpServers["n8n-mcp"].env,
// but Claude Code rewrites that file constantly (session state) and a stale
// in-memory flush on exit can silently revert a hand-edited key. So we keep the
// canonical copy in ./.env, which nothing else writes, and let it WIN over the
// inherited process.env. Rotate a key here and every future session picks it up.
// Zero-dependency parser: KEY=VALUE lines, # comments, optional surrounding
// quotes. Secrets are never logged - only key NAMES.
//
// PROFILES. One checkout can serve several n8n instances by loading a different
// credential file per registration:
//
//   node n8n-fusion-mcp.mjs --profile selfhosted  ->  .env.selfhosted
//   node n8n-fusion-mcp.mjs                       ->  .env
//   node n8n-fusion-mcp.mjs --no-env-file         ->  inherited env only
//                                                    (used by the offline smoke test)
//
// This exists because an MCP host registry is per-config-dir: plain `claude`
// and a `CLAUDE_CONFIG_DIR=...` launcher keep SEPARATE registries, so each can
// register the same script with a different --profile and target a different
// instance. The profile can also come from N8N_FUSION_PROFILE; the CLI flag
// wins. An explicitly requested profile whose file is missing falls back to
// .env with a loud warning rather than silently running against the wrong
// instance's inherited env.
function resolveProfile(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--profile' && argv[i + 1]) return argv[i + 1];
    if (a.startsWith('--profile=')) return a.slice('--profile='.length);
  }
  return process.env.N8N_FUSION_PROFILE || '';
}

(() => {
  if (process.argv.includes('--no-env-file')) {
    log('--no-env-file: skipping env files, using inherited env only');
    return;
  }
  const profile = resolveProfile(process.argv.slice(2));
  // Reject path separators: a profile names a sibling file, never a traversal.
  if (profile && /[/\\]/.test(profile)) {
    log(`ERROR: invalid profile name ${JSON.stringify(profile)}; falling back to .env`);
  }
  const safeProfile = profile && !/[/\\]/.test(profile) ? profile : '';
  const candidates = safeProfile ? [`.env.${safeProfile}`, '.env'] : ['.env'];

  let raw;
  let chosen;
  for (const name of candidates) {
    try {
      raw = fs.readFileSync(new URL(name, import.meta.url), 'utf8');
      chosen = name;
      break;
    } catch {
      /* try next */
    }
  }
  if (chosen === undefined) {
    log(`no env file found (looked for: ${candidates.join(', ')}); using inherited env only`);
    return; // fall back entirely to inherited process.env
  }
  if (safeProfile && chosen === '.env') {
    log(`WARNING: profile "${safeProfile}" requested but .env.${safeProfile} not found; fell back to .env`);
  }
  log(`profile=${safeProfile || '(default)'} env file=${chosen}`);
  const applied = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!key) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (value.length >= 2 && /^(".*"|'.*')$/s.test(value)) value = value.slice(1, -1);
    // An unfilled template value ({{...}}) or an empty one counts as "not set".
    if (!value || value.includes('{{')) continue;
    process.env[key] = value;
    applied.push(key);
  }
  if (applied.length) log(`${chosen} applied (overrides inherited env):`, applied.join(', '));
  // Log the resolved target HOST (never the keys) so "which instance is this
  // session actually talking to?" is answerable from the MCP host's stderr.
  const hostOf = (u) => {
    try {
      return new URL(u).host;
    } catch {
      return '(unset)';
    }
  };
  log(
    `target: api=${hostOf(process.env.N8N_API_URL)} cloud=${hostOf(process.env.N8N_CLOUD_MCP_URL)}`,
  );
})();

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

// Spawn the cz backend with the SAME node binary that is running this file
// rather than bare 'node'. MCP hosts are often launched from a GUI with a
// minimal PATH, where 'node' may not resolve at all.
const CZ_COMMAND = process.execPath;
// `dns.setDefaultResultOrder('ipv4first')` above only affects THIS process. The
// cz backend is a separate node process and does not inherit it, so it needs
// the flag on its own command line (node flags must precede the script path).
//
// This is not a nicety. cz's SSRF protection resolves the API host with a bare
// `dns.lookup()`, takes the FIRST address, and PINS it into the http/https
// agents — there is no Happy-Eyeballs fallback to the other family. So on a
// host whose AAAA record blackholes (e.g. a self-hosted n8n behind a broken
// IPv6 path), cz pins the dead IPv6 address and every single n8n_* call fails
// with NO_RESPONSE, while curl and plain `fetch` still succeed by falling back
// to IPv4. Pinning the IPv4 result instead makes those hosts work, and is a
// no-op for hosts that already resolve IPv4-first.
const CZ_ARGS = [
  '--dns-result-order=ipv4first',
  path.join(HERE, 'node_modules', 'n8n-mcp', 'dist', 'mcp', 'stdio-wrapper.js'),
];

/**
 * Cloud tools to exclude from the merged toolset: duplicates, inferior
 * variants, or competing authoring paths that cz already covers better.
 */
const CLOUD_EXCLUDE = new Set([
  // Node discovery / validation: cz owns these. cz validates against its own
  // node DB (1300+ community nodes) with profiles, and its 2.63.0 audit cut
  // template false-positives from 77% to 39%.
  'search_nodes',
  'validate_workflow',
  'validate_node_config',
  'get_node_types',

  // Competing authoring path. cz authors via workflow JSON + 18 surgical diff
  // operations; the cloud SDK-code path needs SDK-reference round-trips and
  // can't do targeted edits. One authoring path keeps the build loop coherent.
  'get_sdk_reference', // older instance versions
  'get_workflow_sdk_reference', // current name of the same tool
  'create_workflow_from_code',
  'update_workflow',

  // Read paths cz covers with more control (filtered/minimal modes, usage info).
  'search_workflows',
  'get_workflow_details',
  'list_credentials',

  // Data TABLE + ROW ops: cz's n8n_manage_datatable covers these and adds
  // filters, upsert, sort, search and dryRun previews.
  'create_data_table',
  'search_data_tables',
  'add_data_table_rows',
  'rename_data_table',

  // NOTE: the three data-table COLUMN tools are deliberately NOT excluded.
  // cz's n8n_manage_datatable cannot alter columns at all ("column
  // modifications not supported via API" — updateTable renames the table
  // only), so add/rename/delete_data_table_column are the only way to evolve a
  // table's schema. They collide with nothing in cz and need a projectId,
  // which search_projects (cloud, included) resolves.
]);

// ---------------------------------------------------------------------------
// Logging helpers (stderr only)
// ---------------------------------------------------------------------------

function log(...args) {
  console.error('[fusion]', ...args);
}

// ---------------------------------------------------------------------------
// Backend connection
// ---------------------------------------------------------------------------

/**
 * Connect the cz (stdio) backend. Returns a connected Client or null.
 */
async function connectCz() {
  try {
    const transport = new StdioClientTransport({
      command: CZ_COMMAND,
      args: CZ_ARGS,
      // Pass through what the child needs (PATH, SystemRoot, the n8n
      // public-API creds already in process.env) but strip the cloud-only
      // secret it never uses.
      env: (() => {
        const childEnv = {
          ...process.env,
          MCP_MODE: 'stdio',
          LOG_LEVEL: 'error',
          DISABLE_CONSOLE_OUTPUT: 'true',
        };
        delete childEnv.N8N_CLOUD_MCP_URL;
        delete childEnv.N8N_CLOUD_MCP_TOKEN;
        return childEnv;
      })(),
    });
    const client = new Client(
      { name: 'n8n-fusion-cz-client', version: '1.0.0' },
      { capabilities: {} },
    );
    await client.connect(transport);
    log('connected to cz backend (stdio)');
    return client;
  } catch (err) {
    log('FAILED to connect cz backend:', String(err && err.message ? err.message : err));
    return null;
  }
}

/**
 * Connect the cloud backend. Tries Streamable HTTP first, then falls back to
 * SSE. Returns a connected Client or null.
 */
async function connectCloud() {
  const url = process.env.N8N_CLOUD_MCP_URL;
  const token = process.env.N8N_CLOUD_MCP_TOKEN;

  if (!url) {
    log('cloud backend disabled: N8N_CLOUD_MCP_URL not set');
    return null;
  }

  const headers = token ? { Authorization: 'Bearer ' + token } : {};

  // Attempt 1: Streamable HTTP, with a few retries. Transient DNS / IPv6 /
  // network blips (some hosts advertise a blackholing IPv6 path) can make the
  // first fetch fail; a short backoff rides through them before we fall back.
  const MAX_HTTP_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_HTTP_ATTEMPTS; attempt += 1) {
    let httpTransport;
    try {
      httpTransport = new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers },
      });
      const client = new Client(
        { name: 'n8n-fusion-cloud-client', version: '1.0.0' },
        { capabilities: {} },
      );
      await client.connect(httpTransport);
      log(
        'connected to cloud backend (streamable http)' +
          (attempt > 1 ? ' on attempt ' + attempt : ''),
      );
      return client;
    } catch (err) {
      log(
        `streamable http connect attempt ${attempt}/${MAX_HTTP_ATTEMPTS} failed:`,
        String(err && err.message ? err.message : err),
      );
      // Close the half-open transport before retrying / falling back.
      if (httpTransport) {
        try {
          await httpTransport.close();
        } catch {
          /* ignore */
        }
      }
      if (attempt < MAX_HTTP_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, 500 * attempt));
      }
    }
  }

  // Attempt 2: SSE fallback
  try {
    const transport = new SSEClientTransport(new URL(url), {
      requestInit: { headers },
      eventSourceInit: {
        fetch: (input, init) =>
          fetch(input, { ...init, headers: { ...(init?.headers || {}), ...headers } }),
      },
    });
    const client = new Client(
      { name: 'n8n-fusion-cloud-client', version: '1.0.0' },
      { capabilities: {} },
    );
    await client.connect(transport);
    log('connected to cloud backend (sse fallback)');
    return client;
  } catch (err) {
    log('FAILED to connect cloud backend (sse):', String(err && err.message ? err.message : err));
    return null;
  }
}

/**
 * Safely list tools from a connected backend. Returns [] on any error.
 */
async function safeListTools(client, label) {
  if (!client) return [];
  try {
    const res = await client.listTools();
    const tools = (res && res.tools) || [];
    log(`listed ${tools.length} tools from ${label}`);
    return tools;
  } catch (err) {
    log(`FAILED to list tools from ${label}:`, String(err && err.message ? err.message : err));
    return [];
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  // 1. Connect both backends concurrently; either may fail independently.
  const [cz, cloud] = await Promise.all([connectCz(), connectCloud()]);

  if (!cz && !cloud) {
    log('WARNING: no backends connected; serving an empty toolset');
  }

  // 2. List tools from each connected backend.
  const [czTools, cloudTools] = await Promise.all([
    safeListTools(cz, 'cz'),
    safeListTools(cloud, 'cloud'),
  ]);

  // 3. Build routing map (name -> backend client) and merged tool defs.
  //    Definitions are kept VERBATIM so upstream schemas still validate.
  const routes = new Map(); // name -> { client, origin }
  const mergedToolDefs = [];

  // cz is canonical: include every cz tool.
  for (const tool of czTools) {
    if (routes.has(tool.name)) continue; // defensive: dupe within cz
    routes.set(tool.name, { client: cz, origin: 'cz' });
    mergedToolDefs.push(tool);
  }

  // cloud: include all except the exclude set; cz wins on collision.
  let cloudIncluded = 0;
  for (const tool of cloudTools) {
    if (CLOUD_EXCLUDE.has(tool.name)) continue; // excluded duplicate/inferior
    if (routes.has(tool.name)) continue; // name collision -> prefer cz
    routes.set(tool.name, { client: cloud, origin: 'cloud' });
    mergedToolDefs.push(tool);
    cloudIncluded += 1;
  }

  log(
    `merged toolset: ${mergedToolDefs.length} tools ` +
      `(cz=${czTools.length}, cloud included=${cloudIncluded})`,
  );

  // 4. Build the fusion server.
  const server = new Server(
    { name: 'n8n-mcp', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: mergedToolDefs };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const route = routes.get(name);

    if (!route || !route.client) {
      return {
        content: [{ type: 'text', text: `[fusion] unknown tool: ${name}` }],
        isError: true,
      };
    }

    try {
      // Forward verbatim and return the upstream result unchanged
      // (preserving content + isError).
      const result = await route.client.callTool({
        name,
        arguments: args || {},
      });
      return result;
    } catch (err) {
      return {
        content: [{ type: 'text', text: '[fusion] upstream error: ' + String(err) }],
        isError: true,
      };
    }
  });

  // 5. Clean shutdown: close the upstream clients (this also kills the cz
  //    child process, so we don't orphan it) then exit. We deliberately do
  //    NOT call server.close() here: when the trigger is the stdio transport
  //    itself closing (stdin EOF — the usual host stop path, especially on
  //    Windows where SIGTERM is unreliable), re-closing it double-closes the
  //    stdin handle and libuv aborts. Letting the process exit tears the
  //    server down cleanly.
  let shuttingDown = false;
  const shutdown = async (reason) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`shutting down (${reason})`);
    await Promise.allSettled([
      cz ? cz.close() : Promise.resolve(),
      cloud ? cloud.close() : Promise.resolve(),
    ]);
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  // Fires on stdin EOF / host disconnect — covers the Windows stop path.
  server.onclose = () => shutdown('transport-close');

  // 6. Serve over stdio.
  await server.connect(new StdioServerTransport());
  log('fusion server ready on stdio');
}

main().catch((err) => {
  log('FATAL:', String(err && err.stack ? err.stack : err));
  process.exit(1);
});
