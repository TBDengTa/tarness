---
description: "内置数据库 MCP server，提供 SQL 审查、建表 DDL 生成与方言参考（tarness_db_ 工具）。"
kind: "package-reference"
---

# @tarness/dsh-mcp-server-database

## 概要

向外部引擎提供离线数据库工具：`tarness_db_list_dialects`、`tarness_db_generate_ddl`、`tarness_db_review_sql`。不连接真实数据库，输出确定性 JSON。

## 使用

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

## 已知限制

- SQL 审查是静态启发式，不能替代真实数据库上的 `EXPLAIN`。
- 不提供数据库连接、结构读取或迁移执行。