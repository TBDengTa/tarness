---
description: "Cordis 插件：把一个 ACP 引擎发布到 ctx.harnesses，并让它的子进程走子进程缝。"
kind: "package-reference"
---

# @tarness/dsh-harness-acp-plugin

[English](README.md) | 中文

## 概述

本插件把一个 ACP 引擎发布到 `ctx.harnesses`。它读取引擎命令、参数与环境，构造 `AcpHarness`，并绑定两个宿主缝：`spawn` 走 `ctx.subprocess`，让子进程继承清洗后的环境与托管的进程范围；`connect` 把子进程 stdio 包进本包的 NDJSON 传输。

注册关系绑定在插件 fiber 上，卸载插件不会留下无人管理的 Provider。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

## 使用本包

```yaml
- id: harness-kimi
  name: '@tarness/dsh-harness-acp-plugin'
  config:
    providerName: kimi
    family: moonshot
    command: kimi
    args: ['acp']
    permission: never
    graceMs: 5000
    env:
      KIMI_HOME: /data/engines/kimi/relay
      TARNESS_ENGINE_KEY: ${KIMI_API_KEY}
```

### 配置字段

| 字段 | 默认值 | 含义 |
|---|---|---|
| `providerName` | `acp` | 在 `ctx.harnesses` 上的注册名 |
| `family` | `acp` | 切换判定使用的会话家族 |
| `command` | 必填 | 引擎可执行文件 |
| `args` | `['acp']` | 追加到命令后的参数 |
| `permission` | `never` | 权限提示的应答策略 |
| `env` | `{}` | 子进程附加环境，会被会话级 env 覆盖 |
| `graceMs` | `5000` | 托管进程范围的终止宽限 |

### 子进程继承什么

| 方面 | 来源 |
|---|---|
| 命令与参数 | `argv = [command, ...args]` |
| 工作目录 | 会话的 `cwd` |
| 环境 | 清洗后的父环境 + 插件 `env` + 会话 `env` |
| stdio | 三条流全部 `pipe` |
| 生命周期 | 由 `ctx.subprocess` 托管的进程范围 |

## 理解实现

### 设计理念

- **插件只做粘合**：任何协议逻辑都不在这里，Provider 与传输各自独立成包；本文件只读配置、绑缝。
- **注册随 fiber 释放**：`ctx.effect` 让注册项跟随插件销毁，重载不会留下仍在应答的旧 Provider。
- **不碰凭据**：插件只转发配置里给出的环境名与值，从不读写密钥存储。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置 schema、`spawn` 绑定、`connect` 绑定、注册 |

## 模型体验

### 引擎进程启动

#### What the model sees

没有新增内容。引擎以自己的系统提示与工具集启动，Tarness 只贡献 `argv`、工作目录和配置给出的环境项。

#### Token effect

没有。启动进程不追加提示文本，也不改变请求。

#### KV Cache effect

逐轮没有影响。新的子进程带着空的引擎侧缓存启动，这属于进程启动的属性，不是本插件的行为。

## 已知限制与延期工作

- **一个插件实例一个引擎**：发布三个引擎需要三条配置。
- **没有就绪探测**：`command` 写错会表现为 `initialize` 失败，而不是启动前检查。
- **stderr 接了但不读**：引擎诊断被丢弃，没有转发到宿主日志。
- **没有重启策略**：引擎崩溃不会被自动拉起，调用方看到请求被拒绝后需新开会话。
