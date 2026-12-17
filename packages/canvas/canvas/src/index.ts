/**
 * `@tarness/canvas` 的公开入口：只交付桌面形态的无限画布运行时。
 *
 * @module
 */

export {
  CanvasRuntime,
  CANVAS_CLIENT_ID,
  allocatePort,
  canvasPageUrl,
  resolveCanvasEntry,
  syncCanvasChannels,
  type CanvasMcpServerConfig,
  type CanvasOpenMode,
  type CanvasRuntimeOptions,
  type CanvasState,
  type CanvasStatus,
  type SyncCanvasChannelsOptions,
} from './runtime.ts'
export {
  countPublicChannelModels,
  mapModelConfigToCanvasChannels,
  type CanvasChannel,
  type CanvasChannelGroup,
  type CanvasChannelMappingResult,
  type CanvasChannelModel,
  type CanvasModelCapability,
  type CanvasModelConfigLike,
  type MapCanvasChannelsOptions,
} from './model-sync.ts'
export {
  CANVAS_MCP_SERVER_NAME,
  CANVAS_MCP_INSTRUCTIONS,
  LEGACY_CANVAS_MCP_SERVER_NAME,
  unregisterCanvasMcpServer,
  canvasAgentDir,
  registerCanvasMcpServer,
  type CanvasAgentDirOptions,
  type RegisterCanvasMcpInput,
} from './mcp.ts'
