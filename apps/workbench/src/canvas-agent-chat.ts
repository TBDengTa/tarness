/**
 * 画布 Agent 对话主进程适配器。
 *
 * 上游画布的内置 Agent 运行在画布页面运行时中，并没有独立的 HTTP 会话接口；
 * 画布页集成脚本通过隐藏的原生 Agent 面板驱动同一套对话引擎，并把归一化快照
 * 经内部 IPC 上报。本适配器负责命令请求-响应、超时、快照校验与去重，以及把
 * 状态变化转发给属主渲染层；不把画布端口或令牌暴露给渲染层。
 */

import type {
  CanvasAgentChatMessage,
  CanvasAgentChatModel,
  CanvasAgentChatState,
  CanvasAgentChatToolStatus,
  CanvasAgentCommand,
  CanvasAgentCommandResult,
} from './canvas-service-shared.js'

export interface CanvasAgentCommandEnvelope {
  readonly id: string
  readonly command: CanvasAgentCommand
}

export interface CanvasAgentChatTransport {
  sendCommand(request: CanvasAgentCommandEnvelope): boolean
}

export interface CanvasAgentChatAdapterOptions {
  readonly requestTimeoutMs?: number
  readonly now?: () => number
}

export interface CanvasAgentCommandResultEnvelope {
  readonly id: string
  readonly result: CanvasAgentCommandResult
}

const MAX_TEXT_LENGTH = 20_000
const MAX_MESSAGE_COUNT = 120
const MAX_MESSAGE_CHARS = 60_000
const MAX_MODEL_COUNT = 100
const MAX_MODEL_FIELD = 320
const MAX_SHORT_TEXT = 4_000

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function cleanString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed
}

function parseToolStatus(value: unknown): CanvasAgentChatToolStatus | undefined {
  return value === 'running' || value === 'done' || value === 'failed' ? value : undefined
}

function parseRole(value: unknown): CanvasAgentChatMessage['role'] | undefined {
  return value === 'user' || value === 'assistant' || value === 'tool' || value === 'notice' || value === 'error'
    ? value
    : undefined
}

function normalizeMessages(value: unknown): CanvasAgentChatMessage[] {
  if (!Array.isArray(value)) return []
  const messages: CanvasAgentChatMessage[] = []
  for (let index = 0; index < value.length && messages.length < MAX_MESSAGE_COUNT; index += 1) {
    const item = asRecord(value[index])
    if (!item) continue
    const role = parseRole(item.role)
    if (!role) continue
    const textCandidate = typeof item.text === 'string' ? item.text : ''
    const text = textCandidate.trim().length === 0 ? '' : textCandidate.slice(0, MAX_MESSAGE_CHARS)
    if (role !== 'tool' && text.length === 0) continue
    const id = cleanString(item.id, 160) ?? `msg-${index}`
    const label = cleanString(item.label, 160)
    const status = role === 'tool' ? parseToolStatus(item.status) : undefined
    messages.push({
      id,
      role,
      text,
      ...(label === undefined ? {} : { label }),
      ...(status === undefined ? {} : { status }),
    })
  }
  return messages
}

export function normalizeCanvasAgentModels(value: unknown): CanvasAgentChatModel[] {
  if (!Array.isArray(value)) return []
  const models: CanvasAgentChatModel[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (models.length >= MAX_MODEL_COUNT) break
    const item = asRecord(entry)
    if (!item) continue
    const label = cleanString(item.label, MAX_MODEL_FIELD)
    const modelValue = cleanString(item.value, MAX_MODEL_FIELD) ?? label
    if (!label || !modelValue || seen.has(modelValue)) continue
    seen.add(modelValue)
    const description = cleanString(item.description, MAX_MODEL_FIELD)
    models.push({
      value: modelValue,
      label,
      ...(description === undefined ? {} : { description }),
      ...(item.selected === true ? { selected: true } : {}),
    })
  }
  return models
}

/** 校验并整理画布页上报的快照；非法载荷返回 undefined，避免把任意 DOM 数据结构带进渲染层。 */
export function normalizeCanvasAgentChatState(
  value: unknown,
  now: () => number = Date.now,
): CanvasAgentChatState | undefined {
  const input = asRecord(value)
  if (!input) return undefined
  if (typeof input.available !== 'boolean' || typeof input.ready !== 'boolean' || typeof input.running !== 'boolean') {
    return undefined
  }
  const projectId = cleanString(input.projectId, 240)
  const thinking = cleanString(input.thinking, MAX_SHORT_TEXT)
  const alert = cleanString(input.alert, MAX_SHORT_TEXT)
  const model = cleanString(input.model, MAX_MODEL_FIELD)
  const updatedAt = typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? input.updatedAt : now()
  return {
    available: input.available,
    ready: input.ready,
    running: input.running,
    messages: normalizeMessages(input.messages),
    models: normalizeCanvasAgentModels(input.models),
    ...(projectId === undefined ? {} : { projectId }),
    ...(thinking === undefined ? {} : { thinking }),
    ...(alert === undefined ? {} : { alert }),
    ...(model === undefined ? {} : { model }),
    updatedAt,
  }
}

export function normalizeCanvasAgentCommandResult(
  value: unknown,
  now: () => number = Date.now,
): CanvasAgentCommandResult {
  const input = asRecord(value)
  if (!input) return { ok: false, error: '画布 Agent 返回了无法识别的结果，请稍后重试。' }
  const state = input.state === undefined ? undefined : normalizeCanvasAgentChatState(input.state, now)
  if (input.ok === true) {
    const models = input.models === undefined ? undefined : normalizeCanvasAgentModels(input.models)
    const model = cleanString(input.model, MAX_MODEL_FIELD)
    return {
      ok: true,
      ...(state === undefined ? {} : { state }),
      ...(models === undefined ? {} : { models }),
      ...(model === undefined ? {} : { model }),
    }
  }
  const error = cleanString(input.error, 2_000) ?? '画布 Agent 操作失败，请稍后重试。'
  return {
    ok: false,
    error,
    ...(state === undefined ? {} : { state }),
  }
}

/** 忽略时间戳后的状态签名，用于事件去重，避免重复刷新导致界面抖动。 */
export function canvasAgentChatStateSignature(state: CanvasAgentChatState | undefined): string {
  if (!state) return ''
  const { updatedAt: _updatedAt, ...rest } = state
  return JSON.stringify(rest)
}

export class CanvasAgentChatAdapter {
  readonly #transport: CanvasAgentChatTransport
  readonly #requestTimeoutMs: number
  readonly #now: () => number
  readonly #pending = new Map<string, {
    readonly resolve: (result: CanvasAgentCommandResult) => void
    readonly timer: ReturnType<typeof setTimeout>
  }>()
  readonly #listeners = new Set<(state: CanvasAgentChatState) => void>()
  #state: CanvasAgentChatState | undefined
  #stateSignature = ''
  #sequence = 0

  constructor(transport: CanvasAgentChatTransport, options: CanvasAgentChatAdapterOptions = {}) {
    this.#transport = transport
    this.#requestTimeoutMs = options.requestTimeoutMs ?? 12_000
    this.#now = options.now ?? Date.now
  }

  subscribe(listener: (state: CanvasAgentChatState) => void): () => void {
    if (typeof listener !== 'function') return () => undefined
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  getState(): CanvasAgentChatState | undefined {
    return this.#state
  }

  /** 接收画布页上报的完整快照（流式文本更新、工具状态、完成与错误都在其中）。 */
  handlePageSnapshot(raw: unknown): CanvasAgentChatState | undefined {
    const state = normalizeCanvasAgentChatState(raw, this.#now)
    if (!state) return undefined
    this.#acceptState(state)
    return state
  }

  /** 接收画布 preload 回传的命令结果；未知/重复 id 会被忽略。 */
  handleCommandResult(raw: unknown): boolean {
    const envelope = asRecord(raw)
    if (!envelope || typeof envelope.id !== 'string') return false
    const pending = this.#pending.get(envelope.id)
    if (!pending) return false
    this.#pending.delete(envelope.id)
    clearTimeout(pending.timer)
    const result = normalizeCanvasAgentCommandResult(envelope.result, this.#now)
    if (result.state) this.#acceptState(result.state)
    else if (result.ok && result.models && this.#state) {
      this.#acceptState({
        ...this.#state,
        models: result.models,
        ...(result.model === undefined ? {} : { model: result.model }),
        updatedAt: this.#now(),
      })
    }
    pending.resolve(result)
    return true
  }

  async refreshState(): Promise<CanvasAgentChatState | undefined> {
    const result = await this.#request({ kind: 'state' })
    if (result.ok && result.state) return this.#acceptState(result.state)
    return this.#state
  }

  async listModels(): Promise<CanvasAgentCommandResult> {
    const result = await this.#request({ kind: 'list-models' })
    this.#acceptResultState(result)
    return result
  }

  async selectModel(model: string): Promise<CanvasAgentCommandResult> {
    const trimmed = model.trim()
    if (trimmed.length === 0 || trimmed.length > MAX_MODEL_FIELD) {
      return { ok: false, error: '请选择一个可用的文本模型。' }
    }
    const result = await this.#request({ kind: 'select-model', model: trimmed })
    this.#acceptResultState(result)
    return result
  }

  async sendMessage(text: string): Promise<CanvasAgentCommandResult> {
    const trimmed = text.trim()
    if (trimmed.length === 0) return { ok: false, error: '请输入要发送的消息。' }
    if (trimmed.length > MAX_TEXT_LENGTH) return { ok: false, error: '消息过长，请缩短到 20000 字以内再发送。' }
    if (this.#state?.running) return { ok: false, error: 'Agent 正在回复，请稍候或先停止当前回复。' }
    const result = await this.#request({ kind: 'send', text: trimmed })
    this.#acceptResultState(result)
    return result
  }

  async stopMessage(): Promise<CanvasAgentCommandResult> {
    const result = await this.#request({ kind: 'stop' })
    this.#acceptResultState(result)
    return result
  }

  async newConversation(): Promise<CanvasAgentCommandResult> {
    const result = await this.#request({ kind: 'new-conversation' }, Math.max(this.#requestTimeoutMs, 15_000))
    this.#acceptResultState(result)
    return result
  }

  /** 画布重新载入/销毁时让等待中的命令立即失败，避免界面一直卡在加载态。 */
  interrupt(reason: string): void {
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer)
      pending.resolve({ ok: false, error: reason })
      this.#pending.delete(id)
    }
  }

  /** 页面重新加载或视图销毁时丢弃旧页面快照，等待新页面集成脚本重新上报。 */
  reset(reason: string): void {
    this.interrupt(reason)
    this.#state = undefined
    this.#stateSignature = ''
  }

  dispose(): void {
    this.interrupt('画布 Agent 已关闭。')
    this.#listeners.clear()
  }

  #acceptResultState(result: CanvasAgentCommandResult): void {
    if (result.ok && result.state) {
      this.#acceptState(result.state)
    } else if (result.ok && result.models && this.#state) {
      this.#acceptState({
        ...this.#state,
        models: result.models,
        ...(result.model === undefined ? {} : { model: result.model }),
        updatedAt: this.#now(),
      })
    }
  }

  #acceptState(state: CanvasAgentChatState): CanvasAgentChatState {
    const next: CanvasAgentChatState = { ...state, updatedAt: this.#now() }
    const signature = canvasAgentChatStateSignature(next)
    this.#state = next
    if (signature === this.#stateSignature) return next
    this.#stateSignature = signature
    for (const listener of this.#listeners) {
      try {
        listener(next)
      } catch (error) {
        console.error('[tarness] canvas agent chat listener failed', error)
      }
    }
    return next
  }

  #request(command: CanvasAgentCommand, timeoutMs = this.#requestTimeoutMs): Promise<CanvasAgentCommandResult> {
    const id = `agent-${++this.#sequence}-${Date.now().toString(36)}`
    return new Promise<CanvasAgentCommandResult>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.#pending.delete(id)) return
        resolve({ ok: false, error: '画布 Agent 响应超时，请稍后重试。' })
      }, timeoutMs)
      this.#pending.set(id, { resolve, timer })
      let delivered = false
      try {
        delivered = this.#transport.sendCommand({ id, command })
      } catch {
        delivered = false
      }
      if (!delivered) {
        clearTimeout(timer)
        this.#pending.delete(id)
        resolve({ ok: false, error: '画布尚未就绪，请先打开无限画布后再试。' })
      }
    })
  }
}