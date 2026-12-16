---
description: "Built-in API debugging MCP server exposing OpenAPI generation, schema mocks, request snippets, and endpoint review under tarness_api_ tools."
kind: "package-reference"
---

# @tarness/dsh-mcp-server-api

## Summary

Exposes offline API design and debugging helpers to external engines: `tarness_api_generate_openapi`, `tarness_api_generate_mock`, `tarness_api_request_snippet`, and `tarness_api_review_design`.

## Usage

```json
{
  "mcpServers": {
    "tarness-api": {
      "command": "node",
      "args": ["packages/mcp/mcp-server-api/lib/stdio.js"]
    }
  }
}
```

## Model Experience

Tools take JSON arguments and return JSON text (snippets are returned as strings). Mock generation is deterministic for a given seed and schema.

## Known Limitations and Deferred Work

- Does not send real HTTP requests or store secrets; it only builds snippets.
- OpenAPI generation covers a practical subset of 3.1 fields, not every advanced construct.