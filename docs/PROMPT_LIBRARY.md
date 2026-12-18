# 提示词库（Prompt Library）

能力中心 ·「指令与提示词」下的内置提示词库，提供离线可用的精选提示词卡片浏览、搜索、分类/来源筛选、收藏、最近使用、分页、变量填写、一键复制与插入主对话。

## 入口

- 打开 **能力中心 → 指令与提示词**
- 二级页签：
  - **提示词库**：内置 1278 条离线精选提示词（卡片网格）
  - **指令**：原有的 Slash 命令列表
  - **我的模板**：原有基于工作区文件（`~/.omp/agent/prompts`、`.omp/prompts`）的提示词模板

内置提示词库不依赖活动 Runtime 会话，离线即可浏览、搜索、复制和插入；「我的模板」仍按原流程依赖会话。

## 数据来源与许可

内置数据由 `scripts/sync-prompt-library.mjs` 在维护阶段生成并提交到仓库，运行时不需要网络访问。当前共 6 个来源、1278 条：

| 来源 | 数量 | 许可 | 说明 |
| --- | ---: | --- | --- |
| StyleKit | 154 | MIT | 网页视觉风格、设计令牌与 Agent Prompt 指南 |
| MotionSites | 382 | MIT（仅免费项） | 动效与 3D 网站提示词，已排除 Premium |
| ScreenBench | 29 | MIT（免费样式） | 多屏 UI 设计系统 Guide + Design Tokens，不包含 Pro |
| Yao Open Prompts | 135 | CC BY 4.0 | 中文提示词合集，保留作者署名 |
| ChatGPT Shortcut | 278 | MIT | AiShort 中文场景化提示词 |
| prompts.chat | 300 | CC0 1.0 | 精选通用角色与开发者提示词 |

完整署名与来源说明见 `docs/PROMPT_LIBRARY_SOURCES.md`，应用内也可通过提示词库右上角 **来源与许可** 查看。

## 重新同步数据

```bash
node scripts/sync-prompt-library.mjs
# 仅同步部分来源
node scripts/sync-prompt-library.mjs --only=stylekit,motionsites
```

脚本会：

1. 按来源抓取公开/免费条目并做过滤（排除 MotionSites Premium、ScreenBench Pro 等付费内容）。
2. 归一化为统一字段与中文分类，生成稳定 ID、字数与配色预览。
3. 写入：
   - `apps/workbench-renderer/src/capabilities/promptLibrary/generated/index.ts`（轻量元数据索引）
   - `apps/workbench-renderer/src/capabilities/promptLibrary/generated/sources/<source>.ts`（按来源拆分的正文分片，按需懒加载）
   - `docs/PROMPT_LIBRARY_SOURCES.md`（自动生成的来源与许可清单）

## 前端结构

```
apps/workbench-renderer/src/capabilities/promptLibrary/
├─ PromptLibraryPane.tsx     # 头部、搜索/来源/分类筛选、卡片网格、分页、状态
├─ PromptCard.tsx            # 卡片：图标、来源、标题、摘要、标签、配色、收藏/复制/插入
├─ PromptDetailDrawer.tsx    # 详情抽屉：正文、变量填空、实时预览、复制/插入/来源链接
├─ AttributionDialog.tsx     # 来源与许可弹窗
├─ data.ts / logic.ts / storage.ts / types.ts
├─ promptLibrary.css
└─ generated/                # 同步生成的离线数据（请勿手改）
```

### 交互说明

- **搜索**：匹配标题、摘要、标签、分类、作者、许可与来源名称。
- **筛选**：分类横滑胶囊、来源下拉、快速筛选（全部 / 我的收藏 / 最近使用）。
- **分页**：每页 12 张卡片，筛选条件变化时自动回到第 1 页。
- **收藏与最近使用**：分别持久化到 `localStorage`（`tarness.promptLibrary.favorites.v1` / `tarness.promptLibrary.recent.v1`）。
- **变量填空**：自动识别 `{{变量}}` 与中文/英文 `[占位符]`，避开 Markdown 链接与 Tailwind 任意值写法；填写后预览与复制内容实时更新。
- **复制/插入**：卡片快捷操作会按需加载对应来源正文分片；详情抽屉支持先改变量再复制或插入主对话。

## 添加新来源

1. 在 `scripts/sync-prompt-library.mjs` 中实现 `syncXxx()` 适配器：注册 `source(...)` 元数据、调用 `addEntry(...)` 写入内容。
2. 如需新分类，在 `CATEGORIES` 与 `logic.ts` 的 `CATEGORY_ICONS` / CSS `data-source` 配色中补上。
3. 在 `promptLibrary/data.ts` 的 `SHARD_LOADERS` 中注册新的正文分片加载器。
4. 运行同步脚本与测试：

```bash
node scripts/sync-prompt-library.mjs --only=xxx
pnpm --filter @tarness/workbench-renderer exec vitest run src/capabilities/promptLibrary
```