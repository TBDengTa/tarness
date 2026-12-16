# @tarness/dsh-mcp-server-tarness

## Summary

Exposes Tarness skills, canvas documents, and the Team task board to external engines as a stdio MCP server. Every tool name starts with `tarness_` (`tarness_list_skills`, `tarness_read_skill`, `tarness_list_canvases`, `tarness_read_canvas`, `tarness_list_team_tasks`, `tarness_create_team_task`, `tarness_update_team_task`). Hosts supply a source implementation, or the standalone entrypoint reads `TARNESS_MCP_SKILLS_DIR`, `TARNESS_MCP_CANVASES_DIR`, and `TARNESS_MCP_TEAM_BOARD`.

## Contents

- [Usage](#usage)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Usage

Start the stdio server for an external engine:

```json
{
  "mcpServers": {
    "tarness": {
      "command": "node",
      "args": ["packages/mcp/mcp-server-tarness/lib/stdio.js"],
      "env": {
        "TARNESS_MCP_SKILLS_DIR": "C:/path/to/skills",
        "TARNESS_MCP_CANVASES_DIR": "C:/path/to/canvases",
        "TARNESS_MCP_TEAM_BOARD": "C:/path/to/team-board.json"
      }
    }
  }
}
```

Embedders call `createTarnessMcpServer(sources)` with `createMemorySources()` or `createFileSources()`. Codex engine configs accept the same server entry through `EngineProfile.mcpServers` in `@tarness/dsh-harness-config`.

## Model Experience

### External engine calling `tarness_` tools

The model sees seven tools with JSON schemas and plain JSON text results. Read tools list ids first and return documents by id. Task tools return the created or updated task.

#### What the model sees

Tool definitions announced through MCP `tools/list`, plus JSON text content in each `tools/call` result.

#### Token effect

Only tool definitions and requested tool results enter the external engine's context; listings are small unless skill bodies or canvas documents are large.

#### KV Cache effect

Stable tool ordering keeps the tool definitions prefix cacheable. Task and canvas results change with data, so they invalidate only the suffix after the definitions.

## Known Limitations and Deferred Work

- The file-backed Team board is a single JSON file without cross-process locking; concurrent writers can overwrite each other.
- Canvas access is read-only in this version.
- Skills are discovered one directory level deep (`<id>/SKILL.md` or `<id>.md`).