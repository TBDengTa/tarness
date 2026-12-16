---
description: "MCP stdio server，以 tarness_ 前缀工具向外部引擎暴露 Tarness 技能、画布与团队任务板。"
kind: "package-reference"
---

# @tarness/dsh-mcp-server-tarness

## Summary

以 stdio MCP server 的形式向外部引擎暴露 Tarness 技能、画布文档与团队任务板。所有工具统一使用 `tarness_` 前缀（`tarness_list_skills`、`tarness_read_skill`、`tarness_list_canvases`、`tarness_read_canvas`、`tarness_list_team_tasks`、`tarness_create_team_task`、`tarness_update_team_task`）。宿主可注入数据源实现，独立入口读取 `TARNESS_MCP_SKILLS_DIR`、`TARNESS_MCP_CANVASES_DIR`、`TARNESS_MCP_TEAM_BOARD` 环境变量。

## Contents

- [用法](#用法)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## 用法

外部引擎配置示例：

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

嵌入方调用 `createTarnessMcpServer(sources)`，可配合 `createMemorySources()` 或 `createFileSources()`。Codex 引擎配置可通过 `@tarness/dsh-harness-config` 的 `EngineProfile.mcpServers` 挂接同一入口。

## Model Experience

### 外部引擎调用 `tarness_` 工具

#### What the model sees

模型看到 7 个带 JSON schema 的工具，结果是纯 JSON 文本。读工具先列 id 再按 id 取文档，任务工具返回创建或更新后的任务。工具定义通过 MCP `tools/list` 公布，每次 `tools/call` 返回 JSON 文本。

#### Token effect

只有工具定义与被请求的结果进入外部引擎上下文；技能正文或画布很大时列表结果仍保持精简。

#### KV Cache effect

稳定的工具顺序让工具定义前缀可缓存；任务与画布结果随数据变化，只影响定义之后的尾部。

## Known Limitations and Deferred Work

- 文件版团队任务板是单个 JSON 文件，没有跨进程锁，并发写入可能互相覆盖。
- 画布目前只读。
- 技能目录只扫描一层（`<id>/SKILL.md` 或 `<id>.md`）。