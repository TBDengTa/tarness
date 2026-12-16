---
description: "内置设计 MCP server，提供 WCAG 对比度检查、色板生成、字号比例与 token 校验（tarness_design_ 工具）。"
kind: "package-reference"
---

# @tarness/dsh-mcp-server-design

## 概要

向外部引擎提供确定性设计工具：`tarness_design_check_contrast`、`tarness_design_generate_palette`、`tarness_design_type_scale`、`tarness_design_validate_tokens`。

## 使用

```json
{
  "mcpServers": {
    "tarness-design": {
      "command": "node",
      "args": ["packages/mcp/mcp-server-design/lib/stdio.js"]
    }
  }
}
```

## 已知限制

- 颜色仅支持十六进制输入，不计算透明度叠加。
- 色板明度使用固定档位，不是 OKLCH 感知均匀调色。