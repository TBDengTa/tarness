/**
 * The kernel seam of the Tarness bridge.
 *
 * The bridge is the only layer allowed to hold both sides at once, and this file
 * is the whole of the kernel side: a `KernelPort` is everything the studio
 * protocol needs to run a conversation, described without importing a single
 * kernel package. The desktop composes a real port (`@tarness/dsh-sdk-client`
 * over stdio JSON-RPC) and the bridge composes a fake one in tests, so neither
 * direction of the workbench/kernel split has to be built before the other.
 *
 * @module @tarness/bridge
 */

import type {
  ApprovalMode,
  ConversationRuntimeEvent,
  GenerationSpeedTelemetry,
  SamplingParameter,
  SamplingReadModel,
  SessionId,
  SessionTelemetrySnapshot,
} from '@tarness/studio-protocol'

/** Build identity the bridge reports in the `studio.hello` handshake. */
export interface KernelIdentity {
  /** Version of the kernel that serves this bridge. */
  readonly runtimeVersion: string
  /** Upstream harness version the kernel is based on. */
  readonly upstreamVersion: string
  /** Upstream commit or `unknown` for installed builds; never a checkout path. */
  readonly upstreamCommit: string
  /** Provider serving the session, when the kernel has resolved one. */
  readonly provider?: string
  /** Model serving the session, when the kernel has resolved one. */
  readonly model?: string
}

/**
 * One subagent lifecycle event the kernel reported.
 *
 * Only lifecycle, never the child's transcript: the read-only view in P3 needs
 * to show that a child exists, who its parent is and how it ended, and the
 * bridge must not start copying other sessions' conversation into its own.
 */
export type KernelSubagentEvent =
  | {
    readonly kind: 'started'
    readonly parentSessionId: string
    readonly childSessionId: string
  }
  | {
    readonly kind: 'finished'
    readonly provider: string
    readonly agentId: string
    readonly parentSessionId: string
    readonly childSessionId: string
    /** Kernel-mapped outcome of the run. */
    readonly status: 'ok' | 'error'
    /** Provider-reported stop reason, kept verbatim. */
    readonly stopReason: string
    /** Last assistant text of the child, when it produced any. */
    readonly summary?: string
  }

/** Provider/model route a session uses for its next model request. */
export interface KernelModelRoute {
  /** Provider adapter id, as the kernel spells it. */
  readonly provider: string
  /** Provider-owned model id. */
  readonly model: string
  /** Pinned reasoning effort; omitted means the adapter default. */
  readonly reasoningEffort?: string
}

/** One kernel-owned session; the id is the only identity the bridge stores. */
export interface KernelSessionHandle {
  readonly sessionId: SessionId
}

/** One prompt routed to the kernel. */
export interface KernelPromptRequest {
  readonly sessionId: SessionId
  readonly text: string
}

/** How one prompted turn ended. */
export type KernelTurnOutcome = 'completed' | 'aborted' | 'failed'

/** Per-turn measurements a kernel adapter collected from the raw event stream. */
export interface KernelTurnTelemetry {
  /** Generation-speed turns observed so far (newest last). */
  readonly generationSpeed?: GenerationSpeedTelemetry
  /** Usage of the last assistant response that carried usage. */
  readonly lastCompletedTurn?: NonNullable<SessionTelemetrySnapshot['lastCompletedTurn']>
}

/** Terminal state of one prompted turn. */
export interface KernelPromptResult extends KernelTurnTelemetry {
  readonly turnEnded: KernelTurnOutcome
  /** Text the assistant produced for the turn; empty when it produced none. */
  readonly finalText: string
  /** Sanitized telemetry for the session, when the kernel measured one. */
  readonly telemetry?: SessionTelemetrySnapshot
  /** Kernel-side failure text, only when `turnEnded` is `failed`. */
  readonly error?: string
}

/**
 * Push channel the kernel writes to while a prompt is in flight. Events arrive
 * in kernel order and the sink is never called after `prompt` settles.
 */
export type KernelEventSink = (event: ConversationRuntimeEvent) => void

/**
 * Everything the studio protocol needs from the kernel for the P2 closed loop:
 * a session, one prompt at a time, and the conversation events it produces.
 *
 * The captured request and the current session surface have different sizes
 * after a reply, a context compaction or a session restore.
 */
export interface KernelRequestContext {
  readonly provider: string
  readonly model: string
  readonly capturedAt: string
  readonly truncated: boolean
  readonly contextWindow?: number
  readonly promptTokens?: number
  readonly currentTokens?: number
  readonly surfaceTokens?: number
  readonly measuredFromUsage?: boolean
  readonly rows: readonly { id: string; label: string; category: import('@tarness/studio-protocol').ContextCategoryId; text: string; tokens: number }[]
}

/** One kernel approval request forwarded to the Studio approval card. */
export interface KernelApprovalRequest {
  readonly sessionId: string
  readonly toolName: string
  readonly callId?: string
  readonly reason?: string
}

/** One-shot answer for a kernel approval request. */
export type KernelApprovalDecision = 'allowed-once' | 'rejected' | 'cancelled'

export interface KernelPort {
  readonly identity: KernelIdentity
  /** Open or reuse a session. Omitted id means the port mints one. */
  ensureSession(sessionId?: SessionId): Promise<KernelSessionHandle>
  /** Run one prompt to turn completion, streaming conversation events into `sink`. */
  prompt(request: KernelPromptRequest, sink: KernelEventSink): Promise<KernelPromptResult>
  /**
   * Observe subagent lifecycle. Optional: a kernel that does not report it
   * omits this and the agent panel stays empty rather than inventing rows.
   * @param sink - receives every event in kernel order.
   * @returns an unsubscribe function; safe to call twice.
   */
  observeSubagents?(sink: (event: KernelSubagentEvent) => void): () => void
  /**
   * Select the route a session uses next. Optional: a port that cannot switch
   * models omits it and the bridge keeps advertising `session.model.set` as
   * unavailable, rather than accepting a request it would drop.
   */
  setModel?(sessionId: SessionId, route: KernelModelRoute): Promise<KernelModelRoute>
  /** Read the session's current route, when the kernel can report it. */
  getModel?(sessionId: SessionId): Promise<KernelModelRoute | undefined>
  /** Pin or clear (auto) the reasoning effort on the session's current route. */
  setThinking?(sessionId: SessionId, level: string): Promise<KernelModelRoute>
  /** Read the session's authored/effective/inherited sampling values. */
  getSampling?(sessionId: SessionId): Promise<SamplingReadModel>
  /** Set or reset one sampling parameter for the session. */
  setSampling?(sessionId: SessionId, parameter: SamplingParameter, value: number | null): Promise<SamplingReadModel>
  goal?(sessionId: string, action: string, objective?: string, budget?: number): Promise<import('@tarness/studio-protocol').GoalState>
  setServiceTier?(sessionId: string, route: KernelModelRoute, tier: import('@tarness/studio-protocol').SessionTier): Promise<void>
  requestContext?(sessionId: string): Promise<KernelRequestContext | null>
  loopCondition?(sessionId: string, command: string): Promise<boolean>
  abort?(sessionId: SessionId): Promise<void>
  fork?(sessionId: SessionId, mode: string, index: number, role: string): Promise<string>
  operatorCommand?(sessionId: SessionId, line: string): Promise<{ readonly ok: boolean; readonly text?: string }>
  /** Apply a UI approval mode to the live session's kernel permission preset. */
  setApprovalMode?(mode: ApprovalMode, sessionId?: SessionId): Promise<void>
  /** Register the live bridge hub as the answerer for kernel approval requests. */
  setApprovalHandler?(handler: (request: KernelApprovalRequest) => Promise<KernelApprovalDecision>): void
  /** Release kernel resources; safe to call when nothing started. */
  close?(): Promise<void>
}
