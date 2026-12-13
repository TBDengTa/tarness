# @tarness/bridge

把工作台协议（`@tarness/studio-protocol`）映射到 Tarness 内核（`deepseek-harness` / `@tarness/dsh-*`）的桥接层。P2 已实现"会话 + 流式对话 + 工具卡片"最小闭环。

## 模块

| 文件 | 职责 |
|---|---|
| `src/kernel-port.ts` | 内核接缝：`KernelIdentity` / `ensureSession` / `prompt(sink)` / `close`。不 import 内核包 |
| `src/capabilities.ts` | hello 里的能力清单与命令清单（含明确 `unavailable` 的缺口） |
| `src/session-hub.ts` | 会话状态机：epoch、eventSeq、stateVersion、收据、快照、transcript、脱敏 |
| `src/studio-server.ts` | 帧服务器：解码、hello 握手与证明、按 kind 分派、写帧 |
| `src/sdk-kernel-port.ts` | 内核适配器：`session.event` → studio 会话事件（含工具卡片） |
| `src/host.ts` | 监听端点：`serveStudioBridge({ path, token, kernel })` |

## 契约映射

| studio-protocol 契约 | 内核侧实现 | 状态 |
|---|---|---|
| 会话生命周期 | `KernelPort.ensureSession` → `harness.session(id)` | P2 |
| 模型流式输出 | `SessionEventMapper` 回放 step stream 为 delta | P2 |
| 工具卡片 | `tool/call` / `tool/result` → tool.started / tool.completed | P2 |
| 会话快照 | `runtime.snapshot` → `studio.snapshot` | P2 |
| 历史 | `session.transcript.read`（进程内投影） | P2 |
| 子 Agent 面板 | 子会话帧映射 | P3 |
| Git/Worktree、文件 Diff | shell / fs 通道 | P3 |
| 技能/计划/待办、调度 | 面板数据适配器 | P3 |
| steer / abort / fork | 内核 SDK 暂无接口 | 未实现（hello 标 unavailable） |

## 测试

```bash
pnpm --filter @tarness/bridge test
```
