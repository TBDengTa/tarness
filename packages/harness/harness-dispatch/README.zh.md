---
description: "把一次模型选择变成拥有下一轮的 loop：原生，或一个已打开的引擎会话。"
kind: "package-reference"
---

# @tarness/dsh-harness-dispatch

[English](README.md) | 中文

## 概述

Dispatch 回答的是"下一步跑什么"。它先问路由这个模型归谁，再看那个引擎装没装，然后要么报告原生 loop 继续持有这一轮，要么把引擎会话打开交给调用方。

不做缓存：每次 `open` 都重新读路由表，所以中途装上新引擎的用户在下次分发就能用上。启动失败会向上抛，不会悄悄退回。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

## 使用本包

```ts
import { HarnessDispatch } from '@tarness/dsh-harness-dispatch'

const dispatch = new HarnessDispatch(ctx)
const result = await dispatch.open({
  sessionId: 'session-1',
  cwd: '/workspace/project',
  provider: 'moonshot',
  model: 'kimi-k2',
  baseUrl: 'https://relay.example.com/v1',
  apiKey: process.env.MOONSHOT_API_KEY,
})

if (result.kind === 'native') {
  // 现有 agent loop 继续持有这一轮
} else {
  await result.session.send({ text: 'hello' })
}
```

### 两种结果

| 结果 | 含义 |
|---|---|
| `{ kind: 'native' }` | 没有启动任何引擎进程，原生 loop 持有这一轮 |
| `{ kind: 'harness', session }` | 引擎已启动，会话归调用方所有，用完要 dispose |
| `degradedFrom` | 模型本该归属的引擎没有安装 |

## 理解实现

### 设计理念

- **只有一个决策点**：路由负责判定，分发负责执行，两者都不重复对方的逻辑。
- **先看可用性再启动**：引擎缺席时变成一次原生回合，而不是注册表异常。
- **会话归调用方**：分发从不销毁自己打开的会话，因为调用方可能要用它跑完整个对话。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/dispatch.ts`](src/dispatch.ts) | `HarnessDispatch.open`：解析、判可用性、启动 |
| [`src/types.ts`](src/types.ts) | 请求与结果词汇 |

## 模型体验

### 打开归属的 loop

#### What the model sees

分发本身不添加任何内容。原生分支没有进程；引擎分支由引擎提供它自己的系统提示，`DispatchRequest` 不携带提示词。

#### Token effect

没有。分发把 `provider`、`model`、`baseUrl` 原样转发，不产生也不改写任何请求文本。

#### KV Cache effect

轮内没有影响。启动引擎的分发会开一份空的引擎侧缓存，这属于进程启动的属性。

## 已知限制与延期工作

- **不驱动轮次**：分发只负责打开并返回，`send`、`cancel`、`dispose` 都归调用方。
- **不复用会话**：每次 `open` 都开新会话，调用方应持有返回的会话而不是逐轮重开。
- **不接能力探测**：`@tarness/dsh-harness-probe` 的 `canServe` 结论未被使用，端点撑不起的引擎照样会启动并在首个请求失败。
- **不重试**：启动失败在第一次就抛出。
