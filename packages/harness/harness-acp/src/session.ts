/**
 * ACP session: one persistent, multi-turn conversation with an external engine.
 *
 * The session owns three translations and nothing else: ACP `session/update`
 * notifications become normalized harness events, `session/prompt` completion
 * becomes a `done` event carrying a normalized stop reason, and permission
 * requests are answered by the configured policy while still surfacing a
 * `permission` event so a workbench can show what was decided.
 *
 * A turn never closes the event stream: the engine stays alive and the next
 * `send` continues the same ACP session. Only `dispose` terminates iteration.
 *
 * @module @tarness/dsh-harness-acp/session
 */

import type { HarnessEvent, HarnessInput, HarnessSession, HarnessStopReason } from '@tarness/dsh-harness'
import { AcpMethods } from './connection.ts'
import type { AcpAgentConnection } from './connection.ts'
import { EventQueue } from './queue.ts'

/** How the session answers a permission request. */
export type AcpPermissionPolicy = 'never' | 'auto' | 'ask'

/** One choice an engine offered for a permission request. */
export interface AcpPermissionChoice {
  /** Option id returned to the engine when this choice is selected. */
  readonly optionId: string
  /** Semantic kind, e.g. `allow_once` or `reject_once`. */
  readonly kind?: string
  /** Human-readable label, when the engine sent one. */
  readonly name?: string
}

/** A permission request handed to the host for an interactive decision. */
export interface AcpPermissionPrompt {
  /** ACP session id the request belongs to. */
  readonly sessionId: string
  /** Tool call id the engine reported; empty when it sent none. */
  readonly requestId: string
  /** Tool kind or title, for display. */
  readonly tool: string
  /** Choices the engine offered; the host's verdict is mapped onto these. */
  readonly options: readonly AcpPermissionChoice[]
}

/** What the host answered for one interactive permission prompt. */
export type AcpPermissionVerdict = 'allow' | 'deny' | 'cancelled'

/** Session options owned by the caller. */
export interface AcpHarnessSessionOptions {
  /** Answer policy for agent permission prompts; defaults to `never`. */
  permission?: AcpPermissionPolicy
  /**
   * Ask the host to decide one permission prompt; consulted when the policy is
   * `ask`. Without it, or when it throws, an `ask` session fails closed and
   * denies the prompt rather than hanging the engine.
   */
  ask?: (prompt: AcpPermissionPrompt) => Promise<AcpPermissionVerdict>
}

interface AcpContentBlock {
  readonly type?: string
  readonly text?: string
}

interface AcpSessionUpdate {
  readonly sessionUpdate?: string
  readonly content?: AcpContentBlock
  readonly toolCallId?: string
  readonly title?: string
  readonly kind?: string
  readonly status?: string
  readonly rawInput?: unknown
  readonly rawOutput?: unknown
}

interface AcpPermissionOption {
  readonly optionId?: string
  readonly kind?: string
  readonly name?: string
}

interface AcpPermissionRequest {
  readonly toolCall?: { readonly toolCallId?: string; readonly kind?: string; readonly title?: string }
  readonly options?: readonly AcpPermissionOption[]
}

function contentText(content: AcpContentBlock | undefined): string {
  if (content === undefined || content.type !== 'text') return ''
  return content.text ?? ''
}

function selectAllowOption(options: readonly AcpPermissionOption[] | undefined): AcpPermissionOption | undefined {
  return options?.find(option => option.kind === 'allow_once' || option.kind === 'allow_always')
}

function selectRejectOption(options: readonly AcpPermissionOption[] | undefined): AcpPermissionOption | undefined {
  return options?.find(option => option.kind === 'reject_once' || option.kind === 'reject_always')
}

function stopReasonOf(result: unknown): HarnessStopReason {
  const raw = (result as { stopReason?: unknown } | undefined)?.stopReason
  switch (raw) {
    case 'end_turn': return 'completed'
    case 'max_tokens': return 'max-tokens'
    case 'refusal': return 'refusal'
    case 'cancelled': return 'aborted'
    default: return 'completed'
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** One live ACP conversation exposed as a harness session. */
export class AcpHarnessSession implements HarnessSession {
  private readonly queue = new EventQueue<HarnessEvent>()
  private readonly unsubscribe: () => void
  private disposed = false

  constructor(
    private readonly connection: AcpAgentConnection,
    /** ACP session id returned by `session/new`. */
    readonly sessionId: string,
    private readonly options: AcpHarnessSessionOptions = {},
  ) {
    this.connection.onRequest(async (method, params) => this.answer(method, params))
    this.unsubscribe = this.connection.onNotification((method, params) => { this.observe(method, params) })
  }

  /** Ordered events for every turn on this session. */
  get events(): AsyncIterable<HarnessEvent> {
    return this.queue
  }

  /**
   * Submit one user turn and wait until the engine finishes it.
   * @param input - the turn text.
   */
  async send(input: HarnessInput): Promise<void> {
    if (this.disposed) throw new Error('ACP session is disposed')
    try {
      const result = await this.connection.request(AcpMethods.sessionPrompt, {
        sessionId: this.sessionId,
        prompt: [{ type: 'text', text: input.text }],
      })
      this.queue.push({ type: 'done', reason: stopReasonOf(result) })
    } catch (error: unknown) {
      this.queue.push({ type: 'error', message: messageOf(error) })
    }
  }

  /**
   * Ask the engine to stop the current turn.
   * @param _reason - host-side explanation; ACP carries no cancel reason.
   */
  async cancel(_reason?: string): Promise<void> {
    if (this.disposed) return
    await this.connection.notify(AcpMethods.sessionCancel, { sessionId: this.sessionId }).catch(() => {
      // A vanished engine is reported by the pending prompt; cancel stays best-effort.
    })
  }

  /** Release protocol handlers and terminate the event stream. Idempotent. */
  dispose(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    this.disposed = true
    this.unsubscribe()
    this.queue.close()
    return Promise.resolve()
  }

  private observe(method: string, params: unknown): void {
    if (method !== AcpMethods.sessionUpdate) return
    const update = (params as { update?: AcpSessionUpdate } | undefined)?.update
    if (update === undefined) return

    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = contentText(update.content)
        if (text.length > 0) this.queue.push({ type: 'chunk', text })
        return
      }
      case 'tool_call': {
        this.queue.push({
          type: 'tool-call',
          callId: update.toolCallId ?? '',
          name: update.title ?? update.kind ?? 'tool',
          input: update.rawInput,
        })
        return
      }
      case 'tool_call_update': {
        if (update.status !== 'completed' && update.status !== 'failed') return
        this.queue.push({
          type: 'tool-result',
          callId: update.toolCallId ?? '',
          output: update.rawOutput,
          isError: update.status === 'failed',
        })
        return
      }
      default:
        return
    }
  }

  private async answer(method: string, params: unknown): Promise<unknown> {
    const denied = { outcome: { outcome: 'cancelled' } }
    if (method !== AcpMethods.requestPermission) return denied

    const request = params as AcpPermissionRequest
    const requestId = request.toolCall?.toolCallId ?? ''
    const tool = request.toolCall?.kind ?? request.toolCall?.title ?? 'unknown'
    const policy = this.options.permission ?? 'never'

    if (policy === 'never') {
      this.queue.push({ type: 'permission', requestId, tool, allow: false })
      return denied
    }
    if (policy === 'auto') {
      const allow = selectAllowOption(request.options)
      this.queue.push({ type: 'permission', requestId, tool, allow: allow !== undefined })
      return this.selected(allow) ?? denied
    }

    // Interactive: the host decides; an absent or failing answerer fails
    // closed so the engine is never left waiting on a prompt no one saw.
    const verdict = await this.askHost(request, requestId, tool)
    if (verdict === 'cancelled') {
      this.queue.push({ type: 'permission', requestId, tool, allow: false })
      return denied
    }
    const allowed = verdict === 'allow'
    this.queue.push({ type: 'permission', requestId, tool, allow: allowed })
    const chosen = allowed ? selectAllowOption(request.options) : selectRejectOption(request.options)
    return this.selected(chosen) ?? denied
  }

  /** The engine's `selected` answer for one option, or undefined when it offered none to pick. */
  private selected(option: AcpPermissionOption | undefined): { outcome: { outcome: 'selected'; optionId: string } } | undefined {
    if (option?.optionId === undefined) return undefined
    return { outcome: { outcome: 'selected', optionId: option.optionId } }
  }

  /** Put one prompt to the host and normalize its answer to a verdict. */
  private askHost(request: AcpPermissionRequest, requestId: string, tool: string): Promise<AcpPermissionVerdict> {
    const ask = this.options.ask
    if (ask === undefined) return Promise.resolve<AcpPermissionVerdict>('deny')
    const options: AcpPermissionChoice[] = []
    for (const option of request.options ?? []) {
      if (option.optionId === undefined) continue
      options.push({
        optionId: option.optionId,
        ...option.kind === undefined ? {} : { kind: option.kind },
        ...option.name === undefined ? {} : { name: option.name },
      })
    }
    return ask({ sessionId: this.sessionId, requestId, tool, options })
      .catch((): AcpPermissionVerdict => 'deny')
  }
}
