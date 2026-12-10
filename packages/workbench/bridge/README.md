# @tarness/bridge

Tarness 桥接层：将工作台协议（`@tarness/studio-protocol`，源自 OMP Studio 的 studio-protocol）映射到 Tarness 内核（Cordis 插件运行时）的 Host/SDK API。

**状态**：P2 阶段实现。当前为占位包。

## 契约映射表（实施蓝图）

| studio-protocol 契约 | 内核侧实现 | 映射方式 |
|---|---|---|
| 会话生命周期（创建/恢复/分支） | `session` / `session-query` | 帧处理器 → SDK 会话 API |
| 模型调用与流式输出 | `llm`（60+ Provider） | 订阅 Agent Loop 事件流 → telemetry 帧 |
| 工具调用展示 | `shell` / `browser-use` / `computer-use` / `mcp` | 工具卡片事件 1:1 映射 |
| 子 Agent 面板 | `subagent` | 子会话帧映射 |
| Git/Worktree 面板 | `shell` 通道执行 git 命令 | 复用工作台 git 模块，走 sandbox 执行 |
| 文件与 Diff 审查 | `fs` + `deliverables` | Diff 帧 → 工作台审查面板 |
| 技能/计划/待办 | `skill` / `plan` / `goal` / `todo` | 面板数据源适配器 |
| 计划任务/调度 | `schedule` / `jobs` | 遥测帧映射 |

**设计原则**：桥接层是工作台与内核之间的唯一改动面，双方保持低侵入，便于跟踪上游更新。
