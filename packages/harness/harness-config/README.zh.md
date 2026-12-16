---
description: "引擎配置翻译：把一条统一模型配置渲染成各家外部引擎读取的配置文件或环境变量，凭据只传引用。"
kind: "package-reference"
---

# @tarness/dsh-harness-config

[English](README.md) | 中文

## 概述

一条 provider 记录——协议、base_url、凭据变量、模型——会被渲染成各家外部引擎读取的配置。Codex 得到 `config.toml`，OpenCode 得到 `opencode.json`，Claude 得到环境变量，Kimi Code 得到 `config.toml`（`default_model`、`[providers.*]`、`[models.*]`），MiniMax Code 及其余引擎通过调用方提供的模板渲染（MiniMax 未提供模板时会显式拒绝）。

凭据永远不出现在输出里：文件只写环境变量名，真正的值由宿主在启动时注入。每个引擎还会分配独立的 home 目录，绝不读取用户自己的 `~/.codex` 或 `~/.kimi-code`。Codex 配置支持通过 `EngineProfile.mcpServers` 写入 `[mcp_servers.<name>]` 表（`command`、`args`、`env`），用于在启动时挂接 Tarness MCP server；其他引擎的 MCP 格式暂未渲染。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

## 使用本包

```ts
import { renderEngineConfig, isolatedEngineHome, engineHomeVariable } from '@tarness/dsh-harness-config'

const profile = {
  engine: 'codex',
  providerId: 'my-relay',
  displayName: '我的中转站',
  protocol: 'openai' as const,
  baseUrl: 'https://relay.example.com/v1',
  apiKeyEnv: 'TARNESS_ENGINE_KEY',
  model: 'gpt-5-codex',
}

const rendered = renderEngineConfig(profile)
// { kind: 'file', path: 'config.toml', contents: '...', format: 'toml' }

const home = isolatedEngineHome('/data/engines', 'codex', 'my-relay')
// /data/engines/codex/my-relay
const homeVar = engineHomeVariable('codex')
// CODEX_HOME
```

### 渲染目标

| 引擎 | 输出 | 凭据处理 |
|---|---|---|
| `codex` | `config.toml` 的 `model_providers.<id>` | `env_key = "<apiKeyEnv>"` |
| `opencode` | `opencode.json` + `@ai-sdk/openai-compatible` | `"apiKey": "{env:<apiKeyEnv>}"` |
| `claude` | 环境变量：`ANTHROPIC_BASE_URL`、`ANTHROPIC_MODEL` | `secretFrom: { target: ANTHROPIC_AUTH_TOKEN }` |
| `kimi` | `config.toml`：`default_model`、`[providers.<id>]`（`type`、`base_url`、`api_key_env`）、`[models.<alias>]`（`max_context_size`） | `api_key_env = "<apiKeyEnv>"`；必须提供 `maxContextSize` |
| `minimax` | 调用方模板，否则返回说明 `mcode provider add` 的 `unsupported` | 模板中的 `{{apiKeyEnv}}` 占位符 |
| 其他 | 调用方模板，写到指定路径 | `{{apiKeyEnv}}` 占位符 |

home 变量：`CODEX_HOME`、`CLAUDE_CONFIG_DIR`、`KIMI_CODE_HOME`（Kimi Code CLI 官方）、`MINIMAX_DATA_DIR`（MiniMax Code CLI 官方；旧兼容回退 `MAVIS_DATA_DIR`）、`OPENCODE_CONFIG_DIR`。

### 模板占位符

`{{providerId}}`、`{{displayName}}`、`{{baseUrl}}`、`{{model}}`、`{{apiKeyEnv}}`、`{{wireApi}}`。未知占位符原样保留而不是清空，写错了在渲染结果里一眼能看见。

## 理解实现

### 设计理念

- **凭据只传引用**：没有任何渲染器接受密钥，也就不可能泄漏密钥。
- **隔离 home**：每个引擎配置都拿到独立目录和独立的 home 变量，会话不会碰到用户个人的 CLI 配置。
- **显式拒绝**：既没有渲染器也没有模板的引擎返回 `unsupported` 并说明原因，而不是猜一个格式。
- **最小 TOML 输出**：写入的字段集合是封闭的，因此直接测试转义，而不是引入解析器。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/types.ts`](src/types.ts) | `EngineProfile` 与三种渲染结果 |
| [`src/toml.ts`](src/toml.ts) | 字符串与键转义、Codex TOML |
| [`src/render.ts`](src/render.ts) | 引擎分发、OpenCode JSON、Claude 环境、模板 |
| [`src/home.ts`](src/home.ts) | 隔离目录构造与 home 变量 |
| [`src/index.ts`](src/index.ts) | 门面导出 |

## 模型体验

### 引擎内的 provider 身份

#### What the model sees

本包不向模型发送任何内容。它写出的是引擎启动时读取的端点与模型名，因此模型的提示、工具与指令不受影响。

#### Token effect

没有。配置由引擎进程读取一次，不向任何请求追加文本。

#### KV Cache effect

没有。翻译发生在会话建立之前，从不触碰请求内容。

## 已知限制与延期工作

- **MiniMax 暂无文件渲染器**：`mcode` 通过 `mcode provider add`（凭据来自 `MCODE_PROVIDER_API_KEY`）注册自定义 Provider，官方只公开了 `<data-dir>/config.yaml` 的运行时默认值，落盘的 Provider 存储格式无法核实，因此不猜测，需提供模板。
- **Kimi 必须给出上下文窗口**：Kimi Code 的 `max_context_size` 为必填项，记录缺少 `maxContextSize` 时回退模板或显式拒绝。
- **不负责写入**：本包只返回内容与路径，不创建文件、不启动进程；持久化与清理归宿主。
- **渲染后不校验格式**：模板仍可能产出非法 TOML 或 JSON，本包不会拦截。
- **一次只渲染一个 provider**：多 provider 合入同一文件需要的合并步骤尚未实现。