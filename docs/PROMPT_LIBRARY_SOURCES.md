# 内置提示词库数据来源与许可

> 本文件由 `scripts/sync-prompt-library.mjs` 自动生成。生成的数据文件位于 `apps/workbench-renderer/src/capabilities/promptLibrary/generated/`。

## 来源概览

| 来源 | 条目数 | 作者 | 许可 | 主页 |
| --- | ---: | --- | --- | --- |
| StyleKit | 154 | AnxForever | [MIT](https://github.com/AnxForever/stylekit/blob/dev/LICENSE) | https://www.stylekit.top/zh |
| MotionSites | 382 | MotionSites Community | [MIT](https://opensource.org/license/mit) | https://motionsites.ai/ |
| ScreenBench | 29 | ScreenBench | [MIT](https://github.com/xintu1314/screenbench/blob/main/LICENSE) | https://screenbench.dev/ |
| Yao Open Prompts | 135 | 姚金刚 | [CC BY 4.0](https://github.com/yaojingang/yao-open-prompts/blob/main/LICENSE) | https://github.com/yaojingang/yao-open-prompts |
| ChatGPT Shortcut | 278 | AiShort / rockbenben | [MIT](https://github.com/rockbenben/ChatGPT-Shortcut/blob/main/LICENSE) | https://www.aishort.top/ |
| prompts.chat | 300 | prompts.chat community | [CC0 1.0](https://github.com/f/awesome-chatgpt-prompts/blob/main/LICENSE-CC0) | https://prompts.chat/ |

合计：**1278** 条提示词，运行时完全离线可用。

## 收录与过滤原则

- StyleKit：收录官方 API 已发布的视觉风格与 Agent Prompt 指南，遵循 MIT 许可。
- MotionSites：收录开源提示词集合中非 Premium 的公开免费条目，保留来源链接；不收录付费内容。
- ScreenBench：仅收录开源仓库中免费提供的 UI 设计系统（Guide + Design Tokens），不包含 Pro 商业样式。
- Yao Open Prompts：收录中文提示词正文并保留作者、来源与 CC BY 4.0 署名信息。
- ChatGPT Shortcut（AiShort）：收录中文场景提示词，遵循 MIT 许可。
- prompts.chat / awesome-chatgpt-prompts：精选通用角色与专业任务提示词，提示词内容遵循 CC0 1.0。

## 重新同步

```bash
node scripts/sync-prompt-library.mjs
node scripts/sync-prompt-library.mjs --only=stylekit,motionsites
```

同步脚本只读取公开、免费、许可清晰的条目；若上游站点结构变化导致个别来源失败，请检查脚本中的适配器并重新运行。
