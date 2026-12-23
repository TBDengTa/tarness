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
  ApprovalMode,
  ConversationContentBlock,
  JsonValue,
  ConversationMessageItem,
  ConversationRuntimeEvent,
  ConversationRole,
  SamplingParameter,
  SamplingReadModel,
  SessionId,
} from '@tarness/studio-protocol'
import type {
  KernelApprovalDecision,
  KernelApprovalRequest,
  KernelEventSink,
  KernelIdentity,
  KernelModelRoute,
  KernelSubagentEvent,
  KernelPort,
  KernelPromptRequest,
  KernelRequestContext,
  KernelPromptResult,
  KernelSessionHandle,
  KernelTurnOutcome,
} from './kernel-port.js'
import { DshTurnTelemetry } from './dsh-telemetry.js'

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
  getModel?(sessionId: string): Promise<{ readonly provider: string; readonly model: string; readonly reasoningEffort?: string } | null>
  setThinking?(sessionId: string, level: string): Promise<{ readonly provider: string; readonly model: string; readonly reasoningEffort?: string }>
  getSampling?(sessionId: string): Promise<SamplingReadModel>
  setSampling?(sessionId: string, parameter: SamplingParameter, value: number | null): Promise<SamplingReadModel>
  goal?(sessionId: string, action: string, objective?: string, budget?: number): Promise<import('@tarness/studio-protocol').GoalState>
  setServiceTier?(sessionId: string, route: KernelModelRoute, tier: import('@tarness/studio-protocol').SessionTier): Promise<void>
  requestContext?(sessionId: string): Promise<KernelRequestContext | null>
  loopCondition?(sessionId: string, command: string): Promise<boolean>
  abort?(sessionId: string): Promise<void>
  fork?(sessionId: string, mode: string, index: number, role: string): Promise<string>
  operatorCommand?(sessionId: string, line: string): Promise<{ readonly ok: boolean; readonly text?: string }>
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

/** UI approval modes mapped to the kernel's permission preset names. */
const APPROVAL_PRESETS: Readonly<Record<ApprovalMode, string>> = {
  'always-ask': 'read-only',
  'always-ask-cached': 'read-only',
  write: 'workspace-write',
  yolo: 'danger-full-access',
}

/** Kernel port backed by the harness SDK client over JSON-RPC. */
export class SdkKernelPort implements KernelPort {
  readonly identity: KernelIdentity
  readonly #harness: HarnessLike
  readonly #now: () => Date
  #started: Promise<void> | undefined
  #sessionId: SessionId | undefined
  #approvalHandler: ((request: KernelApprovalRequest) => Promise<KernelApprovalDecision>) | undefined
  #permissionWrites: Promise<void> = Promise.resolve()

  constructor(options: SdkKernelPortOptions) {
    this.#harness = options.harness
    this.#now = options.now ?? (() => new Date())
    this.identity = { ...DEFAULT_IDENTITY, ...options.identity }
  }

  async ensureSession(sessionId?: SessionId): Promise<KernelSessionHandle> {
    await this.#ensureStarted()
    const session = this.#harness.session(sessionId)
    this.#sessionId = session.id as SessionId
    return { sessionId: this.#sessionId }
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
        const params = notification.params ?? {}
        // A descendant turn must not finish or write into its parent.
        if (params['sessionId'] !== undefined && params['sessionId'] !== request.sessionId) continue
        if (notification.method === 'session.assistantDelta') {
          mapper.liveDelta(params, sink)
          continue
        }
        if (notification.method !== 'session.event') continue
        const event = params['event']
        if (event === undefined) continue
        outcome = mapper.handle(event, sink)
      }
      const generationSpeed = mapper.telemetry.snapshot()
      const lastCompletedTurn = mapper.telemetry.lastCompletedTurn
      return {
        turnEnded: outcome.turnEnded,
        finalText: outcome.finalText,
        ...(outcome.error === undefined ? {} : { error: outcome.error }),
        ...(generationSpeed === undefined ? {} : { generationSpeed }),
        ...(lastCompletedTurn === undefined ? {} : { lastCompletedTurn }),
      }
    } finally {
      subscription.close()
    }
  }

  async goal(sessionId: string, action: string, objective?: string, budget?: number): Promise<import('@tarness/studio-protocol').GoalState> {
    if (!this.#harness.client.goal) throw new Error('Kernel goals are unavailable')
    await this.#ensureStarted()
    return this.#harness.client.goal(sessionId, action, objective, budget)
  }

  async setServiceTier(sessionId: string, route: KernelModelRoute, tier: import('@tarness/studio-protocol').SessionTier): Promise<void> {
    if (!this.#harness.client.setServiceTier) throw new Error('Service tier selection is unavailable')
    await this.#harness.client.setServiceTier(sessionId, route, tier)
  }

  async requestContext(sessionId: string): Promise<KernelRequestContext | null> {
    return await this.#harness.client.requestContext?.(sessionId) ?? null
  }

  async loopCondition(sessionId: string, command: string): Promise<boolean> {
    if (!this.#harness.client.loopCondition) throw new Error('Shell conditions are unavailable')
    return this.#harness.client.loopCondition(sessionId, command)
  }

  async abort(sessionId: SessionId): Promise<void> {
    if (!this.#harness.client.abort) throw new Error('Abort unavailable')
    await this.#harness.client.abort(sessionId)
  }

  async fork(sessionId: SessionId, mode: string, index: number, role: string): Promise<string> {
    if (!this.#harness.client.fork) throw new Error('Fork unavailable')
    return this.#harness.client.fork(sessionId, mode, index, role)
  }

  async operatorCommand(sessionId: SessionId, line: string): Promise<{ readonly ok: boolean; readonly text?: string }> {
    const command = this.#harness.client.operatorCommand
    if (!command) throw new Error('Kernel commands are unavailable')
    await this.#ensureStarted()
    return command(sessionId, line)
  }

  setApprovalMode(mode: ApprovalMode, sessionId = this.#sessionId): Promise<void> {
    const preset = APPROVAL_PRESETS[mode]
    if (preset === undefined) return Promise.reject(new Error(`Unsupported approval mode: ${mode}`))
    if (sessionId === undefined) return Promise.reject(new Error('Kernel session is not ready for an approval mode change'))
    const run = async (): Promise<void> => {
      const result = await this.operatorCommand(sessionId, `/permission ${preset}`)
      if (!result.ok) throw new Error(result.text ?? `Kernel rejected the approval mode change: ${mode}`)
    }
    const pending = this.#permissionWrites.then(run)
    this.#permissionWrites = pending.catch(() => undefined)
    return pending
  }

  setApprovalHandler(handler: (request: KernelApprovalRequest) => Promise<KernelApprovalDecision>): void {
    this.#approvalHandler = handler
  }

  async handleApprovalRequest(raw: unknown): Promise<KernelApprovalDecision> {
    const request = parseApprovalRequest(raw)
    if (this.#approvalHandler === undefined) throw new Error('No approval handler is connected to the bridge')
    return await this.#approvalHandler(request)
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

  async getModel(sessionId: SessionId): Promise<KernelModelRoute | undefined> {
    const client = this.#harness.client
    if (client.getModel === undefined) return undefined
    await this.#ensureStarted()
    const selected = await client.getModel(sessionId)
    if (selected === null) return undefined
    return {
      provider: selected.provider,
      model: selected.model,
      ...selected.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort },
    }
  }

  async setThinking(sessionId: SessionId, level: string): Promise<KernelModelRoute> {
    const client = this.#harness.client
    if (client.setThinking === undefined) {
      throw new Error('this kernel build does not serve session/thinking/set')
    }
    await this.#ensureStarted()
    const selected = await client.setThinking(sessionId, level)
    return {
      provider: selected.provider,
      model: selected.model,
      ...selected.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort },
    }
  }

  async getSampling(sessionId: SessionId): Promise<SamplingReadModel> {
    const client = this.#harness.client
    if (client.getSampling === undefined) {
      throw new Error('this kernel build does not serve session/sampling/get')
    }
    await this.#ensureStarted()
    return client.getSampling(sessionId)
  }

  async setSampling(sessionId: SessionId, parameter: SamplingParameter, value: number | null): Promise<SamplingReadModel> {
    const client = this.#harness.client
    if (client.setSampling === undefined) {
      throw new Error('this kernel build does not serve session/sampling/set')
    }
    await this.#ensureStarted()
    return client.setSampling(sessionId, parameter, value)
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

function parseApprovalRequest(value: unknown): KernelApprovalRequest {
  if (value === null || typeof value !== 'object') throw new TypeError('approval/request requires an object')
  const raw = value as Record<string, unknown>
  const { sessionId, toolName, callId, reason } = raw
  if (typeof sessionId !== 'string' || sessionId.length === 0 || typeof toolName !== 'string' || toolName.length === 0
    || (callId !== undefined && typeof callId !== 'string') || (reason !== undefined && typeof reason !== 'string')) {
    throw new TypeError('approval/request requires sessionId, toolName, and optional string callId/reason')
  }
  return {
    sessionId,
    toolName,
    ...(callId === undefined ? {} : { callId }),
    ...(reason === undefined ? {} : { reason }),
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
  #liveId: string | undefined
  #attempt: string | undefined
  readonly #liveBlocks = new Map<string, 'text' | 'thinking'>()
  readonly #telemetry: DshTurnTelemetry

  constructor(sessionId: SessionId, now: () => Date = () => new Date()) {
    this.#sessionId = sessionId
    this.#now = now
    this.#telemetry = new DshTurnTelemetry(now)
  }

  /** Per-turn metrics collected from the raw events this mapper has seen. */
  get telemetry(): DshTurnTelemetry {
    return this.#telemetry
  }

  /** Publish one transient delta, retaining its row until the committed message arrives. */
  liveDelta(params: Record<string, unknown>, sink: KernelEventSink): void {
    const type = params['type']
    const text = str(params['text'])
    const attempt = str(params['attemptId'])
    const index = num(params['index'])
    if (!text || !attempt || index === undefined || (type !== 'text-delta' && type !== 'reasoning-delta')) return
    this.#telemetry.noteDelta(params)
    if (this.#liveId === undefined) {
      this.#liveId = 'live-' + attempt
      this.#assistantMessageId = this.#liveId
      this.#finalText = ''
      sink({ kind: 'conversation.message.started', sessionId: this.#sessionId, turnId: this.#turnId,
        messageId: this.#liveId, role: 'assistant', createdAt: isoTime(params['time'], this.#now) })
    }
    // A retry replaces the previous attempt within this still-open row.
    if (this.#attempt !== undefined && this.#attempt !== attempt) {
      for (const [blockId, blockType] of this.#liveBlocks) {
        sink({ kind: 'conversation.message.delta', sessionId: this.#sessionId, turnId: this.#turnId,
          messageId: this.#liveId, blockId, blockType, updateMode: 'replace', delta: '' })
      }
      this.#liveBlocks.clear()
      this.#finalText = ''
    }
    this.#attempt = attempt
    const blockType = type === 'text-delta' ? 'text' : 'thinking'
    this.#liveBlocks.set(blockType + '-' + index, blockType)
    if (blockType === 'text') this.#finalText += text
    sink({ kind: 'conversation.message.delta', sessionId: this.#sessionId, turnId: this.#turnId,
      messageId: this.#liveId, blockId: blockType + '-' + index, blockType, delta: text })
  }

  /** Translate one kernel event. Returns a terminal outcome when the turn ended. */
  handle(raw: unknown, sink: KernelEventSink, replayDeltas = true): MappedTurnEnd | undefined {
    const event = asRecord(raw)
    if (event === undefined) return undefined
    const type = str(event['type'])
    const data = asRecord(event['data']) ?? {}
    if (type === undefined) return undefined
    this.#telemetry.ingest(event)
    const at = isoTime(event['time'], this.#now)

    switch (type) {
      case 'turn/start': {
        const turn = num(data['turn'])
        if (turn !== undefined) this.#turn = turn
        this.#turnId = `turn-${this.#turn}`
        return undefined
      }
      case 'turn/end': {
        const detail = asRecord(data['reason'])
        const reason = str(detail?.['kind']) ?? str(data['reason']) ?? 'completed'
        const error = str(asRecord(detail?.['error'])?.['message'])
        const turnEnded = classifyTurnEnd(reason)
        const turnId = this.#turnId
        sink(
          turnEnded === 'aborted'
            ? { kind: 'conversation.turn.aborted', sessionId: this.#sessionId, turnId }
            : { kind: 'conversation.turn.completed', sessionId: this.#sessionId, turnId },
        )
        return { turnEnded, finalText: this.#finalText, ...error === undefined ? {} : { error } }
      }
      case 'user/message': {
        const message = asRecord(data['message']) ?? data
        const source = asRecord(message['source'])
        if (!Array.isArray(message['content']) || (source && source['kind'] !== 'user')) return undefined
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
        const messageId = this.#liveId ?? str(message['id']) ?? `assistant-${this.#turn}`
        const liveId = this.#liveId
        this.#liveId = undefined
        this.#attempt = undefined
        this.#liveBlocks.clear()
        const at_m = at
        if (liveId === undefined && this.#assistantMessageId !== messageId) {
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
        for (const update of streamUpdates(replayDeltas && liveId === undefined ? data['stream'] : undefined, this.#sessionId, this.#turnId, messageId)) {
          if (update.blockType === 'text') this.#finalText += update.delta
          sink(update)
        }
        sink({
          kind: 'conversation.message.completed',
          sessionId: this.#sessionId,
          turnId: this.#turnId,
          messageId,
          item: {
            ...messageItem(messageId, at_m, 'assistant', mapContent(message['content']), this.#lastMessageId),
            ...messageUsage(data['usage']),
          },
        })
        this.#assistantMessageId = messageId
        this.#finalText = textOf(message['content']) ?? this.#finalText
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

function messageUsage(value: unknown): Pick<ConversationMessageItem, 'usage'> {
  const usage = asRecord(value)
  const input = num(usage?.['inputTokens'])
  const output = num(usage?.['outputTokens'])
  if (input === undefined || output === undefined) return {}
  const cacheRead = num(usage?.['cacheReadTokens'])
  const cacheWrite = num(usage?.['cacheWriteTokens'])
  const reasoning = num(usage?.['reasoningTokens'])
  // `input` stays the uncached prompt tokens: cached reads/writes travel as their own
  // fields so the usage panel can report cache hit rate instead of folding them into input.
  return {
    usage: {
      input,
      output,
      total: num(usage?.['totalTokens']) ?? input + output + (cacheRead ?? 0) + (cacheWrite ?? 0),
      ...(cacheRead !== undefined && cacheRead > 0 ? { cacheRead } : {}),
      ...(cacheWrite !== undefined && cacheWrite > 0 ? { cacheWrite } : {}),
      ...(reasoning !== undefined && reasoning > 0 ? { reasoning } : {}),
    },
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
 * Older kernels batch text into `text-chunks` records after the step settles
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
