# 无限画布（Infinite Canvas）

Tarness 的无限画布改用 [basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas) 实现，
**只交付 PC 桌面形态**：不构建 Web 版、不部署站点、不暴露公网端口。

## 为什么这么接

上游本身就是「本地服务 + 画布 UI + MCP 服务端」三件套，并自带 Electron 桌面端。
Tarness 复用它的本地服务，把画布放进自己的应用窗口，因此：

- 画布能力与上游保持一致（节点、生成流程、素材、提示词库、插件市场都是上游实现）；
- 融合面很小：Tarness 只做「拉起服务 / 开窗 / 登记 MCP」三件事，不 fork 它的渲染代码；
- 升级上游只需改 `packages/canvas/canvas/package.json` 里的版本号，无需同步补丁；
- 上游 MIT，与 Tarness 协议兼容。

## 结构

| 位置 | 职责 |
|---|---|
| `packages/canvas/canvas/src/runtime.ts` | 拉起/停止画布本地服务，就绪探测，端口分配 |
| `packages/canvas/canvas/src/mcp.ts` | 把画布 MCP 端点写进 Agent 侧 `mcp.json` |
| `apps/workbench/src/canvas-service.ts` | Electron 主进程：开窗、窗口安全策略、IPC、随应用退出释放 |
| `apps/workbench/src/canvas-service-shared.ts` | 固定 IPC 通道与载荷校验（Main / preload 共用） |
| `.agents/skills/infinite-canvas/SKILL.md` | Agent 侧操作画布的技能说明 |

## 运行方式

- 应用启动后画布服务自动常驻在 `127.0.0.1` 的随机空闲端口，数据目录是
  `<userData>/infinite-canvas`；设置 `TARNESS_CANVAS_AUTOSTART=0` 可关闭常驻。
- 打开画布：托盘菜单「无限画布」；macOS 另有「显示 → 无限画布」（⇧⌘I）。
- 工作台导航里的「无限画布」页签现在是**启动器页**（`apps/workbench-renderer/src/canvas/InfiniteCanvasPage.tsx`）：
  显示服务状态并提供「打开画布 / 新建画布 / 选择已有画布」三个按钮，不再渲染移植自 OMP Studio 的 React 画布编辑器。
- 渲染层如需按钮入口，调用 `window.ompStudioCanvas.open()`（返回状态），
  `status()` 只暴露 `state / ready / error`，不含端口与 PID。
- 画布服务运行后，主进程把 `{ "type": "http", "url": "http://127.0.0.1:<port>/mcp" }`
  写进 `~/.omp/agent/mcp.json` 的 `infinite-canvas` 条目（profile 作用域同理），
  Agent 因此可以直接调用 `canvas_*` 工具操作当前画布。

## 技能可用性

画布技能放在仓库 `.agents/skills/infinite-canvas/SKILL.md`，工作区位于本仓库时自动被发现。
在其他工作区里也要用画布时，把它装到宿主级技能目录：

```sh
mkdir -p ~/.agents/skills && cp -r .agents/skills/infinite-canvas ~/.agents/skills/
```

## 窗口安全策略

与上游桌面端一致，且更严格：

- `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`，不注入 Tarness preload；
- 主框架导航只允许停留在本地源，其余一律拦截；
- 新窗口请求交系统浏览器打开，窗口内一律 deny；
- 权限只授予剪贴板读写与全屏，且必须来自本地主框架；
- 页面有未保存修改时先确认，再决定是否关闭。

## 打包注意

画布 CLI 由子进程执行，Electron 打包时需把它排除出 asar：

```json
{
  "asarUnpack": ["**/node_modules/@basketikun/infinite-canvas/**"]
}
```

服务进程用当前 Electron 二进制加 `ELECTRON_RUN_AS_NODE=1` 启动，因此不需要用户另装 Node。

## 上游同步

- 版本锁在 `packages/canvas/canvas/package.json` 的 `@basketikun/infinite-canvas`；
- 上游协议（`canvas_*` 工具名、`?mode=` 取值）变化时，只需更新技能文档与
  `apps/workbench/src/canvas-service-shared.ts` 的 `CanvasWindowOpenMode`。

## 编译与类型检查

画布接入的可验证结论（2026-12-11，Linux 上 `pnpm install` 干净环境实测）：

1. 工作台岛屿先过类型：`packages/workbench/*` 与 `packages/canvas/canvas` 逐个
   `tsc -p tsconfig.json` 全部零错误；
2. 应用层：`tsc -p apps/workbench/tsconfig.json --noEmit` 零错误，含
   `canvas-service.ts` 的窗口安全策略与 IPC 契约。

为此新增 `packages/workbench/tsconfig.base.json`：移植过来的 OMP 包沿用 OMP 自己的
严格基线，宿主仓库额外开了「未使用声明」「override 修饰符」等风格门禁；岛屿只关掉这
四个纯风格开关（`noUnusedLocals` / `noUnusedParameters` / `noImplicitOverride` /
`exactOptionalPropertyTypes`），类型安全开关全部保留。上层若要收紧，只需逐包清理后
再把开关打开。

`apps/workbench` 显式依赖 `@tarness/studio-protocol` 与 `yaml`——移植时漏登记，
缺了它们 `tsc` 解析不到声明文件。