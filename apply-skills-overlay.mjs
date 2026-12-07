#!/usr/bin/env node
/**
 * Apply the LOCAL FUSION OVERLAY to an installed copy of
 * using-n8n-mcp-skills/SKILL.md.
 *
 * Upstream n8n-skills is written for PLAIN cz, so it (a) asserts there is no
 * `execute_workflow` tool and (b) documents none of the official n8n cloud MCP
 * tools. Both are wrong under n8n-fusion-mcp. This patch is idempotent: it
 * bails out if the overlay marker is already present, so re-running after an
 * upstream pack upgrade is safe.
 */
import fs from 'node:fs';

const MARKER = '<!-- LOCAL FUSION OVERLAY';

const WRONG =
  '- `n8n_executions` — list/inspect executions. **There is no `execute_workflow` tool.**';

const RIGHT = `- \`n8n_executions\` — list/inspect executions.
- \`execute_workflow\` — **(fusion, cloud backend)** actually runs a deployed workflow. Upstream says this tool does not exist; under n8n-fusion-mcp it does. Real nodes fire — ask the user before running when side effects exist.`;

const OVERLAY = `
${MARKER} — re-apply after every upstream n8n-skills upgrade -->

## LOCAL FUSION OVERLAY — this server is not plain cz

You are talking to **n8n-fusion-mcp**, which fuses two backends behind one toolset:
the community \`czlonkowski/n8n-mcp\` (authoring: build / validate / diff, offline node
docs, templates) **and** the official **n8n cloud MCP** (runtime, lifecycle, grounding).

Everything above is written for plain cz and is correct for the cz half. The
following tools also exist here and are **not** documented above.

**Run & inspect (cloud)**
- \`execute_workflow\` — execute a deployed workflow. Real nodes fire; confirm first.
- \`test_workflow\` — cloud-side test run (distinct from cz's \`n8n_test_workflow\`).
- \`get_workflow_execution\`, \`search_workflow_executions\` — richer execution retrieval/search than \`n8n_executions\`.
- \`prepare_workflow_pin_data\` — build pinned test data for a workflow.

**Lifecycle & versions (cloud)**
- \`publish_workflow\`, \`unpublish_workflow\`, \`archive_workflow\`.
- \`get_workflow_history\`, \`get_workflow_version\`, \`restore_workflow_version\`.

**Grounding & org structure (cloud)**
- \`explore_node_resources\` — **the highest-value tool here.** Auto-fills the correct
  credential and resource for a node, which removes wiring credentials by hand.
  Reach for it before hand-configuring a node's auth.
- \`get_workflow_best_practices\` — official guidance.
- \`search_projects\`, \`search_folders\`, \`list_workflow_tags\` — resolve \`projectId\` and org structure.

**Data-table columns (cloud, no cz equivalent)**
- \`add_data_table_column\`, \`rename_data_table_column\`, \`delete_data_table_column\` —
  cz's \`n8n_manage_datatable\` cannot alter columns at all, so these are the **only**
  way to evolve a table's schema. They need a \`projectId\` (use \`search_projects\`).

**Routing rule:** cz stays canonical for authoring — keep using \`n8n_update_partial_workflow\`
for edits, and cz's \`validate_workflow\` / \`get_node\` / \`search_nodes\` for node work. The
cloud SDK-code authoring path (\`create_workflow_from_code\`, \`update_workflow\`,
\`get_workflow_sdk_reference\`) is deliberately **not exposed** — one authoring path keeps the loop coherent.

<!-- END LOCAL FUSION OVERLAY -->
`;

let changed = 0;
if (process.argv.length < 3) {
  console.error('usage: node apply-skills-overlay.mjs <path to using-n8n-mcp-skills/SKILL.md>');
  process.exit(2);
}
for (const file of process.argv.slice(2)) {
  let src;
  try {
    src = fs.readFileSync(file, 'utf8');
  } catch {
    console.error(`ERROR: ${file} not found. Install the community n8n-skills pack first (as plain skills, not as a plugin), then pass the installed SKILL.md path.`);
    process.exitCode = 1;
    continue;
  }
  if (src.includes(MARKER)) {
    console.log(`SKIP (already overlaid): ${file}`);
    continue;
  }
  if (!src.includes(WRONG)) {
    console.error(`WARN: expected upstream line not found, overlay may be stale: ${file}`);
  } else {
    src = src.replace(WRONG, RIGHT);
  }

  const anchor = '\n## The protocol, in order';
  if (!src.includes(anchor)) {
    console.error(`ERROR: anchor not found, refusing to patch: ${file}`);
    process.exitCode = 1;
    continue;
  }
  src = src.replace(anchor, `\n${OVERLAY}${anchor}`);
  fs.writeFileSync(file, src);
  console.log(`OVERLAID: ${file}`);
  changed += 1;
}
console.log(`done, ${changed} file(s) patched`);
