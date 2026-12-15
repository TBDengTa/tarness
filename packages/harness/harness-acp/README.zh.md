---
description: "ACP 引擎后端：把任意 Agent Client Protocol 引擎变成可持久多轮的 Tarness 引擎，输出标准化事件并按策略应答权限。"
kind: "package-reference"
---

# @tarness/dsh-harness-acp

[English](README.md) | 中文

## 概述

本包把任意 Agent Client Protocol 引擎——Kimi Code、MiniMax Code、OpenCode、Gemini CLI、Qwen Code——变成 Tarness 的引擎。它负责 ACP 握手，把 `session/update` 通知映射成标准化事件，并按策略应答权限请求，同时把决定结果透出给上层。

传输层是零依赖的 NDJSON 实现，进程本身是注入的：同一个 Provider 在生产环境走子进程缝，在测试里用内存流。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

## 使用本包

### 注册一个引擎

```ts
import { AcpHarness } from '@tarness/dsh-harness-acp'

const kimi = new AcpHarness('kimi', {
  family: 'moonshot',
  command: 'kimi',
  args: ['acp'],
  env: { KIMI_BASE_URL: 'https://relay.example.com/v1' },
  permission: 'never',
  spawn: spec => ctx.subprocess.spawn(spec),
  connect: child => connectAcp(child),
})

ctx.harnesses.register(kimi)
```

### 驱动一个会话

```ts
const session = await ctx.harnesses.start('kimi', {
  sessionId,
  cwd: workspace,
  provider: 'relay',
  model: 'kimi-k2',
})

session.send({ text: '给 parse.ts 补一个边界测试' })
for await (const event of session.events) {
  if (event.type === 'done') break
}
```

### 事件映射

| ACP 通知 | 引擎事件 |
|---|---|
| `session/update` `agent_message_chunk` | `chunk` |
| `session/update` `tool_call` | `tool-call` |
| `session/update` `tool_call_update`（completed / failed） | `tool-result` |
| `session/request_permission` | `permission` + 策略应答 |
| `session/prompt` 返回 | `done`，带归一化停止原因 |
| `session/prompt` 拒绝 | `error` |

### 权限策略

| 策略 | 应答 | 是否透出 |
|---|---|---|
| `never` | `cancelled` | 是，`allow: false` |
| `auto` | 第一个 `allow_once` / `allow_always` 选项，没有则 `cancelled` | 是，携带真实决定 |

## 理解实现

### 设计理念

- **传输注入**：Provider 不 import 任何进程 API 或 ACP SDK，`spawn` 与 `connect` 全部来自宿主。
- **握手失败即回收**：`initialize` 或 `session/new` 失败时先杀掉子进程，再让错误抛出。
- **轮次不关闭事件流**：引擎跨轮存活，只有 `dispose` 才终止迭代。
- **未知更新直接丢弃**：思考、计划以及未来新增的更新类型都消费但不臆造事件。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/connection.ts`](src/connection.ts) | 四方法 ACP 缝与方法名 |
| [`src/ndjson.ts`](src/ndjson.ts) | JSON-RPC 2.0 over NDJSON、请求关联、分片重组 |
| [`src/queue.ts`](src/queue.ts) | 连接回调与迭代消费的缓冲队列 |
| [`src/session.ts`](src/session.ts) | 事件映射、权限策略、取消、释放 |
| [`src/provider.ts`](src/provider.ts) | 启动、握手、子进程回收 |
| [`src/index.ts`](src/index.ts) | 门面导出 |

## 模型体验

### 引擎轮次边界

#### What the model sees

引擎自己的系统提示、工具与上下文规则完全不变。Tarness 每轮只通过 `send()` 贡献一个 `session/prompt` 文本块，除此之外不附加任何内容。

#### Token effect

没有 Tarness 附加的 token。提示组装、工具 schema、压缩策略都属于引擎；本会话不会在用户输入外再包一层文字。

#### KV Cache effect

缓存归引擎所有。会话不注入额外系统文本、不改写历史轮次，因此同一会话内引擎的前缀保持稳定。

## 已知限制与延期工作

- **不支持续接**：`session/load` 尚未接入，`capabilities.resume` 为 false，重启会开一个新的 ACP 会话。
- **不上报用量**：当前消费的 ACP 更新里没有 token 数字，`capabilities.usage` 置为 false，而不是编一个估算值。
- **未挂载 MCP**：`session/new` 发送空 `mcpServers`，通过 MCP 暴露 Tarness 工具是下一阶段的集成点。
- **模型由引擎配置决定**：会话不按轮传模型，模型来自配置翻译层写入引擎自身配置的那一条。
