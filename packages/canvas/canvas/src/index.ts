/**
 * `@tarness/canvas` 的公开入口：只交付桌面形态的无限画布运行时。
 *
 * @module
 */

export {
  CanvasRuntime,
  allocatePort,
  canvasPageUrl,
  resolveCanvasEntry,
  type CanvasMcpServerConfig,
  type CanvasOpenMode,
  type CanvasRuntimeOptions,
  type CanvasState,
  type CanvasStatus,
} from './runtime.ts'
export {
  CANVAS_MCP_SERVER_NAME,
  canvasAgentDir,
  registerCanvasMcpServer,
  type CanvasAgentDirOptions,
  type RegisterCanvasMcpInput,
} from './mcp.ts'
