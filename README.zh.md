# Tarness

**Tarness** 是由唐博科技研发的一体化 AI Agent 桌面工作台：以「一切皆插件」的插件化 Agent 运行时为内核，配备 Electron 桌面工作台（多窗口对话、Git/Worktree、终端、浏览器、电脑操作、MCP、SSH、无限画布）。

> **Tarness = T(ang) + Harness** ｜ 协议：Apache-2.0 ｜ 平台：Windows · macOS · Linux

## 项目来源（Upstream）

Tarness 是以下三个 MIT 协议开源项目的融合衍生作品，感谢上游作者。上游原始代码部分继续依 MIT 授权，Tarness 新增部分依 Apache-2.0 授权：

| 上游 | 角色 | 说明 |
|---|---|---|
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | Agent 运行时内核 | Cordis 插件内核，模型/工具/技能/会话/沙箱/存储/调度/UI 全部插件化 |
| [the-snowpear/omp-studio](https://github.com/the-snowpear/omp-studio) | 桌面工作台 | Electron 多窗口工作台 UI 与类型化桥接协议（`packages/workbench/`） |
| [basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas) | 无限画布 | 画布本地服务与画布 UI（`packages/canvas/canvas`，仅桌面端接入） |

⚠️ **声明**：Tarness 由唐博科技独立维护，不是 DeepSeek AI 或 OMP Studio 的官方产品，与上游无隶属或背书关系。上游版权声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 快速开始（开发）

要求：Node.js ^24.22.3 或 ≥26.13.1，pnpm 11（`corepack enable` 自动启用）。

```sh
git clone https://github.com/TBDengTa/tarness.git
cd tarness
pnpm install
pnpm build
```

## 桌面端

Tarness 以 Windows / macOS / Linux 桌面应用为唯一发布形态，不提供独立 Web 版本。桌面端包含：

- 多窗口对话与 Agent 工作区、Git / Worktree、终端、内置浏览器与电脑操作
- MCP、SSH 远端工作区、Linear 集成、Bot 与调度
- 设计模式与无限画布（`basketikun/infinite-canvas`）
- 统一的 Tarness 设计系统与中文优先界面

## 许可

[Apache-2.0](LICENSE) © 2026 河北唐博科技有限公司。

本项目基于以下 MIT 协议项目衍生，上游原始代码继续依 MIT 授权，完整许可文本与版权行见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)：

- deepseek-ai/deepseek-harness — Copyright Hangzhou DeepSeek Artificial Intelligence Co., Ltd.
- the-snowpear/omp-studio — Copyright snowpear
- basketikun/infinite-canvas — 依其原始许可证

归属声明见 [NOTICE](NOTICE)。Tarness 由唐博科技独立维护，非上述任何上游的官方产品，与上游无隶属关系。