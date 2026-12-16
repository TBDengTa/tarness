/**
 * Codex session: one persistent, multi-turn conversation over an app-server thread.
 *
 * The session owns the translation from app-server notifications onto the
 * normalized harness vocabulary and nothing else. Verified notifications
 * (`turn/started`, `item/completed`, `turn/completed`) become `chunk`,
 * `tool-call`, `tool-result`, `permission`, `done`, and `error` events; server
 * approval requests are answered by policy (`never`, `auto`, or `ask`). A turn
 * never closes the event stream — the app-server and its thread stay alive, so
 * the next `send` continues the same conversation. Only `dispose` ends it.
 *
 * @module @tarness/dsh-harness-codex/session
 */

import type { HarnessEvent, HarnessInput, HarnessSession } from '@tarness/dsh-harness'
import { EventQueue } from './queue.ts'
import type { CodexConnection } from './rpc.ts'

/** How the session answers a Codex approval request. */
export type CodexPermissionPolicy = 'never' | 'auto' | 'ask'

/** What the host answered for one interactive approval prompt. */
export type CodexPermissionVerdict = 'allow' | 'deny' | 'cancelled'

/** One decision offered for an approval request. */
export interface CodexPermissionChoice {
  /** Decision id returned to the app-server when selected. */
  readonly optionId: string
  /** Semantic kind mirroring the ACP vocabulary (`allow_once`, `reject_once`, ...). */
  readonly kind?: string
  /** Human-readable label. */
  readonly name?: string
}

/** A permission request handed to the host for an interactive decision. */
export interface CodexPermissionPrompt {
  /** Codex thread id the request belongs to. */
  readonly sessionId: string
  /** Item or request identity, for correlation in the workbench. */
  readonly requestId: string
  /** Tool category: `command_execution`, `file_change`, or `permissions`. */
  readonly tool: string
  /** Decisions the server offered. */
  readonly options: readonly CodexPermissionChoice[]
}

/** Session options owned by the caller. */
export interface CodexHarnessSessionOptions {
  /** Answer policy for approval requests; defaults to `never`. */
  permission?: CodexPermissionPolicy
  /**
   * Ask the host to decide one permission prompt; consulted when the policy is
   * `ask`. Without it, or when it throws, an `ask` session fails closed and
   * denies the prompt rather than hanging the engine.
   */
  ask?: (prompt: CodexPermissionPrompt) => Promise<CodexPermissionVerdict>
  /**
   * Instruction text delivered as a leading text block of the thread's first
   * turn; the verified `thread/start` fields carry no system-prompt slot.
   */
  instructions?: string
  /** Release the underlying process; called once by `dispose()`. */
  release?: () => void | Promise<void>
}

type JsonObject = Record<string, unknown>

interface BufferedNotification {
  readonly method: 'item/completed' | 'turn/completed'
  readonly params: JsonObject
}

interface TurnAnswers {
  final?: string
  partial?: string
  unphased?: string
}

/** Decisions offered when an approval request omits `availableDecisions`. */
const DEFAULT_DECISIONS: readonly string[] = ['accept', 'acceptForSession', 'decline', 'cancel']

function asObject(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : undefined
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function decisionKind(decision: string): string | undefined {
  switch (decision) {
    case 'accept': return 'allow_once'
    case 'acceptForSession': return 'allow_always'
    case 'decline': return 'reject_once'
    case 'cancel': return 'reject_always'
    default: return undefined
  }
}

function decisionList(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return DEFAULT_DECISIONS
  return raw.filter((entry): entry is string => typeof entry === 'string')
}

function chooseDecision(verdict: CodexPermissionVerdict, decisions: readonly string[]): string {
  const preferences = verdict === 'allow'
    ? ['accept', 'acceptForSession']
    : verdict === 'deny'
      ? ['decline', 'cancel']
      : ['cancel', 'decline']
  if (decisions.length === 0) return preferences[0] ?? 'decline'
  for (const preference of preferences) {
    if (decisions.includes(preference)) return preference
  }
  return decisions[0] ?? 'decline'
}

interface TurnFailure {
  readonly category: string
  readonly maxTokens: boolean
}

function failureOf(turn: JsonObject): TurnFailure {
  const error = asObject(turn.error)
  const info = error?.codexErrorInfo
  if (typeof info === 'string') {
    switch (info) {
      case 'contextWindowExceeded':
        return { category: 'limit', maxTokens: true }
      case 'sessionBudgetExceeded':
      case 'usageLimitExceeded':
        return { category: 'limit', maxTokens: false }
      case 'serverOverloaded':
      case 'internalServerError':
        return { category: 'service', maxTokens: false }
      case 'cyberPolicy':
      case 'misalignmentPolicyViolation':
      case 'unauthorized':
      case 'sandboxError':
        return { category: 'access-policy', maxTokens: false }
      case 'badRequest':
      case 'threadRollbackFailed':
      case 'other':
        return { category: 'product-error', maxTokens: false }
      default:
        return { category: 'unknown', maxTokens: false }
    }
  }
  const detail = asObject(info)
  if (detail !== undefined) {
    const keys = Object.keys(detail)
    const key = keys.length === 1 ? keys[0] : undefined
    if (key === 'activeTurnNotSteerable') return { category: 'product-error', maxTokens: false }
    if (key !== undefined && [
      'httpConnectionFailed',
      'responseStreamConnectionFailed',
      'responseStreamDisconnected',
      'responseTooManyFailedAttempts',
    ].includes(key)) {
      return { category: 'transport', maxTokens: false }
    }
  }
  return { category: 'unknown', maxTokens: false }
}

/** One live Codex thread exposed as a harness session. */
export class CodexHarnessSession implements HarnessSession {
  private readonly queue = new EventQueue<HarnessEvent>()
  private readonly unsubscribeNotification: () => void
  private readonly unsubscribeClose: () => void
  private readonly options: CodexHarnessSessionOptions
  private activeTurnId: string | undefined
  private turnStarting = false
  private early: BufferedNotification[] = []
  private answers: TurnAnswers = {}
  private instructionsDelivered = false
  private disposed = false

  constructor(
    private readonly connection: CodexConnection,
    /** Codex thread id returned by `thread/start`. */
    readonly threadId: string,
    options: CodexHarnessSessionOptions = {},
  ) {
    this.options = options
    this.connection.onRequest(async (method, params, id) => this.answerRequest(method, params, id))
    this.unsubscribeNotification = this.connection.onNotification((method, params) => {
      this.observe(method, params)
    })
    this.unsubscribeClose = this.connection.onClose((reason) => { this.onClosed(reason) })
  }

  /** Ordered events for every turn on this session. */
  get events(): AsyncIterable<HarnessEvent> {
    return this.queue
  }

  /**
   * Submit one user turn. Resolves once the app-server accepted `turn/start`;
   * the turn's events arrive through {@link events}.
   * @param input - the turn text.
   */
  async send(input: HarnessInput): Promise<void> {
    if (this.disposed) throw new Error('Codex session is disposed')
    if (this.activeTurnId !== undefined || this.turnStarting) {
      throw new Error('Codex turn is already running')
    }
    this.turnStarting = true
    this.answers = {}

    const blocks: JsonObject[] = []
    const instructions = this.options.instructions
    if (!this.instructionsDelivered && instructions !== undefined && instructions.length > 0) {
      blocks.push({ type: 'text', text: instructions, text_elements: [] })
    }
    blocks.push({ type: 'text', text: input.text, text_elements: [] })

    try {
      const response = await this.connection.request('turn/start', {
        threadId: this.threadId,
        input: blocks,
      })
      const turn = asObject(asObject(response)?.turn)
      const turnId = typeof turn?.id === 'string' && turn.id.length > 0 ? turn.id : undefined
      if (turnId === undefined) throw new Error('Codex app-server returned invalid turn/start turn id')
      this.instructionsDelivered = true
      this.commitTurn(turnId)
    } catch (error: unknown) {
      this.turnStarting = false
      this.endTurn()
      this.queue.push({ type: 'error', message: messageOf(error) })
    }
  }

  /**
   * Ask the app-server to stop the current turn; the session stays usable.
   * @param _reason - host-side explanation; the protocol carries none.
   */
  async cancel(_reason?: string): Promise<void> {
    if (this.disposed) return
    const turnId = this.activeTurnId
    if (turnId === undefined) return
    try {
      await this.connection.request('turn/interrupt', { threadId: this.threadId, turnId })
    } catch {
      // Best effort: a vanished engine is reported by the close handler or the next turn.
    }
  }

  /** Release protocol handlers, the process, and the event stream. Idempotent. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribeNotification()
    this.unsubscribeClose()
    this.connection.close()
    this.queue.close()
    try {
      await this.options.release?.()
    } catch {
      // Releasing the child is best effort; the session is already detached.
    }
  }

  private commitTurn(turnId: string): void {
    const adopted = this.activeTurnId
    if (adopted !== undefined && adopted !== turnId) {
      this.turnStarting = false
      this.endTurn()
      this.queue.push({
        type: 'error',
        message: `Codex app-server referenced conflicting turns (${adopted} and ${turnId})`,
      })
      return
    }
    this.activeTurnId = turnId
    this.turnStarting = false
    this.flushEarly()
  }

  private endTurn(): void {
    this.activeTurnId = undefined
    this.turnStarting = false
    this.early = []
    this.answers = {}
  }

  private flushEarly(): void {
    const buffered = this.early.splice(0)
    for (const notification of buffered) {
      this.handleTurnNotification(notification.method, notification.params)
    }
  }

  private observe(method: string, params: unknown): void {
    if (this.disposed) return
    const payload = asObject(params)
    if (payload === undefined) return
    if (method === 'turn/started') {
      this.handleTurnStarted(payload)
      return
    }
    if (method === 'item/completed' || method === 'turn/completed') {
      this.handleTurnNotification(method, payload)
    }
  }

  private handleTurnStarted(params: JsonObject): void {
    if (params.threadId !== this.threadId) return
    const turn = asObject(params.turn)
    if (turn === undefined || typeof turn.id !== 'string' || turn.id.length === 0) return
    const turnId = turn.id
    if (this.activeTurnId === undefined) {
      this.activeTurnId = turnId
      this.flushEarly()
      return
    }
    if (this.activeTurnId !== turnId && this.turnStarting) {
      const active = this.activeTurnId
      this.endTurn()
      this.queue.push({
        type: 'error',
        message: `Codex app-server referenced conflicting turns (${active} and ${turnId})`,
      })
    }
  }

  private handleTurnNotification(method: BufferedNotification['method'], params: JsonObject): void {
    if (params.threadId !== this.threadId) return
    if (this.activeTurnId === undefined) {
      // Notifications can race ahead of the `turn/start` response; hold them
      // until the turn id is known instead of dropping the turn's output.
      if (this.turnStarting) this.early.push({ method, params })
      return
    }
    try {
      if (method === 'item/completed') {
        if (params.turnId !== this.activeTurnId) return
        this.handleItem(params.item)
        return
      }
      this.handleCompleted(params)
    } catch (error: unknown) {
      this.endTurn()
      this.queue.push({ type: 'error', message: messageOf(error) })
    }
  }

  private handleItem(itemValue: unknown): void {
    const item = asObject(itemValue)
    if (item === undefined) return
    switch (item.type) {
      case 'agentMessage': {
        if (typeof item.text !== 'string') return
        const phase = item.phase
        if (phase === 'final_answer') this.answers.final = item.text
        else if (phase === 'partial_answer') this.answers.partial = item.text
        else if (phase === null || phase === undefined) this.answers.unphased = item.text
        return
      }
      case 'commandExecution': {
        const callId = typeof item.id === 'string' ? item.id : ''
        const input: JsonObject = {}
        if (typeof item.command === 'string') input.command = item.command
        this.queue.push({ type: 'tool-call', callId, name: 'command_execution', input })
        const output: JsonObject = {}
        if (typeof item.aggregatedOutput === 'string') output.output = item.aggregatedOutput
        if (typeof item.exitCode === 'number') output.exitCode = item.exitCode
        this.queue.push({
          type: 'tool-result',
          callId,
          output: Object.keys(output).length === 0 ? null : output,
          isError: item.status === 'failed' || item.status === 'declined',
        })
        return
      }
      case 'fileChange': {
        const callId = typeof item.id === 'string' ? item.id : ''
        const input: JsonObject = {}
        if (item.patch !== undefined) input.patch = item.patch
        if (item.changes !== undefined) input.changes = item.changes
        this.queue.push({
          type: 'tool-call',
          callId,
          name: 'file_change',
          input: Object.keys(input).length === 0 ? null : input,
        })
        this.queue.push({
          type: 'tool-result',
          callId,
          output: typeof item.status === 'string' ? item.status : null,
          isError: item.status === 'failed' || item.status === 'declined',
        })
        return
      }
      default:
        return
    }
  }

  private handleCompleted(params: JsonObject): void {
    const turn = asObject(params.turn)
    if (turn === undefined) throw new Error('Codex app-server returned invalid turn/completed turn')
    const turnId = turn.id
    if (typeof turnId !== 'string' || turnId.length === 0) {
      throw new Error('Codex app-server returned invalid turn/completed turn id')
    }
    if (turnId !== this.activeTurnId) return

    const answer = this.answers.final ?? this.answers.partial ?? this.answers.unphased
    if (answer !== undefined && answer.trim().length > 0) {
      this.queue.push({ type: 'chunk', text: answer })
    }

    const status = turn.status
    if (status === 'completed') {
      this.endTurn()
      this.queue.push({ type: 'done', reason: 'completed' })
      return
    }
    if (status === 'interrupted') {
      this.endTurn()
      this.queue.push({ type: 'done', reason: 'aborted' })
      return
    }
    if (status === 'failed') {
      const failure = failureOf(turn)
      this.endTurn()
      if (failure.maxTokens) {
        this.queue.push({ type: 'done', reason: 'max-tokens' })
        return
      }
      this.queue.push({ type: 'error', message: `Codex turn ended with status failed (${failure.category})` })
      return
    }
    throw new Error(`Codex app-server returned invalid terminal turn status ${String(status)}`)
  }

  private async answerRequest(method: string, params: unknown, id: number | string): Promise<unknown> {
    const payload = asObject(params) ?? {}
    if (typeof payload.threadId === 'string' && payload.threadId !== this.threadId) {
      throw new Error('Codex app-server request referenced another thread')
    }
    switch (method) {
      case 'item/commandExecution/requestApproval':
        return this.answerApproval('command_execution', payload, id)
      case 'item/fileChange/requestApproval':
        return this.answerApproval('file_change', payload, id)
      case 'item/permissions/requestApproval':
        this.queue.push({
          type: 'permission',
          requestId: requestIdOf(payload, id),
          tool: 'permissions',
          allow: false,
        })
        return { permissions: {}, scope: 'turn' }
      case 'item/tool/requestUserInput':
        return { answers: {} }
      case 'mcpServer/elicitation/request':
        return { action: 'decline', content: null, _meta: null }
      default:
        throw new Error(`Codex app-server asked an unsupported request ${JSON.stringify(method)}`)
    }
  }

  private async answerApproval(
    tool: 'command_execution' | 'file_change',
    payload: JsonObject,
    id: number | string,
  ): Promise<{ decision: string }> {
    const requestId = requestIdOf(payload, id)
    const decisions = decisionList(payload.availableDecisions)
    const policy = this.options.permission ?? 'never'

    if (policy === 'never') {
      const decision = payload.availableDecisions === undefined || payload.availableDecisions === null
        ? 'decline'
        : chooseDecision('cancelled', decisions)
      this.queue.push({ type: 'permission', requestId, tool, allow: false })
      return { decision }
    }
    if (policy === 'auto') {
      const decision = chooseDecision('allow', decisions)
      const allowed = decision === 'accept' || decision === 'acceptForSession'
      this.queue.push({ type: 'permission', requestId, tool, allow: allowed })
      return { decision }
    }
    const verdict = await this.askHost(tool, requestId, decisions)
    const decision = chooseDecision(verdict, decisions)
    this.queue.push({ type: 'permission', requestId, tool, allow: verdict === 'allow' })
    return { decision }
  }

  private askHost(
    tool: 'command_execution' | 'file_change',
    requestId: string,
    decisions: readonly string[],
  ): Promise<CodexPermissionVerdict> {
    const ask = this.options.ask
    if (ask === undefined) return Promise.resolve<CodexPermissionVerdict>('deny')
    const options: CodexPermissionChoice[] = decisions.map((decision) => {
      const kind = decisionKind(decision)
      return {
        optionId: decision,
        ...kind === undefined ? {} : { kind },
        name: decision,
      }
    })
    return ask({ sessionId: this.threadId, requestId, tool, options })
      .catch((): CodexPermissionVerdict => 'deny')
  }

  private onClosed(reason: Error): void {
    if (this.disposed) return
    const midTurn = this.activeTurnId !== undefined || this.turnStarting
    this.endTurn()
    if (midTurn) {
      this.queue.push({ type: 'error', message: `Codex app-server connection closed: ${reason.message}` })
    }
    this.queue.close()
  }
}

function requestIdOf(payload: JsonObject, id: number | string): string {
  return typeof payload.itemId === 'string' && payload.itemId.length > 0
    ? payload.itemId
    : String(id)
}
