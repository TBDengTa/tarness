# Tarness

**Tarness** 是由 [唐博科技](https://github.com/tangbo-tech) 研发并开源的一体化 AI Agent 工作台：以「一切皆插件」的插件化 Agent 运行时为内核，配备 Electron 桌面工作台（多窗口对话、Git/Worktree、终端、浏览器、电脑操作、MCP、SSH、无限画布）。

> **Tarness = T(ang) + Harness** ｜ 协议：MIT ｜ 平台：Windows · macOS · Linux

## 项目来源（Upstream）

Tarness 是以下两个 MIT 协议开源项目的融合衍生作品，感谢上游作者：

| 上游 | 角色 | 说明 |
|---|---|---|
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | Agent 运行时内核 | Cordis 插件内核，模型/工具/技能/会话/沙箱/存储/调度/UI 全部插件化 |
| [the-snowpear/omp-studio](https://github.com/the-snowpear/omp-studio) | 桌面工作台 | Electron 多窗口工作台 UI 与类型化桥接协议（`packages/workbench/`） |
| [basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas) | 无限画布 | 画布本地服务与画布 UI（`packages/canvas/canvas`，仅桌面端接入） |

⚠️ **声明**：Tarness 由唐博科技独立维护，不是 DeepSeek AI 或 OMP Studio 的官方产品，与上游无隶属或背书关系。上游版权声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 仓库结构

```
tarness/
├─ apps/
│  ├─ cli/                  # tarness 命令行（别名 tsh / 兼容 dsh）
│  ├─ workbench/            # 桌面工作台（Electron 主进程，源自 omp-studio）
│  ├─ workbench-renderer/   # 工作台 React UI（源自 omp-studio）
│  ├─ web/                  # Web UI
│  └─ desktop/              # 内核自带桌面端（过渡期保留）
├─ packages/                # 插件化内核（60+ 包，@tarness/*）
├─ packages/canvas/canvas/  # 无限画布桌面运行时（本地服务 + MCP 登记）
├─ packages/workbench/      # 工作台协议与桥接层
│  ├─ studio-protocol/      # 类型化工作台协议（帧编解码 + 契约校验）
│  ├─ bridge/               # [P2] studio-protocol ↔ 内核 Host API 桥接
│  ├─ runtime-installer/    # [P2 重写] 运行时安装器
│  └─ ...                   # client / transport / platform 等
└─ docs/                    # BRIDGE.md（桥接契约）· CANVAS.md（无限画布）
```

## 快速开始（开发）

要求：Node.js ^24.22.3 或 ≥26.13.1，pnpm 11（`corepack enable` 自动启用）。

```sh
git clone https://github.com/tangbo-tech/tarness.git
cd tarness
pnpm install
pnpm build
```

## 路线图

- [x] P0 仓库基座：dsh 内核 + omp-studio 工作台模块移植 + 品牌化
- [x] P1 无限画布：桌面端接入 `basketikun/infinite-canvas`（不构建 Web 版）
- [ ] P1 内核跑通：`tarness` CLI 三平台冒烟
- [x] P2 桥接闭环：`@tarness/bridge` 打通 studio-protocol ↔ 内核（库 + socket 端点 + 10 项测试；桌面内嵌启动属 P3 安装器）
- [ ] P3 全能力对齐与品牌化
- [ ] P4 v0.1.0 开源发布

## 许可

[MIT](LICENSE) © 2026 河北唐博科技有限公司。第三方版权声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
