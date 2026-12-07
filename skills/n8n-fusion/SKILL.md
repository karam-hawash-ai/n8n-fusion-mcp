---
name: n8n-fusion
description: Use whenever you build, edit, test, run, publish or debug an n8n workflow through the n8n-mcp server from the n8n Fusion MCP kit. Says which of its two backends owns each job (authoring vs runtime), which tool to reach for first, and the safety rules for tools that fire real nodes. Use it even for a quick one-off n8n change.
---

# Working with n8n Fusion MCP

The `n8n-mcp` server in this session fuses two backends behind one toolset. Pick tools by job:

| Job | Tool(s) | Backend |
|---|---|---|
| Find a node, read its docs | `search_nodes`, `get_node` | authoring (offline) |
| Check a node config or a whole workflow before saving | `validate_node`, `validate_workflow` | authoring (offline) |
| Start from a template | `search_templates`, `get_template`, `n8n_deploy_template` | authoring |
| Create a workflow | `n8n_create_workflow` | authoring |
| Change a workflow | `n8n_update_partial_workflow` (surgical diff ops), not a full rewrite | authoring |
| Check a saved workflow | `n8n_validate_workflow`, then `n8n_autofix_workflow` for known fixes | authoring |
| Wire credentials / pick the right resource for a node | `explore_node_resources` **first**, before hand-writing auth | runtime |
| Test with fake input, no side effects | `prepare_workflow_pin_data`, then `test_workflow` | runtime |
| Really run a workflow | `execute_workflow` (real nodes fire) | runtime |
| Go live / take offline / retire | `publish_workflow`, `unpublish_workflow`, `archive_workflow` | runtime |
| Undo a bad change | `get_workflow_history`, `get_workflow_version`, `restore_workflow_version` | runtime |
| Inspect runs | `n8n_executions`, `search_workflow_executions`, `get_workflow_execution` | both |
| Data tables: rows | `n8n_manage_datatable` | authoring |
| Data tables: columns | `add_/rename_/delete_data_table_column` (need `projectId` from `search_projects`) | runtime |

## Rules

1. **Validate before you save, and again after.** `validate_workflow` locally, then
   `n8n_validate_workflow` on the saved copy.
2. **Edit with diffs.** `n8n_update_partial_workflow` sends only the change; it is cheaper and does not
   clobber edits made in the n8n editor meanwhile.
3. **Ask before anything with side effects.** `execute_workflow`, `publish_workflow` and a
   `test_workflow` without pinned data call real services (send email, post, charge). Say what will
   happen and get a yes first. Prefer pinned data for tests.
4. **Never put a secret in a node parameter.** Use n8n credentials; `explore_node_resources` finds the
   ones the user already has.
5. **If a tool named in an n8n skill is missing**, the matching backend is not configured. Tell the
   user which value in the kit's `.env` is missing instead of working around it.
