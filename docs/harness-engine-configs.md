# 外部引擎接入配置核实（MiniMax / Gemini / Qwen 等）

本文记录 `@tarness/dsh-harness-config` 目前能核实并渲染的格式，以及尚未核实、只能用模板兜底的引擎。原则：**不编造未公开的配置文件格式**。

## 已核实并支持渲染

| 引擎 | 渲染方式 | 说明 |
| --- | --- | --- |
| `codex` | `config.toml`（`model` / `model_provider` / `[model_providers.<id>]`） | 支持 `wire_api = "chat" \| "responses"`；额外支持 `EngineProfile.mcpServers` → `[mcp_servers.<name>]`（`command` / `args` / `env`）。 |
| `opencode` | `opencode.json` | OpenAI 兼容 provider，`apiKey` 写成 `{env:<VAR>}` 引用。 |
| `claude` | 环境变量 | `ANTHROPIC_BASE_URL` / `ANTHROPIC_MODEL`，凭据经 `secretFrom` 注入 `ANTHROPIC_AUTH_TOKEN`。 |
| `kimi` | `<KIMI_CODE_HOME>/config.toml` | 按 Kimi Code 官方配置文档渲染 `default_model`、`[providers.<id>]`（`type` ∈ `openai` / `openai_responses` / `anthropic`、`base_url`、`api_key_env`）、`[models.<alias>]`（`provider`、`model`、`max_context_size` 必填 ≥1）。未提供 `maxContextSize` 时回退 `template`，否则明确拒绝。隔离 home 变量为 `KIMI_CODE_HOME`。 |
| `minimax` | 模板兜底 / 明确拒绝 | MiniMax Code CLI（`mcode`）自定义 Provider 通过 `mcode provider add --name --base-url --api-format (openai-completions\|openai-responses\|anthropic-messages) --model --use` 注册，key 环境变量 `MCODE_PROVIDER_API_KEY`；`<MINIMAX_DATA_DIR>/config.yaml` 官方只文档化运行时默认项（`defaultModel` 等），Provider 磁盘格式未公开，因此没有模板时返回 `unsupported` 并给出上述命令说明。隔离 home 变量为 `MINIMAX_DATA_DIR`。 |

## 尚未核实（仅模板兜底，待真机验证）

| 引擎 | 现状 | 建议 |
| --- | --- | --- |
| `gemini`（Gemini CLI） | 没有专用渲染器，走 `template` 兜底；官方自定义端点/鉴权环境变量与 ACP 启动参数尚未在本仓库实机验证 | 用 `template: { path, contents }` 提供目标版本配置；若使用 ACP，通过 `@tarness/dsh-harness-acp-plugin` 注册同名 harness（如 `gemini`），先用 `probeEndpoint` 确认中转站是否支持所需协议 |
| `qwen`（Qwen Code） | 同上，未核实其配置文件与环境变量格式 | 同上，先模板兜底；确认官方文档后再补专用渲染器 |
| Gemini / Qwen 的 MCP 挂接 | `EngineProfile.mcpServers` 目前只写入 Codex TOML，其他引擎格式待核实 | 先通过模板自行追加 MCP 配置，或使用支持自定义 ACP server 的入口 |

## 统一模型配置示例（omp-studio / `llm-pi-ai`）

模型条目可以声明自己归属的引擎，路由会优先读取：

```yaml
models:
  - id: kimi-k2
    harness: kimi
  - id: MiniMax-M2
    harness: minimax
  - id: gpt-5-codex
    harness: codex
```

未声明 `harness` 时，路由仍按内置前缀规则（如 `kimi-`、`MiniMax-`、`gpt-5-codex`）判定；`alias` 用于中转站模型别名；`catalog` 用于规则猜不到的自定义模型名。

## 桌面端内置引擎与默认配置

桌面端打包时通过 `scripts/desktop-engines.json` 固化版本，`scripts/vendor-desktop-engines.mjs` 把下列运行时安装到 `.cache/desktop-engines/<platform>-<arch>/`，`scripts/package-desktop.mjs` 复制进 `resources/engines/<platform>-<arch>/`，启动时由 `apps/workbench/src/main.ts` 设置 `TARNESS_BUNDLED_ENGINES_ROOT`：

| 引擎 | 锁定版本 | 许可 | 运行方式 |
| --- | --- | --- | --- |
| `codex` | `@openai/codex@0.151.0` | Apache-2.0 | 原生 `bin/codex.exe app-server --stdio` |
| `kimi` | `@moonshot-ai/kimi-code@2.10.1` | MIT | 内置 Node 24 启动 `dist/main.mjs acp` |
| `minimax` | `@minimax-ai/code@0.8.8` | MIT | 内置 Node 24 启动 `cli.js acp`（`mcode acp`） |
| 运行时 | `node@24.24.0` | MIT | 仅用于 Node 类 CLI 与内置 MCP server |

`packages/bundle/web-app/cordis.patch.yml`（dsh Web profile）已包含 `skill-builtin`、`harness-registry`、`harness-sessions`、`harness-routes`、`harness-dispatch`、`engine-native`、`engine-codex`、`engine-kimi`、`engine-minimax`、`harness-loop-bridge`；外部 `harness-engines.patch.yml` 也已同步为相同结构。所有引擎隔离目录固定在 `~/.tarness/engines/<engine>/<profile>`，不读写系统原有 CLI 的配置。桌面端压缩包已包含 `resources/engines/win32-x64`，但当前 `apps/workbench` 仍运行独立的 studio-host/OMP Runtime，尚未加载 dsh Web bundle，因此桌面会话要使用这些引擎与内置 MCP/SKILL 还需完成桌面与 dsh 的运行层融合接线。

## 内置 SKILL 与 MCP

- `skill-builtin`：10 个工程技能（数据库设计/优化、后端 API/架构/安全、前端 UI、设计系统、UI/UX 评审、测试策略、DevOps 交付），暴露在技能目录并按需加载。
- `mcp-server-tarness`：工具前缀 `tarness_`，提供技能、画布与团队任务板；内置挂载时会自动把 `TARNESS_MCP_SKILLS_DIR` 指向 `skill-builtin/assets`。
- `mcp-server-database`：工具前缀 `tarness_db_`，提供方言参考、DDL 生成与 SQL 静态审查（离线确定性工具）。
- `mcp-server-api`：工具前缀 `tarness_api_`，提供 OpenAPI 生成、Mock、请求代码片断与接口设计审查（离线确定性工具）。
- `mcp-server-design`：工具前缀 `tarness_design_`，提供 WCAG 对比度、色板、字号比例与设计 token 校验（离线确定性工具）。

`harness-acp-plugin` 与 `harness-codex` 的配置默认 `mountBuiltinMcp: true`，会按 `resolveBuiltinMcpServers()` 找得到 stdio 入口的内置 MCP 自动挂载到 `session/new`（ACP）或隔离 `CODEX_HOME/config.toml`（Codex）；也可用 `mcpServers` 追加自定义 stdio server，同名时配置项覆盖内置项。

外部引擎挂接 Tarness MCP server 的 Codex 配置示例：

```ts
renderEngineConfig({
  engine: 'codex',
  providerId: 'my-relay',
  protocol: 'openai',
  baseUrl: 'https://relay.example.com/v1',
  apiKeyEnv: 'TARNESS_ENGINE_KEY',
  model: 'gpt-5-codex',
  mcpServers: [{
    name: 'tarness',
    command: 'node',
    args: ['packages/mcp/mcp-server-tarness/lib/stdio.js'],
    env: {
      TARNESS_MCP_SKILLS_DIR: 'C:/path/to/skills',
      TARNESS_MCP_CANVASES_DIR: 'C:/path/to/canvases',
      TARNESS_MCP_TEAM_BOARD: 'C:/path/to/team-board.json',
    },
  }],
})
```

工作台目前没有独立的「引擎列表 / 市场」页面；引擎可见性通过会话行与悬停卡的「模型 · 引擎」徽标及探测/降级/切换提示展示。新增市场页入口待 UI 排期。

## 仍需人工 / 真机验证

- 三套内置 CLI 已在本机实测 `--version`（Codex `0.151.0`、Kimi `2.10.1`、MiniMax `0.8.8`）；真实 `codex app-server` 的 `initialize` + `thread/start`、Kimi/MiniMax 的 ACP `initialize` + `session/new` 握手与真实中转站一轮对话仍待真机验证。
- Kimi 在 Windows 上完整运行是否依赖系统 Git Bash、MiniMax 原生 `better-sqlite3` 模块在用户机器上的可加载性，需在干净机器上验证。
- 内置 MCP 当前是离线生成/静态检查工具，真实数据库连接、白名单 HTTP 调试与工作区 CSS 扫描仍待补齐。
- 用真实中转站验证 `probeEndpoint` 的四项探测结果与引擎推荐顺序。
- 验证 MiniMax 自定义 Provider 注册后的实际磁盘格式，再决定是否补专用渲染器。
- 核实 Gemini CLI / Qwen Code 官方配置格式后补渲染器与测试；本轮不内置二者。
- 引擎市场页仍未找到现有 UI 入口，暂只提供数据层与配置示例。