---
name: infinite-canvas
description: Open and operate the Infinite Canvas (无限画布) built into the Tarness desktop app — read nodes, create text nodes, build generation flows, connect nodes, trigger image/video/audio generation, and query generation status. Use whenever the user asks to draw, arrange, or generate something on the canvas, or refers to the canvas, 画布, 节点, 生成流程, or selected nodes.
---

# 无限画布（Tarness 桌面内置）

画布是 Tarness **PC 应用**自带的能力（实现来自 `basketikun/infinite-canvas`，MIT）：
本地服务由主进程托管在 `127.0.0.1`，页面只在应用自己的窗口里呈现，没有 Web 版本。

## 打开画布

1. 画布服务在应用启动后自动常驻；它没跑起来时，让用户从**托盘菜单 → 无限画布**
   （macOS 也可用「显示 → 无限画布」，快捷键 ⇧⌘I）打开窗口。
2. 窗口打开后，MCP 工具连的就是当前这个画布；同一时间只操作一个画布。
3. 不要请用户复制 URL、JSON 或 token，也不要模拟鼠标点击。

## 工具

读取：

- `canvas_get_state`：当前画布概况（节点、选区、视口）。用户说“这个”“选中的”时传 `selectedOnly: true`。
- `canvas_get_nodes`：按 ID 读完整文本与生成参数。
- `canvas_list_models`：可用的图像/视频/音频模型。
- `generation_get_status`：查询已提交生成任务的完成情况。
- `prompts_search`：提示词库检索。
- `assets_list` / `canvas_view_image`：素材列表与图片内容判读。

写入：

- `canvas_create_text_nodes`：批量创建文本节点（`items`）。
- `canvas_create_generation_flow`：统一的生成流程创建入口，`mode` 指定用途，`autoRun: true` 才真正提交。
- `canvas_apply_ops`：增删改、移动、分组、连接节点、设置视口、对已有节点提交生成。
- `canvas_insert_media`：把素材或聊天里的参考图放进画布。
- `assets_add`：导入新素材。

## 工作流

1. 先 `canvas_get_state` 摸清现状，记住返回的 `projectId`，后续调用持续传入。
2. 需要模型能力时先 `canvas_list_models`，不要凭空编模型名。
3. 批量创建节点时留出间距，不要把节点叠在同一点。
4. 图片、视频、音频节点默认保持原始比例，只有用户明确要求时才变形。
5. 提交生成后用 `generation_get_status` 跟踪，不要把“已提交”当成“已完成”。
6. 画布被切换或窗口关闭后停止操作，不擅自改投其他画布。

## 风格

- 页面文案与节点内容默认中文。
- 生成流程尽量少而清楚，让用户一眼能看懂节点关系。
- 用户只描述结果时，直接给出节点与连线，不要反问“要不要我帮你建节点”。
