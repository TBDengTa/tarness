# Tarness Bridge 设计文档

详细契约映射表见 `packages/workbench/bridge/README.md`。

## 背景

- 工作台侧：`apps/workbench`（Electron 主进程）+ `apps/workbench-renderer`（React UI）+ `packages/workbench/studio-protocol`（类型化帧协议）。
- 内核侧：Cordis 插件运行时（`packages/core`、`packages/session`、`packages/llm` 等）。

## 演进目标

1. P1：内核以 `tarness` CLI 独立跑通（不依赖工作台）。
2. P2：`@tarness/bridge` 实现"会话 + 流式对话 + 工具卡片"最小闭环；重写 `@tarness/runtime-installer`（进程内直启内核 + npx 远程两种模式）。
3. P3：全面板对齐（Git/Worktree、浏览器、电脑操作、SSH/WSL2、子 Agent、调度）。

## 约束

- 桥接层是唯一允许同时接触两侧 API 的包；工作台与内核不得互相 import。
- omp 特有事件在桥接层降级为通用遥测帧，保持协议向前兼容。
