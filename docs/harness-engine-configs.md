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

## 引擎启用示例（patch）

仓库上级目录的 `harness-engines.patch.yml` 已包含 `harness-sessions`、`harness-routes`、`engine-native`、`engine-codex`、`engine-kimi`（`KIMI_CODE_HOME`）与 `harness-loop-bridge` 条目；Minimax / Gemini / Qwen 可按同一模式追加 `@tarness/dsh-harness-acp-plugin` 条目或使用模板兜底。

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

- 在装有真实 `codex`、`kimi`、`mcode` CLI 的机器上跑通握手与一轮对话（本机未安装）。
- 用真实中转站验证 `probeEndpoint` 的四项探测结果与引擎推荐顺序。
- 验证 MiniMax 自定义 Provider 注册后的实际磁盘格式，再决定是否补专用渲染器。
- 核实 Gemini CLI / Qwen Code 官方配置格式后补渲染器与测试。