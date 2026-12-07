#!/usr/bin/env node
/**
 * call.mjs — exercise one tool through the fusion server, out of band.
 *
 * Usage: node call.mjs <toolName> '<jsonArgs>'
 * Example: node call.mjs n8n_evaluations '{"action":"list_runs"}'
 *
 * Useful for testing a freshly upgraded backend without restarting the MCP
 * host (which keeps its own long-lived fusion process).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Resolve the server next to this script so the checkout is portable.
const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'n8n-fusion-mcp.mjs');

// Pull an optional `--profile X` / `--profile=X` out before positional parsing,
// then hand it to the server so a single tool call can be aimed at whichever
// instance that profile targets.
const argv = process.argv.slice(2);
const serverFlags = [];
const positional = [];
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '--profile' && argv[i + 1]) {
    serverFlags.push('--profile', argv[i + 1]);
    i += 1;
  } else if (argv[i].startsWith('--profile=')) {
    serverFlags.push(argv[i]);
  } else {
    positional.push(argv[i]);
  }
}
const [toolName, rawArgs = '{}'] = positional;
if (!toolName) {
  console.error("usage: node call.mjs [--profile <name>] <toolName> '<jsonArgs>'");
  process.exit(2);
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [SERVER, ...serverFlags],
  env: { ...process.env },
  stderr: 'ignore',
});
const client = new Client({ name: 'fusion-call', version: '1.0.0' }, { capabilities: {} });
await client.connect(transport);

const res = await client.callTool({ name: toolName, arguments: JSON.parse(rawArgs) });
console.log(`isError=${!!res.isError}`);
for (const c of res.content || []) {
  console.log(typeof c.text === 'string' ? c.text.slice(0, 3000) : JSON.stringify(c).slice(0, 3000));
}
await client.close().catch(() => {});
process.exit(res.isError ? 1 : 0);
