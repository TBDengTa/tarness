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
| `packages/canvas/canvas/src/mcp.ts` | 把画布 MCP 端点写进 Agent 侧 `mcp.json` |
| `apps/workbench/src/canvas-service.ts` | Electron 主进程：内嵌 `WebContentsView`、模型同步、原生文件/目录选择器、安全策略 |
| `apps/workbench/src/canvas-service-core.ts` | 内嵌视图控制器（bounds 限制、显示/隐藏、resize、attach/detach） |
| `apps/workbench/src/canvas-service-ipc.ts` | 固定 IPC 通道注册与调用方/载荷校验 |
| `apps/workbench/src/canvas-service-shared.ts` | Main / preload / renderer 共用的通道与类型、运行时解析器 |
| `apps/workbench/src/canvas-picker.ts` | accept 过滤、MIME、默认目录解析等纯逻辑 |
| `apps/workbench/src/canvas-preload.ts` | 画布独立 preload：最小宿主桥 + 主世界注入 |
| `apps/workbench/src/canvas-integration.ts` | 注入画布页面的品牌隐藏、主题变量、模型写拦截、原生选择器适配 |
| `apps/workbench-renderer/src/canvas/InfiniteCanvasPage.tsx` | 内嵌宿主页：工具栏、bounds 同步、主题推送、浮层遮挡显隐 |
| `apps/workbench-renderer/src/canvas/canvasTheme.ts` | 从 Tarness 根节点读取当前主题与设计 token |
| `.agents/skills/infinite-canvas/SKILL.md` | Agent 侧操作画布的技能说明 |

## 运行方式

- 应用启动后画布服务自动常驻在 `127.0.0.1` 的随机空闲端口，数据目录是
  `<userData>/infinite-canvas`；设置 `TARNESS_CANVAS_AUTOSTART=0` 可关闭常驻。
- 工作台侧栏「无限画布」、应用菜单 `view.infiniteCanvas`、托盘「无限画布」都只做一件事：
  显示/聚焦主窗口并切到画布的 `canvas` 路由，不再创建独立 `BrowserWindow`。
- 画布 `WebContentsView` 在主窗口 `contentView` 内按宿主页 `.canvas-host-stage` 的
  `getBoundingClientRect()` 对齐；SPA 路由切走、主窗口隐藏或宿主打开菜单/弹窗覆盖画布时，
  原生视图调用 `setVisible(false)`，关闭后恢复显示，画布会话不销毁。
- 宿主页顶部工具条：状态（未启动/启动中/运行中/启动失败）、新建画布、选择已有、最近编辑、
  重新载入、模型同步状态、模型配置（跳到 Tarness 模型配置路由）。
- 渲染层通过 `window.ompStudioCanvas` 使用 `status / attach / setBounds / setVisible /
  navigate / reload / refreshModels / setTheme`，不暴露端口、PID、数据目录或密钥。

## 模型配置共享

- Tarness 是唯一配置源。`main.ts` 用 `createOmpModelsService({ agentDir: defaultOmpAgentDir() })`
  读取模型配置，`mapModelConfigToCanvasChannels` 把它映射成画布的渠道/分组/模型结构：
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
  GET 读取保持放行。

## 品牌、主题与选择器

- 画布 `WebContentsView` 使用独立 preload（`dist/canvas-preload.cjs`），通过
  `contextBridge.executeInMainWorld` 注入集成脚本，不改上游 `node_modules` 源码。
- 隐藏上游 chrome：配置/主题/文档/版本/GitHub 动作按钮、docs.canvas.best 与
  github.com/basketikun 外链、`logo.svg` 上游 LOGO、设置弹窗里的渠道/模型配置页签；
  页面标题固定为「无限画布 · Tarness」。
- 主题：宿主页观察 `html[data-theme]` 等根属性，把 Tarness 设计 token（背景、面板、文字、
  边框、主色、字体、圆角等）推给主进程，再送到画布 preload；注入的 `<style>` 覆盖 shadcn
  语义变量、`--workbench-*`、`--canvas-*` 系列变量，并同步 `.dark` 与 `color-scheme`、
  `WebContentsView` 背景色。浅色/深色与强调色变化实时生效，不需要重新加载。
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
- 画布服务运行后，主进程把 `infinite-canvas` MCP 端点写入 `~/.omp/agent/mcp.json`。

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
pnpm --dir apps/workbench run typecheck
node --test apps/workbench/dist/test/canvas-service.test.js \
  apps/workbench/dist/test/canvas-ipc.test.js \
  apps/workbench/dist/test/canvas-model-sync.test.js
cd apps/workbench-renderer && npx tsc -b && npx vitest run \
  src/canvas/canvasTheme.test.ts \
  src/canvas/InfiniteCanvasPage.test.tsx \
  src/canvas/canvasIntegration.test.ts
pnpm exec tsx scripts/verify-design-tokens.ts
pnpm exec tsx scripts/verify-css-selectors.ts
pnpm exec tsx scripts/verify-theme-attributes.ts
pnpm run build:desktop
pnpm run package:desktop
```