---
description: "模型到引擎的路由：把用户选中的模型解析成应服务它的引擎，引擎缺席时降级到已注册的替代者。"
kind: "package-reference"
---

# @tarness/dsh-harness-routes

[English](README.md) | 中文

## 概述

本包每一步只回答一个问题：用户选中的模型该由哪个 agent loop 服务。判定顺序是显式声明、配置规则、内置品牌规则——`kimi-*` 与 `moonshot` 走 Kimi 引擎，`claude-*` 走 Claude，`gpt-5-codex` 走 Codex，通用兼容模型留在原生 loop。

结果自带可用性：选中的引擎没装时，`effective` 给出已注册的替代者，会话照常打开而不是失败。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

## 使用本包

服务以 `ctx.harnessRoutes` 安装，并向 `ctx.harnesses` 查询可用性。

```ts
import { Context } from '@tarness/cordis'
import { HarnessRoutes } from '@tarness/dsh-harness-routes'

const routes = new HarnessRoutes(ctx, {
  fallback: 'native',
  rules: [{ modelPrefix: 'kimi', harness: 'kimi' }],
})

const decision = routes.resolve({ provider: 'relay', model: 'kimi-k2' })
// { harness: 'kimi', reason: 'rule', available: true, effective: 'kimi' }
```

### 声明规则猜不到的模型

```ts
routes.register({ provider: 'relay', model: 'k2-turbo', harness: 'kimi', aliases: ['k2'] })
```

### 读取路由表

| 调用 | 返回 |
|---|---|
| `resolve(request)` | 选中引擎、判定层、可用性、实际该启动的引擎 |
| `candidates()` | 这张表能产出的全部引擎 |
| `describe()` | 声明、展开后的规则、兜底引擎 |

## 理解实现

### 设计理念

- **模型先于路由**：带品牌的模型 id 自己就能定案，一个中转站混装多家也能各归各的引擎。
- **降级不失败**：解析永远有结果，可用性是一个字段而不是异常。
- **拼写容错放在边缘**：带大写的规则在匹配前会配对一条小写孪生，因为网关既可能发 `MiniMax-M2` 也可能发 `minimax-m2`。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/routes.ts`](src/routes.ts) | `HarnessRoutes`：声明、规则、解析、可用性 |
| [`src/defaults.ts`](src/defaults.ts) | 内置的模型前缀规则与路由名规则 |
| [`src/types.ts`](src/types.ts) | 决策、选项、快照的词汇表 |

## 模型体验

### 路由一次选择

#### What the model sees

没有变化。`resolve` 只决定哪个 loop 接收对话，提示词、工具与历史都不经本包改动。

#### Token effect

逐轮没有影响。解析是纯内存查表，不产生任何序列化输出。

#### KV Cache effect

会话内没有影响。路由从不改写请求前缀，因此停在同一个引擎上的会话缓存保持有效。

## 已知限制与延期工作

- **不查能力**：路由只看注册情况，缺少 `toolEvents` 的引擎仍会被选中；调用方在启动前自行核对能力。
- **只做前缀**：匹配是 `startsWith` 加精确路由名，没有 glob 或正则规则。
- **不探测端点**：端点撑不起该引擎时照样路由，这个判断在 `@tarness/dsh-harness-probe`。
- **两种拼写之外的大写变体**不会自动生成；网关发 `MINIMAX-M2` 时需要显式规则。