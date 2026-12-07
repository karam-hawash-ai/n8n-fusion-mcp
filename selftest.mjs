#!/usr/bin/env node
/**
 * selftest.mjs — acceptance test for n8n-fusion-mcp.
 *
 * Two modes:
 *
 *   node selftest.mjs --offline
 *       No n8n instance, no keys. Starts the server with --no-env-file and an
 *       environment stripped of every N8N_* variable, so only the local
 *       authoring backend (czlonkowski n8n-mcp, offline node database) runs.
 *       Checks the toolset and validates the bundled sample workflow.
 *       This is the smoke test a fresh install runs first.
 *
 *   node selftest.mjs [--profile <name>]
 *       Full test against your instance. Reads .env (or .env.<name>) exactly
 *       like the MCP host does. Checks the merged toolset and makes one
 *       READ-ONLY call into each backend that is configured.
 *
 * Nothing here creates, changes, executes or deletes a workflow.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, 'n8n-fusion-mcp.mjs');
const SAMPLE = path.join(HERE, 'scripts', 'sample-workflow.json');

const argv = process.argv.slice(2);
const OFFLINE = argv.includes('--offline');
const serverFlags = argv.filter((a) => a !== '--offline');

// Tools that must never be exposed (competing authoring path / retired).
const EXCLUDED = [
  'validate_node_config',
  'get_sdk_reference',
  'get_workflow_sdk_reference',
  'create_workflow_from_code',
  'update_workflow',
  'n8n_generate_workflow',
];
// Always present: the offline authoring half.
const REQUIRED_OFFLINE = ['search_nodes', 'get_node', 'validate_workflow', 'validate_node'];
// Present when the public API key is configured.
const REQUIRED_API = ['n8n_update_partial_workflow', 'n8n_health_check', 'n8n_manage_datatable'];
// Present when the instance MCP is configured.
const REQUIRED_CLOUD = [
  'explore_node_resources',
  'execute_workflow',
  'add_data_table_column',
  'rename_data_table_column',
  'delete_data_table_column',
  'prepare_workflow_pin_data',
  'test_workflow',
  'list_workflow_tags',
];

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
}

function childEnv() {
  const env = { ...process.env };
  if (OFFLINE) {
    // Drop every instance setting, but keep the privacy switch if the user set it.
    for (const k of Object.keys(env)) if (k.startsWith('N8N_') && k !== 'N8N_MCP_TELEMETRY_DISABLED') delete env[k];
  }
  return env;
}

// Which backends did the user configure? Read the same env file the server will load (same profile rules),
// on top of the inherited environment. Unfilled {{...}} values count as not set.
function configured() {
  const vals = { ...process.env };
  let profile = process.env.N8N_FUSION_PROFILE || '';
  for (let i = 0; i < serverFlags.length; i += 1) {
    if (serverFlags[i] === '--profile' && serverFlags[i + 1]) profile = serverFlags[i + 1];
    else if (serverFlags[i].startsWith('--profile=')) profile = serverFlags[i].slice(10);
  }
  const names = profile && !/[/\\]/.test(profile) ? [`.env.${profile}`, '.env'] : ['.env'];
  for (const name of names) {
    let raw;
    try { raw = fs.readFileSync(path.join(HERE, name), 'utf8'); } catch { continue; }
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      const eq = t.indexOf('=');
      if (!t || t.startsWith('#') || eq < 1) continue;
      let v = t.slice(eq + 1).trim();
      if (/^(".*"|'.*')$/s.test(v)) v = v.slice(1, -1);
      if (v && !v.includes('{{')) vals[t.slice(0, eq).trim()] = v;
    }
    break;
  }
  const set = (k) => !!vals[k] && !String(vals[k]).includes('{{');
  return { api: set('N8N_API_URL') && set('N8N_API_KEY'), cloud: set('N8N_CLOUD_MCP_URL') };
}

async function main() {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER, ...(OFFLINE ? ['--no-env-file'] : serverFlags)],
    env: childEnv(),
    stderr: 'inherit',
  });
  const client = new Client({ name: 'fusion-selftest', version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport);

  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  console.log('---');
  console.log(`mode: ${OFFLINE ? 'offline (no instance, no keys)' : 'full'}`);
  console.log(`total tools: ${names.length}`);

  const hasApi = names.includes('n8n_health_check');
  const hasCloud = names.includes('explore_node_resources');

  check('toolset not empty', names.length > 5, `total=${names.length}`);
  for (const r of REQUIRED_OFFLINE) check(`contains ${r}`, names.includes(r));

  const seen = new Set();
  const dupes = names.filter((n) => (seen.has(n) ? true : (seen.add(n), false)));
  check('no duplicate names', dupes.length === 0, dupes.join(','));

  const present = EXCLUDED.filter((n) => names.includes(n));
  check('excluded names absent', present.length === 0, present.join(','));

  // Offline call 1: node search against the bundled node database.
  try {
    const res = await client.callTool({ name: 'search_nodes', arguments: { query: 'webhook', limit: 3 } });
    const text = (res.content || []).map((c) => c.text || '').join('');
    check('search_nodes("webhook") works offline', !res.isError && /webhook/i.test(text));
  } catch (err) {
    check('search_nodes("webhook") works offline', false, String(err));
  }

  // Offline call 2: validate the bundled neutral sample workflow.
  try {
    const workflow = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
    const res = await client.callTool({ name: 'validate_workflow', arguments: { workflow } });
    const text = (res.content || []).map((c) => c.text || '').join('');
    let valid = false;
    try {
      valid = JSON.parse(text).valid === true;
    } catch {
      valid = /"valid"\s*:\s*true/.test(text);
    }
    check('validate_workflow(sample) is valid', !res.isError && valid, valid ? '' : text.slice(0, 300));
  } catch (err) {
    check('validate_workflow(sample) is valid', false, String(err));
  }

  if (!OFFLINE) {
    const want = configured();
    if (want.api) {
      check('public API backend serving (N8N_API_URL + N8N_API_KEY)', hasApi,
        hasApi ? '' : 'n8n_* management tools missing: check N8N_API_URL / N8N_API_KEY');
    } else {
      console.log('SKIP  public API backend: N8N_API_URL / N8N_API_KEY not set');
    }
    if (want.cloud) {
      check('instance MCP backend connected (N8N_CLOUD_MCP_URL + token)', hasCloud,
        hasCloud ? '' : 'instance tools missing: check N8N_CLOUD_MCP_URL / N8N_CLOUD_MCP_TOKEN and that instance-level MCP is enabled');
    } else {
      console.log('SKIP  instance MCP backend: N8N_CLOUD_MCP_URL not set');
    }
    if (hasApi) {
      for (const r of REQUIRED_API) check(`contains ${r}`, names.includes(r));
      // The backend reports a failed connection as isError=false with
      // {"success": false, ...}, so read the body, not just the flag.
      const res = await client.callTool({ name: 'n8n_health_check', arguments: {} }).catch((e) => ({ isError: true, e }));
      const text = (res.content || []).map((c) => c.text || '').join('');
      let ok = !res.isError;
      try { if (JSON.parse(text).success === false) ok = false; } catch { /* non-JSON body: keep flag */ }
      check('read-only call n8n_health_check reaches the instance', ok, ok ? '' : text.replace(/\s+/g, ' ').slice(0, 200));
    }
    if (hasCloud) {
      for (const r of REQUIRED_CLOUD) check(`contains ${r}`, names.includes(r));
      const res = await client.callTool({ name: 'list_workflow_tags', arguments: {} }).catch((e) => ({ isError: true, e }));
      check('read-only call list_workflow_tags', !res.isError);
    }
  }

  await client.close().catch(() => {});
  const passed = results.filter((r) => r.ok).length;
  console.log('---');
  console.log(`SUMMARY: ${passed}/${results.length} checks passed`);
  if (passed !== results.length) {
    console.log('RESULT: FAIL');
    process.exit(1);
  }
  console.log('RESULT: PASS');
  process.exit(0);
}

main().catch((err) => {
  console.log('RESULT: FAIL (exception)');
  console.error(err);
  process.exit(1);
});
