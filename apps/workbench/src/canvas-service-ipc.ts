/**
 * 画布 IPC 注册（不 import electron，可单测）。
 *
 * 渲染层通道只接受主渲染窗口；内部通道只接受当前画布 WebContentsView。
 */

import {
  CANVAS_INTERNAL_IPC_CHANNELS,
  CANVAS_IPC_CHANNELS,
  parseCanvasAttachPayload,
  parseCanvasDetachPayload,
  parseCanvasPickDirectoryRequest,
  parseCanvasPickFilesRequest,
  parseCanvasSetBoundsPayload,
  parseCanvasSetVisiblePayload,
  parseCanvasSurfaceId,
  parseCanvasThemePayload,
  parseCanvasWindowOpenMode,
  type CanvasAttachPayload,
  type CanvasBootstrap,
  type CanvasBounds,
  type CanvasPickDirectoryRequest,
  type CanvasPickDirectoryResult,
  type CanvasPickFilesRequest,
  type CanvasPickFilesResult,
  type CanvasThemePayload,
  type CanvasWindowOpenMode,
  type CanvasWindowStatus,
} from './canvas-service-shared.js'

export interface CanvasIpcSender {
  readonly id?: number
  isDestroyed(): boolean
  getURL(): string
}

export interface CanvasIpcMain {
  handle(channel: string, listener: (event: { sender: CanvasIpcSender }, payload?: unknown) => unknown): void
  removeHandler(channel: string): void
}

export interface CanvasIpcService {
  status(): CanvasWindowStatus
  mcpEndpoint?(): { running: boolean; url?: string }
  attach(sender: CanvasIpcSender, payload: CanvasAttachPayload): Promise<CanvasWindowStatus>
  setBounds(sender: CanvasIpcSender, surfaceId: string, bounds: CanvasBounds): Promise<void>
  setVisible(sender: CanvasIpcSender, surfaceId: string, visible: boolean): Promise<void>
  detach(sender: CanvasIpcSender, surfaceId: string): Promise<void>
  park(sender: CanvasIpcSender, surfaceId?: string): Promise<void>
  navigate(sender: CanvasIpcSender, mode: CanvasWindowOpenMode, surfaceId?: string): Promise<CanvasWindowStatus>
  reload(sender: CanvasIpcSender): Promise<CanvasWindowStatus>
  targets?(session: string, surface?: string): Promise<unknown>
  identity?(sender: CanvasIpcSender, client: string, project: string, title: string): void
  refreshModels(sender: CanvasIpcSender): Promise<CanvasWindowStatus>
  setTheme(sender: CanvasIpcSender, theme: CanvasThemePayload): Promise<void>
  getAgentState?(): Promise<import('./canvas-agent-sync.js').CanvasAgentSnapshot>
  mutateAgent?(input: import('./canvas-agent-sync.js').CanvasAgentMutation): Promise<import('./canvas-agent-sync.js').CanvasAgentMutationResult>
  revealSkillRoot?(scope: 'user' | 'project'): Promise<void>
  listProjects?(): Promise<readonly import('./canvas-service-shared.js').CanvasProjectSummary[]>
  agentChatState?(): Promise<import('./canvas-service-shared.js').CanvasAgentChatState | undefined>
  agentChatModels?(): Promise<import('./canvas-service-shared.js').CanvasAgentCommandResult>
  sendAgentMessage?(text: string): Promise<import('./canvas-service-shared.js').CanvasAgentCommandResult>
  stopAgentMessage?(): Promise<import('./canvas-service-shared.js').CanvasAgentCommandResult>
  resetAgentConversation?(): Promise<import('./canvas-service-shared.js').CanvasAgentCommandResult>
  selectAgentModel?(model: string): Promise<import('./canvas-service-shared.js').CanvasAgentCommandResult>
  handleAgentSnapshot?(sender: CanvasIpcSender, payload: unknown): void
  handleAgentCommandResult?(sender: CanvasIpcSender, payload: unknown): void
  ownsSender(sender: CanvasIpcSender): boolean
  bootstrapFor(sender: CanvasIpcSender): CanvasBootstrap
  pickDirectory(sender: CanvasIpcSender, request: CanvasPickDirectoryRequest): Promise<CanvasPickDirectoryResult>
  pickFiles(sender: CanvasIpcSender, request: CanvasPickFilesRequest): Promise<CanvasPickFilesResult>
  workspaceDirectoryFor(sender: CanvasIpcSender): string | undefined
  openAgentPanel?(sender: CanvasIpcSender, panel: 'agent' | 'plugins'): Promise<void> | void
}

export interface CanvasIpcOptions {
  readonly ipcMain: CanvasIpcMain
  readonly isTrustedSender: (sender: CanvasIpcSender) => boolean
  readonly service: CanvasIpcService
}

export interface CanvasIpcHandle {
  dispose(): void
}

function parseAgentMutation(value: unknown): import('./canvas-agent-sync.js').CanvasAgentMutation | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const input = value as Record<string, unknown>
  const kind = input.kind
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (name.length === 0 || name.length > 160 || typeof input.enabled !== 'boolean') return undefined
  if (kind !== 'mcp' && kind !== 'plugin' && kind !== 'skill' && kind !== 'agent') return undefined
  if (kind === 'agent') return { kind, name, enabled: input.enabled }
  const scope = input.scope === 'project' ? 'project' : input.scope === 'user' ? 'user' : undefined
  return { kind, name, enabled: input.enabled, ...(scope === undefined ? {} : { scope }) }
}

const PUBLIC_CHANNELS = Object.values(CANVAS_IPC_CHANNELS)
const INTERNAL_CHANNELS = [
  CANVAS_INTERNAL_IPC_CHANNELS.identity,
  CANVAS_INTERNAL_IPC_CHANNELS.bootstrap,
  CANVAS_INTERNAL_IPC_CHANNELS.pickDirectory,
  CANVAS_INTERNAL_IPC_CHANNELS.pickFiles,
  CANVAS_INTERNAL_IPC_CHANNELS.workspaceDirectory,
  CANVAS_INTERNAL_IPC_CHANNELS.openAgentPanel,
  CANVAS_INTERNAL_IPC_CHANNELS.agentCommandResult,
  CANVAS_INTERNAL_IPC_CHANNELS.agentSnapshot,
]

const AGENT_FAILURE = (error: string): import('./canvas-service-shared.js').CanvasAgentCommandResult => ({ ok: false, error })

export function registerCanvasIpc(options: CanvasIpcOptions): CanvasIpcHandle {
  const { ipcMain, service } = options
  for (const channel of [...PUBLIC_CHANNELS, ...INTERNAL_CHANNELS]) ipcMain.removeHandler(channel)

  const trusted = (sender: CanvasIpcSender): boolean =>
    !sender.isDestroyed() && options.isTrustedSender(sender)
  const owns = (sender: CanvasIpcSender): boolean =>
    !sender.isDestroyed() && service.ownsSender(sender)

  ipcMain.handle(CANVAS_IPC_CHANNELS.status, (event) => {
    if (!trusted(event.sender)) return undefined
    return service.status()
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.mcpEndpoint, (event) => {
    if (!trusted(event.sender)) return undefined
    return service.mcpEndpoint?.() ?? { running: false }
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.attach, async (event, payload) => {
    if (!trusted(event.sender)) return undefined
    const parsed = parseCanvasAttachPayload(payload)
    if (parsed === undefined) return service.status()
    return await service.attach(event.sender, parsed)
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.setBounds, async (event, payload) => {
    if (!trusted(event.sender)) return
    const parsed = parseCanvasSetBoundsPayload(payload)
    if (parsed === undefined) return
    await service.setBounds(event.sender, parsed.surfaceId, parsed.bounds)
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.setVisible, async (event, payload) => {
    if (!trusted(event.sender)) return
    const parsed = parseCanvasSetVisiblePayload(payload)
    if (parsed === undefined) return
    await service.setVisible(event.sender, parsed.surfaceId, parsed.visible)
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.detach, async (event, payload) => {
    if (!trusted(event.sender)) return
    const parsed = parseCanvasDetachPayload(payload)
    if (parsed === undefined) return
    await service.detach(event.sender, parsed.surfaceId)
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.park, async (event, payload) => {
    if (!trusted(event.sender)) return
    const surfaceId = typeof payload === 'string' && /^[a-zA-Z0-9:_-]{1,128}$/.test(payload) ? payload : undefined
    await service.park(event.sender, surfaceId)
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.navigate, async (event, payload) => {
    if (!trusted(event.sender)) return undefined
    if (payload && typeof payload === 'object') {
      const request = payload as Record<string, unknown>
      const id = parseCanvasSurfaceId(request.surfaceId)
      const mode = parseCanvasWindowOpenMode(request.mode)
      if (!id || !mode) return undefined
      return service.navigate(event.sender, mode, id)
    }
    const mode = parseCanvasWindowOpenMode(payload) ?? 'new'
    return await service.navigate(event.sender, mode)
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.reload, async (event) => {
    if (!trusted(event.sender)) return undefined
    return await service.reload(event.sender)
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.targets, (event, payload) => {
    if (!Array.isArray(payload)) return
    const [session, surface] = payload
    if (!trusted(event.sender) || typeof session !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(session)) return
    if (surface !== undefined && typeof surface !== 'string') return
    return service.targets?.(session, surface)
  })
  ipcMain.handle(CANVAS_INTERNAL_IPC_CHANNELS.identity, (event, payload) => {
    if (!Array.isArray(payload)) return
    const [client, project, title] = payload
    if (!owns(event.sender) || typeof title !== 'string') return
    if (![client, ...(project === '' ? [] : [project])].every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(id))) return
    service.identity?.(event.sender, client, project, title.slice(0, 90))
  })
  ipcMain.handle(CANVAS_IPC_CHANNELS.refreshModels, async (event) => {
    if (!trusted(event.sender)) return undefined
    return await service.refreshModels(event.sender)
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.setTheme, async (event, payload) => {
    if (!trusted(event.sender)) return
    const theme = parseCanvasThemePayload(payload)
    if (theme === undefined) return
    await service.setTheme(event.sender, theme)
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.getAgentState, async (event) => {
    if (!trusted(event.sender) || service.getAgentState === undefined) return undefined
    return await service.getAgentState()
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.mutateAgent, async (event, payload) => {
    if (!trusted(event.sender) || service.mutateAgent === undefined) return undefined
    const parsed = parseAgentMutation(payload)
    if (parsed === undefined) return undefined
    return await service.mutateAgent(parsed)
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.revealSkillRoot, async (event, scope) => {
    if (!trusted(event.sender) || service.revealSkillRoot === undefined) return
    await service.revealSkillRoot(scope === 'project' ? 'project' : 'user')
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.listProjects, async (event) => {
    if (!trusted(event.sender) || service.listProjects === undefined) return []
    return await service.listProjects()
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.agentChatState, async (event) => {
    if (!trusted(event.sender) || service.agentChatState === undefined) return undefined
    return await service.agentChatState()
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.agentChatModels, async (event) => {
    if (!trusted(event.sender) || service.agentChatModels === undefined) return AGENT_FAILURE('画布 Agent 服务尚未就绪。')
    return await service.agentChatModels()
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.agentChatSend, async (event, payload) => {
    if (!trusted(event.sender) || service.sendAgentMessage === undefined) return AGENT_FAILURE('画布 Agent 服务尚未就绪。')
    const text = typeof payload === 'string' ? payload.trim() : ''
    if (text.length === 0) return AGENT_FAILURE('请输入要发送的消息。')
    if (text.length > 20_000) return AGENT_FAILURE('消息过长，请缩短到 20000 字以内再发送。')
    return await service.sendAgentMessage(text)
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.agentChatStop, async (event) => {
    if (!trusted(event.sender) || service.stopAgentMessage === undefined) return AGENT_FAILURE('画布 Agent 服务尚未就绪。')
    return await service.stopAgentMessage()
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.agentChatReset, async (event) => {
    if (!trusted(event.sender) || service.resetAgentConversation === undefined) return AGENT_FAILURE('画布 Agent 服务尚未就绪。')
    return await service.resetAgentConversation()
  })

  ipcMain.handle(CANVAS_IPC_CHANNELS.agentChatSelectModel, async (event, payload) => {
    if (!trusted(event.sender) || service.selectAgentModel === undefined) return AGENT_FAILURE('画布 Agent 服务尚未就绪。')
    const model = typeof payload === 'string' ? payload.trim() : ''
    if (model.length === 0 || model.length > 320) return AGENT_FAILURE('请选择一个可用的文本模型。')
    return await service.selectAgentModel(model)
  })

  ipcMain.handle(CANVAS_INTERNAL_IPC_CHANNELS.bootstrap, (event) => {
    if (!owns(event.sender)) return {}
    return service.bootstrapFor(event.sender)
  })

  ipcMain.handle(CANVAS_INTERNAL_IPC_CHANNELS.pickDirectory, async (event, payload) => {
    if (!owns(event.sender)) return { canceled: true }
    return await service.pickDirectory(event.sender, parseCanvasPickDirectoryRequest(payload))
  })

  ipcMain.handle(CANVAS_INTERNAL_IPC_CHANNELS.pickFiles, async (event, payload) => {
    if (!owns(event.sender)) return { canceled: true }
    return await service.pickFiles(event.sender, parseCanvasPickFilesRequest(payload))
  })

  ipcMain.handle(CANVAS_INTERNAL_IPC_CHANNELS.workspaceDirectory, (event) => {
    if (!owns(event.sender)) return undefined
    return service.workspaceDirectoryFor(event.sender)
  })

  ipcMain.handle(CANVAS_INTERNAL_IPC_CHANNELS.openAgentPanel, async (event, panel) => {
    if (!owns(event.sender)) return
    await service.openAgentPanel?.(event.sender, panel === 'plugins' ? 'plugins' : 'agent')
  })

  ipcMain.handle(CANVAS_INTERNAL_IPC_CHANNELS.agentCommandResult, (event, payload) => {
    if (!owns(event.sender)) return
    service.handleAgentCommandResult?.(event.sender, payload)
  })

  ipcMain.handle(CANVAS_INTERNAL_IPC_CHANNELS.agentSnapshot, (event, payload) => {
    if (!owns(event.sender)) return
    service.handleAgentSnapshot?.(event.sender, payload)
  })

  return Object.freeze({
    dispose(): void {
      for (const channel of [...PUBLIC_CHANNELS, ...INTERNAL_CHANNELS]) ipcMain.removeHandler(channel)
    },
  })
}
