/**
 * The workbench-facing state machine of the Tarness bridge.
 *
 * One hub owns exactly one live kernel session and turns `StudioOperation`s into
 * kernel work plus the frames the workbench renders. Everything the protocol
 * freezes is enforced here:
 *
 * - `eventSeq` is monotonic per runtime epoch and advances on every emitted event;
 * - `stateVersion` advances only when persisted or operator-visible state changes,
 *   never on a pure `conversation.message.delta`;
 * - a `state.changed` event carries a snapshot whose epoch and version equal the
 *   envelope that carries it;
 * - a prompt answers with `accepted` first and a terminal status only once the
 *   kernel finished its turn.
 *
 * Operations outside the P2 subset answer `CAPABILITY_UNAVAILABLE` rather than
 * pretending, and the capability manifest published at hello says the same thing.
 *
 * @module @tarness/bridge
 */

import { randomUUID } from 'node:crypto'
import type {
  CommandId,
  ConversationItem,
  ConversationMessageItem,
  ConversationRuntimeEvent,
  ConversationTranscriptPage,
  EventSeq,
  JsonValue,
  OpaqueCursor,
  OperatorStateSnapshot,
  RequestId,
  StudioAgentSnapshot,
  RuntimeEpoch,
  SessionId,
  SessionTelemetryEvent,
  SessionThinkingSelector,
  SessionTelemetrySnapshot,
  StateVersion,
  ApprovalMode,
  StudioBridgeEvent,
  StudioCompactionSpeculation,
  StudioEventEnvelope,
  StudioOperation,
  StudioProtocolError,
  StudioReceipt,
  StudioRequest,
  StudioRuntimeSettingsActivation,
  StudioRuntimeSettingsGetResult,
  StudioRuntimeSettingsSetResult,
  StudioRuntimeSettingsSnapshot,
  StudioSnapshotResponse,
} from '@tarness/studio-protocol'
import {
  CONVERSATION_LIMITS,
  conversationRedactKey,
} from '@tarness/studio-protocol'
import { buildCommandManifest, buildCapabilityManifest } from './capabilities.js'
import type { KernelPort, KernelPromptResult, KernelSubagentEvent } from './kernel-port.js'

/** Frames the hub may write back to the workbench. */
export interface BridgeSink {
  event(envelope: StudioEventEnvelope): void
  receipt(receipt: StudioReceipt): void
  snapshot(response: StudioSnapshotResponse): void
}

/** Runtime-owned settings surface consumed by the studio bridge. */
export interface BridgeRuntimeSettingsProvider {
  snapshot(): {
    readonly values: Partial<StudioRuntimeSettingsSnapshot>
    readonly activation?: StudioRuntimeSettingsActivation
    readonly approvalMode?: ApprovalMode
    readonly compactionSpeculation?: StudioCompactionSpeculation
  }
  get(input: { readonly keys?: ReadonlyArray<string>; readonly checkHindsight?: boolean }): StudioRuntimeSettingsGetResult | Promise<StudioRuntimeSettingsGetResult>
  set(input: { readonly key: string; readonly value: unknown; readonly persist?: boolean }): StudioRuntimeSettingsSetResult | Promise<StudioRuntimeSettingsSetResult>
  /** Optional runtime-backed settings preferences and availability operations. */
  invoke?(operation: StudioOperation): Promise<unknown> | unknown
}

/** Construction inputs for one hub. */
export interface BridgeSessionHubOptions {
  readonly kernel: KernelPort
  /** Opaque runtime identity the handshake publishes; never a path or pid. */
  readonly instanceId: string
  /** Session to adopt; omitted means the kernel mints one on first use. */
  readonly sessionId?: SessionId
  /** Runtime epoch advertised by the bridge; defaults to 1. */
  readonly runtimeEpoch?: RuntimeEpoch
  /** Injectable clock so tests can pin `occurredAt`. */
  readonly now?: () => Date
  /** Asked to stop after a `runtime.shutdown` receipt was written. */
  readonly onShutdown?: () => void
  /** Optional Runtime settings implementation exposed through snapshot and runtime.settings.*. */
  readonly runtimeSettings?: BridgeRuntimeSettingsProvider
}

/** Receipts retained for `runtime.snapshot`, newest last. */
const TERMINAL_RECEIPT_LIMIT = 32

/** Subagent rows kept for the read-only roster. */
const SUBAGENT_ROSTER_LIMIT = 100

/** Operations the P2 bridge implements. */
const SUPPORTED_OPERATIONS = new Set<string>([
  'core.prompt',
  'core.followUp',
  'runtime.snapshot',
  'runtime.capabilities',
  'runtime.settings.get',
  'runtime.settings.set',
  'permissions.mode.set',
  'approvals.forget',
  'preferences.features.get',
  'preferences.features.set',
  'preferences.features.clearOverride',
  'preferences.native.get',
  'preferences.native.set',
  'preferences.native.clearOverride',
  'dictation.inspect',
  'prediction.status',
  'prediction.configure',
  'prediction.clearOverride',
  'session.budget.get',
  'session.budget.set',
  'session.budget.clearOverride',
  'advisors.config.get',
  'advisors.config.save',
  'secrets.listMeta',
  'secrets.register',
  'secrets.remove',
  'models.available.read',
  'models.available.release',
  'models.available.refresh',
  'session.transcript.read',
  'session.model.set',
])

const PREFERENCES_OPERATIONS: ReadonlySet<string> = new Set([
  'permissions.mode.set',
  'approvals.forget',
  'preferences.features.get',
  'preferences.features.set',
  'preferences.features.clearOverride',
  'preferences.native.get',
  'preferences.native.set',
  'preferences.native.clearOverride',
  'dictation.inspect',
  'prediction.status',
  'prediction.configure',
  'prediction.clearOverride',
  'session.budget.get',
  'session.budget.set',
  'session.budget.clearOverride',
  'advisors.config.get',
  'advisors.config.save',
  'secrets.listMeta',
  'secrets.register',
  'secrets.remove',
  'models.available.read',
  'models.available.release',
  'models.available.refresh',
])

const MUTATING_PREFERENCES_OPERATIONS: ReadonlySet<string> = new Set([
  'permissions.mode.set',
  'approvals.forget',
  'preferences.features.set',
  'preferences.features.clearOverride',
  'preferences.native.set',
  'preferences.native.clearOverride',
  'prediction.configure',
  'prediction.clearOverride',
  'session.budget.set',
  'session.budget.clearOverride',
  'advisors.config.save',
  'secrets.register',
  'secrets.remove',
  'models.available.refresh',
])

export class BridgeSessionHub {
  readonly #kernel: KernelPort
  readonly #now: () => Date
  readonly #onShutdown: (() => void) | undefined
  readonly #runtimeSettings: BridgeRuntimeSettingsProvider | undefined
  readonly #instanceId: string
  #sessionId: SessionId
  #stateVersion: StateVersion = 0 as StateVersion
  #eventSeq: EventSeq = 0 as EventSeq
  #runtimeEpoch: RuntimeEpoch = 1 as RuntimeEpoch
  #streaming = false
  #pendingMessages = 0
  #sessionTitle: string | undefined
  #telemetry: SessionTelemetrySnapshot | undefined
  #items: ConversationItem[] = []
  #activeCommands = new Set<CommandId>()
  #terminalReceipts: StudioReceipt[] = []
  /** Read-only roster of subagents this kernel reported, newest last. */
  #agents = new Map<string, StudioAgentSnapshot>()
  #unsubscribeSubagents: (() => void) | undefined
  /** Sink of the live connection, so idle-time roster changes can be pushed. */
  #ambientSink: BridgeSink | undefined

  constructor(options: BridgeSessionHubOptions) {
    this.#kernel = options.kernel
    this.#now = options.now ?? (() => new Date())
    this.#onShutdown = options.onShutdown
    this.#runtimeSettings = options.runtimeSettings
    this.#instanceId = options.instanceId
    this.#runtimeEpoch = options.runtimeEpoch ?? (1 as RuntimeEpoch)
    this.#sessionId = options.sessionId ?? ('' as SessionId)
  }

  /** The live session identity after `start`, for wiring the window title. */
  get sessionId(): SessionId {
    return this.#sessionId
  }

  /** Open the kernel session once; safe to call twice. */
  async start(): Promise<void> {
    const adopted = this.#sessionId === ('' as SessionId) ? undefined : this.#sessionId
    const handle = await this.#kernel.ensureSession(adopted)
    this.#sessionId = handle.sessionId
    this.#observeSubagents()
  }

  /**
   * Start the read-only subagent roster.
   *
   * The kernel is the only thing that knows which children are running, and it
   * advertises them as lifecycle notifications. A build that does not report
   * them leaves the roster empty — the panel then shows no agents, which is the
   * truth for a bridge connected to such a kernel.
   */
  #observeSubagents(): void {
    const observe = this.#kernel.observeSubagents
    if (observe === undefined || this.#unsubscribeSubagents !== undefined) return
    try {
      this.#unsubscribeSubagents = observe.call(this.#kernel, event => this.#recordSubagent(event))
    } catch {
      // Only the roster is affected; the session itself keeps working.
      this.#unsubscribeSubagents = undefined
    }
  }

  /**
   * Bind the live connection's sink so roster changes that happen between
   * requests still reach the panel. A second attach replaces the first.
   * @param sink - where events and receipts are written.
   */
  attachSink(sink: BridgeSink): void {
    this.#ambientSink = sink
  }

  /** Drop the connection sink; a closed socket must not be written to. */
  detachSink(): void {
    this.#ambientSink = undefined
  }

  snapshot(): OperatorStateSnapshot {
    const settings = this.#runtimeSettings?.snapshot()
    return {
      runtimeId: this.#instanceId as unknown as OperatorStateSnapshot['runtimeId'],
      runtimeEpoch: this.#runtimeEpoch,
      stateVersion: this.#stateVersion,
      sessionId: this.#sessionId,
      isStreaming: this.#streaming,
      isCompacting: false,
      activeMode: 'normal',
      approvalMode: settings?.approvalMode ?? 'always-ask',
      ...(settings?.compactionSpeculation === undefined ? { compactionSpeculation: 'idle' as StudioCompactionSpeculation } : { compactionSpeculation: settings.compactionSpeculation }),
      pendingMessages: this.#pendingMessages,
      activeCommandIds: [...this.#activeCommands],
      agentsRevision: this.#agents.size,
      jobsRevision: 0,
      agents: [...this.#agents.values()],
      jobs: [],
      ...(this.#sessionTitle === undefined ? {} : { sessionTitle: this.#sessionTitle }),
      ...(this.#telemetry === undefined ? {} : { telemetry: this.#telemetry }),
      ...(settings === undefined
        ? {}
        : {
            runtimeSettings: settings.values as StudioRuntimeSettingsSnapshot,
            ...(settings.activation === undefined ? {} : { runtimeSettingsActivation: settings.activation }),
          }),
    }
  }

  /** `studio.snapshot` response for one `runtime.snapshot` request. */
  snapshotResponse(requestId: RequestId): StudioSnapshotResponse {
    return {
      type: 'studio.snapshot',
      requestId,
      snapshot: this.snapshot(),
      commandManifestHash: buildCommandManifest(this.#kernel.identity.upstreamCommit).hash,
      capabilityHash: buildCapabilityManifest().hash,
      lastEventSeq: this.#eventSeq,
      terminalReceipts: [...this.#terminalReceipts],
    }
  }

  /** Dispatch one request; every frame it produces goes through `sink`. */
  async execute(request: StudioRequest, sink: BridgeSink): Promise<void> {
    const operation = request.operation
    if (operation.kind === 'runtime.snapshot') {
      sink.snapshot(this.snapshotResponse(request.requestId))
      return
    }
    if (operation.kind === 'runtime.capabilities') {
      sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result: buildCapabilityManifest() }))
      return
    }
    if (operation.kind === 'runtime.close.confirm') {
      sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result: { allowed: true } }))
      return
    }
    if (operation.kind === 'runtime.shutdown') {
      // The workbench waits for this terminal event before dropping the socket;
      // the host then closes the bridge and reaps the kernel process.
      sink.event(this.#envelope({ kind: 'runtime.shutdownComplete' }, true))
      sink.receipt(this.#receipt(request.requestId, 'completed'))
      if (this.#onShutdown !== undefined) {
        const timer = setTimeout(() => this.#onShutdown?.(), 25)
        timer.unref?.()
      }
      return
    }
    if (operation.kind === 'runtime.settings.get') {
      const settings = this.#runtimeSettings
      if (settings === undefined) {
        this.#reject(request.requestId, 'CAPABILITY_UNAVAILABLE', 'this runtime does not expose settings', sink)
        return
      }
      try {
        const result = await settings.get({
          ...(operation.keys === undefined ? {} : { keys: operation.keys }),
          ...(operation.checkHindsight === undefined ? {} : { checkHindsight: operation.checkHindsight }),
        })
        sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result }))
      } catch (error) {
        this.#reject(request.requestId, 'INVALID_ARGUMENT', error instanceof Error ? error.message : 'runtime settings read failed', sink)
      }
      return
    }
    if (operation.kind === 'runtime.settings.set') {
      const settings = this.#runtimeSettings
      if (settings === undefined) {
        this.#reject(request.requestId, 'CAPABILITY_UNAVAILABLE', 'this runtime does not expose settings', sink)
        return
      }
      try {
        const result = await settings.set({
          key: operation.key,
          value: operation.value,
          persist: operation.persist,
        })
        sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result }))
        this.#emitStateChanged(sink)
      } catch (error) {
        this.#reject(request.requestId, 'INVALID_ARGUMENT', error instanceof Error ? error.message : 'runtime setting rejected', sink)
      }
      return
    }
    if (operation.kind === 'session.model.set') {
      await this.#setModel(request, operation.selector, operation.thinking, sink)
      return
    }
    if (PREFERENCES_OPERATIONS.has(operation.kind)) {
      const settings = this.#runtimeSettings
      if (settings?.invoke === undefined) {
        this.#reject(request.requestId, 'CAPABILITY_UNAVAILABLE', `${operation.kind} is not implemented by this runtime`, sink)
        return
      }
      try {
        const result = await settings.invoke(operation)
        sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result }))
        if (MUTATING_PREFERENCES_OPERATIONS.has(operation.kind)) this.#emitStateChanged(sink)
      } catch (error) {
        this.#reject(request.requestId, 'INVALID_ARGUMENT', error instanceof Error ? error.message : `${operation.kind} failed`, sink)
      }
      return
    }
    if (operation.kind === 'session.transcript.read') {
      this.#readTranscript(request, operation.cursor, operation.limit, sink)
      return
    }
    if (operation.kind === 'core.prompt' || operation.kind === 'core.followUp') {
      await this.#prompt(request, operation.text, operation.kind, sink)
      return
    }
    this.#reject(
      request.requestId,
      'CAPABILITY_UNAVAILABLE',
      `${operation.kind} is not implemented by the Tarness bridge yet`,
      sink,
    )
  }


  /**
   * Fold one kernel lifecycle event into the roster.
   *
   * Rows are keyed by the child session, which every event carries, so a start
   * and its finish update the same row even when the provider reports a
   * different agent id. Jobs stay empty: the kernel does not report them per
   * child. Finished rows are kept for recent history, and the roster is bounded
   * so a long session cannot grow without limit.
   */
  #recordSubagent(event: KernelSubagentEvent): void {
    const now = this.#now().toISOString()
    const key = event.childSessionId
    const previous = this.#agents.get(key)
    const status: StudioAgentSnapshot['status'] = event.kind === 'started'
      ? 'running'
      : event.status === 'ok' ? 'released' : 'failed'
    const row: StudioAgentSnapshot = {
      agentId: (event.kind === 'started' ? event.childSessionId : event.agentId) as StudioAgentSnapshot['agentId'],
      generation: (previous?.generation ?? 1) as StudioAgentSnapshot['generation'],
      kind: event.kind === 'started' ? previous?.kind ?? 'subagent' : event.provider,
      displayName: previous?.displayName ?? `${event.kind === 'started' ? 'subagent' : event.provider}/${event.childSessionId}`,
      status,
      updatedAt: now,
      startedAt: previous?.startedAt ?? now,
      hasLiveSession: event.kind === 'started',
      hasTranscript: previous?.hasTranscript ?? false,
      unreadCount: 0,
      activeJobIds: [],
      parentAgentId: previous?.parentAgentId ?? (event.parentSessionId as StudioAgentSnapshot['parentAgentId']),
      ...previous?.summary !== undefined || (event.kind === 'finished' && event.summary !== undefined)
        ? { summary: event.kind === 'finished' ? event.summary ?? previous?.summary : previous?.summary }
        : {},
    }
    // Re-insert so the newest activity sorts last, the order the panel reads.
    this.#agents.delete(key)
    this.#agents.set(key, row)
    while (this.#agents.size > SUBAGENT_ROSTER_LIMIT) {
      const oldest = this.#agents.keys().next()
      if (oldest.done === true) break
      this.#agents.delete(oldest.value)
    }
    const sink = this.#ambientSink
    if (sink !== undefined) this.#emitStateChanged(sink)
  }

  /**
   * Select the route the live session uses next.
   *
   * The workbench speaks one selector string (`provider/id`), which is also how
   * the kernel labels a route, so the split happens once here. A kernel that
   * cannot switch mid-session keeps advertising the capability as unavailable
   * and this refuses instead of pretending the switch landed.
   */
    async #setModel(
    request: StudioRequest,
    selector: string,
    thinking: SessionThinkingSelector | undefined,
    sink: BridgeSink,
  ): Promise<void> {
    const port = this.#kernel
    if (port.setModel === undefined) {
      this.#reject(request.requestId, 'CAPABILITY_UNAVAILABLE', 'this kernel build cannot switch models at runtime', sink)
      return
    }
    // Provider ids never contain a slash but model ids can (`qwen/qwen3`), so
    // the first slash is the separator.
    const separator = selector.indexOf('/')
    const provider = separator > 0 ? selector.slice(0, separator) : ''
    const model = separator > 0 ? selector.slice(separator + 1) : ''
    if (provider.length === 0 || model.length === 0) {
      this.#reject(request.requestId, 'INVALID_ARGUMENT', `model selector "${selector}" must read provider/model`, sink)
      return
    }
    try {
      const route = await port.setModel(this.#sessionId, {
        provider,
        model,
        ...thinking === undefined || thinking === 'auto' ? {} : { reasoningEffort: thinking },
      })
      sink.receipt(this.#receipt(request.requestId, 'completed', undefined, {
        result: {
          selector: `${route.provider}/${route.model}`,
          provider: route.provider,
          model: route.model,
          thinking: route.reasoningEffort ?? 'auto',
        },
      }))
      // The switch changes what the next turn costs; panels holding a stale
      // route must re-read rather than keep showing the old one.
      this.#emitStateChanged(sink)
    } catch (error) {
      this.#reject(request.requestId, 'COMMAND_BLOCKED', error instanceof Error ? error.message : 'the kernel refused the model switch', sink)
    }
  }

  /** Release the kernel port; a closed hub serves nothing. */
  async dispose(): Promise<void> {
    this.#unsubscribeSubagents?.()
    this.#unsubscribeSubagents = undefined
    this.#ambientSink = undefined
    await this.#kernel.close?.()
  }

  /** Whether the operation kind is in the P2 subset (and advertised as such). */
  static supports(kind: string): boolean {
    return SUPPORTED_OPERATIONS.has(kind)
  }

  async #prompt(
    request: StudioRequest,
    text: string,
    kind: 'core.prompt' | 'core.followUp',
    sink: BridgeSink,
  ): Promise<void> {
    if (kind === 'core.prompt' && this.#streaming) {
      this.#reject(
        request.requestId,
        'BUSY_STREAMING',
        'A turn is already streaming; use a follow-up or wait for it to end',
        sink,
        true,
      )
      return
    }
    if (text.trim().length === 0) {
      this.#reject(request.requestId, 'INVALID_ARGUMENT', 'Prompt text is empty', sink)
      return
    }
    if (this.#sessionId === ('' as SessionId)) await this.start()

    const commandId = `cmd-${randomUUID()}` as CommandId
    this.#activeCommands.add(commandId)
    this.#pendingMessages += 1
    sink.receipt(this.#receipt(request.requestId, 'accepted', commandId))
    this.#emitLifecycle({ kind: 'command.started', commandId, operationKind: kind }, sink)
    this.#streaming = true
    this.#emitStateChanged(sink)

    let result: KernelPromptResult
    try {
      result = await this.#kernel.prompt({ sessionId: this.#sessionId, text }, event => {
        this.#emitConversation(event, sink)
      })
    } catch (error) {
      this.#streaming = false
      this.#pendingMessages = Math.max(0, this.#pendingMessages - 1)
      this.#activeCommands.delete(commandId)
      const message = error instanceof Error ? error.message : String(error)
      this.#emitLifecycle(
        {
          kind: 'command.failed',
          commandId,
          error: { code: 'INTERNAL_ERROR', message, retryable: false },
        },
        sink,
      )
      this.#emitStateChanged(sink)
      sink.receipt(this.#receipt(request.requestId, 'failed', commandId, {
        error: { code: 'INTERNAL_ERROR', message, retryable: false, details: { operationKind: kind } },
      }))
      return
    } finally {
      this.#streaming = false
    }

    if (result.telemetry !== undefined) {
      this.#telemetry = result.telemetry
      this.#emitConversation(
        { kind: 'session.telemetry.changed', sessionId: this.#sessionId, telemetry: result.telemetry },
        sink,
      )
    }
    this.#pendingMessages = Math.max(0, this.#pendingMessages - 1)
    this.#activeCommands.delete(commandId)

    if (result.turnEnded === 'failed') {
      const message = result.error ?? 'Kernel turn failed'
      this.#emitLifecycle(
        { kind: 'command.failed', commandId, error: { code: 'INTERNAL_ERROR', message, retryable: false } },
        sink,
      )
      this.#emitStateChanged(sink)
      sink.receipt(this.#receipt(request.requestId, 'failed', commandId, {
        error: { code: 'INTERNAL_ERROR', message, retryable: false, details: { operationKind: kind } },
      }))
      return
    }

    this.#emitLifecycle({ kind: 'command.completed', commandId }, sink)
    this.#emitStateChanged(sink)
    sink.receipt(this.#receipt(request.requestId, 'completed', commandId, {
      result: { turnEnded: result.turnEnded, finalText: result.finalText },
    }))
  }

  #readTranscript(
    request: StudioRequest,
    cursor: OpaqueCursor | undefined,
    limit: number | undefined,
    sink: BridgeSink,
  ): void {
    const pageSize = Math.min(
      CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MAX,
      Math.max(CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MIN, limit ?? CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT),
    )
    const total = this.#items.length
    // The cursor counts items already returned from the newest end, so a
    // transcript stays stable while new turns append behind the reader.
    let skip = 0
    if (cursor !== undefined) {
      const decoded = decodeCursor(cursor)
      if (decoded === undefined) {
        this.#reject(request.requestId, 'CURSOR_STALE', 'Transcript cursor is not one this bridge minted', sink)
        return
      }
      skip = decoded.skip
      if (skip > total) {
        this.#reject(request.requestId, 'CURSOR_STALE', 'Transcript cursor points past the retained history', sink)
        return
      }
    }
    const end = total - skip
    const start = Math.max(0, end - pageSize)
    const items = sanitizeItems(this.#items.slice(start, end))
    const page: ConversationTranscriptPage = {
      runtimeEpoch: this.#runtimeEpoch,
      sessionId: this.#sessionId,
      branchLeafId: null,
      items,
      ...(start > 0 ? { olderCursor: encodeCursor(total - start) as OpaqueCursor } : {}),
      headCursor: encodeCursor(0) as OpaqueCursor,
      hasMoreBefore: start > 0,
    }
    sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result: page }))
  }

  #emitConversation(raw: ConversationRuntimeEvent | SessionTelemetryEvent, sink: BridgeSink): void {
    // Secret-shaped keys are redacted before anything leaves the bridge, so the
    // live card and the transcript page show the same sanitized payload.
    const event = redactEvent(raw)
    if (event.kind === 'conversation.message.completed') {
      this.#items.push(event.item)
      if (event.item.role === 'assistant' && this.#sessionTitle === undefined) {
        const text = firstText(event.item)
        if (text !== undefined) this.#sessionTitle = truncateTitle(text)
      }
    }
    if (event.kind === 'conversation.message.started' && event.role === 'assistant') {
      this.#streaming = true
    }
    if (event.kind === 'conversation.turn.completed' || event.kind === 'conversation.turn.aborted') {
      this.#streaming = false
    }
    // A pure delta is not a persisted change: it advances eventSeq, never stateVersion.
    sink.event(this.#envelope(event, event.kind !== 'conversation.message.delta'))
  }

  #emitLifecycle(event: StudioBridgeEvent, sink: BridgeSink): void {
    sink.event(this.#envelope(event, true))
  }

  #emitStateChanged(sink: BridgeSink): void {
    this.#stateVersion = (this.#stateVersion + 1) as StateVersion
    this.#eventSeq = (this.#eventSeq + 1) as EventSeq
    sink.event({
      type: 'studio.event',
      runtimeEpoch: this.#runtimeEpoch,
      eventSeq: this.#eventSeq,
      stateVersion: this.#stateVersion,
      occurredAt: this.#now().toISOString(),
      event: { kind: 'state.changed', snapshot: this.snapshot() },
    })
  }

  #envelope(event: StudioBridgeEvent, bumpState: boolean): StudioEventEnvelope {
    if (bumpState) this.#stateVersion = (this.#stateVersion + 1) as StateVersion
    this.#eventSeq = (this.#eventSeq + 1) as EventSeq
    return {
      type: 'studio.event',
      runtimeEpoch: this.#runtimeEpoch,
      eventSeq: this.#eventSeq,
      stateVersion: this.#stateVersion,
      occurredAt: this.#now().toISOString(),
      event,
    }
  }

  #receipt(
    requestId: RequestId,
    status: StudioReceipt['status'],
    commandId?: CommandId,
    extra: { result?: unknown; error?: StudioProtocolError } = {},
  ): StudioReceipt {
    const receipt: StudioReceipt = {
      type: 'studio.receipt',
      requestId,
      ...(commandId === undefined ? {} : { commandId }),
      runtimeEpoch: this.#runtimeEpoch,
      stateVersion: this.#stateVersion,
      status,
      ...(extra.result === undefined ? {} : { result: extra.result }),
      ...(extra.error === undefined ? {} : { error: extra.error }),
    }
    if (status !== 'accepted') {
      this.#terminalReceipts.push(receipt)
      if (this.#terminalReceipts.length > TERMINAL_RECEIPT_LIMIT) this.#terminalReceipts.shift()
    }
    return receipt
  }

  #reject(
    requestId: RequestId,
    code: StudioProtocolError['code'],
    message: string,
    sink: BridgeSink,
    retryable = false,
  ): void {
    const error: StudioProtocolError = { code, message, retryable }
    this.#emitLifecycle({ kind: 'command.failed', commandId: `cmd-${randomUUID()}` as CommandId, error }, sink)
    sink.receipt(this.#receipt(requestId, 'rejected', undefined, { error }))
  }
}

/** Apply the conversation redaction rule to the payloads that may carry secrets. */
function redactEvent(event: ConversationRuntimeEvent | SessionTelemetryEvent): ConversationRuntimeEvent | SessionTelemetryEvent {
  if (event.kind === 'conversation.tool.started') {
    const redacted = { ...event }
    if (event.arguments !== undefined) redacted.arguments = redactJson(event.arguments) as JsonValue
    return redacted
  }
  if (event.kind === 'conversation.message.completed') {
    return { ...event, item: redactJson(event.item) as ConversationMessageItem }
  }
  return event
}

/** Read one text run from an assistant item, for the session title. */
function firstText(item: ConversationItem): string | undefined {
  if (item.kind !== 'message') return undefined
  const block = item.content.find(candidate => candidate.type === 'text')
  return block?.type === 'text' ? block.text.trim() : undefined
}

function truncateTitle(text: string): string {
  const line = text.split('\n')[0]?.trim() ?? ''
  return line.length <= 80 ? line : `${line.slice(0, 79)}…`
}

/** Drop secret-shaped keys the kernel may have leaked into arguments or data. */
function sanitizeItems(items: readonly ConversationItem[]): ConversationItem[] {
  return items.map(item => redactJson(item) as ConversationItem)
}

function redactJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactJson)
  if (value === null || typeof value !== 'object') return value
  const input = value as Record<string, unknown>
  const output: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(input)) {
    output[key] = conversationRedactKey(key) ? '[redacted]' : redactJson(entry)
  }
  return output
}

interface CursorPayload {
  readonly v: 1
  readonly skip: number
}

function encodeCursor(skip: number): string {
  const payload: CursorPayload = { v: 1, skip }
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
}

function decodeCursor(cursor: string): CursorPayload | undefined {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const payload = parsed as Record<string, unknown>
    if (payload.v !== 1 || typeof payload.skip !== 'number' || !Number.isInteger(payload.skip) || payload.skip < 0) {
      return undefined
    }
    return { v: 1, skip: payload.skip }
  } catch {
    return undefined
  }
}
