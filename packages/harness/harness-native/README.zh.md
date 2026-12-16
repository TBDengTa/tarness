---
description: "原生引擎驱动：把宿主内置循环注册为正式引擎，让路由能够选中、校验并回退到它。"
kind: "package-reference"
---

# @tarness/dsh-harness-native

[English](README.md) | 中文

## Summary

原生循环是宿主自己的 Agent 循环，而不是外部进程。本包把它以 `native` 这个 id 注册进 `ctx.harnesses`，让路由把内置路径视为一个已安装的引擎：路由到缺失引擎的模型会回退到 `native` 并记录 `degradedFrom`，没有任何规则的模型则直接落到 `native` 且 `available: true`。

该驱动不启动子进程，也不打开会话。`start()` 以 `unsupported-capability` 拒绝，所有能力位都声明为缺失，因为原生循环由宿主驱动，而不是由 harness 会话驱动。注册它不会改变任何回合的执行方式。

## Contents

- [使用本包](#使用本包)
- [实现说明](#实现说明)
- [模型体验](#模型体验)
- [已知限制与延后工作](#已知限制与延后工作)

## 使用本包

挂载插件，让路由可以解析到原生兜底：

```ts
import * as nativeHarness from '@tarness/dsh-harness-native/src/plugin.ts'

// cordis.yml 条目：harness-native
// inject: ['harnesses']
```

手动组装注册表时也可以直接注册提供方：

```ts
import { NativeHarness } from '@tarness/dsh-harness-native'

ctx.harnesses.register(new NativeHarness())
```

### 注册带来的变化

| 场景 | 未注册 native | 已注册 native |
|---|---|---|
| 模型路由到缺失引擎 | `available: false`，无替代 | `available: false`，`effective: 'native'`，记录 `degradedFrom` |
| 没有匹配规则的模型 | `available: false` | `available: true`，`effective: 'native'` |
| `permission: 'ask'` 启动请求 | 引擎声明 `none` 时被拒绝 | 同样被拒绝（`permission: 'none'`） |

## 实现说明

### 设计原则

- **只表态，不传输**：驱动存在的意义是让路由表能写出内置循环；它从不 spawn、从不流式输出、也不持有对话。
- **如实声明能力**：streaming、tool events、权限询问、resume、usage、模型覆盖与 MCP 全部为 `false`。把 `native` 当子进程用的调用方会立刻得到明确失败，而不是空的流。
- **行为零变化**：loop bridge 本来就对路由到 `native` 的请求交给原生路径；注册这个 id 只是给这个结果一个名字。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/native.ts`](src/native.ts) | `NativeHarness` 提供方与 `NATIVE_HARNESS_ID` |
| [`src/plugin.ts`](src/plugin.ts) | 注册提供方的 Cordis 插件 |
| [`src/index.ts`](src/index.ts) | 库导出 |

## 模型体验

### 原生引擎注册

#### 模型看到什么

本包不贡献任何内容。它只注册一个提供方 id，从不构造消息、提示词或工具声明；它所指向的原生循环在别处构建自己的请求。

#### Token 影响

无。注册这个驱动不会发出、缩短或加长任何请求。

#### KV 缓存影响

无。该驱动从不接触模型请求或其前缀。

## 已知限制与延后工作

- **不能通过 `start()` 直接执行**：原生循环无法通过 `HarnessSession` 接口驱动；需要它的调用方必须走宿主的 Agent 循环。
- **没有 resume 与用量上报**：驱动在注册表条目之外不暴露任何会话状态。
