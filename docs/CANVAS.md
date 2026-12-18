# 无限画布（Infinite Canvas）

Tarness 的无限画布基于 [basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas)，
**只交付 PC 桌面形态**：不构建 Web 版、不部署站点、不暴露公网端口。

## 为什么这么接

上游本身就是「本地服务 + 画布 UI + MCP 服务端」三件套，并自带 Electron 桌面端。
Tarness 复用它的本地服务，把画布作为主窗口里的 `WebContentsView` 嵌入，因此：

- 画布能力与上游保持一致（节点、生成流程、素材、提示词库、插件市场都是上游实现）；
- 融合面集中在宿主服务与 preload 注入层，不 fork 上游渲染代码；
- 升级上游只需改 `packages/canvas/canvas/package.json` 里的版本号；
- 上游 MIT，与 Tarness 协议兼容。

## 结构

| 位置 | 职责 |
|---|---|
| `packages/canvas/canvas/src/runtime.ts` | 拉起/停止本地服务、就绪探测、端口分配、`syncChannels` 写入 `/api/channels` |
| `packages/canvas/canvas/src/model-sync.ts` | 把 Tarness `ModelConfigReadModel` 映射成画布渠道结构，统计跳过原因（不含密钥） |
| `packages/canvas/canvas/src/mcp.ts` | 以受管名称 `tarness-canvas` 写入 Agent 侧 `mcp.json` 并在退出时清理 |
| `apps/workbench/src/canvas-service.ts` | Electron 主进程：内嵌 `WebContentsView`、模型同步、数据目录切换、原生文件/目录选择器、安全策略 |
| `apps/workbench/src/canvas-agent-sync.ts` | 画布 Agent 面板与 OMP 工作台的 MCP / 插件 / 技能 / Agents 同步快照与启停写回 |
| `apps/workbench/src/canvas-agent-chat.ts` | 画布 Agent 对话适配器：命令请求/响应、超时、快照与模型列表校验、状态去重、停止/重置/切换模型 |
| `apps/workbench/src/canvas-service-core.ts` | 内嵌视图控制器（bounds 限制、显示/隐藏、resize、attach/detach） |
| `apps/workbench/src/canvas-service-ipc.ts` | 固定 IPC 通道注册与调用方/载荷校验 |
| `apps/workbench/src/canvas-service-shared.ts` | Main / preload / renderer 共用的通道与类型、运行时解析器 |
| `apps/workbench/src/canvas-picker.ts` | accept 过滤、MIME、默认目录解析等纯逻辑 |
| `apps/workbench/src/canvas-preload.ts` | 画布独立 preload：最小宿主桥 + 主世界注入，转发隐藏面板的 Agent 命令与快照 |
| `apps/workbench/src/canvas-integration.ts` | 注入画布页面：品牌与重复配置页签隐藏、主题变量与 `data-theme` 保护、模型写拦截、音频声音中文化、隐藏上游 Agent 入口/面板并通过 DOM 驱动对话 |
| `apps/workbench/src/storage-policy.ts` | 聊天记录、下载文件、无限画布三类本地目录策略与迁移/回滚 |
| `apps/workbench/src/storage-ipc.ts` | 本地存储 IPC 通道与 `window.ompStudioStorage` preload |
| `apps/workbench-renderer/src/canvas/InfiniteCanvasPage.tsx` | 内嵌宿主页：bounds 同步、主题推送、浮层遮挡显隐，支持全页与对话旁 `panel` 两种形态 |
| `apps/workbench-renderer/src/canvas/CanvasAgentPanel.tsx` | 原生右侧「画布 Agent 与插件」面板：默认 Agent 对话页 + MCP / 插件 / 技能 / Agents 配置页 |
| `apps/workbench-renderer/src/canvas/CanvasAgentChat.tsx` | 侧栏 Agent 对话 UI：模型选择、快捷建议、消息/流式/工具状态、停止、新对话 |
| `apps/workbench-renderer/src/canvas/canvasAgentChatStore.ts` | 模块级对话 store：与 preload 桥接、快照/模型同步、乐观发送、关闭重开侧栏保留会话 |
| `apps/workbench-renderer/src/settings/StoragePolicySettings.tsx` | 设置 → 本地存储界面 |
| `apps/workbench-renderer/src/canvas/canvasTheme.ts` | 从 Tarness 根节点读取当前主题与设计 token |
| `.agents/skills/infinite-canvas/SKILL.md` | Agent 侧操作画布的技能说明 |

## 运行方式

- 应用启动后画布服务自动常驻在 `127.0.0.1` 的随机空闲端口，默认数据目录是
  `<userData>/infinite-canvas`，可在设置「本地存储」中切换并迁移；设置
  `TARNESS_CANVAS_AUTOSTART=0` 可关闭常驻。
- 工作台侧栏「无限画布」、应用菜单 `view.infiniteCanvas`、托盘「无限画布」都只做一件事：
  显示/聚焦主窗口并切到画布的 `canvas` 路由，不再创建独立 `BrowserWindow`。
- 画布 `WebContentsView` 在主窗口 `contentView` 内按宿主页 `.canvas-host-stage` 的
  `getBoundingClientRect()` 对齐；SPA 路由切走、主窗口隐藏或宿主打开菜单/弹窗覆盖画布时，
  原生视图调用 `setVisible(false)`，关闭后恢复显示，画布会话不销毁。
- 画布页不再渲染独立工具条；新建画布、选择已有、最近编辑、在对话旁打开画布、画布 Agent 与
  插件、重新载入、同步模型到画布均收进 Tarness 的「文件」菜单（对应 `omp-canvas-command` 事件）。
- 对话旁双栏：`AppShell` 右侧 `.canvas-split-pane` 内渲染 `InfiniteCanvasPage variant="panel"`，
  头部提供项目下拉、发送到对话、Agent 与插件、关闭；窄屏（`<900px`）退回固定浮层。WebContentsView
  的 bounds 随面板 `.canvas-host-stage` 的实时矩形同步。
- 渲染层通过 `window.ompStudioCanvas` 使用 `status / attach / setBounds / setVisible /
  navigate / reload / refreshModels / setTheme / getAgentState / mutateAgent / revealSkillRoot /
  listProjects / onAgentPanel / agentChatState / agentChatModels / sendAgentMessage /
  stopAgentMessage / resetAgentConversation / selectAgentModel / onAgentChatState`，不暴露端口、
  PID、数据目录或密钥。
- 输入框 `@` 候选包含「画布」分组（最近画布项目与「当前画布」），choice 序列化为
  `@canvas:<projectId>`（当前画布为 `@canvas:current`）；分栏头部「发送到对话」可直接把画布胶囊
  插入输入框，Agent 通过画布 MCP 查看与制作当前画布。

## 模型配置共享

- Tarness 是唯一配置源。主进程通过画布服务的 `models` 配置源读取模型配置（未注入模型源时保持
  上游默认渠道，画布仍可正常打开），`mapModelConfigToCanvasChannels` 把它映射成画布的
  渠道/分组/模型结构：
  - 渠道 id 为 `tarness-<providerId>`，名称取提供商名，`baseUrl` 取 `endpointUrl`；
  - 凭据支持 `api-key`、`env` 与 `none`（Ollama 等写占位 Key `local`）；
    `oauth`、`!command`、缺失环境变量等跳过并在同步状态里列明原因（不含密钥）；
  - 模型 `kind` 映射能力：`chat/tiny/judge → text`，`image → image`，`video → video`，
    `tts → audio`；`stt/search/embedding/rerank` 不同步；
  - 按协议与模型名映射上游内置调用脚本 `scriptId`。
- 同步时机：画布视图首次 attach 前、启动预热、模型文件（`models.yml` / `config.yml`）
  变化防抖后、宿主页手动刷新或保存配置后调用 `refreshModels()`。
- 同步调用本机回环 `PUT /api/channels`（`{ channels, clientId: "tarness-desktop" }`，超时 15s）；
  状态写入 `status.modelSync`（`idle / syncing / synced / failed`，含渠道数、模型数、跳过原因）。
- 画布页面注入脚本包装 `fetch`，拦截非 GET/HEAD 的 `/api/channels` 及 `/api/channels/*`，
  返回 403 JSON `{ error: "channels_managed_by_tarness", message: "模型配置由 Tarness 统一管理" }`；
  GET 读取保持放行。上游首次启动且本地渠道文件为空时会回写一份默认占位渠道，该初始化请求
  在确认当前渠道为空且载荷仅为默认渠道时放行，避免画布库卡在“无法打开”。

## OMP Agent / MCP / 插件同步

- `CanvasAgentSyncService` 读取 OMP 工作台的 MCP、扩展（插件/技能）与 Agents 定义，输出脱敏快照；
  画布原生面板 `CanvasAgentPanel` 的四个标签页直接展示并支持启停写回，不再维护画布独立配置。
- 上游画布设置弹窗里的重复配置入口（渠道、模型配置、渠道配置、Agent 配置、MCP、插件、本地代理、
  对象存储、本地存储等）在安装期由 `scripts/patch-infinite-canvas-ui.mjs` 从画布前端资源中直接移除，
  不再参与渲染，因此打开设置时不会先闪现再隐藏；注入脚本里的同名单页签隐藏逻辑仅作为兼容兜底。
  原生「画布 Agent 与插件」面板由 Tarness 文件菜单与双栏头部按钮打开。
- 画布 MCP 使用受管名称 `tarness-canvas`（`{ type: "http", url: "<base>/mcp", instructions: true,
  managedBy: "tarness" }`）登记到 OMP `mcp.json`；启动时清理旧名称 `infinite-canvas` 的本机回环
  条目和 `disabledServers` 残留，退出画布服务时只注销托管的回环条目，其他用户配置保持不变。

## 本地存储策略

- 设置 →「本地存储」可分别修改聊天记录、下载文件、无限画布项目目录，策略保存在
  `<userData>/storage-policy.json`（临时文件写入后原子重命名）。
- 聊天记录：用目录链接把 OMP 固定的 `<agentDir>/sessions` 与 `archive/sessions` 适配到自定义
  目录；迁移前复制并保留 `*.tarness-backup-<timestamp>` 备份，失败回滚，恢复默认时合并新数据
  再清理备份。
- 下载文件：更新内嵌浏览器默认下载目录及主进程 `downloads` 路径，不移动历史文件。
- 无限画布：目标目录必须为空或已是画布目录；先复制项目，再停旧画布服务、切换数据目录并重建；
  失败自动切回原目录。恢复默认时先把自定义目录里的新增/修改合并回默认目录，再切换并清理策略。
- 策略 IPC 固定为 `tarness:storage:snapshot / choose-directory / set-directory / restore-default`，
  带调用方、类别白名单与系统原生目录选择对话框。

## 品牌、主题与选择器

- 画布 `WebContentsView` 使用独立 preload（`dist/canvas-preload.cjs`），通过
  `contextBridge.executeInMainWorld` 注入集成脚本；上游多余的设置页签由
  `scripts/patch-infinite-canvas-ui.mjs` 在 `postinstall` 阶段从 UI 资源中删除，其余品牌、主题与交互
  调整通过注入脚本完成。
- 隐藏上游 chrome：配置/主题/文档/版本/GitHub 动作按钮、docs.canvas.best 与
  github.com/basketikun 外链、`logo.svg` 上游 LOGO；页面标题固定为「无限画布 · Tarness」。
- 主题：宿主页观察 `html[data-theme]` 等根属性，把 Tarness 设计 token（背景、面板、文字、
  边框、主色、字体、圆角等）推给主进程，再送到画布 preload；注入的 `<style>` 覆盖 shadcn
  语义变量、`--workbench-*`、`--canvas-*` 系列变量，并同步 `html[data-theme]`、`.dark`、
  `color-scheme`、`WebContentsView` 背景色，同时用根节点观察器防止上游改回旧主题。
  `CanvasDesktopService.attach()` 对已存在的视图也立即补发当前主题；宿主页在 `attach()` resolve
  后及 `visibilitychange` / 窗口聚焦时重新读取并补发主题，浅色/深色与强调色变化实时生效。
- 音频声音中文化：13 个内置声音的显示标签映射为中文（合金、灰烬、歌谣、珊瑚、回声、寓言、新星、
  黑曜石、鼠尾草、微光、诗篇、海风、雪松），`option.value` 保持英文原值；通过主世界
  `Storage.prototype` 的 `getItem`/`setItem` 挂钩和启动迁移，把已保存
  `infinite-canvas-v1:ai_config_store` 中 `audioVoice[].label` 重写为中文；音频设置面板与节点摘要
  （含 React 拆分文本节点）同步显示中文。
- 文件夹/文件选择：注入层接管 `HTMLInputElement.prototype.click`（`type=file`、含
  `webkitdirectory`）、`window.showDirectoryPicker`、`window.showOpenFilePicker`，通过
  画布 preload 的最小桥调用 Electron `dialog.showOpenDialog` 原生对话框。
  - 默认目录顺序：上次选择的目录（仍存在）→ Tarness 当前工作区目录 → 用户主目录；
  - 目录模式带 `openDirectory` + `createDirectory`，可创建新文件夹；
  - 文件模式按 `accept` 转 filters、支持多选，读取为 `{ name, path, type, size,
    lastModified, bytes }` 交给页面 `File` 对象；目录模式递归读取（上限 500 文件 / 512MB）；
  - 取消返回 `{ canceled: true }`，不报错；Windows 盘符/反斜杠、中文与长路径统一规范化。
  - 画布页面另有 `workspaceDirectory()` 与 `getPathForFile()` 桥供路径识别与真实路径读取。

## 窗口安全策略

- 画布视图 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、
  `webSecurity: true`，使用独立 `persist:tarness-canvas` 分区；
- 主框架导航只允许停留在本地源，其余一律拦截；新窗口请求交系统浏览器打开，窗口内 deny；
- 权限只授予剪贴板读写与全屏，且必须来自画布视图的本地主框架；
- 页面有未保存修改时先弹出中文确认（返回画布 / 放弃修改并离开）；
- 公共 IPC 与画布内部 IPC 都校验调用方 webContents，只有主窗口与画布视图可调用；
- 画布服务运行后，主进程把托管名称 `tarness-canvas` 的 MCP 端点写入 `~/.omp/agent/mcp.json`；
  退出时只移除托管的回环条目。

## 顶部栏与多窗口

- 画布页顶部使用 `CanvasTopbar`（`.topbar.canvas-topbar`），位于 `.canvas-page-shell` 内、舞台之外；
  从左到右是项目菜单、窗口标签栏（含当前「无限画布」标签、已打开的工作台对话/工具标签和 `+` 菜单）、
  右侧面板开关、亮暗主题切换与主页按钮。
- 项目菜单复用工作台项目切换（按侧栏顺序列出项目、在外部编辑器/终端/目录打开、项目主页），并追加
  「新建画布项目 / 选择已有画布 / 最近编辑画布 / 重新载入画布 / 同步模型到画布」；画布命令通过
  `window` 事件 `omp-canvas-command`（`detail.action = new | choose | recent | reload | models`）发送给画布宿主。
- 画布窗口状态保存在会话级外部 store `canvasWindowState`；`AppShell` 进入画布路由时标记打开，关闭画布
  标签时标记关闭并切回工作台。`WorkbenchShellBinding.canvasWindow` 把状态与 `onOpen/onClose` 发布给
  `conversationWorkspace/Tabs.tsx`；窗口模式下 `WindowTabs` 追加「无限画布」标签，点击切回画布、关闭移除
  标签。画布 `WebContentsView` 只隐藏不销毁。
- 画布顶部栏的 `+ → 新建对话窗口` 以及点击工作台对话标签时，会先把主区域中的对话浮动为窗口
  （`ConversationWorkspaceStore.ensureWindowMode()`），使工作台进入窗口模式并在标签栏中同时显示对话与
  「无限画布」，避免新建对话后丢失画布标签入口。
- 右侧「右侧面板」按钮、文件菜单「画布 Agent 与插件」与分栏入口均定位到原生 `CanvasAgentPanel`
  的 `variant="side"` 停靠模式，默认打开「Agent」页：渲染 `<aside id="canvasRightPanel">`，无遮罩、
  无 `role=dialog`，保留 MCP / 插件 / 技能 / Agents 配置页签与模型配置入口；`AppShell` 用
  `canvasRightPanelOpen` 控制显隐，面板宽度由 `canvas.css` 的 `clamp(320px, 32vw, 420px)` 决定
  （窄屏 `min(340px, 46vw)`）。stage 随面板收缩，现有 ResizeObserver 重新上报 WebContentsView
  bounds，面板不覆盖原生视图。
- 侧栏 Agent 页直接复用上游隐藏面板里的对话运行时：`canvas-integration.ts` 给上游工具条
  「Agent」按钮、`aside[data-canvas-shortcuts-ignore]` 面板及其 wrapper 打上
  `data-tarness-upstream-agent-hidden="true"` 并只在视觉上 `display:none`（不卸载 React 状态），
  通过原生 DOM 事件驱动 textarea、发送/停止/新对话/模型选择器，并把消息、thinking、工具执行状态
  解析为快照经 `canvas-preload.ts` → IPC 送到 `CanvasAgentChatAdapter` 与渲染层 store。
  模型列表来自画布已同步的 OMP 渠道；若面板先于画布项目挂载，画布就绪后会自动补拉模型并清除
  「尚未就绪」提示。关闭侧栏不中断回复，消息与同步状态保存在模块级 store 中。
- 顶部栏样式追加在 `src/canvas/canvas.css`，全部使用主题 token；弹层依赖 `InfiniteCanvasPage` 的
  `OVERLAY_SELECTOR` 在覆盖舞台时自动隐藏原生视图，关闭后恢复。

## 技能可用性

画布技能放在仓库 `.agents/skills/infinite-canvas/SKILL.md`，工作区位于本仓库时自动被发现。
在其他工作区里也要用画布时，把它装到宿主级技能目录：

```sh
mkdir -p ~/.agents/skills && cp -r .agents/skills/infinite-canvas ~/.agents/skills/
```

## 打包注意

- `pnpm run build:desktop` 会用 esbuild 打包 `apps/workbench/src/canvas-preload.ts` 为
  `apps/workbench/dist/canvas-preload.cjs`（与主 preload 分开）。
- `pnpm run package:desktop` 部署校验列表包含 `dist/canvas-preload.cjs`，缺失会直接失败。
- 服务进程用当前 Electron 二进制加 `ELECTRON_RUN_AS_NODE=1` 启动，用户不需要另装 Node。

## 上游同步

- 版本锁在 `packages/canvas/canvas/package.json` 的 `@basketikun/infinite-canvas`；
- 上游协议（`canvas_*` 工具名、`?mode=` 取值、`/api/channels` schema）变化时，同步更新
  `canvas-service-shared.ts`、`model-sync.ts`、`canvas-integration.ts` 与技能文档。

## 验证命令

```sh
pnpm --filter @tarness/canvas run build
pnpm --dir apps/workbench run build
node --test apps/workbench/dist/test/canvas-service.test.js \
  apps/workbench/dist/test/canvas-ipc.test.js \
  apps/workbench/dist/test/canvas-model-sync.test.js \
  apps/workbench/dist/test/canvas-agent-chat.test.js \
  apps/workbench/dist/test/storage-policy.test.js \
  apps/workbench/dist/test/canvas-mcp.test.js \
  apps/workbench/dist/test/storage-ipc.test.js
cd apps/workbench-renderer && npx vitest run \
  src/canvas/canvasTheme.test.ts \
  src/canvas/InfiniteCanvasPage.test.tsx \
  src/canvas/canvasIntegration.test.ts \
  src/canvas/canvasAgentBridge.test.ts \
  src/canvas/CanvasAgentPanel.test.tsx \
  src/workbench/CanvasTopbar.test.tsx \
  src/conversationWorkspace/Tabs.canvas.test.tsx \
  src/conversationWorkspace/workspace.test.tsx \
  src/settings/StoragePolicySettings.test.tsx \
  src/composer/canvasMention.test.ts
pnpm exec tsx scripts/verify-design-tokens.ts
pnpm exec tsx scripts/verify-css-selectors.ts
pnpm exec tsx scripts/verify-theme-attributes.ts
pnpm run build:desktop
node scripts/package-desktop.mjs --skip-build
```