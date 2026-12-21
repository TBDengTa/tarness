/**
 * 画布右侧栏 Agent 对话的外部 store。
 *
 * 状态由画布页内置 Agent 的归一化快照驱动；store 独立于侧栏组件存在，
 * 关闭/重开右侧栏或切换页签时对话内容与进行中的流式回复都会保留。
 */

import type {
  CanvasAgentChatMessage,
  CanvasAgentChatModel,
  CanvasAgentChatState,
  CanvasAgentCommandResult,
} from '../../../workbench/src/canvas-service-shared'

export interface CanvasAgentChatStoreState {
  readonly snapshot?: CanvasAgentChatState
  readonly models: readonly CanvasAgentChatModel[]
  readonly loading: boolean
  readonly syncing: boolean
  readonly modelsLoading: boolean
  readonly sending: boolean
  readonly stopping: boolean
  readonly resetting: boolean
  readonly selectingModel: boolean
  readonly pendingUser?: string
  readonly error?: string
  readonly modelError?: string
}

const INITIAL_STATE: CanvasAgentChatStoreState = {
  models: [],
  loading: false,
  syncing: false,
  modelsLoading: false,
  sending: false,
  stopping: false,
  resetting: false,
  selectingModel: false,
}

let state: CanvasAgentChatStoreState = INITIAL_STATE
const listeners = new Set<() => void>()
let attachedApi: typeof globalThis.ompStudioCanvas | null | undefined
let detachBridge: (() => void) | undefined

function describeError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function setState(patch: Partial<CanvasAgentChatStoreState>): void {
  state = { ...state, ...patch }
  for (const listener of [...listeners]) listener()
}

export function getCanvasAgentChatState(): CanvasAgentChatStoreState {
  return state
}

export function subscribeCanvasAgentChat(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function ensureBridgeAttached(): void {
  const api = globalThis.ompStudioCanvas
  if (api === attachedApi) return
  detachBridge?.()
  detachBridge = undefined
  attachedApi = api
  if (!api?.onAgentChatState) return
  detachBridge = api.onAgentChatState((incoming) => {
    applyIncomingSnapshot(incoming)
  })
}

function reconcilePendingUser(snapshot: CanvasAgentChatState): string | undefined {
  if (!state.pendingUser) return undefined
  const target = state.pendingUser.trim()
  const lastUser = [...snapshot.messages].reverse().find(message => message.role === 'user')
  if (lastUser && lastUser.text.trim() === target) return undefined
  return state.pendingUser
}

function applyIncomingSnapshot(incoming: CanvasAgentChatState): void {
  if (!incoming || !Array.isArray(incoming.messages)) return
  const wasAvailable = state.snapshot?.available === true
  const nowAvailable = incoming.available === true
  const models = incoming.models && incoming.models.length > 0 ? incoming.models : state.models
  const pendingUser = reconcilePendingUser(incoming)
  setState({
    snapshot: incoming,
    models,
    pendingUser,
    loading: false,
    // 面板可能在画布项目尚未打开时先挂载；就绪后清掉当时的“尚未就绪”模型提示并补拉一次。
    ...(!wasAvailable && nowAvailable ? { modelError: undefined, error: undefined } : {}),
  })
  if (!wasAvailable && nowAvailable && models.length === 0 && !state.modelsLoading && !state.syncing) {
    void loadCanvasAgentModels()
  }
}

function mergeModelsResult(result: CanvasAgentCommandResult): void {
  if (!result.ok) {
    setState({ modelError: result.error })
    return
  }
  const nextModels = result.models ?? result.state?.models ?? state.models
  let snapshot = state.snapshot
  if (result.state) {
    applyIncomingSnapshot(result.state)
    snapshot = state.snapshot
  }
  if (snapshot && (result.models || result.model)) {
    const active = nextModels.find(model => model.selected && model.label === result.model)
      ?? nextModels.find(model => model.label === result.model)
    const models = nextModels.map((model) => {
      if (!result.model) return model
      if (model === active) return { ...model, selected: true }
      const { selected: _selected, ...rest } = model
      return rest
    })
    snapshot = { ...snapshot, models, ...(result.model ? { model: result.model } : {}) }
  }
  setState({
    snapshot,
    models: nextModels,
    modelError: undefined,
  })
}

function isCanvasAgentNotReadyError(message: string | undefined): boolean {
  return Boolean(message && (message.includes('尚未就绪') || message.includes('请等待画布加载')))
}

/** 挂载面板时同步一次当前对话与模型列表；失败不抛出，由侧栏内联展示。 */
export async function syncCanvasAgentChat(): Promise<void> {
  ensureBridgeAttached()
  const api = globalThis.ompStudioCanvas
  if (!api) {
    setState({ loading: false, error: '无限画布尚未连接，请在桌面端画布中使用 Agent。' })
    return
  }
  const tasks: Promise<void>[] = []
  if (api.agentChatState) {
    tasks.push(api.agentChatState().then((snapshot) => {
      if (snapshot) applyIncomingSnapshot(snapshot)
    }).catch((cause) => {
      setState({ error: describeError(cause) })
    }))
  }
  if (api.agentChatModels) {
    tasks.push(api.agentChatModels().then((result) => {
      if (result) mergeModelsResult(result)
      else setState({ modelError: '无法读取画布模型列表，请稍后重试。' })
    }).catch((cause) => {
      setState({ modelError: describeError(cause) })
    }))
  }
  if (tasks.length === 0) {
    setState({ loading: false })
    return
  }
  setState({
    syncing: true,
    loading: !state.snapshot,
    modelsLoading: Boolean(api.agentChatModels),
    error: undefined,
    modelError: undefined,
  })
  try {
    await Promise.all(tasks)
  } finally {
    setState({ syncing: false, loading: false, modelsLoading: false })
  }
  if (state.snapshot?.available === true && state.models.length === 0 && isCanvasAgentNotReadyError(state.modelError)) {
    void loadCanvasAgentModels()
  }
}

export async function loadCanvasAgentModels(): Promise<void> {
  ensureBridgeAttached()
  const api = globalThis.ompStudioCanvas
  if (!api?.agentChatModels) return
  setState({ modelsLoading: true, modelError: undefined })
  try {
    const result = await api.agentChatModels()
    if (result) mergeModelsResult(result)
    else setState({ modelError: '无法读取画布模型列表，请稍后重试。' })
  } catch (cause) {
    setState({ modelError: describeError(cause) })
  } finally {
    setState({ modelsLoading: false })
  }
}

export async function selectCanvasAgentModel(value: string): Promise<boolean> {
  ensureBridgeAttached()
  const api = globalThis.ompStudioCanvas
  if (!api?.selectAgentModel) {
    setState({ modelError: '无限画布尚未连接，无法切换模型。' })
    return false
  }
  if (!value.trim() || state.selectingModel) return false
  setState({ selectingModel: true, modelError: undefined, error: undefined })
  try {
    const result = await api.selectAgentModel(value)
    if (result) mergeModelsResult(result)
    if (!result || !result.ok) {
      setState({ modelError: result?.error ?? '切换模型失败，请稍后重试。' })
      return false
    }
    return true
  } catch (cause) {
    setState({ modelError: describeError(cause) })
    return false
  } finally {
    setState({ selectingModel: false })
  }
}

export async function sendCanvasAgentMessage(text: string): Promise<boolean> {
  ensureBridgeAttached()
  const api = globalThis.ompStudioCanvas
  const trimmed = text.trim()
  if (!trimmed) return false
  if (!api?.sendAgentMessage) {
    setState({ error: '无限画布尚未连接，请在桌面端画布中使用 Agent。' })
    return false
  }
  if (state.sending || state.stopping || state.resetting || state.snapshot?.running) return false
  setState({ sending: true, error: undefined, pendingUser: trimmed })
  try {
    const result = await api.sendAgentMessage(trimmed)
    if (result?.state) applyIncomingSnapshot(result.state)
    if (result && result.ok) {
      const lastUser = [...(state.snapshot?.messages ?? [])].reverse().find(message => message.role === 'user')
      const pendingUser = lastUser && lastUser.text.trim() === trimmed ? undefined : state.pendingUser
      setState({ sending: false, pendingUser })
      return true
    }
    setState({
      sending: false,
      pendingUser: undefined,
      error: result?.error ?? '消息发送失败，请稍后重试。',
    })
    return false
  } catch (cause) {
    setState({ sending: false, pendingUser: undefined, error: describeError(cause) })
    return false
  }
}

export async function stopCanvasAgentMessage(): Promise<boolean> {
  ensureBridgeAttached()
  const api = globalThis.ompStudioCanvas
  if (!api?.stopAgentMessage) {
    setState({ error: '无限画布尚未连接，无法停止回复。' })
    return false
  }
  if (state.stopping) return false
  setState({ stopping: true, error: undefined })
  try {
    const result = await api.stopAgentMessage()
    if (result?.state) applyIncomingSnapshot(result.state)
    if (result && !result.ok) {
      setState({ stopping: false, error: result.error || '停止回复失败，请稍后重试。' })
      return false
    }
    setState({ stopping: false, pendingUser: undefined })
    return true
  } catch (cause) {
    setState({ stopping: false, error: describeError(cause) })
    return false
  }
}

export async function resetCanvasAgentConversation(): Promise<boolean> {
  ensureBridgeAttached()
  const api = globalThis.ompStudioCanvas
  if (!api?.resetAgentConversation) {
    setState({ error: '无限画布尚未连接，无法新建对话。' })
    return false
  }
  if (state.resetting) return false
  setState({ resetting: true, error: undefined, pendingUser: undefined })
  try {
    const result = await api.resetAgentConversation()
    if (result?.state) applyIncomingSnapshot(result.state)
    if (result && !result.ok) {
      setState({ resetting: false, error: result.error || '新建对话失败，请稍后重试。' })
      return false
    }
    setState({ resetting: false, pendingUser: undefined, error: undefined })
    return true
  } catch (cause) {
    setState({ resetting: false, error: describeError(cause) })
    return false
  }
}

export function clearCanvasAgentChatError(): void {
  if (state.error === undefined && state.modelError === undefined) return
  setState({ error: undefined, modelError: undefined })
}

/** 仅测试用：断开事件订阅并恢复初始状态。 */
export function resetCanvasAgentChatStoreForTests(): void {
  detachBridge?.()
  detachBridge = undefined
  attachedApi = undefined
  state = INITIAL_STATE
  listeners.clear()
}

/** 供测试与界面组合消息列表：把尚未进入快照的发送中用户消息追加在末尾。 */
export function canvasAgentDisplayMessages(source: CanvasAgentChatStoreState): Array<CanvasAgentChatMessage & { pending?: boolean }> {
  const messages: Array<CanvasAgentChatMessage & { pending?: boolean }> = source.snapshot?.messages
    ? source.snapshot.messages.map(message => ({ ...message }))
    : []
  if (source.pendingUser) {
    messages.push({
      id: 'pending-user',
      role: 'user',
      text: source.pendingUser,
      pending: true,
    })
  }
  return messages
}