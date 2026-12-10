# @tarness/canvas

Tarness 桌面端的无限画布运行时。封装 [basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas)
的本地服务：拉起、就绪探测、端口分配、停止，以及把画布 MCP 端点登记进 Agent 侧 `mcp.json`。

**只服务桌面端**：本包不构建、不发布 Web 版本，画布页面只在 Tarness 应用窗口内呈现。
接入说明见 [`docs/CANVAS.md`](../../../docs/CANVAS.md)。

## 用法

```ts
import { CanvasRuntime } from '@tarness/canvas'

const runtime = new CanvasRuntime({ dataDir: '/path/to/infinite-canvas' })
const url = await runtime.start()          // http://127.0.0.1:<free-port>
runtime.mcpServerConfig()                  // { transport: 'streamable-http', url: `${url}/mcp` }
await runtime.stop()
```

`CanvasRuntime` 不 import `electron`：服务进程可执行文件与 `fetch` 都可注入，
因此能在纯 Node 下冒烟测试。

## 契约

- 就绪判定以 HTTP 探测为准，不以子进程存活为准；
- 服务固定监听 `127.0.0.1`，端口默认自动分配，避免与用户手动开的画布实例冲突；
- `mcp.json` 只改写 `infinite-canvas` 一条，其余服务器配置原样保留。
