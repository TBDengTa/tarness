---
description: "Built-in database MCP server exposing SQL review, DDL generation, and dialect reference under tarness_db_ tools."
kind: "package-reference"
---

# @tarness/dsh-mcp-server-database

## Summary

Exposes offline database helpers to any MCP-capable engine: `tarness_db_list_dialects`, `tarness_db_generate_ddl`, and `tarness_db_review_sql`. It never connects to a database and gives deterministic JSON results.

## Usage

```json
{
  "mcpServers": {
    "tarness-database": {
      "command": "node",
      "args": ["packages/mcp/mcp-server-database/lib/stdio.js"]
    }
  }
}
```

## Model Experience

Tools have JSON schemas and return JSON text. DDL generation validates identifiers, maps logical types per dialect, and adds design warnings. SQL review catches unbounded UPDATE/DELETE, `SELECT *`, leading wildcard `LIKE`, and similar issues.

## Known Limitations and Deferred Work

- Static review is heuristic and does not replace `EXPLAIN` against a real database.
- No live connection, schema introspection, or migration execution is provided.