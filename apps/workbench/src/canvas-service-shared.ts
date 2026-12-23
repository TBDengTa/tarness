/**
 * 无限画布的桌面 IPC 契约（Main、preload 与渲染层共用；不得 import electron）。
 *
 * 渲染层只能通过固定通道遥测/控制内嵌视图，不传路径、端口或命令行。
 * 画布页面自己的 preload 另有一组内部通道，只有画布 WebContentsView 能调用。
 */

import type { CanvasAgentMutation, CanvasAgentSnapshot } from './canvas-agent-sync.js'

export const CANVAS_IPC_CHANNELS = Object.freeze({
  status: 'tarness:canvas:status',
  mcpEndpoint: 'tarness:canvas:mcp-endpoint',
  attach: 'tarness:canvas:attach',
  setBounds: 'tarness:canvas:set-bounds',
  setVisible: 'tarness:canvas:set-visible',
  detach: 'tarness:canvas:detach',
  park: 'tarness:canvas:park',
  navigate: 'tarness:canvas:navigate',
  reload: 'tarness:canvas:reload',
  targets: 'tarness:canvas:targets',
  refreshModels: 'tarness:canvas:refresh-models',
  setTheme: 'tarness:canvas:set-theme',
  getAgentState: 'tarness:canvas:get-agent-state',
  mutateAgent: 'tarness:canvas:mutate-agent',
  revealSkillRoot: 'tarness:canvas:reveal-skill-root',
  listProjects: 'tarness:canvas:list-projects',
  agentPanel: 'tarness:canvas:agent-panel',
  agentChatState: 'tarness:canvas:agent-chat-state',
  agentChatModels: 'tarness:canvas:agent-chat-models',
  agentChatSend: 'tarness:canvas:agent-chat-send',
  agentChatStop: 'tarness:canvas:agent-chat-stop',
  agentChatReset: 'tarness:canvas:agent-chat-reset',
  agentChatSelectModel: 'tarness:canvas:agent-chat-select-model',
  agentChatEvent: 'tarness:canvas:agent-chat-event',
})

/** 仅画布 preload / 主进程使用的内部通道（渲染层 preload 不暴露）。 */
export const CANVAS_INTERNAL_IPC_CHANNELS = Object.freeze({
  identity: 'tarness:canvas-internal:identity',
  bootstrap: 'tarness:canvas-internal:bootstrap',
  pickDirectory: 'tarness:canvas-internal:pick-directory',
  pickFiles: 'tarness:canvas-internal:pick-files',
  theme: 'tarness:canvas-internal:theme',
  workspaceDirectory: 'tarness:canvas-internal:workspace-directory',
  openAgentPanel: 'tarness:canvas-internal:open-agent-panel',
  agentCommand: 'tarness:canvas-internal:agent-command',
  agentCommandResult: 'tarness:canvas-internal:agent-command-result',
  agentSnapshot: 'tarness:canvas-internal:agent-snapshot',
})

/** 打开方式，与上游 `?mode=` 取值一致。 */
export type CanvasWindowOpenMode = 'new' | 'recent' | 'choose' | `project:${string}`

export interface CanvasBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface CanvasModelSyncStatus {
  readonly state: 'idle' | 'syncing' | 'synced' | 'failed'
  readonly providerCount: number
  readonly modelCount: number
  readonly skipped: readonly string[]
  readonly syncedAt?: number
  readonly message?: string
}

/** 渲染层可见的画布状态：不含端口、PID、数据目录和 API key。 */
export interface CanvasWindowStatus {
  readonly state: 'stopped' | 'starting' | 'running' | 'failed'
  /** 服务就绪后才有值，仅用于判断可用性，不作为渲染层导航目标。 */
  readonly ready: boolean
  readonly error?: string
  readonly attached?: boolean
  readonly visible?: boolean
  readonly modelSync: CanvasModelSyncStatus
}

/** 主题 token 白名单键（由渲染层从 Tarness 设计 token 读取后传给主进程）。 */
export const CANVAS_THEME_TOKEN_KEYS = [
  'bg',
  'bgInset',
  'surface',
  'surface2',
  'surface3',
  'surfaceHover',
  'surfaceActive',
  'border',
  'borderStrong',
  'text',
  'text2',
  'text3',
  'textFaint',
  'textOnAccent',
  'accent',
  'accentHover',
  'accentSoft',
  'accentBorder',
  'green',
  'amber',
  'red',
  'blue',
  'fontUi',
  'radius',
] as const

export type CanvasThemeTokenKey = (typeof CANVAS_THEME_TOKEN_KEYS)[number]

export interface CanvasThemePayload {
  readonly theme: 'light' | 'dark'
  readonly tokens: Readonly<Partial<Record<CanvasThemeTokenKey, string>>>
}

export interface CanvasAttachPayload {
  /** 发起挂载的渲染层 surface；用于在窗口迁移后忽略旧 surface 的迟到事件。 */
  readonly surfaceId: string
  readonly chatSessionId?: string
  readonly bounds: CanvasBounds
  readonly mode?: CanvasWindowOpenMode
  readonly theme?: CanvasThemePayload
  /** 独立浮动窗口的主机 key（子窗口 URL 的 `dockHost`）；缺省挂到发送者所在窗口。 */
  readonly windowKey?: string
}

export interface CanvasSetBoundsPayload {
  readonly surfaceId: string
  readonly bounds: CanvasBounds
}

export interface CanvasSetVisiblePayload {
  readonly surfaceId: string
  readonly visible: boolean
}

export interface CanvasDetachPayload {
  readonly surfaceId: string
}

export interface CanvasPickDirectoryRequest {
  readonly title?: string
}

export type CanvasPickDirectoryResult =
  | { readonly canceled: true }
  | { readonly canceled: false; readonly path: string; readonly name: string }

export interface CanvasPickFilesRequest {
  readonly directory?: boolean
  readonly multiple?: boolean
  readonly accept?: string
  readonly title?: string
}

export interface CanvasPickedFile {
  readonly name: string
  readonly path: string
  readonly relativePath?: string
  readonly type: string
  readonly size: number
  readonly lastModified: number
  readonly bytes: Uint8Array
}

export type CanvasPickFilesResult =
  | { readonly canceled: true }
  | { readonly canceled: false; readonly files: readonly CanvasPickedFile[]; readonly directory?: string }

export interface CanvasBootstrap {
  readonly modelEfforts?: Record<string, readonly string[]>
  readonly theme?: CanvasThemePayload
  readonly workspaceDirectory?: string
}

/** 只接受三种已知打开方式，其余一律忽略。 */
export function parseCanvasWindowOpenMode(value: unknown): CanvasWindowOpenMode | undefined {
  if (typeof value === 'string' && /^project:[a-zA-Z0-9_-]{1,160}$/.test(value)) return value as CanvasWindowOpenMode
  if (value === 'new' || value === 'recent' || value === 'choose') return value
  return undefined
}

export function parseCanvasBounds(value: unknown): CanvasBounds | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as Record<string, unknown>
  const numbers = [candidate.x, candidate.y, candidate.width, candidate.height]
  if (!numbers.every(entry => typeof entry === 'number' && Number.isFinite(entry))) return undefined
  const x = candidate.x as number
  const y = candidate.y as number
  const width = candidate.width as number
  const height = candidate.height as number
  if (width <= 0 || height <= 0) return undefined
  if (Math.abs(x) > 100_000 || Math.abs(y) > 100_000) return undefined
  return { x: Math.floor(x), y: Math.floor(y), width: Math.floor(width), height: Math.floor(height) }
}

const CSS_VALUE_UNSAFE = /[;{}<>\\]|\/\*|\*\//

export function parseCanvasThemePayload(value: unknown): CanvasThemePayload | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as Record<string, unknown>
  const theme = candidate.theme === 'dark' ? 'dark' : candidate.theme === 'light' ? 'light' : undefined
  if (theme === undefined || typeof candidate.tokens !== 'object' || candidate.tokens === null) return undefined
  const source = candidate.tokens as Record<string, unknown>
  const tokens: Partial<Record<CanvasThemeTokenKey, string>> = {}
  for (const key of CANVAS_THEME_TOKEN_KEYS) {
    const raw = source[key]
    if (typeof raw !== 'string') continue
    const text = raw.trim()
    if (text.length === 0 || text.length > 240 || CSS_VALUE_UNSAFE.test(text)) continue
    tokens[key] = text
  }
  return { theme, tokens }
}

export function parseCanvasSurfaceId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-zA-Z0-9:_-]{1,128}$/.test(value) ? value : undefined
}

export function parseCanvasAttachPayload(value: unknown): CanvasAttachPayload | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as Record<string, unknown>
  const surfaceId = parseCanvasSurfaceId(candidate.surfaceId)
  const bounds = parseCanvasBounds(candidate.bounds)
  if (surfaceId === undefined || bounds === undefined) return undefined
  const mode = parseCanvasWindowOpenMode(candidate.mode)
  const theme = parseCanvasThemePayload(candidate.theme)
  return {
    surfaceId,
    bounds,
    ...(typeof candidate.chatSessionId === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(candidate.chatSessionId)
      ? { chatSessionId: candidate.chatSessionId } : {}),
    ...(mode === undefined ? {} : { mode }),
    ...(typeof candidate.windowKey === 'string' && /^[a-zA-Z0-9-]{1,128}$/.test(candidate.windowKey)
      ? { windowKey: candidate.windowKey } : {}),
    ...(theme === undefined ? {} : { theme }),
  }
}

export function parseCanvasSetBoundsPayload(value: unknown): CanvasSetBoundsPayload | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as Record<string, unknown>
  const surfaceId = parseCanvasSurfaceId(candidate.surfaceId)
  const bounds = parseCanvasBounds(candidate.bounds)
  return surfaceId === undefined || bounds === undefined ? undefined : { surfaceId, bounds }
}

/** `undefined` 表示忽略非法载荷。 */
export function parseCanvasSetVisiblePayload(value: unknown): CanvasSetVisiblePayload | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as Record<string, unknown>
  const surfaceId = parseCanvasSurfaceId(candidate.surfaceId)
  if (surfaceId === undefined || typeof candidate.visible !== 'boolean') return undefined
  return { surfaceId, visible: candidate.visible }
}

export function parseCanvasDetachPayload(value: unknown): CanvasDetachPayload | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const surfaceId = parseCanvasSurfaceId((value as Record<string, unknown>).surfaceId)
  return surfaceId === undefined ? undefined : { surfaceId }
}

/** 兼容旧调用：直接传 boolean 或 `{ visible }`。 */
export function parseCanvasVisibility(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (typeof value === 'object' && value !== null && typeof (value as { visible?: unknown }).visible === 'boolean') {
    return (value as { visible: boolean }).visible
  }
  return undefined
}

export function parseCanvasPickDirectoryRequest(value: unknown): CanvasPickDirectoryRequest {
  if (typeof value !== 'object' || value === null) return {}
  const title = (value as { title?: unknown }).title
  return typeof title === 'string' && title.trim().length > 0 ? { title: title.trim().slice(0, 120) } : {}
}

export function parseCanvasPickFilesRequest(value: unknown): CanvasPickFilesRequest {
  if (typeof value !== 'object' || value === null) return {}
  const candidate = value as Record<string, unknown>
  const accept = typeof candidate.accept === 'string' ? candidate.accept.slice(0, 500) : undefined
  const title = typeof candidate.title === 'string' && candidate.title.trim().length > 0 ? candidate.title.trim().slice(0, 120) : undefined
  return {
    ...(candidate.directory === true ? { directory: true } : {}),
    ...(candidate.multiple === true ? { multiple: true } : {}),
    ...(accept === undefined ? {} : { accept }),
    ...(title === undefined ? {} : { title }),
  }
}

/** 画布项目摘要（供对话 `@画布` 候选与控制台选择，不含磁盘路径）。 */
export interface CanvasProjectSummary {
  readonly id: string
  readonly title: string
  readonly updatedAt?: string
  readonly nodeCount: number
}

export interface CanvasAgentMutationResult {
  readonly applied: boolean
  readonly message: string
  readonly snapshot: CanvasAgentSnapshot
}

export type CanvasAgentChatRole = 'user' | 'assistant' | 'tool' | 'notice' | 'error'
export type CanvasAgentChatToolStatus = 'running' | 'done' | 'failed'

/** 画布 Agent 对话中的一条消息（由画布页内置 Agent 渲染结果归整而来）。 */
export interface CanvasAgentChatMessage {
  readonly id: string
  readonly role: CanvasAgentChatRole
  readonly text: string
  /** 工具调用的中文名称，如「读取画布」。 */
  readonly label?: string
  /** 工具调用状态；仅 tool 角色携带。 */
  readonly status?: CanvasAgentChatToolStatus
}

/** 画布服务已同步到上游的文本模型选项。value 是上游模型 + 渠道组唯一键。 */
export interface CanvasAgentChatModel {
  readonly value: string
  readonly label: string
  readonly description?: string
  readonly selected?: boolean
}

/** 画布页内置 Agent 的当前状态快照，由主进程校验整理后推给渲染层。 */
export interface CanvasAgentChatState {
  readonly available: boolean
  readonly ready: boolean
  readonly projectId?: string
  readonly running: boolean
  readonly messages: readonly CanvasAgentChatMessage[]
  readonly thinking?: string
  readonly model?: string
  readonly models: readonly CanvasAgentChatModel[]
  readonly alert?: string
  readonly updatedAt: number
}

export type CanvasAgentCommand =
  | { readonly kind: 'state' }
  | { readonly kind: 'list-models' }
  | { readonly kind: 'select-model'; readonly model: string }
  | { readonly kind: 'send'; readonly text: string }
  | { readonly kind: 'stop' }
  | { readonly kind: 'new-conversation' }

export interface CanvasAgentCommandSuccess {
  readonly ok: true
  readonly state?: CanvasAgentChatState
  readonly models?: readonly CanvasAgentChatModel[]
  readonly model?: string
}

export interface CanvasAgentCommandFailure {
  readonly ok: false
  readonly error: string
  readonly state?: CanvasAgentChatState
}

export type CanvasAgentCommandResult = CanvasAgentCommandSuccess | CanvasAgentCommandFailure

/** preload 暴露给渲染层的画布接口（`window.ompStudioCanvas`）。 */
export interface CanvasBridgeApi {
  status(): Promise<CanvasWindowStatus | undefined>
  /** 当前画布 MCP 端点（服务未运行时 running=false 且无 url），供对话窗口一键连接。 */
  mcpEndpoint(): Promise<{ running: boolean; url?: string } | undefined>
  attach(input: CanvasAttachPayload): Promise<CanvasWindowStatus | undefined>
  setBounds(surfaceId: string, bounds: CanvasBounds): Promise<void>
  setVisible(surfaceId: string, visible: boolean): Promise<void>
  detach(surfaceId: string): Promise<void>
  /** Hands the canvas view to the hidden parking window so a closing host cannot destroy it. */
  park(surfaceId?: string): Promise<void>
  navigate(mode?: CanvasWindowOpenMode, surfaceId?: string): Promise<CanvasWindowStatus | undefined>
  reload(): Promise<CanvasWindowStatus | undefined>
  targets?(session: string, surface?: string): Promise<{ selected: string; rows: { id: string; title: string }[] }>
  refreshModels(): Promise<CanvasWindowStatus | undefined>
  setTheme(theme: CanvasThemePayload): Promise<void>
  getAgentState(): Promise<CanvasAgentSnapshot | undefined>
  mutateAgent(input: CanvasAgentMutation): Promise<CanvasAgentMutationResult | undefined>
  revealSkillRoot(scope?: 'user' | 'project'): Promise<void>
  listProjects(): Promise<readonly CanvasProjectSummary[]>
  agentChatState(): Promise<CanvasAgentChatState | undefined>
  agentChatModels(): Promise<CanvasAgentCommandResult>
  sendAgentMessage(text: string): Promise<CanvasAgentCommandResult>
  stopAgentMessage(): Promise<CanvasAgentCommandResult>
  resetAgentConversation(): Promise<CanvasAgentCommandResult>
  selectAgentModel(model: string): Promise<CanvasAgentCommandResult>
  onAgentChatState(listener: (state: CanvasAgentChatState) => void): () => void
  onAgentPanel(listener: (panel: CanvasAgentPanelKind) => void): () => void
}

export type CanvasAgentPanelKind = 'agent' | 'plugins'
export type CanvasAgentPanelTab = CanvasAgentPanelKind | 'mcp' | 'skills' | 'agents'

/** 画布 preload 暴露给画布页面主世界的桥（只在画布 WebContentsView 内存在）。 */
export interface CanvasHostBridge {
  identity?(client: string, project: string, title: string): Promise<void>
  bootstrap(): Promise<CanvasBootstrap>
  pickDirectory(input?: CanvasPickDirectoryRequest): Promise<CanvasPickDirectoryResult>
  pickFiles(input?: CanvasPickFilesRequest): Promise<CanvasPickFilesResult>
  subscribeTheme(listener: (payload: CanvasThemePayload) => void): () => void
  workspaceDirectory(): Promise<string | undefined>
  openAgentPanel?(panel: CanvasAgentPanelKind): Promise<void>
  subscribeAgentCommand?(listener: (request: { readonly id: string; readonly command: CanvasAgentCommand }) => CanvasAgentCommandResult | Promise<CanvasAgentCommandResult>): () => void
  reportAgentSnapshot?(snapshot: CanvasAgentChatState): Promise<void>
  getPathForFile?(file: File): string | null
}
