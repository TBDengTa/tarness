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
| **SSH Worktree**（Agent 跑在远端） | **已打通到面板**：`worktree.createRemote` 协议操作 + `DesktopGitService.execute` 分发 + Git 面板菜单项（不依赖 prompt，用 confirm 说清目标机 / 基线 / 新分支），14 条 `git-service` 测试、19 条模块测试 | 待做：窗口内实点验证、`SessionWorktreesPane` 里的「在远端」开关、远端 worktree 的移除入口 |
| **标注 AI Diff**（按行批注 → 回灌 Agent） | 无（全库 `annotation` 命中 0） | **已补**：新包 `@tarness/review` |
| **Bots**（Slack / GitHub / Linear / 定时触发） | 无独立包 | **已补**：新包 `@tarness/bot` |
| GitHub 原生集成 | 已有：`github-service.ts` + `GitHubPanel.tsx`，另有 `GitLabPipelines` | 无 |
| Linear 原生集成 | 只读层已落地：`@tarness/linear`（`client` + `prompt`，33/33），无消费者 | 待做：`linear-service.ts` + 渲染层 issue 选择器 + 从 issue 开 worktree |
| 设计模式（点元素取 HTML/CSS/截图进 prompt） | 逻辑层已落地：`@tarness/design-mode`（校验 + 选择器 + 裁 CSS + 洗 HTML，39/39），无消费者 | 待做：渲染层内嵌 `WebContentsView` + 拾取遮罩 + `capturePage` 截图 |
| 终端分屏（WebGL、滚动保留） | 有 `packages/terminal` | 无 |
| 统一 UI 组件 | 渲染层样式仍沿用 omp-studio 历史选择器，未 keyed | 待做，见下节 |
| 移动端伴随 App | 明确不做 | — |
| Web 端 | 明确不做（只要桌面端） | — |

## 本轮新增的三个件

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
   记账只减不增（当前 439 处 / 50 个文件，见 `docs/P3-13.md`）。新增 `--tarness-*` 命名空间
   会直接违反「禁止第五种写法」。
2. **原子层**：`Button`、`Field`、`Badge`、`EmptyState` 已落地（`apps/workbench-renderer/src/ui/`，
   见 `docs/P3-14.md`）—— 位置定在 Renderer 内部而非新包，因为加依赖边要动 lockfile 与
   `pnpm install`，Windows 那份 `node_modules` 是空的，加了就彻底构建不了。样式一律写在
   `styles/components.css`，不新增 CSS 入口。剩下八个（`IconButton`、`Select`、`Toggle`、
   `Tabs`、`Dialog`、`Toast`、`Table`、`Split`）未开工；`Select` 要先和已有的自绘
   `AppSelect.tsx` 合并，属于「看界面才能定」的一类。
3. **面板层**：`PanelFrame`（标题栏 + 工具栏 + 内容区 + 空态）、`PanelToolbar`、
   `PanelList`。Git / 能力 / 历史 / 评审 / Bots 全部套同一个 frame，保证左侧导航切换时
   骨架不动。
4. **Diff 层**：`DiffViewer` 由 `@tarness/review` 的行地址驱动，批注气泡挂在行上而不是
   浮层里；行高、等宽字体、增删底色三处固定，不随面板变。

迁移顺序：**token 层已用门禁锁住**（`docs/P3-13.md`），原子层与 `PanelFrame` 已就位
（`docs/P3-14.md`、`docs/P3-15.md`），`DiffViewer` 已落地（`docs/P3-16.md`）——四层都有代码与
测试，缺的是把五个既有面板搬进 `PanelFrame`、把 `GitPatch.tsx` 换成 `DiffViewer`。
「开窗口逐屏对照」不再是空话：`apps/workbench-renderer/ui-gallery/` 用 esbuild + 无头
Chromium 把组件层渲染成图（`docs/P3-18.md`），第一张截图就抓出批注带缩进算错字体上下文。
每步把新选择器 keyed，keyed 一批就从 `verify-css-selectors` 的豁免名单里
收回一批，直到 `apps/workbench-renderer/` 整个回到扫描范围。
颜色侧并行推进的是那 439 处字面量，按 baseline 头部（`styles/workbench.css` 92 处起）逐文件还。

## 下一步

1. SSH Worktree：**已打通到面板**（`docs/P3-11.md` + `docs/P3-12.md`）—— 协议操作
   `worktree.createRemote`、宿主分发、Git 面板入口都有了，剩下只有「开窗口实点一次」。
   两轮各修掉一个真 bug：`sshArgv` 把 `--` 放在 destination 之后（所有远端命令必失败）；
   `git worktree list -z` 需要 Git ≥ 2.36（Ubuntu 22.04 的 2.34 上整个 worktree 读取抛错）。
   下一步是接到 `SessionWorktreesPane`（那里有真输入框），并补 `worktree.removeRemote`。
2. `review` 接渲染层：**DiffViewer 已落地**（`docs/P3-16.md`），渲染侧那份手写补丁
   解析器已删（`docs/P3-17.md`：`GitPatch.tsx` 整个删掉，`FilePane` 走同一个解析器；顺带让
   解析器接受「只剩 hunk」的片段，否则切头之后的输入会被整段丢掉；两处上游 bug 顺手修掉：
   六个包 `main: lib/index.js` 从来没被生成过（`outDir` 是 `lib/types`），`parseUnifiedDiff`
   读不了以换行结尾的真实补丁）。`split` 双栏也已进 `DiffViewer`（`docs/P3-19.md`；
   `docs/P3-20.md` 纠正了那一轮的结论并补出 `PatchView`）。剩的是把批注写回
   `client.command("review.annotate")`——`annotations.capture` / `annotations.prepare` 的契约
   已在 `studio-protocol` 里，渲染层还没接。
3. `bot` 接调度：`packages/schedule` 已有定时能力，`webhook` 触发直接复用；
   GitHub 触发复用 `github-service.ts` 的事件流。
4. Linear：**只读部分已落地**（`@tarness/linear`，见 `docs/P3-7.md`）；还差宿主
   `linear-service.ts` 与渲染层 issue 选择器。「从 issue 开 worktree」不再被卡住：
   `worktree.createRemote` 现在能直接吃 issue 的分支名，缺的只是那个选择器。
5. 设计模式：**逻辑层已落地**（`@tarness/design-mode`，见 `docs/P3-8.md`：校验、选择器、
   裁剪 CSS、清洗 HTML、prompt 块）；还差渲染层的内嵌 `WebContentsView` + 拾取遮罩 +
   `capturePage` 截图，以及把四元组送进 composer。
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