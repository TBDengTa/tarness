---
description: "跨引擎交接摘要：把一段对话变成另一个 agent loop 能接着干的说明。"
kind: "package-reference"
---

# @tarness/dsh-harness-handoff

[English](README.md) | 中文

## 概述

跨引擎家族不等于换模型：接手的 loop 从没见过这段对话。本包把已发生的事整理成新引擎能直接用的说明——两端身份、目标、以及对话里最新的那部分；预算从尾部往前花，保证当前请求一定留得下。

同家族切换不产出任何说明，因为这些引擎本来就共用一种历史格式。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

## 使用本包

```ts
import { planHandoff } from '@tarness/dsh-harness-handoff'

const plan = planHandoff({
  from: { harness: 'kimi', family: 'moonshot', model: 'kimi-k2' },
  to: { harness: 'claude', family: 'anthropic', model: 'claude-sonnet-4' },
  messages: conversation,
  objective: 'Ship the retry policy with tests',
  budget: 2000,
})

if (plan.required) engine.send({ text: plan.text })
```

### 说明里有什么

| 小节 | 内容 |
|---|---|
| 标题 | `# Handoff: <from> → <to>` |
| 两端 | 各引擎的 harness、family、model |
| 目标 | 调用方给的目标，缺省为"继续任务" |
| 对话进度 | 带编号的转录，从旧到新 |
| 如何继续 | 重新读文件，不要只信这份摘要 |

## 理解实现

### 设计理念

- **从尾部裁剪**：最新一条消息承载着当前请求，所以预算倒着花，最后再把转录恢复成时间正序。
- **纯函数**：不读盘、不调模型、不看时钟——同样输入永远同样输出，好测也可缓存。
- **同家族静默**：`required: false` 让调用方不必为没人需要的说明付钱。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/handoff.ts`](src/handoff.ts) | `planHandoff`：前言、预算分配、截断 |
| [`src/types.ts`](src/types.ts) | 两端、消息与计划的词汇 |

## 模型体验

### 给新引擎做交底

#### What the model sees

在下一次请求之前插入一段 user 角色的说明。它写明两端的 `harness`、目标与保留下来的转录，并明确自己不是原始对话。

#### Token effect

受 `budget` 约束，默认 2000 token。裁剪先整条丢弃再考虑截字，因此估算贴近真实开销，而不是把每条都削薄。

#### KV Cache effect

没有影响。说明只在切换边界发一次，接手引擎的缓存从这次请求建立的前缀开始。

## 已知限制与延期工作

- **只做截断不做摘要**：说明是选择与切字，不是语义压缩；预算很小时，早期的重要决定可能丢失。
- **按字符估算**：默认计数器假设 4 字符 1 token，对中文会低估，需要准确时应由调用方传 `countTokens`。
- **工具信息被拍平**：工具消息以纯文本进入，调用参数与结果的形状丢失。
- **不含文件内容**：说明只指出文件，不嵌入内容，重读交给接手引擎。
