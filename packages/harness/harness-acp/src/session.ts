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
export type AcpPermissionPolicy = 'never' | 'auto'

/** Session options owned by the caller. */
export interface AcpHarnessSessionOptions {
  /** Answer policy for agent permission prompts; defaults to `never`. */
  permission?: AcpPermissionPolicy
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

  private answer(method: string, params: unknown): Promise<unknown> {
    const denied = { outcome: { outcome: 'cancelled' } }
    if (method !== AcpMethods.requestPermission) return Promise.resolve(denied)

    const request = params as AcpPermissionRequest
    const allow = this.options.permission === 'auto' ? selectAllowOption(request.options) : undefined
    this.queue.push({
      type: 'permission',
      requestId: request.toolCall?.toolCallId ?? '',
      tool: request.toolCall?.kind ?? request.toolCall?.title ?? 'unknown',
      allow: allow !== undefined,
    })
    if (allow === undefined || allow.optionId === undefined) return Promise.resolve(denied)
    return Promise.resolve({ outcome: { outcome: 'selected', optionId: allow.optionId } })
  }
}
