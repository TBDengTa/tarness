---
description: "内置接口调试 MCP server，提供 OpenAPI 生成、Schema mock、请求片段与接口设计审查（tarness_api_ 工具）。"
kind: "package-reference"
---

# @tarness/dsh-mcp-server-api

## 概要

向外部引擎提供离线接口设计与调试工具：`tarness_api_generate_openapi`、`tarness_api_generate_mock`、`tarness_api_request_snippet`、`tarness_api_review_design`。

## 使用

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

## 已知限制

- 不会真正发送 HTTP 请求，也不会保存密钥，只生成调试片段。
- OpenAPI 生成覆盖常用字段子集，不包含所有高级语法。