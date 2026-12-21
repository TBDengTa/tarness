# 与 orca 的能力对齐

[`stablyai/orca`](https://github.com/stablyai/orca) 是 Stably AI 的 ADE（Agent Development
Environment）：一个 prompt 分发给多个 CLI Agent，每个跑在自己的 git worktree 里，结果
并排比较后再决定合哪个。它把并行 Agent 拉回工程概念——Git、终端、浏览器、评审——而不是
再造一个模型入口。

Tarness 已经是桌面端 Agent 工作台，缺的正是这套「并行 + 评审 + 外部事件」的闭环。本文
记录逐项对齐的结论：**已有 / 本轮补上 / 待做**，以及统一 UI 组件的口径。

## 能力对照

| orca 能力 | Tarness 现状 | 本轮动作 |
| --- | --- | --- |
| 并行 worktree（一任务一 worktree） | 已有：`@tarness/git` 的 `addWorktree` / `listWorktrees` / `removeWorktree`，宿主侧 `apps/workbench/src/git-service.ts` 已注入 | 无 |
| **SSH Worktree**（Agent 跑在远端） | **已完成（P3-30）**：session-worktree 契约新增 `transport: "local" \| "ssh"`，`SessionWorktreesPane` 增加「在远端」开关，远端 list/create/remove（含确认 token）走独立端口；8 + 8 条测试 | 真实远端主机 / Electron 实点待人工验收 |
| **标注 AI Diff**（按行批注 → 回灌 Agent） | **已完成（P3-29）**：`review.annotate` 写回行地址注记，`annotations.prepare` 生成 prompt；`@tarness/review` 只做行地址解析，`DiffReviewPatch` 接入 Git 面板 | 无 |
| **Bots**（Slack / GitHub / Linear / 定时触发） | **已完成（P3-32）**：`bot-service.ts` 接 webhook / GitHub 事件流 / schedule，`bot.list` 查询 + `BotsPanel`（P3-34） | 真实外部 webhook / schedule 源尚未挂进默认宿主，示例见 `docs/bots/triage.md` |
| GitHub 原生集成 | 已有：`github-service.ts` + `GitHubPanel.tsx`，另有 `GitLabPipelines` | 无 |
| Linear 原生集成 | **已完成（P3-31）**：`apps/workbench/src/linear-service.ts` 复用 `@tarness/linear`，`LinearIssuePicker` 可从 issue 开远端 worktree | 无 |
| 设计模式（点元素取 HTML/CSS/截图进 prompt） | **已完成（P3-33，P3-39 改接线）**：拾取发生在对话浏览器**已有的**内置页面上（隔离世界遮罩 + 元素裁剪截图），经 `@tarness/design-mode` 校验清洗后写入所属对话的 composer；不再单独开 URL 内嵌页 | 仅 embedded 页面支持，原生/relay 页面显示不可用原因 |
| 终端分屏（WebGL、滚动保留） | 有 `packages/terminal` | 无 |
| 统一 UI 组件 | **主体完成（P3-34）**：CSS 选择器门禁已扫描整个 `apps/workbench-renderer`；`Select/Dialog/Toast/Table/Split` 原子补齐；历史/Bots 面板套入 `PanelFrame`，能力页按 P3-24 排除；颜色基线 320/48 → 273/47 | 剩余 273 处字面量按文件继续 token 化 |
| 移动端伴随 App | 明确不做 | — |
| Web 端 | 明确不做（只要桌面端） | — |

## 能力落地记录

> 后续复核：`@tarness/git` 已在 P3-28 整体删除（与宿主 `git-service.ts` 重叠且无消费者），SSH worktree argv 逻辑留在宿主 `git-service.ts` / `remote-session-worktrees.ts`；`@tarness/review` 与 `@tarness/bot` 已分别由 `review-service.ts`、`bot-service.ts` 消费。以下保留最初设计记录。


### `@tarness/git` 的 `remote.ts` —— SSH Worktree

只做三件事：`worktree add` / `list --porcelain` / `remove`，全部经 `ssh` 执行。

- 只构造 argv，不执行。执行留在宿主进程，那里已经有连接池和凭据。
- 参数一律 shell 引用：ssh 会把 argv 尾部交给远端登录 shell，不引用的话一个叫
  `feat/x; rm -rf ~` 的分支就是一条可用的远程命令。单引号用 `'\''` 转义，换行和 NUL 直接拒绝。
- `BatchMode=yes` 是默认项：不让一次后台调用卡在密码提示上。
- `parseWorktreeList` 读 porcelain 而不是对齐表格，后者跨版本会变。

### `@tarness/review` —— 标注 AI Diff

- `parseUnifiedDiff` 把补丁解析成**可寻址**的行：每行带 `oldLine` / `newLine`，删除行只有
  前像行号、新增行只有后像行号。这是「批注落在哪一行」唯一不歧义的定义。
- `annotate` 校验地址真实存在于补丁中，上下文行的前像侧直接拒绝——否则一次重写就会让批注
  悄悄指到别的行。
- `renderPrompt` 把批注渲染成 Agent 能直接执行的指令：文件标题、`path:line (current side)`、
  批注正文，再附上该行当前内容。Agent 丢了上下文也能改。
- `draftCommitMessage` / `draftPullRequest` 是**草稿**：从改动面推断 scope 与 conventional
  type，列出文件与增删行数，批注作为 review notes 附上。人才是决定者。

### `@tarness/bot` —— 入站事件

- 定义是磁盘上的 markdown：front matter 写接线（触发源、标签、agent、base 分支），
  `## Soul` 写性格，`## Memory` 写积累。没有数据库才能被读、被改、被 diff。
- `matches` 的语义：触发源必须匹配；声明了标签的 bot 只有在事件带其一才响应，「没有标签」
  不等于「同意」。
- `planRun` 产出一任务一 worktree 的落点：`bot/<botId>/<event>` 分支 +
  `worktrees/<botId>/<source>-<event>` 目录，并把 soul、memory、事件正文组装成 prompt。

## 统一 UI 组件口径

现状问题：`apps/workbench-renderer` 的样式是 omp-studio 历史选择器（`verify-css-selectors`
因此把它整目录豁免），新面板（review / bot / linear / design mode）再长一套就会失控。

统一到四层，禁止第五种写法：

1. **Token 层**：**已经有了，就是 `styles/tokens.css`**（590 行 / 368 个属性：`--sp-*`、`--r-*`、
   `--fs-*`、`--bg`/`--surface`/`--text`/`--border`/`--accent`，浅色块 + `[data-theme="dark"]`
   块 + 一段旧名别名）。所以这一层不是新建，是**加锁**：`verify-design-tokens` 门禁三条 ——
   `tokens.css` 内不许有悬空的 `var()`、颜色字面量必须深浅成对、调色板文件之外的字面量按文件
   记账只减不增（P3-34 后当前 273 处 / 47 个文件，见 `scripts/design-tokens.baseline.json`）。新增 `--tarness-*` 命名空间
   会直接违反「禁止第五种写法」。
2. **原子层**：`Button`、`Field`、`Badge`、`EmptyState`、`IconButton`、`Toggle`、`Tabs`、`Select`、`Dialog`、`Toast`、`Table`、`Split` 均已落地（`apps/workbench-renderer/src/ui/`，见 `docs/P3-14.md`、`docs/P3-34.md`）—— 位置定在 Renderer 内部而非新包，因为加依赖边要动 lockfile 与 `pnpm install`。样式一律写在 `styles/components.css`，不新增 CSS 入口。`Select` 已与旧自绘 `AppSelect.tsx` 合并，保留 `SurfaceContext` document/window 与 dialog/body portal 语义，所有调用点改名后删除了旧实现。
3. **面板层**：`PanelFrame`（标题栏 + 工具栏 + 内容区 + 空态）。Git / 历史 / 评审 / Bots 均套同一个 frame（评审随 `GitWorkbench`，历史 `NativeArchivePane` 已迁，Bots 为新建 `BotsPanel`）；能力页是带自己的 `h1` 与页面级 tabs 的二级页面，按 P3-24 口径明确排除，不套 PanelFrame。
4. **Diff 层**：`DiffViewer` 由 `@tarness/review` 的行地址驱动，批注气泡挂在行上而不是
   浮层里；行高、等宽字体、增删底色三处固定，不随面板变。

迁移状态：**token 层已用门禁锁住**（`docs/P3-13.md`），原子层与 `PanelFrame` 已就位
（`docs/P3-14.md`、`docs/P3-15.md`），`DiffViewer` 已落地（`docs/P3-16.md`）；P3-34 把
`verify-css-selectors` 的豁免名单收回，`apps/workbench-renderer/` 整个目录进入扫描范围
（6 处改写为 keyed，其余 75 行规则带 `css-selector-gate:` 说明注释），并把
`preview/managedBrowserDemo.css` 的固定演示调色板移入 `tokens.css` 的 `.mbd-page` 变量，
颜色基线从 320 处 / 48 文件降到 273 处 / 47 文件。剩余颜色字面量继续按 baseline 头部文件
逐个映射到语义 token，不做会破坏 `oklch` 色相派生或 mask 的机械替换。

## 下一步

1. 颜色预算收尾：剩余 273 处字面量 / 47 个文件（`onboarding.css` 26、`canvas.css` 24、
   `thinkingSlider.css` 21、`mobile.css` 19、`files.css` 16 等），按 baseline 头部文件
   逐个换成语义 token，每步 `verify-design-tokens.ts --update` 只减不增。
2. 真机验收：在 Windows 桌面环境起 Electron 把 Git / 能力 / 历史 / 评审 / Bots 面板与
   SSH worktree 实点一遍（P3-30 的真实远端主机同样需要一台可连的 SSH 目标机）。
3. 宿主默认栈补齐：把真实 `packages/experimental/webhook` runtime 与 schedule 调度源
   挂进默认桌面宿主；给 `BotsPanel` 接导航入口。
4. 另一条线：根 `tsconfig.host.json` 仍红（`@tarness/dsh-sdk-protocol` 缺导出、
   `apps/web/tests` 引用不存在文件），以及根 `pnpm install` 尚未跑通，另行处理。
## 复核补充：协议里已经有标注与 worktree 契约

写完上面三节后核对 `packages/workbench/studio-protocol/src/contracts/`，发现两件事必须先说明，
否则会重复造轮子：

- `annotations.ts` 已定义 `AnnotationSource` / `AnnotationNote` / `AnnotationBundle`，以及
  `annotations.capture`（抓取 message / quote / file / diff）与 `annotations.prepare`
  （把 sources + notes 变成 `{ prompt, staleSources }`）。也就是说「标注 → 回灌 Agent」的
  协议层本来就有，`@tarness/review` 与它是重叠的。正确做法是让 `review` 只承担
  **行地址解析**（`parseUnifiedDiff` 给出的 `oldLine` / `newLine`），把注记交给
  `annotations.prepare` 生成 prompt，而不是自己再拼一套 prompt 文案。
- `session-worktrees.ts` 已有 session 级 worktree 契约。SSH worktree 应当作为该契约的
  一个 transport 变体接入（本地 / `ssh`），而不是另开一条命令通道；`remote.ts` 只是
  这个变体的 argv 构造器。

因此当前状态应理解为：**能力有了，接线还没做**。`review` 与 `bot` 目前是独立包，
测试齐（35 个用例全绿），但还没有消费者；接线的第一步是上面第 2、3 条。这与
`@tarness/git` 的处境一致——移植过来的宿主实现比预想的完整，新包只有在被真正引用后
才算落地，否则应当在一次清理提交里删掉，避免同一份能力维护两遍。