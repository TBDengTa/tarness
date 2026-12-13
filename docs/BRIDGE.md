# Tarness Bridge

`@tarness/bridge` 是唯一同时接触两侧 API 的包：把工作台协议（`@tarness/studio-protocol`，源自 OMP Studio）映射到 Tarness 内核（`deepseek-harness` / `@tarness/dsh-*`）。

## 数据流

```
工作台 Host (StudioBridgeClient)
   │  4 字节长度前缀 + header + JSON body（frame-codec）
   ▼
StudioBridgeServer   帧编解码、hello 握手、写帧顺序
   ▼
BridgeSessionHub     会话状态机：eventSeq / stateVersion / 收据 / 快照 / transcript
   ▼
KernelPort ────────▶ 内核（SdkKernelPort：session.prompt + session.event 通知）
```

`KernelPort` 是唯一的接缝，且是**结构化**的：桥接层不 import 任何内核包，因此能在没有内核构建链的环境里编译与测试，内核升级只要 JSON-RPC 表面不变就无需改动桥接源码。

## P2 已实现（最小闭环）

| 能力 | 实现 |
|---|---|
| 握手 | `studio.hello` → `studio.hello.result`，challengeProof = HMAC-SHA256(token, challenge + `\0` + instanceId) → base64url |
| 提示词 | `core.prompt` / `core.followUp` → `KernelPort.prompt`，收据 `accepted` → `completed`/`failed` |
| 流式 | 内核 `session.event` → `conversation.message.started/delta/completed`；纯 delta 只增 `eventSeq`，不增 `stateVersion` |
| 工具卡片 | `tool/call` → `conversation.tool.started`；`tool/result` → `conversation.tool.completed` |
| 会话状态 | `runtime.snapshot` → `studio.snapshot`（含 terminalReceipts、lastEventSeq、两个 manifest 哈希） |
| 历史 | `session.transcript.read`（进程内投影，游标为 base64url `{v:1,skip}`，`CURSOR_STALE` 校验） |
| 脱敏 | `conversationRedactKey` 命中即替换为 `[redacted]`，实时卡片与历史页同一份净化数据 |

`BridgeSessionHub` 的冻结规则：

- `eventSeq` 每帧 +1，严格单调；
- `stateVersion` 仅在持久化/操作可见状态变化时 +1（消息/工具/回合完成、命令生命周期、快照字段）；
- `state.changed` 携带的快照版本必须等于承载它的 envelope。

## P2 明确不做（hello 中标记 unavailable）

`core.steer`、`core.abort`、`session.fork`、`session.drop`、`session.model.set`、`session.thinking.set`、`runtime.pause`、`runtime.resume`、`permissions.mode.set`、`operator.manifest`、`operator.invoke`、`agent.list`、`job.list`。

原因写在 hello 的 `evidence` 里：当前内核 SDK 只暴露 `session/prompt`、`session/query`、`session/resume`、`session/wait`、`shutdown`，没有逐回合 abort、没有中途 steer、没有会话 fork。桥接层选择"声明缺口"而不是伪造能力，工作台据此隐藏死面板。

## 桌面接入状态

桥接层是库 + 监听端点（`serveStudioBridge({ path, token, kernel })`，Windows 为命名管道、macOS/Linux 为 unix socket），桌面侧已有的 `StudioBridgeClient` 可直接对接。`apps/workbench` 目前仍通过 `@tarness/runtime-installer` 启动已安装的运行时二进制，改成"进程内直启内核"属于 P3 的安装器重写，不在 P2 范围。

## 验证

```bash
pnpm --filter @tarness/bridge test     # tsc -p tsconfig.test.json + node --test
pnpm --filter @tarness/bridge typecheck
```

测试覆盖：握手与证明校验、prompt 的 accepted→completed 双收据、事件单调性与 delta 不增版本、工具参数脱敏、transcript 分页、未实现操作 → `CAPABILITY_UNAVAILABLE`、流式中重复 prompt → `BUSY_STREAMING`、真实 unix socket 往返。

## 约束

- 桥接层是唯一允许同时接触两侧 API 的包；工作台与内核不得互相 import。
- omp 特有事件在桥接层降级为通用遥测帧，保持协议向前兼容。
