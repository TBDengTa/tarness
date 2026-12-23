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

import { createHash, randomUUID } from 'node:crypto'
import type {
  CommandId,
  ConversationItem,
  ConversationMessageItem,
  ConversationRuntimeEvent,
  ConversationTranscriptPage,
  EventSeq,
  GenerationSpeedTelemetry,
  GenerationSpeedTrace,
  GenerationSpeedTurn,
  InteractionId,
  JsonValue,
  OpaqueCursor,
  OperatorStateSnapshot,
  RemoteInteractionRequest,
  RemoteInteractionResponse,
  RequestId,
  SamplingParameter,
  SamplingReadModel,
  SessionModelState,
  SessionThinkingLevel,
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
import type { KernelApprovalDecision, KernelApprovalRequest, KernelModelRoute, KernelPort, KernelPromptResult, KernelSubagentEvent, KernelTurnTelemetry } from './kernel-port.js'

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
  /** Apply an approval mode to the live kernel; persistence stays in `invoke('permissions.mode.set')`. */
  applyApprovalMode?(mode: ApprovalMode): Promise<void>
  /** Optional runtime-backed settings preferences and availability operations. */
  invoke?(operation: StudioOperation): Promise<unknown> | unknown
  resolveRole?(role: string): Promise<string | undefined>
  serviceTiers?(selector: string): readonly import('@tarness/studio-protocol').SessionTier[]
}

/** Construction inputs for one hub. */
export interface BridgeSessionHubOptions {
  readonly kernel: KernelPort
  /** Opaque runtime identity the handshake publishes; never a path or pid. */
  readonly instanceId: string
  /** Session to adopt; omitted means the kernel mints one on first use. */
  readonly sessionId?: SessionId
  readonly history?: readonly ConversationItem[]
  /** Turn timing and last-response usage replayed from a resumed session log. */
  readonly telemetry?: KernelTurnTelemetry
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

/** Generation-speed turns kept for the usage panel; older turns roll off first. */
const GENERATION_TURN_LIMIT = 200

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
  'interaction.respond',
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
  'session.thinking.set',
  'session.sampling.get',
  'session.sampling.set',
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

interface PendingApprovalInteraction {
  readonly interactionId: InteractionId
  readonly commandId: CommandId
  readonly leaseGeneration: number
  readonly request: Extract<RemoteInteractionRequest, { kind: 'approval' }>
  readonly toolName: string
  readonly callId?: string
  readonly resolve: (decision: KernelApprovalDecision) => void
  settled: boolean
}

const APPROVAL_MODES: ReadonlySet<ApprovalMode> = new Set<ApprovalMode>([
  'always-ask', 'always-ask-cached', 'write', 'yolo',
])

const APPROVAL_TOOL_NAME_MAX_CHARS = 200
const APPROVAL_REASON_MAX_CHARS = 2_000

function isAllowOnceValue(value: unknown): boolean {
  return value === true || value === 'once'
}

function sanitizeApprovalText(value: string, maxChars: number): string {
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim()
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars) : cleaned
}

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
  #compacting = false
  #activeMode: "normal" | "plan" | "vibe" = "normal"
  #loop: { status: "waiting" | "running" | "paused"; prompt?: string; limit?: { turns?: number; minutes?: number; tokens?: number }; condition?: { command: string; until: boolean }; iterations: number; evaluatingCondition?: boolean } | undefined
  #serviceTier: { selector: string; tier: import("@tarness/studio-protocol").SessionTier } | undefined
  #prewalk: { target: string; original?: KernelModelRoute; status: "armed" | "active" } | undefined
  #goal: import('@tarness/studio-protocol').GoalState | undefined
  readonly #contextReads = new Map<string, import('./kernel-port.js').KernelRequestContext>()
  #pendingMessages = 0
  #sessionTitle: string | undefined
  #telemetry: SessionTelemetrySnapshot | undefined
  #generationSpeed: GenerationSpeedTelemetry | undefined
  #lastCompletedTurn: SessionTelemetrySnapshot['lastCompletedTurn'] | undefined
  #items: ConversationItem[] = []
  #model: SessionModelState | undefined
  #activeCommands = new Set<CommandId>()
  #terminalReceipts: StudioReceipt[] = []
  /** Read-only roster of subagents this kernel reported, newest last. */
  #agents = new Map<string, StudioAgentSnapshot>()
  #unsubscribeSubagents: (() => void) | undefined
  /** Sink of the live connection, so idle-time roster changes can be pushed. */
  #ambientSink: BridgeSink | undefined
  #appliedApprovalMode: ApprovalMode | undefined
  #approvalSyncChain: Promise<void> = Promise.resolve()
  #approvalSyncError: string | undefined
  #pendingApproval: PendingApprovalInteraction | undefined
  #interactionGeneration = 0
  #promptSink: BridgeSink | undefined
  #promptCommandId: CommandId | undefined
  #disposed = false

  constructor(options: BridgeSessionHubOptions) {
    this.#kernel = options.kernel
    this.#now = options.now ?? (() => new Date())
    this.#onShutdown = options.onShutdown
    this.#runtimeSettings = options.runtimeSettings
    this.#instanceId = options.instanceId
    this.#runtimeEpoch = options.runtimeEpoch ?? (1 as RuntimeEpoch)
    if (options.history) this.#items.push(...options.history)
    if (options.telemetry?.generationSpeed !== undefined) this.#generationSpeed = options.telemetry.generationSpeed
    if (options.telemetry?.lastCompletedTurn !== undefined) this.#lastCompletedTurn = options.telemetry.lastCompletedTurn
    this.#sessionId = options.sessionId ?? ('' as SessionId)
    this.#kernel.setApprovalHandler?.(request => this.#onKernelApproval(request))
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
    if (this.#kernel.getModel !== undefined) {
      try {
        const route = await this.#kernel.getModel(this.#sessionId)
        if (route !== undefined) this.#applyModelRoute(route)
      } catch {
        // Older kernels cannot report the route; leave it absent until a switch selects one.
      }
    }
    if (this.#kernel.goal) this.#goal = await this.#kernel.goal(this.#sessionId, 'get').catch(() => undefined)
    if (adopted) this.#telemetry = await this.#measureContext()
    this.#observeSubagents()
    if (this.#runtimeSettings?.applyApprovalMode !== undefined) {
      try {
        await this.#ensureApprovalModeApplied()
      } catch (error) {
        // Do not block opening history on a transient sync failure; the mode is retried before the next prompt.
        this.#approvalSyncError = error instanceof Error ? error.message : String(error)
      }
    }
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
      isCompacting: this.#compacting,
      activeMode: this.#goal?.status === "active" ? "goal" : this.#activeMode,
      ...(this.#goal === undefined ? {} : { goal: this.#goal }),
      ...(this.#model && this.#runtimeSettings?.serviceTiers?.(this.#model.selector).includes('priority')
        ? { fast: { enabled: this.#serviceTier?.selector === this.#model.selector && this.#serviceTier.tier === 'priority' } } : {}),
      ...(this.#loop === undefined ? {} : { loop: this.#loop }),
      ...(this.#prewalk === undefined ? {} : { prewalk: { status: this.#prewalk.status, target: this.#prewalk.target } }),
      approvalMode: settings?.approvalMode ?? 'always-ask',
      ...(this.#pendingApproval === undefined ? {} : { pendingInteraction: {
        request: this.#pendingApproval.request,
        owner: 'gui' as const,
        leaseGeneration: this.#pendingApproval.leaseGeneration,
      } }),
      ...(settings?.compactionSpeculation === undefined ? { compactionSpeculation: 'idle' as StudioCompactionSpeculation } : { compactionSpeculation: settings.compactionSpeculation }),
      pendingMessages: this.#pendingMessages,
      activeCommandIds: [...this.#activeCommands],
      agentsRevision: this.#agents.size,
      jobsRevision: 0,
      agents: [...this.#agents.values()],
      jobs: [],
      ...(this.#sessionTitle === undefined ? {} : { sessionTitle: this.#sessionTitle }),
      ...(this.#telemetry === undefined ? {} : { telemetry: this.#telemetry }),
      ...(this.#model === undefined ? {} : { model: this.#model }),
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
    if (operation.kind === 'core.abort' && this.#kernel.abort) {
      if (this.#loop) this.#loop.status = 'paused'
      this.#settleApproval('cancelled', 'aborted', sink)
      await this.#kernel.abort(this.#sessionId)
      sink.receipt(this.#receipt(request.requestId, 'completed'))
      return
    }
    if ((operation.kind === 'session.fork' || operation.kind === 'session.tree.branch') && this.#kernel.fork) {
      const mode = operation.kind === 'session.tree.branch' ? 'before-user' : operation.mode ?? 'head'
      const messages = this.#items.filter(item => item.kind === 'message')
      const index = messages.findIndex(item => item.itemId === operation.targetId)
      const target = messages[index]
      if (this.#streaming || this.#compacting || (mode !== 'head' && !target)) {
        this.#reject(request.requestId, 'COMMAND_BLOCKED', '请等待当前任务完成并选择已保存的消息。', sink)
        return
      }
      try {
        const ordinal = messages.slice(0, index).filter(item => item.role === target?.role).length
        const newSessionId = await this.#kernel.fork(this.#sessionId, mode, ordinal, target?.role ?? '')
        const kept = mode === 'head' ? messages : messages.slice(0, index + Number(mode === 'after-entry'))
        const editorText = mode === 'before-user' ? target?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('') : undefined
        sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result: {
          forked: true, sourceSessionId: this.#sessionId, newSessionId, mode, hasMessages: kept.length > 0,
          keptItemIds: kept.map(item => item.itemId), ...(editorText ? { editorText } : {}),
        } }))
      } catch (error) {
        this.#reject(request.requestId, 'COMMAND_BLOCKED', String(error), sink)
      }
      return
    }
    if (operation.kind === 'context.view.open' || operation.kind === 'context.view.list'
      || operation.kind === 'context.view.entry' || operation.kind === 'context.view.release') {
      await this.#readContext(operation, request.requestId, sink)
      return
    }
    if (operation.kind === 'session.tier.get' || operation.kind === 'session.tier.set' || operation.kind === 'session.fast.set') {
      const selector = this.#model?.selector
      if (!selector || ('sessionId' in operation && operation.sessionId !== this.#sessionId)
        || (operation.kind === 'session.tier.set' && operation.selector !== selector)) {
        this.#reject(request.requestId, 'STATE_VERSION_CONFLICT', 'Select the active model again', sink)
        return
      }
      const tiers = this.#runtimeSettings?.serviceTiers?.(selector) ?? ['standard']
      if (operation.kind !== 'session.tier.get') {
        const tier = operation.kind === 'session.tier.set' ? operation.tier : operation.enabled ? 'priority' : 'standard'
        if (!tiers.includes(tier) || !this.#kernel.setServiceTier) {
          this.#reject(request.requestId, 'CAPABILITY_UNAVAILABLE', 'This model does not support the requested service tier', sink)
          return
        }
        const route = await this.#kernel.getModel?.(this.#sessionId)
        if (!route) { this.#reject(request.requestId, 'COMMAND_BLOCKED', 'Model route unavailable', sink); return }
        await this.#kernel.setServiceTier(this.#sessionId, route, tier)
        this.#serviceTier = { selector, tier }
        if (this.#model) this.#model = { ...this.#model, speed: tier === 'priority' ? 'fast' : tier === 'ultrafast' ? 'ultrafast' : tier === 'slow' ? 'slow' : 'normal' }
        this.#emitStateChanged(sink)
      }
      const effective = this.#serviceTier?.selector === selector ? this.#serviceTier.tier : 'standard'
      sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result: {
        selector, configured: effective === 'standard' ? 'provider-default' : effective, effective,
        choices: tiers.length > 1 ? tiers.map(id => ({ id, available: true })) : [],
      } }))
      return
    }
    if (operation.kind === 'history.prompts.list' || operation.kind === 'history.prompts.read') {
      if (operation.sessionId !== this.#sessionId || (operation.scope && operation.scope !== 'session')) {
        this.#reject(request.requestId, 'INVALID_ARGUMENT', 'This runtime provides prompt history for the current session only', sink)
        return
      }
      const prompts = this.#items.flatMap((item, index) => {
        if (item.kind !== 'message' || item.role !== 'user') return []
        const prompt = item.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
        if (!prompt) return []
        const revision = createHash('sha256').update(item.itemId).update(prompt).digest('hex')
        return [{ id: index + 1, revision, prompt, createdAt: Date.parse(item.createdAt) }]
      }).reverse()
      if (operation.kind === 'history.prompts.read') {
        const row = prompts.find(item => item.id === operation.id && item.revision === operation.revision)
        if (!row) {
          this.#reject(request.requestId, 'INVALID_ARGUMENT', 'Prompt no longer exists', sink)
          return
        }
        sink.receipt(this.#receipt(request.requestId, 'completed', undefined, {
          result: { id: row.id, revision: row.revision, prompt: row.prompt.slice(0, 32000), truncated: row.prompt.length > 32000 },
        }))
        return
      }
      const search = (operation.query ?? '').trim().toLowerCase()
      const matches = prompts.filter(row => row.prompt.toLowerCase().includes(search))
      const limit = Math.max(1, Math.min(operation.limit ?? 50, 200))
      sink.receipt(this.#receipt(request.requestId, 'completed', undefined, {
        result: { sessionId: this.#sessionId, scope: 'session', truncated: matches.length > limit,
          items: matches.slice(0, limit).map(({ prompt, ...row }) => ({ ...row, preview: prompt.slice(0, 240), useCount: 1 })) },
      }))
      return
    }
    if (operation.kind === 'loop.enable' || operation.kind === 'loop.pause' || operation.kind === 'loop.disable') {
      if (operation.kind === 'loop.enable') {
        if (this.#loop?.status === 'running') { this.#reject(request.requestId, 'BUSY_STREAMING', 'The loop is running', sink); return }
        const condition = operation.condition
        const limit = operation.limit
        if ((condition && (typeof condition.command !== 'string' || !condition.command.trim() || condition.command.length > 4096 || typeof condition.until !== 'boolean'))
          || (limit && [limit.turns, limit.minutes, limit.tokens].some(value => value !== undefined && (!Number.isSafeInteger(value) || value <= 0)))) {
          this.#reject(request.requestId, 'INVALID_ARGUMENT', 'Invalid loop condition or limit', sink)
          return
        }
        this.#loop = { status: 'waiting', iterations: 0, ...(operation.prompt ? { prompt: operation.prompt } : {}),
          ...(limit ? { limit } : {}), ...(condition ? { condition } : {}) }
      } else if (operation.kind === 'loop.pause' && this.#loop) this.#loop.status = 'paused'
      else this.#loop = undefined
      this.#emitStateChanged(sink)
      sink.receipt(this.#receipt(request.requestId, 'completed'))
      return
    }
    if (operation.kind === 'session.prewalk.arm' || operation.kind === 'session.prewalk.disarm' || operation.kind === 'session.prewalk.restart') {
      if (operation.kind === 'session.prewalk.arm') {
        this.#prewalk = { status: 'armed', target: operation.target?.trim() || '@smol' }
      } else {
        const previous = this.#prewalk
        if (previous?.original && this.#kernel.setModel) {
          try { this.#applyModelRoute(await this.#kernel.setModel(this.#sessionId, previous.original)) }
          catch (error) { this.#reject(request.requestId, 'COMMAND_BLOCKED', String(error), sink); return }
        }
        this.#prewalk = operation.kind === 'session.prewalk.restart' && previous ? { status: 'armed', target: previous.target } : undefined
      }
      this.#emitStateChanged(sink)
      sink.receipt(this.#receipt(request.requestId, 'completed'))
      return
    }
    if (operation.kind === 'mode.vibe.enter' || operation.kind === 'mode.vibe.exit') {
      if (operation.kind === 'mode.vibe.enter' && (this.#activeMode === 'plan' || this.#goal?.status === 'active')) {
        this.#reject(request.requestId, 'COMMAND_BLOCKED', 'Exit Plan or pause Goal before entering Vibe', sink)
        return
      }
      this.#activeMode = operation.kind === 'mode.vibe.enter' ? 'vibe' : 'normal'
      this.#emitStateChanged(sink)
      sink.receipt(this.#receipt(request.requestId, 'completed'))
      return
    }
    if (operation.kind === 'goal.setBudget' || operation.kind === 'goal.create' || operation.kind === 'goal.drop' || operation.kind === 'goal.pause'
      || operation.kind === 'goal.resume' || operation.kind === 'goal.show') {
      if (!this.#kernel.goal) {
        this.#reject(request.requestId, 'CAPABILITY_UNAVAILABLE', 'This runtime does not support goal token budgets', sink)
        return
      }
      if ((operation.kind === 'goal.create' || operation.kind === 'goal.resume') && this.#activeMode !== 'normal') {
        this.#reject(request.requestId, 'COMMAND_BLOCKED', 'Exit Plan or Vibe before starting a goal', sink)
        return
      }
      const actions = { 'goal.setBudget': 'budget', 'goal.create': 'create', 'goal.drop': 'clear', 'goal.pause': 'pause', 'goal.resume': 'resume', 'goal.show': 'get' }
      try {
        this.#goal = await this.#kernel.goal(this.#sessionId, actions[operation.kind], operation.kind === 'goal.create' ? operation.objective : undefined,
          operation.kind === 'goal.create' || operation.kind === 'goal.setBudget' ? operation.tokenBudget : undefined)
        this.#emitStateChanged(sink)
        sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result: this.#goal }))
      } catch (error) {
        this.#reject(request.requestId, 'COMMAND_BLOCKED', error instanceof Error ? error.message : 'Goal command failed', sink)
      }
      return
    }
    if (operation.kind === 'operator.manifest.get') {
      sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result: buildCommandManifest(this.#kernel.identity.upstreamCommit) }))
      return
    }
    if (operation.kind === 'operator.invoke' || operation.kind === 'mode.plan.enter' || operation.kind === 'mode.plan.exit') {
      const command = this.#kernel.operatorCommand
      const compact = operation.kind === 'operator.invoke' && operation.commandId === 'builtin.compact'
      if (!command || (operation.kind === 'operator.invoke' && !compact)) {
        this.#reject(request.requestId, 'CAPABILITY_UNAVAILABLE', 'This operator command is unavailable', sink)
        return
      }
      if (operation.kind === 'mode.plan.enter' && (this.#goal?.status === 'active' || this.#activeMode === 'vibe')) {
        this.#reject(request.requestId, 'COMMAND_BLOCKED', 'Pause the active goal or exit Vibe before entering Plan', sink)
        return
      }
      if (this.#streaming || this.#compacting) {
        this.#reject(request.requestId, 'COMMAND_BLOCKED', 'Wait for the current operation to finish', sink)
        return
      }
      this.#compacting = compact
      this.#emitStateChanged(sink)
      try {
        const line = compact ? '/compact' : operation.kind === 'mode.plan.exit' ? '/plan off' : '/plan'
        const result = await this.#kernel.operatorCommand!(this.#sessionId, line)
        if (compact && !result.ok && /cancelled|canceled/i.test(result.text ?? '')) {
          sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result: { cancelled: true, output: ['已取消压缩'] } }))
          return
        }
        if (compact && result.ok) {
          const telemetry = await this.#measureContext()
          if (telemetry) {
            this.#telemetry = telemetry
            this.#emitConversation({ kind: 'session.telemetry.changed', sessionId: this.#sessionId, telemetry }, sink)
          }
        }
        if (!result.ok) {
          this.#reject(request.requestId, 'COMMAND_BLOCKED', result.text ?? 'Command could not complete', sink)
          return
        }
        if (operation.kind === 'mode.plan.enter') this.#activeMode = 'plan'
        if (operation.kind === 'mode.plan.exit') {
          this.#activeMode = 'normal'
          if (this.#prewalk?.status === 'armed') {
            try { await this.#activatePrewalk() }
            catch (error) {
              this.#reject(request.requestId, 'COMMAND_BLOCKED', error instanceof Error ? error.message : 'Prewalk transition failed', sink)
              return
            }
          }
        }
        sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result: { output: result.text ? [result.text] : [] } }))
      } finally {
        this.#compacting = false
        this.#emitStateChanged(sink)
      }
      return
    }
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
    if (operation.kind === 'session.thinking.set') {
      await this.#setThinking(request, operation.level, sink)
      return
    }
    if (operation.kind === 'session.sampling.get') {
      await this.#getSampling(request, sink)
      return
    }
    if (operation.kind === 'session.sampling.set') {
      await this.#setSampling(request, operation.parameter, operation.value, sink)
      return
    }
    if (operation.kind === 'permissions.mode.set') {
      await this.#setPermissionMode(request, operation, sink)
      return
    }
    if (operation.kind === 'interaction.respond') {
      this.#respondInteraction(request, operation, sink)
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
      this.#applyModelRoute(route, thinking)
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

  #applyModelRoute(route: KernelModelRoute, configured?: SessionThinkingSelector): void {
    const selector = `${route.provider}/${route.model}`
    const tier = this.#serviceTier?.selector === selector ? this.#serviceTier.tier : undefined
    const effort = route.reasoningEffort
    const thinking = effort !== undefined && effort !== 'off' ? effort as SessionThinkingLevel : undefined
    const configuredThinking = configured
      ?? (effort === undefined || effort === 'off' ? undefined : effort as SessionThinkingSelector)
    this.#model = {
      selector,
      ...(tier === undefined ? {} : { speed: tier === "priority" ? "fast" as const : tier === "ultrafast" ? "ultrafast" as const : tier === "slow" ? "slow" as const : "normal" as const }),
      provider: route.provider,
      id: route.model,
      ...thinking === undefined ? {} : { thinking },
      ...configuredThinking === undefined ? {} : { configuredThinking },
    }
  }

  async #setThinking(
    request: StudioRequest,
    level: SessionThinkingSelector,
    sink: BridgeSink,
  ): Promise<void> {
    const port = this.#kernel
    if (port.setThinking === undefined) {
      this.#reject(request.requestId, 'CAPABILITY_UNAVAILABLE', 'this kernel build cannot change thinking effort at runtime', sink)
      return
    }
    try {
      const route = await port.setThinking(this.#sessionId, level)
      this.#applyModelRoute(route, level)
      sink.receipt(this.#receipt(request.requestId, 'completed', undefined, {
        result: {
          selector: `${route.provider}/${route.model}`,
          provider: route.provider,
          model: route.model,
          thinking: route.reasoningEffort ?? level,
        },
      }))
      this.#emitStateChanged(sink)
    } catch (error) {
      this.#reject(request.requestId, 'COMMAND_BLOCKED', error instanceof Error ? error.message : 'the kernel refused the thinking level', sink)
    }
  }

  async #getSampling(request: StudioRequest, sink: BridgeSink): Promise<void> {
    const port = this.#kernel
    if (port.getSampling === undefined) {
      this.#reject(request.requestId, 'CAPABILITY_UNAVAILABLE', 'this kernel build does not expose sampling controls', sink)
      return
    }
    try {
      const state: SamplingReadModel = await port.getSampling(this.#sessionId)
      sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result: state }))
    } catch (error) {
      this.#reject(request.requestId, 'COMMAND_BLOCKED', error instanceof Error ? error.message : 'sampling state read failed', sink)
    }
  }

  async #setSampling(
    request: StudioRequest,
    parameter: SamplingParameter,
    value: number | null,
    sink: BridgeSink,
  ): Promise<void> {
    const port = this.#kernel
    if (port.setSampling === undefined) {
      this.#reject(request.requestId, 'CAPABILITY_UNAVAILABLE', 'this kernel build does not expose sampling controls', sink)
      return
    }
    try {
      const state: SamplingReadModel = await port.setSampling(this.#sessionId, parameter, value)
      sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result: state }))
      this.#emitStateChanged(sink)
    } catch (error) {
      this.#reject(request.requestId, 'INVALID_ARGUMENT', error instanceof Error ? error.message : 'sampling value rejected', sink)
    }
  }

  /** Release the kernel port; a closed hub serves nothing. */
  async dispose(): Promise<void> {
    this.#disposed = true
    this.#settleApproval('cancelled', 'aborted', undefined, false)
    this.#unsubscribeSubagents?.()
    this.#unsubscribeSubagents = undefined
    this.#ambientSink = undefined
    await this.#kernel.close?.()
  }

  /** Whether the operation kind is in the P2 subset (and advertised as such). */
  static supports(kind: string): boolean {
    return SUPPORTED_OPERATIONS.has(kind)
  }

  #syncApprovalMode(mode: ApprovalMode): Promise<void> {
    const run = async (): Promise<void> => {
      const settings = this.#runtimeSettings
      if (settings?.applyApprovalMode === undefined) return
      await settings.applyApprovalMode(mode)
      this.#appliedApprovalMode = mode
      this.#approvalSyncError = undefined
    }
    const pending = this.#approvalSyncChain.then(run)
    this.#approvalSyncChain = pending.catch(() => undefined)
    return pending
  }

  async #ensureApprovalModeApplied(): Promise<void> {
    const settings = this.#runtimeSettings
    if (settings?.applyApprovalMode === undefined) return
    const mode = settings.snapshot().approvalMode
    if (mode === undefined || this.#appliedApprovalMode === mode) return
    await this.#syncApprovalMode(mode)
  }

  async #setPermissionMode(
    request: StudioRequest,
    operation: Extract<StudioOperation, { kind: 'permissions.mode.set' }>,
    sink: BridgeSink,
  ): Promise<void> {
    const settings = this.#runtimeSettings
    if (settings?.invoke === undefined) {
      this.#reject(request.requestId, 'CAPABILITY_UNAVAILABLE', 'permissions.mode.set is not implemented by this runtime', sink)
      return
    }
    if (!APPROVAL_MODES.has(operation.mode)) {
      this.#reject(request.requestId, 'INVALID_ARGUMENT', `Unsupported approval mode: ${operation.mode}`, sink)
      return
    }
    const deferred = this.#streaming || this.#compacting || this.#pendingApproval !== undefined
    if (!deferred && settings.applyApprovalMode !== undefined) {
      const previous = this.#appliedApprovalMode
      try {
        await this.#syncApprovalMode(operation.mode)
      } catch (error) {
        this.#reject(request.requestId, 'COMMAND_BLOCKED', error instanceof Error ? error.message : 'Unable to apply the selected approval mode', sink)
        return
      }
      try {
        const result = await settings.invoke(operation)
        sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result }))
        this.#emitStateChanged(sink)
      } catch (error) {
        if (previous !== undefined && previous !== operation.mode) {
          await this.#syncApprovalMode(previous).catch(() => undefined)
        }
        this.#reject(request.requestId, 'INVALID_ARGUMENT', error instanceof Error ? error.message : 'permissions.mode.set failed', sink)
      }
      return
    }
    try {
      const result = await settings.invoke(operation)
      sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result }))
      this.#emitStateChanged(sink)
    } catch (error) {
      this.#reject(request.requestId, 'INVALID_ARGUMENT', error instanceof Error ? error.message : 'permissions.mode.set failed', sink)
    }
  }

  #onKernelApproval(request: KernelApprovalRequest): Promise<KernelApprovalDecision> {
    if (this.#disposed) return Promise.reject(new Error('Runtime is closing'))
    if (this.#pendingApproval !== undefined) return Promise.reject(new Error('Another approval interaction is already pending'))
    const interactionId = `int-${randomUUID()}` as InteractionId
    const commandId = this.#promptCommandId ?? (`cmd-${randomUUID()}` as CommandId)
    const leaseGeneration = ++this.#interactionGeneration
    const toolName = sanitizeApprovalText(request.toolName, APPROVAL_TOOL_NAME_MAX_CHARS) || 'tool'
    const reason = request.reason === undefined ? undefined : sanitizeApprovalText(request.reason, APPROVAL_REASON_MAX_CHARS)
    const approvalRequest: Extract<RemoteInteractionRequest, { kind: 'approval' }> = {
      interactionId,
      commandId,
      kind: 'approval',
      title: `Approve ${toolName}`,
      approvalType: 'tool',
      details: {
        toolName,
        ...(reason === undefined || reason.length === 0 ? {} : { reason }),
      },
    }
    const deferred = Promise.withResolvers<KernelApprovalDecision>()
    const pending: PendingApprovalInteraction = {
      interactionId,
      commandId,
      leaseGeneration,
      request: approvalRequest,
      toolName,
      ...(request.callId === undefined ? {} : { callId: request.callId }),
      resolve: deferred.resolve,
      settled: false,
    }
    this.#pendingApproval = pending
    const sink = this.#ambientSink ?? this.#promptSink
    if (sink !== undefined) {
      this.#emitStateChanged(sink)
      sink.event(this.#envelope({ kind: 'interaction.required', request: approvalRequest, owner: 'gui', leaseGeneration }, false))
    }
    return deferred.promise
  }

  #emitInteractionResolved(
    pending: PendingApprovalInteraction,
    decision: KernelApprovalDecision,
    outcome: 'submitted' | 'cancelled' | 'aborted',
    sink: BridgeSink | undefined,
  ): void {
    if (sink === undefined) return
    const occurredAt = this.#now().toISOString()
    this.#stateVersion = (this.#stateVersion + 1) as StateVersion
    this.#eventSeq = (this.#eventSeq + 1) as EventSeq
    sink.event({
      type: 'studio.event',
      runtimeEpoch: this.#runtimeEpoch,
      eventSeq: this.#eventSeq,
      stateVersion: this.#stateVersion,
      occurredAt,
      event: {
        kind: 'interaction.resolved',
        interactionId: pending.interactionId,
        commandId: pending.commandId,
        leaseGeneration: pending.leaseGeneration,
        outcome,
        toolName: pending.toolName,
        ...(pending.callId === undefined ? {} : { toolCallId: pending.callId }),
        approved: decision === 'allowed-once',
      },
    })
    this.#eventSeq = (this.#eventSeq + 1) as EventSeq
    sink.event({
      type: 'studio.event',
      runtimeEpoch: this.#runtimeEpoch,
      eventSeq: this.#eventSeq,
      stateVersion: this.#stateVersion,
      occurredAt,
      event: { kind: 'state.changed', snapshot: this.snapshot() },
    })
  }

  #settleApproval(
    decision: KernelApprovalDecision,
    outcome: 'submitted' | 'cancelled' | 'aborted',
    sink?: BridgeSink,
    emit = true,
  ): void {
    const pending = this.#pendingApproval
    if (pending === undefined || pending.settled) return
    pending.settled = true
    this.#pendingApproval = undefined
    if (emit) this.#emitInteractionResolved(pending, decision, outcome, sink ?? this.#ambientSink ?? this.#promptSink)
    pending.resolve(decision)
  }

  #respondInteraction(
    request: StudioRequest,
    operation: RemoteInteractionResponse,
    sink: BridgeSink,
  ): void {
    const pending = this.#pendingApproval
    if (pending === undefined || pending.settled || pending.interactionId !== operation.interactionId
      || pending.commandId !== operation.commandId
      || (operation.leaseGeneration !== undefined && operation.leaseGeneration !== pending.leaseGeneration)) {
      this.#reject(request.requestId, 'INTERACTION_STALE', 'No matching approval interaction is pending', sink)
      return
    }
    let decision: KernelApprovalDecision
    let outcome: 'submitted' | 'cancelled'
    if (operation.decision === 'cancel') {
      decision = 'rejected'
      outcome = 'cancelled'
    } else if (operation.decision === 'submit' && isAllowOnceValue(operation.value)) {
      decision = 'allowed-once'
      outcome = 'submitted'
    } else {
      this.#reject(request.requestId, 'INVALID_ARGUMENT', 'Approval accepts only allow-once or cancel', sink)
      return
    }
    pending.settled = true
    this.#pendingApproval = undefined
    this.#emitInteractionResolved(pending, decision, outcome, sink)
    sink.receipt(this.#receipt(request.requestId, 'completed', undefined, { result: { accepted: true } }))
    pending.resolve(decision)
  }

  async #prompt(
    request: StudioRequest,
    text: string,
    kind: 'core.prompt' | 'core.followUp',
    sink: BridgeSink,
  ): Promise<void> {
    if (this.#compacting || (kind === 'core.prompt' && this.#streaming)) {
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
    if (!this.#streaming && !this.#compacting && this.#pendingApproval === undefined) {
      try {
        await this.#ensureApprovalModeApplied()
      } catch (error) {
        this.#reject(request.requestId, 'COMMAND_BLOCKED', error instanceof Error ? error.message : 'Unable to apply the selected approval mode', sink)
        return
      }
    }

    const commandId = `cmd-${randomUUID()}` as CommandId
    this.#promptSink = sink
    this.#promptCommandId = commandId
    this.#activeCommands.add(commandId)
    this.#pendingMessages += 1
    sink.receipt(this.#receipt(request.requestId, 'accepted', commandId))
    this.#emitLifecycle({ kind: 'command.started', commandId, operationKind: kind }, sink)
    this.#streaming = true
    this.#emitStateChanged(sink)

    let result: KernelPromptResult
    try {
      const loop = this.#loop?.status === 'waiting' ? this.#loop : undefined
      const deadline = loop?.limit?.minutes ? Date.now() + loop.limit.minutes * 60_000 : Infinity
      if (loop) loop.status = 'running'
      const initialText = loop?.prompt ?? text
      const composed = this.#activeMode === 'vibe'
        ? initialText + '\n\n[Vibe mode] Act as the director for this turn. Delegate independent work to available subagents, track their results, verify the combined outcome, and report what was checked.'
        : initialText
      let tokensUsed = 0
      do {
        result = await this.#kernel.prompt({ sessionId: this.#sessionId, text: composed }, event => {
          if (event.kind === 'conversation.message.completed') tokensUsed += event.item.usage?.total ?? 0
          this.#emitConversation(event, sink)
        })
        if (!loop) break
        loop.iterations++
        if (this.#loop !== loop || loop.status !== 'running' || result.turnEnded !== 'completed'
          || loop.iterations >= (loop.limit?.turns ?? Infinity) || tokensUsed >= (loop.limit?.tokens ?? Infinity) || Date.now() >= deadline) break
        if (loop.condition) {
          if (!this.#kernel.loopCondition) throw new Error('Shell conditions are unavailable')
          loop.evaluatingCondition = true
          this.#emitStateChanged(sink)
          const passed = await this.#kernel.loopCondition(this.#sessionId, loop.condition.command)
          loop.evaluatingCondition = false
          if (passed === loop.condition.until || this.#loop !== loop || loop.status !== 'running' || Date.now() >= deadline) break
        }
        this.#streaming = true
        this.#emitStateChanged(sink)
      } while (this.#loop === loop && loop.status === 'running')
    } catch (error) {
      this.#settleApproval('cancelled', 'aborted', sink)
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
      this.#settleApproval('cancelled', 'aborted', sink)
      this.#streaming = false
      if (this.#loop?.status === 'running') this.#loop = undefined
      if (this.#promptSink === sink) this.#promptSink = undefined
      if (this.#promptCommandId === commandId) this.#promptCommandId = undefined
    }

    if (this.#kernel.goal) this.#goal = await this.#kernel.goal(this.#sessionId, 'get').catch(() => this.#goal)
    this.#mergeTurnTelemetry(result)
    const telemetry = result.telemetry ?? await this.#measureContext()
    if (telemetry !== undefined) {
      this.#telemetry = telemetry
      this.#emitConversation(
        { kind: 'session.telemetry.changed', sessionId: this.#sessionId, telemetry },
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

  /** Fold turn timing the kernel adapter reported into the session-wide speed history. */
  #mergeTurnTelemetry(telemetry: KernelTurnTelemetry | undefined): void {
    if (telemetry?.lastCompletedTurn !== undefined) this.#lastCompletedTurn = telemetry.lastCompletedTurn
    const incoming = telemetry?.generationSpeed
    if (incoming === undefined) return
    const byId = new Map<string, GenerationSpeedTurn>()
    for (const turn of this.#generationSpeed?.turns ?? []) byId.set(turn.id, turn)
    for (const turn of incoming.turns) byId.set(turn.id, turn)
    let turns = [...byId.values()]
    let historyTruncated = this.#generationSpeed?.historyTruncated === true || incoming.historyTruncated === true
    while (turns.length > GENERATION_TURN_LIMIT) {
      turns = turns.slice(1)
      historyTruncated = true
    }
    const latestTurn: GenerationSpeedTrace | undefined = incoming.latestTurn ?? this.#generationSpeed?.latestTurn
    this.#generationSpeed = {
      turns,
      ...(latestTurn === undefined ? {} : { latestTurn }),
      ...(historyTruncated ? { historyTruncated: true } : {}),
    }
  }

  async #measureContext(): Promise<SessionTelemetrySnapshot | undefined> {
    const request = await this.#kernel.requestContext?.(this.#sessionId).catch(() => null)
    const tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }
    let latest = 0
    let lastUsage: ConversationMessageItem['usage'] | undefined
    let lastUsageAt: string | undefined
    for (const item of this.#items) {
      if (item.kind !== 'message' || !item.usage) continue
      tokens.input += item.usage.input ?? 0
      tokens.output += item.usage.output ?? 0
      tokens.reasoning += item.usage.reasoning ?? 0
      tokens.cacheRead += item.usage.cacheRead ?? 0
      tokens.cacheWrite += item.usage.cacheWrite ?? 0
      tokens.total += item.usage.total ?? 0
      latest = item.usage.total ?? 0
      lastUsage = item.usage
      lastUsageAt = item.createdAt
    }
    if (!request && !latest) return undefined
    // Prefer the kernel-measured timing; fall back to the last transcript row when only usage survived.
    const lastCompletedTurn: SessionTelemetrySnapshot['lastCompletedTurn'] | undefined =
      this.#lastCompletedTurn ?? (lastUsage === undefined ? undefined : {
        input: lastUsage.input,
        output: lastUsage.output,
        reasoning: lastUsage.reasoning ?? 0,
        cacheRead: lastUsage.cacheRead ?? 0,
        cacheWrite: lastUsage.cacheWrite ?? 0,
        total: lastUsage.total,
        cost: 0,
        completedAt: lastUsageAt ?? this.#now().toISOString(),
      })
    const rows = request?.rows ?? []
    const sum = (category?: string) => rows.reduce((n, row) => n + (!category || row.category === category ? row.tokens : 0), 0)
    const contextWindow = request?.contextWindow ?? 0
    const usedTokens = request?.currentTokens ?? (request?.promptTokens || sum() || latest)
    const messagesTokens = Math.min(usedTokens, request?.surfaceTokens ?? Math.max(0, sum() - sum('system-prompt') - sum('built-in-tools')))
    // Attribute the remaining envelope by the measured ratio of captured schemas and prompt.
    const envelope = usedTokens - messagesTokens
    const weights = sum('system-prompt') + sum('built-in-tools')
    const systemPromptTokens = weights ? Math.round(envelope * sum('system-prompt') / weights) : 0
    const systemToolsTokens = weights ? envelope - systemPromptTokens : 0
    return {
      sessionId: this.#sessionId, capturedAt: new Date().toISOString(), tokens,
      ...(lastCompletedTurn === undefined ? {} : { lastCompletedTurn }),
      ...(this.#generationSpeed === undefined ? {} : { generationSpeed: this.#generationSpeed }),
      context: {
        contextWindow, usedTokens, percent: contextWindow ? usedTokens * 100 / contextWindow : 0,
        anchored: request?.measuredFromUsage ?? Boolean(request?.promptTokens), systemPromptTokens, systemToolsTokens,
        systemContextTokens: weights ? 0 : envelope, skillsTokens: 0, messagesTokens,
      },
    }
  }

  async #activatePrewalk(): Promise<void> {
    if (!this.#prewalk || !this.#kernel.setModel) return
    const target = this.#prewalk.target
    const resolved = target.startsWith('@') ? await this.#runtimeSettings?.resolveRole?.(target.slice(1)) : target
    const separator = resolved?.indexOf('/') ?? -1
    if (!resolved || separator <= 0) throw new Error('Assign a model to the Prewalk target role first')
    const original = await this.#kernel.getModel?.(this.#sessionId)
    const route = await this.#kernel.setModel(this.#sessionId, { provider: resolved.slice(0, separator), model: resolved.slice(separator + 1) })
    this.#prewalk = { target, status: 'active', ...(original ? { original } : {}) }
    this.#applyModelRoute(route)
  }

  async #readContext(operation: import('@tarness/studio-protocol').ContextViewOperation, requestId: RequestId, sink: BridgeSink): Promise<void> {
    if (operation.sessionId !== this.#sessionId) {
      this.#reject(requestId, 'INVALID_ARGUMENT', 'The context belongs to another session', sink)
      return
    }
    const complete = (result: unknown): void => sink.receipt(this.#receipt(requestId, 'completed', undefined, { result }))
    if (operation.kind === 'context.view.release') {
      complete({ released: this.#contextReads.delete(operation.snapshotId) })
      return
    }
    const snapshotId = operation.kind === 'context.view.open' ? randomUUID() : operation.snapshotId
    const original = operation.kind === 'context.view.open' ? await this.#kernel.requestContext?.(this.#sessionId) : this.#contextReads.get(snapshotId)
    const context = original && operation.kind === 'context.view.open'
      ? { ...original, rows: original.rows.map(row => ({ ...row, text: redactContextText(row.text) })) }
      : original
    if (!context) {
      this.#reject(requestId, 'CURSOR_STALE', 'No model request is available in this runtime yet', sink)
      return
    }
    const rows = context.rows
    if (operation.kind === 'context.view.open') {
      if (this.#contextReads.size >= 4) {
        const oldest = this.#contextReads.keys().next().value
        if (oldest) this.#contextReads.delete(oldest)
      }
      this.#contextReads.set(snapshotId, context)
      const categories = [...new Set(rows.map(row => row.category))].map(id => {
        const members = rows.filter(row => row.category === id)
        return { id, label: id, entries: members.length, tokens: members.reduce((total, row) => total + row.tokens, 0) }
      })
      const reportedTokens = context.promptTokens !== undefined && context.promptTokens > 0 ? context.promptTokens : undefined
      const usedTokens = (rows.length ? reportedTokens : context.currentTokens) ?? categories.reduce((total, category) => total + category.tokens, 0)
      const contextWindow = context.contextWindow ?? 0
      complete({ sessionId: this.#sessionId, snapshotId, capturedAt: context.capturedAt, categories,
        contextWindow, usedTokens, freeTokens: Math.max(0, contextWindow - usedTokens),
        bufferTokens: 0, savedTokens: 0, thresholdTokens: null, truncated: context.truncated,
        notices: [!rows.length
          ? '已恢复会话，当前显示上下文估算值。下一次请求后可查看详细组成。'
          : reportedTokens === undefined
          ? 'Request composition is captured from the runtime. Token counts are estimates.'
          : 'Total input tokens come from provider usage. Category counts are estimates.'],
        model: { id: context.provider + '/' + context.model },
      })
      return
    }
    if (operation.kind === 'context.view.list') {
      const search = (operation.search ?? '').toLowerCase()
      const matches = rows.filter(row => row.category === operation.category && row.text.toLowerCase().includes(search))
      const offset = Math.max(0, operation.offset ?? 0)
      const page = matches.slice(offset, offset + 50)
      complete({ entries: page.map(({ text, category: _category, ...row }) => ({
        ...row, bytes: Buffer.byteLength(text), preview: text.slice(0, 180),
      })), total: matches.length, ...(offset + page.length < matches.length ? { nextOffset: offset + page.length } : {}) })
      return
    }
    const row = rows.find(entry => entry.id === operation.entryId)
    if (!row) {
      this.#reject(requestId, 'INVALID_ARGUMENT', 'Context entry is unavailable', sink)
      return
    }
    const offset = Math.max(0, operation.offset ?? 0)
    const text = row.text.slice(offset, offset + 32000)
    const next = offset + text.length
    complete({ entryId: row.id, text, totalChars: row.text.length, truncated: next < row.text.length,
      ...(next < row.text.length ? { nextOffset: next } : {}) })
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
      if (this.#loop?.status !== 'running') this.#streaming = false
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
export function sanitizeItems(items: readonly ConversationItem[]): ConversationItem[] {
  return items.map(item => redactJson(item) as ConversationItem)
}

function redactContextText(text: string): string {
  try { return JSON.stringify(redactJson(JSON.parse(text)), null, 2) }
  catch { return text }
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
