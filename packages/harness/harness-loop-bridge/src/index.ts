/**
 * Engine-served turns for the main conversation loop.
 *
 * The native loop asks `ctx.llm` for a stream every step. That call passes
 * through the `llm/stream` waterfall, so an engine can answer it instead of an
 * HTTP adapter: resolve the model, bind the session to the engine that owns it,
 * forward only the newest user turn (the engine keeps its own history), and
 * translate engine events back into the chunk vocabulary the loop already
 * understands.
 *
 * Nothing here rewrites the request the loop built. The translation is
 * one-directional: loop request in, engine stream out.
 *
 * @module @tarness/dsh-harness-loop-bridge
 */

import type {} from '@tarness/cordis'
import type { GenerateOptions, RequestMessage, StreamChunk } from '@tarness/dsh-llm'
import type { HarnessEvent, HarnessId, HarnessStopReason } from '@tarness/dsh-harness'
import { planHandoff } from '@tarness/dsh-harness-handoff'
import type { HandoffMessage } from '@tarness/dsh-harness-handoff'
import type { HarnessSessionRegistry } from '@tarness/dsh-harness-session-registry'
import type { HarnessRoutes } from '@tarness/dsh-harness-routes'

/** One engine-side tool event, surfaced so status surfaces can show activity. */
export interface ToolActivity {
  /** Conversation whose engine ran the tool. */
  readonly sessionId: string
  /** Engine that ran it. */
  readonly harness: HarnessId
  /** Whether the tool just started or has finished. */
  readonly phase: 'call' | 'result'
  /** Engine-assigned call identity, stable across the pair. */
  readonly callId: string
  /** Tool name on the call phase, when the engine reports one. */
  readonly name?: string
  /** JSON-encoded tool input on the call phase, when the engine reports one. */
  readonly arguments?: string
  /** Textual tool output on the result phase, when the engine reports one. */
  readonly output?: string
  /** Whether the engine reported the finished call as failed. */
  readonly isError?: boolean
}

/** Fields every bridge call needs, regardless of which request is served. */
export interface EngineBridgeConfig {
  /** Working directory handed to a freshly started engine. */
  cwd: string
  /** Instruction text prepended to a freshly started engine's own system prompt. */
  systemPrompt?: string
  /** Family lookup for the harness registry; decides whether a briefing is needed. */
  familyOf?: (harness: HarnessId) => string | undefined
  /**
   * Observer for engine tool traffic.
   *
   * The native loop would execute these calls a second time, so they never
   * become loop tool blocks. This callback is the only channel that knows the
   * engine ran something, and it must not throw.
   */
  onToolActivity?: (activity: ToolActivity) => void
}

/** One `llm/stream` call offered to the bridge. */
export interface EngineStreamSelection extends EngineBridgeConfig {
  /** The request the loop built; read-only by contract. */
  options: GenerateOptions
  /** Route table deciding which engine owns this model. */
  routes: HarnessRoutes
  /** Session-scoped bindings keeping one engine per conversation. */
  sessions: HarnessSessionRegistry
}

/** Text payload of one content block, or undefined when it carries none. */
function blockText(block: unknown): string | undefined {
  if (typeof block !== 'object' || block === null) return undefined
  const candidate = block as { type?: unknown; text?: unknown }
  if (candidate.type !== 'text' || typeof candidate.text !== 'string') return undefined
  return candidate.text
}

/** Text of the newest user turn, or undefined when the request carries none. */
function lastUserText(messages: readonly RequestMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message === undefined || message.role !== 'user') continue
    const blocks = Array.isArray(message.content) ? message.content : [message.content]
    const text = blocks
      .map(blockText)
      .filter((part): part is string => part !== undefined)
      .join('')
    if (text.length > 0) return text
  }
  return undefined
}

/** Map an engine stop reason onto the loop's finish vocabulary. */
function finishOf(reason: HarnessStopReason): { kind: 'stop' } | { kind: 'max-tokens' } {
  return reason === 'max-tokens' ? { kind: 'max-tokens' } : { kind: 'stop' }
}

interface TurnInput extends EngineBridgeConfig {
  sessions: HarnessSessionRegistry
  harness: HarnessId
  options: GenerateOptions
  text: string
}

/**
 * Produce one engine-served turn as loop chunks.
 *
 * `send` runs concurrently with iteration: the ACP queue delivers `chunk`
 * events while the prompt request is still open, so the caller sees incremental
 * text instead of one buffered block at the end.
 */
async function* turnStream(input: TurnInput): AsyncGenerator<StreamChunk> {
  const { options } = input
  const { binding } = await input.sessions.bind({
    sessionId: String(options.sessionId),
    harness: input.harness,
    model: options.model,
    provider: options.provider,
    cwd: input.cwd,
    ...input.systemPrompt === undefined ? {} : { systemPrompt: input.systemPrompt },
  })

  const iterator = binding.session.events[Symbol.asyncIterator]()
  const abort = options.signal
  const stopOnAbort = (): void => { void binding.session.cancel('host aborted') }
  abort?.addEventListener('abort', stopOnAbort, { once: true })
  const sending = binding.session.send({ text: input.text })

  let textIndex = -1
  let buffered = ''
  let usage: { inputTokens: number; outputTokens: number } | undefined

  try {
    for (;;) {
      if (abort?.aborted === true) {
        await binding.session.cancel('host aborted')
        throw new Error('aborted')
      }
      const step = await iterator.next()
      if (step.done === true) break
      const event: HarnessEvent = step.value

      switch (event.type) {
        case 'chunk': {
          if (textIndex < 0) {
            textIndex = 0
            yield { type: 'block-start', index: textIndex, blockType: 'text' }
          }
          buffered += event.text
          yield { type: 'text-delta', index: textIndex, text: event.text }
          break
        }
        case 'usage': {
          usage = { inputTokens: event.inputTokens ?? 0, outputTokens: event.outputTokens ?? 0 }
          break
        }
        case 'tool-call': {
          input.onToolActivity?.({
            sessionId: String(options.sessionId),
            harness: input.harness,
            phase: 'call',
            callId: event.callId,
            name: event.name,
            arguments: serializeActivityInput(event.input),
          })
          break
        }
        case 'tool-result': {
          input.onToolActivity?.({
            sessionId: String(options.sessionId),
            harness: input.harness,
            phase: 'result',
            callId: event.callId,
            output: serializeActivityOutput(event.output),
            ...event.isError === undefined ? {} : { isError: event.isError },
          })
          break
        }
        case 'done': {
          if (textIndex >= 0) {
            yield { type: 'block-end', index: textIndex, block: { type: 'text', text: buffered } }
          }
          if (usage !== undefined) yield { type: 'usage', usage }
          yield { type: 'finish', reason: finishOf(event.reason) }
          return
        }
        case 'error': {
          throw new Error(event.message)
        }
        default: {
          // Tool and permission events belong to the engine's own loop: the
          // native loop would execute them a second time, so they stop here.
          break
        }
      }
    }
  } finally {
    abort?.removeEventListener('abort', stopOnAbort)
    await sending.catch(() => undefined)
  }
}

/** JSON-encode one tool input; absent or unserializable input becomes an empty object. */
function serializeActivityInput(input: unknown): string {
  if (input === undefined) return '{}'
  try {
    return JSON.stringify(input)
  } catch {
    return '{}'
  }
}

/** Render one tool output as session text; strings pass through, others become JSON. */
function serializeActivityOutput(output: unknown): string {
  if (typeof output === 'string') return output
  if (output === undefined) return ''
  try {
    return JSON.stringify(output)
  } catch {
    return ''
  }
}

/** Ledger of a conversation turned into the briefing vocabulary. */
function toHandoffMessages(messages: readonly RequestMessage[]): HandoffMessage[] {
  const out: HandoffMessage[] = []
  for (const message of messages) {
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const blocks = Array.isArray(message.content) ? message.content : [message.content]
    const text = blocks
      .map(blockText)
      .filter((part): part is string => part !== undefined)
      .join('')
    if (text.length > 0) out.push({ role: message.role, text })
  }
  return out
}

/** Everything the loop logged before the turn being served now. */
function historyBeforeLastUser(messages: readonly RequestMessage[]): readonly RequestMessage[] {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === 'user') return messages.slice(0, index)
  }
  return messages
}

/** Briefing an engine needs to pick up a conversation it never saw. */
function briefingFor(input: {
  options: GenerateOptions
  harness: HarnessId
  familyOf?: (harness: HarnessId) => string | undefined
}): string | undefined {
  const messages = toHandoffMessages(historyBeforeLastUser(input.options.messages))
  if (messages.length === 0) return undefined
  const plan = planHandoff({
    from: { harness: 'native', family: 'native', model: input.options.model },
    to: {
      harness: input.harness,
      family: input.familyOf?.(input.harness) ?? input.harness,
      model: input.options.model,
    },
    messages,
  })
  return plan.required && plan.text.length > 0 ? plan.text : undefined
}

/** Join two optional instruction blocks, dropping the empty ones. */
function mergeInstruction(first: string | undefined, second: string | undefined): string | undefined {
  const parts = [first, second].filter((part): part is string => part !== undefined && part.length > 0)
  return parts.length === 0 ? undefined : parts.join('\n\n')
}

/**
 * Offer one loop request to the engine that owns its model.
 * @param input - the request, the route table, and the session bindings.
 * @returns a chunk stream when an engine serves the model, otherwise undefined
 * so the caller can fall through to `next()`.
 */
export function engineStream(input: EngineStreamSelection): AsyncIterable<StreamChunk> | undefined {
  const { options, routes, sessions, cwd, systemPrompt, familyOf, onToolActivity } = input
  if (options.sessionId === undefined) return undefined

  const decision = routes.resolve({ provider: options.provider, model: options.model })
  const harness = decision.effective
  if (!decision.available || harness === 'native') return undefined

  const text = lastUserText(options.messages)
  if (text === undefined) return undefined

  // A fresh engine has never seen this conversation, so it needs the briefing
  // the loop's own transcript would otherwise provide. A reused engine already
  // carries that history and must not receive a second copy.
  const bound = sessions.get(String(options.sessionId))
  const willReuse = bound !== undefined && bound.harness === harness && bound.model === options.model
  const instruction = willReuse
    ? systemPrompt
    : mergeInstruction(systemPrompt, briefingFor({
      options,
      harness,
      ...familyOf === undefined ? {} : { familyOf },
    }))

  return turnStream({
    sessions,
    harness,
    options,
    text,
    cwd,
    ...instruction === undefined ? {} : { systemPrompt: instruction },
    ...onToolActivity === undefined ? {} : { onToolActivity },
  })
}

declare module '@tarness/cordis' {
  interface Events {
    /**
     * An engine ran a tool inside its own loop.
     * @param activity - session, engine, phase, and call identity.
     * @mode emit
     */
    'harness/tool-activity'(activity: ToolActivity): void
  }
}

export default engineStream
