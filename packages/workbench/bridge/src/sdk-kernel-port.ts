/**
 * Kernel adapter: `deepseek-harness` session events in, studio conversation
 * events out.
 *
 * The adapter is structural on purpose — it accepts anything shaped like the
 * harness client (`start`, `session`, `client.prompt`,
 * `client.subscribeSessionTree`) and never imports a kernel package. That keeps
 * the bridge buildable and testable without the kernel's build chain, and it
 * means a kernel upgrade that keeps its JSON-RPC surface does not force a
 * bridge source change.
 *
 * @module @tarness/bridge
 */

import type {
  ConversationContentBlock,
  JsonValue,
  ConversationMessageItem,
  ConversationRuntimeEvent,
  ConversationRole,
  SessionId,
} from '@tarness/studio-protocol'
import type {
  KernelEventSink,
  KernelIdentity,
  KernelModelRoute,
  KernelSubagentEvent,
  KernelPort,
  KernelPromptRequest,
  KernelPromptResult,
  KernelSessionHandle,
  KernelTurnOutcome,
} from './kernel-port.js'

/** One JSON-RPC notification from the kernel client. */
export interface HarnessNotificationLike {
  readonly method: string
  readonly params?: Record<string, unknown>
}

/** Live subscription over a session's events. */
export interface HarnessSubscriptionLike {
  next(): Promise<HarnessNotificationLike>
  close(): void
}

/** The subset of the kernel client the bridge drives. */
export interface HarnessClientLike {
  subscribeSessionTree(sessionId: string): HarnessSubscriptionLike
  prompt(sessionId: string, blocks: ReadonlyArray<{ readonly type: 'text'; readonly text: string }>): Promise<string>
  /** Present once the kernel serves `session/model/set`; older kernels omit it. */
  setModel?(sessionId: string, selection: KernelModelRoute): Promise<{ readonly provider: string; readonly model: string; readonly reasoningEffort?: string }>
  /** Runtime-wide notification stream; the substream for subagent lifecycle. */
  subscribe?(): HarnessSubscriptionLike
}

/** The subset of the kernel session handle the bridge needs. */
export interface HarnessSessionLike {
  readonly id: string
}

/** Structural view of a started kernel harness. */
export interface HarnessLike {
  start(): Promise<void>
  readonly client: HarnessClientLike
  session(sessionId?: string): HarnessSessionLike
  close?(): Promise<void>
}

/** Construction inputs for the adapter. */
export interface SdkKernelPortOptions {
  readonly harness: HarnessLike
  /** Overrides for the identity the handshake publishes. */
  readonly identity?: Partial<KernelIdentity>
  /** Injectable clock for event timestamps. */
  readonly now?: () => Date
}

const DEFAULT_IDENTITY: KernelIdentity = {
  runtimeVersion: '0.0.0-dev',
  upstreamVersion: 'unknown',
  upstreamCommit: 'unknown',
}

/** Kernel port backed by the harness SDK client over JSON-RPC. */
export class SdkKernelPort implements KernelPort {
  readonly identity: KernelIdentity
  readonly #harness: HarnessLike
  readonly #now: () => Date
  #started: Promise<void> | undefined

  constructor(options: SdkKernelPortOptions) {
    this.#harness = options.harness
    this.#now = options.now ?? (() => new Date())
    this.identity = { ...DEFAULT_IDENTITY, ...options.identity }
  }

  async ensureSession(sessionId?: SessionId): Promise<KernelSessionHandle> {
    await this.#ensureStarted()
    const session = this.#harness.session(sessionId)
    return { sessionId: session.id as SessionId }
  }

  async prompt(request: KernelPromptRequest, sink: KernelEventSink): Promise<KernelPromptResult> {
    await this.#ensureStarted()
    const subscription = this.#harness.client.subscribeSessionTree(request.sessionId)
    const mapper = new SessionEventMapper(request.sessionId, this.#now)
    try {
      await this.#harness.client.prompt(request.sessionId, [{ type: 'text', text: request.text }])
      let outcome: MappedTurnEnd | undefined
      while (outcome === undefined) {
        const notification = await subscription.next()
        if (notification.method !== 'session.event') continue
        const params = notification.params ?? {}
        const event = params['event']
        if (event === undefined) continue
        outcome = mapper.handle(event, sink)
      }
      return { turnEnded: outcome.turnEnded, finalText: outcome.finalText, ...(outcome.error === undefined ? {} : { error: outcome.error }) }
    } finally {
      subscription.close()
    }
  }

  async setModel(sessionId: SessionId, route: KernelModelRoute): Promise<KernelModelRoute> {
    const client = this.#harness.client
    if (client.setModel === undefined) {
      throw new Error('this kernel build does not serve session/model/set')
    }
    await this.#ensureStarted()
    const selected = await client.setModel(sessionId, route)
    return {
      provider: selected.provider,
      model: selected.model,
      ...selected.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort },
    }
  }

  observeSubagents(sink: (event: KernelSubagentEvent) => void): () => void {
    const client = this.#harness.client
    if (client.subscribe === undefined) {
      throw new Error('this kernel build does not report subagent lifecycle')
    }
    const subscription = client.subscribe()
    let closed = false
    const pump = async (): Promise<void> => {
      // One long-lived reader: the kernel pushes in order, and the bridge keeps
      // the rows, so nothing has to be re-read after the fact.
      while (!closed) {
        const notification = await subscription.next()
        if (closed) return
        const params = notification.params ?? {}
        if (notification.method === 'subagent.started') {
          const parentSessionId = params['parentSessionId']
          const childSessionId = params['childSessionId']
          if (typeof parentSessionId === 'string' && typeof childSessionId === 'string') {
            sink({ kind: 'started', parentSessionId, childSessionId })
          }
          continue
        }
        if (notification.method !== 'subagent.finished') continue
        const provider = params['provider']
        const agentId = params['agentId']
        const parentSessionId = params['parentSessionId']
        const childSessionId = params['childSessionId']
        const status = params['status']
        const stopReason = params['stopReason']
        if (typeof agentId !== 'string' || typeof provider !== 'string') continue
        if (typeof parentSessionId !== 'string' || typeof childSessionId !== 'string') continue
        sink({
          kind: 'finished',
          provider,
          agentId,
          parentSessionId,
          childSessionId,
          status: status === 'ok' ? 'ok' : 'error',
          stopReason: typeof stopReason === 'string' ? stopReason : 'unknown',
          ...summaryOf(params['lastAssistantMessage']) === undefined
            ? {}
            : { summary: summaryOf(params['lastAssistantMessage']) as string },
        })
      }
    }
    void pump().catch(() => {
      // The runtime closed or the subscription failed: the view simply stops
      // growing. Only one subscription exists per port, so use close() to stop.
      closed = true
    })
    return () => {
      if (closed) return
      closed = true
      subscription.close()
    }
  }

  async close(): Promise<void> {
    await this.#harness.close?.()
  }

  #ensureStarted(): Promise<void> {
    this.#started ??= this.#harness.start()
    return this.#started
  }
}

/** Terminal state the mapper reported for a turn. */
export interface MappedTurnEnd {
  readonly turnEnded: KernelTurnOutcome
  readonly finalText: string
  readonly error?: string
}

/**
 * Stateful translation of one turn's session events.
 *
 * Stateful because the protocol needs a turn id on every event, while the
 * kernel numbers turns on `turn/start`, and needs one `message.started` per
 * message id, while the kernel may emit attempts and streams separately.
 */
export class SessionEventMapper {
  readonly #sessionId: SessionId
  readonly #now: () => Date
  #turn = 0
  #turnId = 'turn-0'
  #assistantMessageId: string | undefined
  #lastMessageId: string | undefined
  #finalText = ''

  constructor(sessionId: SessionId, now: () => Date = () => new Date()) {
    this.#sessionId = sessionId
    this.#now = now
  }

  /** Translate one kernel event. Returns a terminal outcome when the turn ended. */
  handle(raw: unknown, sink: KernelEventSink): MappedTurnEnd | undefined {
    const event = asRecord(raw)
    if (event === undefined) return undefined
    const type = str(event['type'])
    const data = asRecord(event['data']) ?? {}
    if (type === undefined) return undefined
    const at = isoTime(event['time'], this.#now)

    switch (type) {
      case 'turn/start': {
        const turn = num(data['turn'])
        if (turn !== undefined) this.#turn = turn
        this.#turnId = `turn-${this.#turn}`
        return undefined
      }
      case 'turn/end': {
        const reason = str(data['reason']) ?? 'completed'
        const turnEnded = classifyTurnEnd(reason)
        const turnId = this.#turnId
        sink(
          turnEnded === 'aborted'
            ? { kind: 'conversation.turn.aborted', sessionId: this.#sessionId, turnId }
            : { kind: 'conversation.turn.completed', sessionId: this.#sessionId, turnId },
        )
        return { turnEnded, finalText: this.#finalText }
      }
      case 'user/message': {
        const message = asRecord(data['message'])
        if (message === undefined) return undefined
        const messageId = str(message['id']) ?? `user-${this.#turn}-${at}`
        const role: ConversationRole = 'user'
        sink({
          kind: 'conversation.message.started',
          sessionId: this.#sessionId,
          turnId: this.#turnId,
          messageId,
          role,
          createdAt: at,
        })
        sink({
          kind: 'conversation.message.completed',
          sessionId: this.#sessionId,
          turnId: this.#turnId,
          messageId,
          item: messageItem(messageId, at, role, mapContent(message['content']), this.#lastMessageId),
        })
        this.#lastMessageId = messageId
        return undefined
      }
      case 'assistant/message': {
        const message = asRecord(data['message'])
        if (message === undefined) return undefined
        const messageId = str(message['id']) ?? `assistant-${this.#turn}`
        const at_m = at
        if (this.#assistantMessageId !== messageId) {
          this.#assistantMessageId = messageId
          this.#finalText = ''
          sink({
            kind: 'conversation.message.started',
            sessionId: this.#sessionId,
            turnId: this.#turnId,
            messageId,
            role: 'assistant',
            createdAt: at_m,
          })
        }
        for (const update of streamUpdates(data['stream'], this.#sessionId, this.#turnId, messageId)) {
          if (update.blockType === 'text') this.#finalText += update.delta
          sink(update)
        }
        sink({
          kind: 'conversation.message.completed',
          sessionId: this.#sessionId,
          turnId: this.#turnId,
          messageId,
          item: messageItem(messageId, at_m, 'assistant', mapContent(message['content']), this.#lastMessageId),
        })
        this.#lastMessageId = messageId
        return undefined
      }
      case 'tool/call': {
        const toolCallId = str(data['callId']) ?? `tool-${this.#turn}-${at}`
        const name = str(data['name']) ?? 'tool'
        const args = parseArguments(data['arguments'])
        sink({
          kind: 'conversation.tool.started',
          sessionId: this.#sessionId,
          turnId: this.#turnId,
          messageId: this.#assistantMessageId ?? `turn-${this.#turn}`,
          toolCallId,
          toolName: name,
          ...(args === undefined ? {} : { arguments: args }),
          startedAt: at,
        })
        return undefined
      }
      case 'tool/result': {
        const message = asRecord(data['message']) ?? {}
        const toolCallId = str(message['toolCallId']) ?? str(data['callId']) ?? `tool-${this.#turn}`
        const output = textOf(message['content'])
        sink({
          kind: 'conversation.tool.completed',
          sessionId: this.#sessionId,
          turnId: this.#turnId,
          toolCallId,
          result: {
            type: 'toolResult',
            toolCallId,
            ...(output === undefined ? {} : { output }),
            isError: message['isError'] === true || data['error'] !== undefined,
          },
          completedAt: at,
        })
        return undefined
      }
      default:
        return undefined
    }
  }
}

function classifyTurnEnd(reason: string): KernelTurnOutcome {
  const lowered = reason.toLowerCase()
  if (lowered.includes('abort') || lowered.includes('interrupt') || lowered.includes('cancel')) return 'aborted'
  if (lowered.includes('error') || lowered.includes('fail')) return 'failed'
  return 'completed'
}

function messageItem(
  messageId: string,
  createdAt: string,
  role: ConversationRole,
  content: readonly ConversationContentBlock[],
  parentId: string | undefined,
): ConversationMessageItem {
  return {
    kind: 'message',
    itemId: messageId,
    parentId: parentId !== undefined && parentId !== messageId ? parentId : null,
    createdAt,
    role,
    content,
  }
}

/** Map kernel content blocks onto the studio conversation vocabulary. */
function mapContent(raw: unknown): ConversationContentBlock[] {
  if (!Array.isArray(raw)) return []
  const blocks: ConversationContentBlock[] = []
  for (const entry of raw) {
    const block = asRecord(entry)
    if (block === undefined) continue
    const type = str(block['type'])
    if (type === 'text') {
      const text = str(block['text']) ?? ''
      if (text.length > 0) blocks.push({ type: 'text', text })
      continue
    }
    if (type === 'reasoning') {
      const text = str(block['text']) ?? ''
      if (text.length > 0) blocks.push({ type: 'thinking', text })
      continue
    }
    if (type === 'tool-call') {
      const id = str(block['id']) ?? ''
      const name = str(block['name']) ?? 'tool'
      const args = parseArguments(block['arguments'])
      blocks.push({
        type: 'toolCall',
        toolCallId: id,
        toolName: name,
        ...(args === undefined ? {} : { arguments: args }),
      })
    }
  }
  return blocks
}

interface TextDelta {
  readonly kind: 'conversation.message.delta'
  readonly sessionId: SessionId
  readonly turnId: string
  readonly messageId: string
  readonly blockId: string
  readonly blockType: 'text' | 'thinking'
  readonly delta: string
}

/**
 * Replay the kernel's per-step stream record as deltas.
 *
 * The harness batches text into `text-chunks` records after the step settles
 * instead of forwarding provider chunks live; replaying them still lets the
 * renderer's streaming path stay the only path it has to implement, and the
 * envelope rule keeps these deltas off `stateVersion`.
 */
function streamUpdates(
  raw: unknown,
  sessionId: SessionId,
  turnId: string,
  messageId: string,
): TextDelta[] {
  if (!Array.isArray(raw)) return []
  const updates: TextDelta[] = []
  for (const entry of raw) {
    const record = asRecord(entry)
    if (record === undefined) continue
    const type = str(record['type'])
    if (type !== 'text-chunks' && type !== 'reasoning-chunks') continue
    const index = num(record['index']) ?? 0
    const texts = record['texts']
    if (!Array.isArray(texts)) continue
    for (const text of texts) {
      if (typeof text !== 'string' || text.length === 0) continue
      updates.push({
        kind: 'conversation.message.delta',
        sessionId,
        turnId,
        messageId,
        blockId: `${type === 'text-chunks' ? 'text' : 'thinking'}-${index}`,
        blockType: type === 'text-chunks' ? 'text' : 'thinking',
        delta: text,
      })
    }
  }
  return updates
}

/** Read one text run out of a kernel message's content array. */
function textOf(raw: unknown): string | undefined {
  if (!Array.isArray(raw)) return undefined
  const parts: string[] = []
  for (const entry of raw) {
    const block = asRecord(entry)
    if (block === undefined) continue
    if (str(block['type']) === 'text') {
      const text = str(block['text'])
      if (text !== undefined) parts.push(text)
    }
  }
  return parts.length === 0 ? undefined : parts.join('\n')
}

/** Tool arguments arrive as a JSON string; keep the raw string when it is not JSON. */
function parseArguments(raw: unknown): JsonValue | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  try {
    return JSON.parse(trimmed) as JsonValue
  } catch {
    // Not JSON: keep the raw text so the card still shows what the model sent.
    return trimmed
  }
}

function isoTime(raw: unknown, fallback: () => Date): string {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 1e12 ? raw : raw * 1000
    const date = new Date(ms)
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }
  return fallback().toISOString()
}

function asRecord(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  return raw as Record<string, unknown>
}

function str(raw: unknown): string | undefined {
  return typeof raw === 'string' ? raw : undefined
}

function num(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
}

/** First text run of the child's last assistant message, for the roster row. */
function summaryOf(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined
  for (const block of value) {
    if (block === null || typeof block !== 'object') continue
    const candidate = block as Record<string, unknown>
    if (candidate['type'] !== 'text' || typeof candidate['text'] !== 'string') continue
    const text = candidate['text'].trim()
    if (text !== '') return text.length <= 200 ? text : `${text.slice(0, 199)}…`
  }
  return undefined
}
