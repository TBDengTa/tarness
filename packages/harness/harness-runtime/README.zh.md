---
description: "内置引擎运行时解析包：定位随桌面端分发的 CLI 引擎，不经 shell 或窗口启动，并隔离引擎的家目录与环境变量。"
kind: "package-reference"
---

# @tarness/dsh-harness-runtime

[English](README.md) | 中文

## Summary

解析内置 Agent CLI 引擎的可执行文件与启动参数。解析顺序是：显式配置的非默认命令、桌面端 `resources/engines/<platform>-<arch>/` 内置目录、开发缓存目录，最后才回退到 PATH 上的默认命令名。包会校验清单、阻止入口路径逃逸出引擎目录，并构造隔离环境：把引擎的家目录与临时目录指向 Tarness 自己的目录，同时清掉继承来的凭据和第三方引擎家目录变量。

## Contents

- [使用本包](#使用本包)
- [理解实现](#理解实现)
- [Model Experience](#model-experience)
- [已知限制与后续工作](#已知限制与后续工作)

## 使用本包

### 解析引擎命令

```ts
import { resolveEngineCommand } from '@tarness/dsh-harness-runtime'

const resolved = resolveEngineCommand({ engine: 'codex', args: ['app-server', '--stdio'] })
console.log(resolved.source, resolved.command, resolved.args)
```

### 构造隔离环境

```ts
import { buildIsolatedEngineEnvironment } from '@tarness/dsh-harness-runtime'

const env = buildIsolatedEngineEnvironment({
  engine: 'kimi',
  homeDir: '/data/tarness/engines/kimi/profile',
  tempDir: '/data/tarness/engines/kimi/tmp',
  extraEnv: { MOONSHOT_API_KEY: key },
})
```

`buildIsolatedEngineEnvironment` 保留 `PATH`、代理、证书等普通系统变量，删除父环境里所有引擎家目录变量和形似凭据的变量，合并显式配置的环境，最后强制把 `HOME`、`USERPROFILE`、`TMP`、`TEMP`、`TMPDIR` 以及对应引擎家目录变量指向 Tarness 自己的目录。

## 理解实现

### 设计原则

- **先内置、后 PATH**：`codex`、`kimi`、`mcode` 这类默认裸命令优先使用内置运行时，不会误用用户另装的 CLI。
- **不经过 shell**：内置入口解析为绝对路径直接启动；Windows 的 npm shim 解析只作为 PATH 回退保留。
- **失败可解释**：清单格式错误、平台架构不匹配、入口缺失都会记录到 `issues`，再继续尝试下一个候选和 PATH。
- **Node 入口**：`runtime: "node"` 的入口优先用清单指定的内置 Node；没有内置 Node 时使用宿主 Node，在 Electron 内则附带 `ELECTRON_RUN_AS_NODE`。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/resolve.ts`](src/resolve.ts) | 候选顺序、清单扫描、内置与 PATH 解析 |
| [`src/manifest.ts`](src/manifest.ts) | 清单结构校验与安全的入口路径解析 |
| [`src/env.ts`](src/env.ts) | 隔离环境构造与引擎家目录变量 |
| [`src/types.ts`](src/types.ts) | 清单、解析结果与环境类型 |
| [`src/index.ts`](src/index.ts) | 统一导出 |

## Model Experience

### 内置引擎启动

#### What the model sees

本包不向模型提供任何内容。它在引擎启动前选择可执行文件并构造子进程环境；提示词、工具与指令由引擎自己决定。

#### Token effect

无。解析和环境构造不会向任何请求添加文本。

#### KV Cache effect

无。本包在会话建立前运行，不会修改对话内容。

## 已知限制与后续工作

- **不负责下载安装**：本包只解析已经内置或位于 PATH 的命令；二进制由桌面端打包脚本放入安装包。
- **仅匹配当前平台**：清单的平台架构必须与运行主机一致，否则记录问题并拒绝使用。
- **清单只做结构校验**：启动时检查清单字段、入口存在和安全路径，不校验文件哈希；完整性在打包阶段验证。
- **内置 Node 可选**：清单不提供 `node` 时，Node 类入口依赖宿主 Node 或 Electron 的版本满足 CLI 要求。