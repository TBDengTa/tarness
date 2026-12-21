# Tarness

[English](README.md) | 中文

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/tarness-logo-horizontal-white.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/brand/tarness-logo-horizontal.png">
    <img alt="Tarness" src="docs/assets/brand/tarness-logo-horizontal.png" width="420">
  </picture>
</p>

**一个工作台，装下所有 Agent。**

Tarness 是河北唐博科技开源的一体化 AI Agent 桌面工作台：以「一切皆插件」的 Cordis 内核为底座，把模型、多引擎、智能体团队、无限画布、设计模式、技能插件和工程工具，全部装进同一个 Electron 多窗口桌面应用。

> **Preview 0.1.0 · 功能完备** ｜ 2026-12-21 发布 ｜ [发布说明](https://github.com/TBDengTa/tarness/releases/tag/v0.1.0) ｜ Apache-2.0 开源 ｜ Windows · macOS · Linux

![Tarness 无限画布：节点式创作工作流](docs/assets/screenshots/canvas.png)

## 核心能力

- **模型一步接入。** DeepSeek、OpenAI、Anthropic、Google、Kimi、MiniMax、通义千问、OpenRouter 等主流供应商随选，支持 API Key 与自定义中转站；内置 OFM（Our Free Model）模型网关，账号、渠道、应用与模型统一管理，一键同步、余额可查。
- **写模型，引擎就位。** 原生引擎与 Codex、Kimi、MiniMax、OpenCode、Claude Code 等外部引擎共存；选定模型自动路由到对应引擎，端点能力自动探测、不可用自动降级，同一会话换引擎上下文自动交接。
- **一个人，一支 Agent 团队。** 子 Agent 独立上下文、隔离运行；Agent Team 与 Workflow 把任务拆给不同引擎的成员并行推进，并发、Token 消耗与产出全程可观测。
- **无限画布，从提示词到成片。** 节点式创作工作流，文生图、图生视频、配乐一站完成；内置 1,278 条精选提示词；画布可 Pin 成独立系统窗口并置顶，Agent 通过 MCP 直接操作。
- **设计模式，所见即所改。** 在内置浏览器的页面上直接拾取元素、调整样式，把 HTML、CSS 与截图变成提示词写回对话。
- **工程闭环，从第一行代码到交付。** 多窗口对话、终端、沙箱、LSP、Git / Worktree（本地与 SSH 远端）、Diff 逐行审查与批注回灌、内置浏览器、电脑操作，以及 GitHub、GitLab、Linear 集成。
- **能力中心，生态随装随用。** 插件市场（DSH 市场 + ClawHub 双源）一键安装、回滚与启停；30 个内置工程技能与技能市场、10 个官方 MCP 目录、离线提示词库与斜杠命令。
- **自动化与数据，昼夜值守有迹可循。** 定时任务与调度、Webhook / GitHub 事件 Bot、SSH 与 WSL 2 远端工作区、Token 用量统计、历史记录、诊断中心、记忆优化与缓存清理。
- **中文优先的三平台桌面端。** Windows、macOS、Linux，可停靠的多窗口界面，浅色 / 深色主题。

![Tarness 能力中心：技能、插件、MCP 与提示词](docs/assets/screenshots/capability-center.jpg)

## 当前状态：Preview 0.1.0

**功能已经做完。** 规划中的核心能力已全部落地，0.1.0 是 Tarness 首个功能完备的公开预览版。版本号仍在 1.0 之前——界面细节、接口与安装包会继续打磨，但工作台已经能跑通完整的日常流程：接入模型 → 对话协作 → 多 Agent 并行 → 画布创作 → 代码交付。

预览期间，遇到问题或有建议，欢迎到 [Issues](https://github.com/TBDengTa/tarness/issues) 反馈。

## 快速开始

**环境要求**：Node.js `^24.22.3` 或 `>=26.13.1`，pnpm 11（执行 `corepack enable` 可自动启用）。

从源码构建并启动桌面端：

```sh
git clone https://github.com/TBDengTa/tarness.git
cd tarness
pnpm install
pnpm build
pnpm build:desktop
pnpm --dir apps/workbench dev
```

打包免安装便携版（输出到 `release/`）：

```sh
pnpm run package:desktop
```

首次启动默认中文：按引导进入工作台（可跳过登录），选择本地项目目录，再到「模型配置」里填入自己的模型供应商即可开始使用。

## 仓库结构

```
tarness/
├─ apps/
│  ├─ cli/                  # tarness CLI (tsh alias, dsh-compatible)
│  ├─ workbench/            # desktop main process (Electron, from omp-studio)
│  ├─ workbench-renderer/   # desktop renderer (React)
│  ├─ web/                  # kernel Web UI
│  └─ desktop/              # legacy built-in desktop shell (transitional)
├─ packages/                # plugin kernel (59 packages, @tarness/*)
│  ├─ canvas/canvas/        # infinite canvas runtime (local service + MCP)
│  └─ workbench/            # workbench protocol, bridge and runtime
├─ vendor/                  # vendored deps (Cordis, OFM gateway, ...)
└─ docs/                    # architecture and subsystem docs
```

## 路线图

**0.1.x 功能已全部完成。** 下面的路线图只回答一个问题：如何把功能完备的预览版，打磨成稳定可靠的正式版。

| 阶段 | 状态 | 重点 |
| --- | --- | --- |
| 0.1.0 Preview | 已发布 · 2026-12-21 | 核心功能全部落地：模型与多引擎、智能体团队、无限画布、设计模式、能力中心、工程与自动化 |
| 0.2.x Preview | 下一阶段 | 预览期打磨：三平台安装包与自动更新、SSH 远端与外部事件源真机验收、稳定性与性能、界面细节 |
| 1.0 正式版 | 规划中 | 首个稳定版：稳定的插件接口与兼容承诺、完整文档、社区生态 |

**明确不做**：独立 Web 版与移动端 App——Tarness 只专注桌面端。

## 上游与许可

Tarness 基于以下三个 MIT 协议开源项目融合衍生，感谢上游作者：

| 上游项目 | 角色 |
| --- | --- |
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | Agent 运行时内核（Cordis 插件内核） |
| [the-snowpear/omp-studio](https://github.com/the-snowpear/omp-studio) | Electron 多窗口工作台 |
| [basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas) | 无限画布 |

- Tarness 新增部分以 [Apache-2.0](LICENSE) 开源，© 2026 河北唐博科技有限公司。
- 上游原始代码继续依 MIT 授权，完整许可文本与版权声明见 [NOTICE](NOTICE) 与 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
- Tarness 由唐博科技独立维护，不是 DeepSeek AI 或 OMP Studio 的官方产品，与上游无隶属或背书关系。

## 参与贡献

欢迎提交 Issue 与 Pull Request。参与前请阅读 [CONTRIBUTING.zh.md](CONTRIBUTING.zh.md)。