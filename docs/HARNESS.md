# Harness 接入层

Tarness 的会话由「引擎」驱动：内核自带的 native loop，或者外部 CLI（Codex、Claude Code、OpenCode、Kimi、MiniMax）。这些引擎的协议、启动方式、配置格式都不一样，但上层只应该面对一件事：**这段对话归谁跑，跑起来之后事件长什么样**。

`packages/harness/` 下的七个包就是这件事的全部边界。

## 一、七个包各管什么

| 包 | 职责 | 形态 |
| --- | --- | --- |
| `@tarness/dsh-harness` | 定义「引擎」这个名词：provider、session、事件流、`ctx.harnesses` 注册表 | 纯接口 + 一个 Service |
| `@tarness/dsh-harness-resolver` | 给定 provider/model，判断应该由哪个引擎跑；以及换引擎时能换在哪一步 | 纯函数，无 I/O |
| `@tarness/dsh-harness-probe` | 探测端点真实支持哪些能力，决定哪些引擎可用 | 纯函数 + 注入 fetch |
| `@tarness/dsh-harness-acp` | 把任意 ACP 引擎（Kimi、MiniMax、OpenCode、Gemini CLI、Qwen Code）接成 harness | 注入 spawn/connect 的驱动 |
| `@tarness/dsh-harness-acp-plugin` | 把 ACP 驱动接成 Cordis 插件：读配置、按引擎起进程、注册进 `ctx.harnesses` | 插件 |
| `@tarness/dsh-harness-config` | 把统一模型配置渲染成各引擎的配置文件与环境，并给出隔离 home | 纯函数，无 I/O |
| `@tarness/dsh-harness-routes` | 把「选了哪个模型」变成「由谁跑」，并在引擎没装时降级到已装的 | Service（`ctx.harnessRoutes`） |

驱动方（ACP、Codex app-server、native loop）各自是一个插件，在自己的 `apply` 里往注册表登记，注册表本身不认识任何具体引擎。

## 二、注册表

```ts
const dispose = ctx.harnesses.register({
  id: 'kimi',
  family: 'moonshot',          // 同族引擎共享历史与工具，换引擎不必换格式
  capabilities: { streaming: true, toolEvents: true, permission: 'interactive', resume: true, usage: true, modelOverride: true, mcp: false },
  start: request => launchKimiAcp(request),
})

ctx.harnesses.start('kimi', {
  sessionId, cwd: workspace, provider: 'relay', model: 'kimi-k2',
  baseUrl: 'https://relay.example.com/v1', apiKey: key,
})
```

注册返回的 disposer 是幂等的，并且**只删自己那一条**：同一个 id 被后来的插件顶替之后，旧 disposer 不会把新的删掉。这条规则不是洁癖，插件热重载时先后顺序并不由调用方决定。

`harness/registered` 与 `harness/removed` 两个事件用于让 UI 侧的引擎列表跟着变，不需要轮询。

## 三、能力声明里哪些会被真的执行

调用 `start` 时会校验声明，但只校验**请求本身能反驳的那部分**：

- `permission: 'ask'` 要求引擎 `permission !== 'none'`：请求方要弹权限框，引擎从不弹，这一步就不该开始。
- `resumeSessionId` 要求 `resume: true`：要续一段对话，引擎不认 conversation id，同样不该开始。

`modelOverride` **不校验**。`model` 是每个请求的必填字段，如果把 `modelOverride: false` 当成拒绝条件，这个引擎就永远起不来，字的含义会从「用它自己的默认模型」变成「不可用」。它是一条给选型方读的声明，不是一道门。

这条是踩出来的：最初版本确实在 `start` 里拦了它，测试也照着写了，直到要真正启动一个固定模型的引擎才发现整条路径是死的——测试把 bug 当成了规格。

## 四、配置翻译：一份 provider 表，五种写法

用户在 Tarness 里填的是 `base_url` + `api_key` + 模型 id。官方 Key、中转站、自建网关在这层是同一种东西，差别只在端点能力。落到各引擎：

| 引擎 | 落点 | 关键字段 |
| --- | --- | --- |
| Codex | `$CODEX_HOME/config.toml` | `model_providers.<id>` 的 `base_url` + `env_key` + `wire_api` |
| Claude Code | 进程环境 | `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN` |
| OpenCode | `opencode.json` | `provider.options.baseURL` |
| Kimi | provider 配置段 | `base_url` + key 引用 |
| MiniMax | provider 配置段 | 同上 |

两条硬规则：

1. **密钥不进配置文件**，只写环境变量名，值由子进程环境注入。配置文件会被用户翻、会被备份、会进 git。
2. **每个引擎独立 home**：`~/.tarness/engines/<engine>/<profile>/`。绝不读写用户原生的 `~/.codex`、`~/.kimi`——那里面是用户自己的登录态，混进来等于变相接管账户。

## 五、ACP 驱动：一次握手，五种引擎

ACP（Agent Client Protocol）是这些 CLI 共同说的一种语言。`harness-acp` 只做协议翻译和握手，不碰传输：宿主传进 `spawn` 与 `connect`，生产环境走子进程 seam，测试里换成假子进程。

```ts
const kimi = new AcpHarness({
  id: 'kimi', family: 'moonshot',
  command: 'kimi', args: ['acp'],
  spawn: spec => childProcess.spawn(spec.command, spec.args, { cwd: spec.cwd, env: spec.env }),
  connect: child => acp.connect(child.stdin, child.stdout),
})
ctx.harnesses.register(kimi)
```

握手失败的处理是这段代码里唯一不能妥协的地方：子进程如果跑不完 `initialize` 或 `session/new`，必须先收尸再把错误抛出去。否则一个坏掉的引擎会在后台留下一个还在占端口的进程，而且下一次尝试会再起一个。

事件侧由 `EventQueue` 把 ACP 的通知与请求摊平成 `HarnessEvent`，`send()` 推进一轮，`cancel()` 转成 `session/cancel`。权限只有 `never` 与 `auto` 两档——ACP 的权限请求是引擎发起的，要接成交互式对话框需要 UI 侧先有承接方，这一版还没有。

## 六、配置桥：密钥从头到尾不进文件

第四节那张表在 `harness-config` 里成了代码。`renderEngineConfig(profile)` 只吐三样东西中的一样：文件、环境变量、或者「这个引擎没有已知格式，用模板」。

```ts
renderEngineConfig({
  engine: 'codex', providerId: 'relay', protocol: 'openai',
  baseUrl: 'https://relay.example.com/v1', apiKeyEnv: 'TARNESS_RELAY_KEY',
  model: 'kimi-k2', wireApi: 'chat',
})
// { kind: 'file', path: 'config.toml', format: 'toml',
//   contents: 'model = "kimi-k2"\nmodel_provider = "relay"\n\n[model_providers.relay]\nbase_url = ".../v1"\nenv_key = "TARNESS_RELAY_KEY"\nwire_api = "chat"\n' }
```

关键在 `env_key` 而不是 key 本身：渲染结果里永远只有变量名，值由宿主从凭据存储取出后注入子进程。这样渲染结果可以落盘、可以出现在日志里、可以贴进 issue。

三个细节：

1. **TOML 要自己转义**。`tomlString()` 处理引号、反斜杠与控制字符，`tomlKey()` 给带点的 provider id 加引号——`base_url` 里一个没转义的反斜杠就能让整个 Codex 启动失败，而报错会指向别处。
2. **协议不匹配要提前说**。`protocol: 'anthropic'` 的端点渲染给 Codex 是没意义的，`renderEngineConfig` 直接返回 `unsupported` 并带上原因，而不是生成一份必然失败的配置。
3. **home 是隔离的**。`isolatedEngineHome(root, engine, profileId)` 生成 `~/.tarness/engines/<engine>/<profile>/`，`engineHomeVariable()` 给出该引擎认的环境变量名（`CODEX_HOME` 等）。绝不读写用户原生的 `~/.codex` / `~/.kimi`。

## 七、探测决定顺序，不是偏好决定顺序

中转站普遍只实现 OpenAI 协议的一部分。probe 量五项：`/models`、`/chat/completions`、stream、tool_calls、`/responses`。判定保守：只有 2xx 算支持，404/405 算不支持，其余记 unknown 并按不支持处理。

于是推荐顺序和中转站场景下的直觉相反：

```
OpenCode（纯 Chat Completions，最宽容）→ Kimi → MiniMax → Codex（要 Responses API，最挑剔）
```

Codex 能力最强，但在只做 Chat Completions 的中转站上它会第一个失败。`recommendHarnesses()` 直接把它从候选里去掉，而不是让用户先撞一次墙。

## 八、和 resolver 的配合

`resolveHarness()` 每次都能算，因为它不碰 I/O：session 覆盖 > 模型目录声明 > provider/前缀规则 > `native` 兜底。

算出来的结果不直接切换，而是过一遍 `planHarnessSwitch()`：

- 同 family：`param-only`，下一步生效，只换参数。
- 跨 family：`handoff`，等到 turn 结束，两边的历史格式不通用，中间需要一份交接摘要。

这样一次工具调用不会被从中间劈开。

## 九、路由与降级：选了一个没装的引擎也要能跑

`resolveHarness()` 说的是「这个模型**应该**由谁跑」，`ctx.harnessRoutes` 说的是「**实际**由谁跑」。

```ts
const decision = ctx.harnessRoutes.resolve({ provider: 'relay', model: 'MiniMax-M2' })
// { harness: 'minimax', available: false, substitute: 'opencode', reason: 'rule' }
```

三层声明叠在一起：运行时登记的模型目录、配置里的规则、内置的品牌规则（`MOONSHOT`、`MINIMAX`、`OPENCODE`、`CODEX` 前缀表），最后一层是 `native` 兜底。声明和规则都以「槽」为单位注册，disposer 只摘掉自己那一个。

两个在真实网关上一定会遇到的细节：

1. **模型名大小写不统一**。官方端点给 `MiniMax-M2`，中转站常给 `minimax-m2`，而 resolver 的前缀匹配是精确比较。路由层把带大写的规则配一条小写孪生规则，而不是在匹配器里猜。
2. **降级要显式**。引擎没装时返回的是 `available: false` 加一个 `substitute`，由调用方决定接不接；悄悄换引擎会让用户以为 `kimi` 在跑，其实跑的是别的。

`resolve()` 只回答「装没装」，接上探测的是 `select()`：

```ts
const probe = await probeEndpoint({ baseUrl, apiKey, model })
const selection = await ctx.harnessRoutes.select(
  { provider: 'relay', model },
  { canServe: id => probe.recommended.includes(id), prefer: probe.recommended },
)
// { decision, harness: 'opencode', degraded: true, rejected: [{ harness: 'codex', reason: 'incapable' }] }
```

候选顺序是：路由答案 → 静态替代 → `prefer`（探测给的推荐顺序）→ 仅当传了 `canServe` 时才追加其余已注册引擎。没注册记 `missing`，注册了但 `canServe` 返回假记 `incapable`。全部落空时 `harness` 为 `undefined` 而 `degraded` 为真——这一层不抛异常，因为「没有能用的引擎」是选型结论，该由调用方连同 `rejected` 一起呈现给用户。没有 `canServe` 时不会去试一个八竿子打不着的引擎：没有证据说明它能跑这个模型，就不拿它顶替。

## 十、许可证边界

| 部分 | 许可 |
| --- | --- |
| Tarness 自有代码（含这七个包） | Apache-2.0 |
| upstream 衍生部分（deepseek-harness、omp-studio 等） | 仍为 MIT，声明保留在 `THIRD-PARTY-NOTICES.md` |
| `@tarness/canvas`（infinite-canvas 分支） | 仍为 MIT |
| `vendor/*`（Cordis） | BSD-3-Clause |
| `native/*`（上游 node addon 工作区） | 仍为 BSD-3-Clause |

`scripts/verify-dsh-package-licenses.ts` 守这条线：仓库自有包必须 Apache-2.0，带上游代码的包必须保留上游许可，两边写错都算失败。这个门禁的第一版只匹配 `@tarness/dsh*`，于是八个自有包（`@tarness/git`、`@tarness/canvas` 等）一直写着 MIT 而门禁报「全部通过」——现在按 scope + 上游白名单判定。

## 十一、落地进度与还没做的

### 已落地（本轮补齐）

- **native 与 Codex 驱动**：`@tarness/dsh-harness-native` 把内置 loop 注册为正式 harness（零行为变化）；`@tarness/dsh-harness-codex` 以 Codex app-server JSON-RPC 持久 thread 驱动会话，事件映射为 7 种 `HarnessEvent`，复用 `harness-config` 的 Codex TOML 与隔离 `CODEX_HOME`，带真子进程假服务端到端测试。
- **Kimi / MiniMax 配置**：`harness-config` 按 Kimi Code 官方 `config.toml` 格式渲染 `default_model` / `[providers.<id>]` / `[models.<alias>]`（要求 `maxContextSize`，缺失则回退模板或明确拒绝）；MiniMax `mcode` 因 Provider 磁盘格式未公开，保持模板兜底并返回明确 unsupported，不编造。隔离 home 变量修正为 `KIMI_CODE_HOME` / `MINIMAX_DATA_DIR`。
- **探测结果接入选型**：`harness-dispatch.open()` 通过自身持有的 `ProbeCache` 调用 `probeCached()`，把结果作为 `canServe` / `prefer` 交给 `routes.select()`；端点不可达不阻塞会话，降级原因与 `rejected` 随结果与会话状态（`SessionSummary.harnessStatus`）返回。
- **权限 `ask`**：ACP 的 `session/request_permission` 经 `harness/permission-request` waterfall 发出，宿主可注册监听器把对话框应答回传引擎；`never` / `auto` 保持原样。
- **工作台可观测性**：引擎侧 `tool-activity` 与 ACP `session/update`、Codex `item/*` 映射为 dsh `tool/call` / `tool/result` 会话事件（只展示，不重放执行）；会话行与悬停卡展示探测结果、引擎降级与切换提示（`HarnessStatusNotice`，仅使用设计 token）。
- **多 Agent 协作**：`@tarness/dsh-agent-team` 的 `resolveTeamMemberProvider` / `TeamService.resolveMemberProvider` 在成员只写 `model` 时经 `harnessRoutes.resolve()` 映射到同名 subagent provider，手写 `provider` 原样保留；新增 `@tarness/dsh-mcp-server-tarness`，以 MCP stdio server 暴露技能、画布、团队任务板（工具统一 `tarness_` 前缀），Codex 引擎配置可通过 `EngineProfile.mcpServers` 挂接。
- **Worktree cwd 联动**：`harness-dispatch.open()` 在未显式传 `cwd` 时读取会话 `workingDirectory` 投影（含本地 worktree 变更与 `environment` 选中的 SSH 远端目录），自动作为引擎 `cwd` 传入。
- **WIP 模型配置**：`llm-pi-ai` 模型条目支持可选 `harness` / `alias`；`core/session` 的 `SessionSetup.harness` 记录跨引擎切换历史。详见 [引擎接入配置核实](harness-engine-configs.md)。
- **桌面端内置引擎运行时**：新增 `@tarness/dsh-harness-runtime` 与 `scripts/desktop-engines.json` / `vendor-desktop-engines.mjs`，打包时把 Codex 0.151.0（原生 exe）、Kimi Code 2.10.1、MiniMax Code 0.8.8 与 Node 24.24.0 固化到 `resources/engines/<platform>-<arch>/`，随程序分发到 `TARNESS_BUNDLED_ENGINES_ROOT`；`package-desktop.mjs` 自动复制并写入使用说明。引擎命令优先解析内置绝对路径，找不到才回退 PATH；子进程 `windowsHide` 静默运行，`CODEX_HOME` / `KIMI_CODE_HOME` / `MINIMAX_DATA_DIR` 全部隔离在 `~/.tarness/engines/<engine>/<profile>`，不读写用户本机 CLI 配置，不写 PATH/注册表/全局 npm。
- **默认 bundle 配置**：`packages/bundle/web-app/cordis.patch.yml`（dsh Web profile）已包含 `harness-registry`、`harness-sessions`、`harness-routes`、`harness-dispatch`、`engine-native`、`engine-codex`、`engine-kimi`、`engine-minimax`、`harness-loop-bridge` 与 `skill-builtin`；外部 `harness-engines.patch.yml` 同步更新。桌面端 `apps/workbench` 的生产运行层已切换为内置 `@tarness/dsh-runtime`：由随桌面分发的 Node 24 启动 `dsh --profile sdk` 内核，经 `@tarness/bridge` 保持原 studio-host 协议与渲染层通信，不再下载或启动 OMP Runtime；`@tarness/dsh-runtime/runtime.patch.yml` 加载内置引擎与 `skill-builtin`，因此内置引擎、MCP 与 SKILL 在桌面会话中自动可用。
- **内置 SKILL**：新增 `@tarness/dsh-skill-builtin`，提供 `database-design`、`database-optimization`、`backend-api`、`backend-architecture`、`backend-security`、`frontend-ui`、`design-system`、`ui-ux-review`、`testing-strategy`、`devops-delivery` 十个按需加载技能，项目/用户同名技能优先覆盖。
- **内置 MCP**：新增 `@tarness/dsh-mcp-server-database`（方言、DDL 生成与 SQL 静态审查）、`@tarness/dsh-mcp-server-api`（OpenAPI 生成、Mock/请求片断与接口设计审查）、`@tarness/dsh-mcp-server-design`（对比度、色板、字号比例与设计 token 校验），与 `mcp-server-tarness` 一并通过 `resolveBuiltinMcpServers()` 自动挂载到 ACP `session/new` 与 Codex `config.toml`（`mountBuiltinMcp` 默认开启）；`tarness` MCP 自动读取 `skill-builtin/assets` 中的技能。

### 还没做的（需人工或真机验证）

- **真实 CLI 协议握手**：三套内置引擎已实测 `--version` 可执行（Codex `codex-cli 0.151.0`、Kimi `2.10.1`、MiniMax `0.8.8`），Codex 已有假 app-server 的真子进程端到端测试；真实 Codex `initialize` + `thread/start` 与 Kimi / MiniMax 的 ACP `initialize` + `session/new`（无 API Key 至少完成协议初始化）仍需真机验证。Kimi 在 Windows 上完整运行是否需要系统 Git Bash、MiniMax 的 `better-sqlite3` 原生模块在无构建工具机器上能否加载，也列为真机验证项。
- **内置 MCP 能力边界**：当前 database / api / design 三个内置 MCP 是离线、确定性的生成与静态检查工具（不连接真实数据库、不发 HTTP 请求、不扫描工作区 CSS）；真实数据库只读查询、白名单接口调试与工作区 token 扫描仍待后续补齐，不能在未配置连接/白名单时误报为可用。
- **浏览器端交互式权限对话框 UI**：当前 waterfall 事件已可从工作台 host 侧承接，但浏览器端对话框组件尚未接入，`permission: 'ask'` 需宿主注册监听器（默认 `deny`）。
- **引擎市场页**：工作台目前没有引擎列表/市场页位置，本轮只落了数据层、配置示例与文档。
- **Gemini CLI / Qwen Code**：未核实官方 npm 包许可证、ACP 启动参数与配置格式，本轮不纳入内置清单，仍用模板兜底。
- **引擎工具事件切回 native 后的历史**：`tool/result` 是 surface event，引擎轮次写入的 tool 消息在随后切回 native loop 时可能需要历史清理（当前未处理）。
- **状态记录时机**：`HarnessDispatch.status()` 在引擎 `start()` 之前写入，启动失败时仍会记下最近一次状态。
- **handoff 模式串接**：`harness-handoff` 已有摘要交接能力，但 dispatch 的切换流程尚未自动触发 handoff（当前由调用方传入 systemPrompt / 摘要）。
- **桌面安装包体积**：内置引擎目录约 835MB（Codex 约 395MB、MiniMax 约 296MB、Kimi 约 57MB、Node 约 87MB），压缩包会显著增大；当前只产出 Windows x64，macOS/Linux 需在对应平台执行 vendor 脚本。

### 探测缓存的两个取舍

`probeEndpoint()` 一次要打四个请求（`/models`、`/chat/completions`、流式、`/responses`）。模型选择器每敲一下都探测是不现实的，所以有了 `ProbeCache`：

- **key 是 `baseUrl + model + 凭据指纹`**。`model` 参与是因为工具与流式探测是模型相关的；凭据参与是因为同一个中转站的免费 key 和付费 key 能力可以不同。凭据本身不进缓存，只存 FNV-1a 的 32 位摘要加长度——够区分，不够还原。这不是防攻击的哈希，是分区用的。
- **什么算「探到空」**：`probeEndpoint()` 遇到连不上时返回五个 `false` 而不是抛错。这种结果默认**不缓存**：端点很可能只是断了一下，把它记成「什么都不会」会让恢复后的网关在整个 TTL 里都不能用。真要缓存这类结果，用 `probeCached(..., { cacheUnreachable: true })`。
- 并发的两次请求共用一次探测（in-flight 去重），不会打两遍；`probeEndpoint` 真抛错时（只可能是程序错误）不留下半条缓存。TTL 默认 5 分钟、最多记 32 个端点，插入顺序即淘汰顺序。