---
description: "Codex 引擎驱动：通过 JSON-RPC 驱动 Codex app-server，作为持久的、多轮 Tarness harness，并隔离 CODEX_HOME。"
kind: "package-reference"
---

# @tarness/dsh-harness-codex

[English](README.md) | 中文

## Summary

把 Codex app-server 驱动为持久的、多轮 Tarness harness。驱动通过 JSON-RPC 执行 `initialize`、`thread/start` 与 `turn/start`，跨轮保持同一条线程，并把已验证的 app-server 通知映射为统一的 `HarnessEvent`：助手消息映射为 `chunk`，命令与文件条目映射为 `tool-call` 和 `tool-result`，回合终态映射为 `done` 或 `error`。审批请求按 `never`、`auto`、`ask` 策略应答。提供 provider 档案时，由 `harness-config` 把 Codex TOML 渲染进隔离的 `CODEX_HOME`。

## Contents

- [使用本包](#使用本包)
- [实现说明](#实现说明)
- [模型体验](#模型体验)
- [已知限制与延后工作](#已知限制与延后工作)

## 使用本包

### 注册引擎

```ts
import { CodexHarness } from '@tarness/dsh-harness-codex'

const codex = new CodexHarness('codex', {
  family: 'codex',
  command: 'codex',
  args: ['app-server', '--stdio'],
  permission: 'never',
  profile: {
    engine: 'codex',
    providerId: 'relay',
    protocol: 'openai',
    baseUrl: 'https://relay.example.com/v1',
    apiKeyEnv: 'RELAY_API_KEY',
    model: 'gpt-5-codex',
    wireApi: 'responses',
  },
  engineHomeRoot: '/data/engines',
  profileId: 'relay',
})

ctx.harnesses.register(codex)
```

### 驱动会话

```ts
const session = await ctx.harnesses.start('codex', {
  sessionId,
  cwd: workspace,
  provider: 'relay',
  model: 'gpt-5-codex',
})

await session.send({ text: '给 parse.ts 补一个边界测试' })
for await (const event of session.events) {
  if (event.type === 'done' || event.type === 'error') break
}
```

### 事件映射

| app-server 消息 | harness 事件 |
|---|---|
| `item/completed` `agentMessage`（`final_answer`、`partial_answer` 或 null phase） | `chunk` |
| `item/completed` `commandExecution` | `tool-call` + `tool-result` |
| `item/completed` `fileChange` | `tool-call` + `tool-result` |
| `item/commandExecution/requestApproval`、`item/fileChange/requestApproval` | `permission` + 策略决策 |
| `item/permissions/requestApproval` | `permission`（`allow: false`）+ 拒绝 |
| `turn/completed` `completed` / `interrupted` | `done`（`completed` / `aborted`） |
| `turn/completed` `failed`（`contextWindowExceeded`） | `done`（`max-tokens`） |
| `turn/completed` `failed`（其他） | `error`，只带固定分类信息 |

### 权限策略

| 策略 | 应答 |
|---|---|
| `never` | `decline`（列出的决策里同时有 `cancel` 时优先 `cancel`） |
| `auto` | `accept`，否则 `acceptForSession` |
| `ask` | 宿主裁决映射到服务端给出的决策；无应答方时失败关闭为 `decline` |

## 实现说明

### 设计原则

- **持久线程**：每个会话一个 app-server 子进程和一次 `thread/start`；每次 `send` 都在同一线程上提交 `turn/start`。
- **只处理已验证协议**：只处理仓库中已对真实 app-server 验证过的通知与服务端请求；未知通知直接丢弃，不猜测。
- **隔离 home**：从不读取用户自己的 `~/.codex`；有档案时通过 `harness-config` 在 `CODEX_HOME` 中渲染 `config.toml`。
- **不透出引擎原文**：失败的回合只上报固定分类，不透出引擎原始错误消息。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/rpc.ts`](src/rpc.ts) | 基于 NDJSON 的 JSON-RPC 2.0、请求关联、服务端请求 |
| [`src/queue.ts`](src/queue.ts) | 连接回调与迭代的缓冲异步队列 |
| [`src/session.ts`](src/session.ts) | 事件映射、权限策略、取消、释放 |
| [`src/provider.ts`](src/provider.ts) | spawn、握手、线程创建、隔离 home |
| [`src/plugin.ts`](src/plugin.ts) | 发布并配置单个引擎的 Cordis 插件 |
| [`src/index.ts`](src/index.ts) | 对外导出 |

## 模型体验

### Codex 线程会话

#### 模型看到什么

Codex 引擎保留自己的系统提示词、工具与压缩策略。Tarness 通过 `turn/start` 只贡献用户本轮文本；可选指令文本仅在线程第一轮作为前置文本块发送一次。

#### Token 影响

除可选的首轮指令块外没有额外包装文本。提示词组装与工具声明归 Codex app-server 所有。

#### KV 缓存影响

线程跨轮复用，历史回合从不重写，因此同一次会话内 app-server 的前缀保持稳定。

## 已知限制与延后工作

- **不支持续接**：尚未接入 `thread/resume`，`capabilities.resume` 为 false，重启会开新线程。
- **不支持逐轮模型覆盖**：`model` 只在 `thread/start` 设置，`capabilities.modelOverride` 为 false，切换模型会重启引擎。
- **不上报用量**：未映射 token 数字，`capabilities.usage` 保持 false，不做估算。
- **无流式增量**：助手文本在每条完整答案消息到达时整块发出，而不是逐 token 输出。
- **未挂载 MCP**：`capabilities.mcp` 为 false，不向 app-server 传递 MCP server。
