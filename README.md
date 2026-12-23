# Tarness

English | [中文](README.zh.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/tarness-logo-horizontal-white.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/brand/tarness-logo-horizontal.png">
    <img alt="Tarness" src="docs/assets/brand/tarness-logo-horizontal.png" width="420">
  </picture>
</p>

**One workbench for every agent.**

Tarness is an open-source AI Agent desktop workbench by Hebei Tangbo Technology (唐博科技). Built on an "everything is a plugin" Cordis kernel and an Electron multi-window workspace, it brings models, engines, agent teams, infinite canvas, design mode, skills, plugins and engineering tools into one desktop app.

> **v0.1.1 Stable** | Released 2026-12-23 | [Release notes](https://github.com/TBDengTa/tarness/releases/tag/v0.1.1) | [Download Windows installer](https://github.com/TBDengTa/tarness/releases/download/v0.1.1/Tarness-Setup-0.1.1.exe) | Apache-2.0 | Windows · macOS · Linux

![Tarness infinite canvas: node-based creative workflow](docs/assets/screenshots/canvas.png)

## Highlights

- **Models in one step.** Pick from DeepSeek, OpenAI, Anthropic, Google, Kimi, MiniMax, Qwen, OpenRouter and other mainstream providers, with API keys and custom relay endpoints. The built-in OFM (Our Free Model) gateway manages accounts, channels, apps and models in one place, with one-click sync and balance lookup.
- **Pick a model, the engine follows.** The native engine lives alongside external engines such as Codex, Kimi, MiniMax, OpenCode and Claude Code. A chosen model is routed to the right engine automatically, endpoint capabilities are probed, unavailable engines are skipped gracefully, and switching engines mid-session hands over the context.
- **One person, a whole agent team.** Sub-agents run with independent context and isolated execution; Agent Team and Workflow split tasks across members on different engines in parallel, with concurrency, token usage and deliverables observable in real time.
- **Bots, always-on agent teammates.** Start standing bots from 24 built-in templates and let GitHub issues, pull requests, failed CI checks, Linear issues, Slack mentions, webhooks or schedules dispatch them automatically. Each bot keeps its own model, connectors, chats, files and native window — and you can chat with it any time.
- **Infinite canvas, from prompt to finished media.** A node-based creative workflow covers text-to-image, image-to-video and music in one place. Ships with 1,278 curated prompts; the canvas can be pinned as a standalone, always-on-top system window, and agents operate it directly through MCP.
- **Design mode: edit what you see.** Pick elements and tune styles directly on a page open in the built-in browser, then turn the HTML, CSS and screenshot into a prompt written back to the conversation.
- **Engineering loop, from first line to delivery.** Multi-window conversations, terminal, sandbox, LSP, Git / Worktree (local and remote over SSH), line-by-line diff review with annotations fed back to the agent, built-in browser, computer use, plus GitHub, GitLab and Linear integrations.
- **Capability center, install as you go.** A plugin market with dual sources (DSH Market + ClawHub) supports one-click install, rollback and enable/disable; 30 built-in engineering skills plus a skill market, a 10-entry official MCP catalog, an offline prompt library and slash commands.
- **Automation and data, always on and always traced.** Scheduled tasks and dispatch, webhook / GitHub event bots, SSH and WSL 2 remote workspaces, token usage stats, history, diagnostics, memory optimizer and cache cleanup.
- **Chinese-first desktop experience on three platforms.** Windows, macOS and Linux, a dockable multi-window UI, and light and dark themes.

![Tarness capability center: skills, plugins, MCP and prompts](docs/assets/screenshots/capability-center.jpg)

## Status: v0.1.1 Stable

**The feature set is complete and has reached its first stable release.** Every planned core capability has landed; building on the 0.1.0 preview, 0.1.1 adds the Windows installer and auto-update, introduces Bots, and upgrades the canvas and multi-window experience.

Please report problems or ideas through [Issues](https://github.com/TBDengTa/tarness/issues).

## Quick start

**Install directly**: grab the Windows installer (`Tarness-Setup-0.1.1.exe`) from [Releases](https://github.com/TBDengTa/tarness/releases) and double-click to install; the app can also update itself in place.

**Requirements**: Node.js `^24.22.3` or `>=26.13.1`, pnpm 11 (run `corepack enable` to enable it automatically).

Build from source and launch the desktop app:

```sh
git clone https://github.com/TBDengTa/tarness.git
cd tarness
pnpm install
pnpm build
pnpm build:desktop
pnpm --dir apps/workbench dev
```

Package a portable build (written to `release/`):

```sh
pnpm run package:desktop
```

The app starts in Chinese by default: follow the onboarding (you may skip sign-in), choose a local project folder, then add your model provider under Model Config to get started.

## Repository layout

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

## Roadmap

**v0.1.1, the first stable release, is out.** The roadmap below answers one question: how a solid 0.1.x line becomes a more complete 1.0.

| Stage | Status | Focus |
| --- | --- | --- |
| 0.1.0 Preview | Released · 2026-12-21 | All core capabilities shipped: models and multi-engine, agent team, infinite canvas, design mode, capability center, engineering and automation |
| 0.1.1 Stable | Released · 2026-12-23 | First stable release: Windows installer and auto-update, Bots, canvas and multi-window upgrades |
| 0.2.x Preview | Next | Preview hardening: macOS and Linux packages, real-device validation for SSH remotes and external event sources, stability and performance, UI polish |
| 1.0 LTS | Planned | Long-term support: stable plugin API and compatibility commitment, complete documentation, community ecosystem |

**Explicitly not planned**: a standalone web version or a mobile app — Tarness is desktop-only by design.

## Upstream & license

Tarness is a derivative work built on MIT-licensed open-source projects. Thanks to their authors:

| Upstream project | Role |
| --- | --- |
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | Agent runtime kernel (Cordis plugin kernel) |
| [the-snowpear/omp-studio](https://github.com/the-snowpear/omp-studio) | Electron multi-window workbench |
| [basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas) | Infinite canvas |
| [stablyai/orca](https://github.com/stablyai/orca) | Bot templates and skills (`apps/workbench-renderer/src/bots/orca`) |

- New code added by Tarness is licensed under [Apache-2.0](LICENSE), © 2026 Hebei Tangbo Technology Co., Ltd.
- Upstream code remains under the MIT license; full license texts and copyright lines are in [NOTICE](NOTICE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
- Tarness is independently maintained by Tangbo Technology. It is not an official product of DeepSeek AI or OMP Studio, and is not affiliated with or endorsed by either upstream.

## Contributing

Issues and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before contributing.