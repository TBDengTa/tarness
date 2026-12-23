/**
 * Turns the DSH kernel's session event stream into generation-speed metrics and
 * per-response usage for `SessionTelemetrySnapshot`.
 *
 * The kernel records `turn/start`, `step/start`, `assistant/message` (provider
 * usage plus the packed stream record), `tool/call|result` and `turn/end` with
 * millisecond timestamps. Replaying those events — from the durable session log
 * or live during a prompt — yields TTFT, decode time, per-request output and
 * tool counts without synthesising per-token samples.
 *
 * @module @tarness/bridge
 */

import type {
  GenerationSpeedRequest,
  GenerationSpeedTelemetry,
  GenerationSpeedTool,
  GenerationSpeedTrace,
  GenerationSpeedTurn,
  SessionTelemetrySnapshot,
} from '@tarness/studio-protocol'

/** Usage of the last assistant response that carried provider usage. */
export type DshLastCompletedTurn = NonNullable<SessionTelemetrySnapshot['lastCompletedTurn']>

/** Older turns are dropped from `generationSpeed.turns` once this many accumulate. */
const TURN_LIMIT = 200

interface StepState {
  readonly startedAt: number
  firstTokenAt?: number
}

interface TurnState {
  readonly number: number
  readonly startedAt: number
  readonly requests: GenerationSpeedRequest[]
  readonly tools: GenerationSpeedTool[]
  requestCount: number
  outputTokens: number
  inputTokens: number
  totalTokens: number
  withUsage: number
  generationMs: number
  generationKnown: boolean
  ttftMs?: number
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

/** DSH timestamps are epoch milliseconds; tolerate second-based ones from older logs. */
function toMs(raw: unknown): number | undefined {
  const value = num(raw)
  if (value === undefined || value <= 0) return undefined
  return value > 1e12 ? value : value * 1000
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

/** First non-empty text/reasoning token inside one durable packed assistant stream. */
function firstTokenInStream(stream: unknown): number | undefined {
  if (!Array.isArray(stream)) return undefined
  for (const entry of stream) {
    const record = asRecord(entry)
    if (record === undefined) continue
    if (record['type'] === 'chunk') {
      const time = toMs(record['time'])
      const chunk = asRecord(record['chunk'])
      const kind = str(chunk?.['type'])
      const text = chunk?.['text']
      if (time !== undefined && (kind === 'text-delta' || kind === 'reasoning-delta') && typeof text === 'string' && text.length > 0) return time
      continue
    }
    const type = record['type']
    if (type !== 'text-chunks' && type !== 'reasoning-chunks') continue
    const time0 = toMs(record['time0'])
    const texts = record['texts']
    if (time0 === undefined || !Array.isArray(texts)) continue
    const dt = record['dt']
    let time = time0
    for (let index = 0; index < texts.length; index += 1) {
      if (index > 0) {
        const delta = Array.isArray(dt) ? num(dt[index - 1]) : undefined
        if (delta !== undefined) time += delta
      }
      const text = texts[index]
      if (typeof text === 'string' && text.length > 0) return time
    }
  }
  return undefined
}

interface ParsedUsage {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly reasoning: number
  readonly total: number
}

function parseUsage(raw: unknown): ParsedUsage | undefined {
  const usage = asRecord(raw)
  const input = num(usage?.['inputTokens'])
  const output = num(usage?.['outputTokens'])
  if (input === undefined || output === undefined) return undefined
  const cacheRead = num(usage?.['cacheReadTokens']) ?? 0
  const cacheWrite = num(usage?.['cacheWriteTokens']) ?? 0
  const reasoning = num(usage?.['reasoningTokens']) ?? 0
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning,
    total: num(usage?.['totalTokens']) ?? input + output + cacheRead + cacheWrite,
  }
}

function summarize(turn: TurnState, completedAt?: number): GenerationSpeedTurn {
  return {
    id: `turn-${turn.number}`,
    startedAt: turn.startedAt,
    ...(completedAt === undefined ? {} : { completedAt }),
    outputTokens: turn.outputTokens,
    ...(turn.withUsage > 0 ? { inputTokens: turn.inputTokens, totalTokens: turn.totalTokens } : {}),
    ...(turn.requestCount > 0 && turn.generationKnown ? { generationMs: turn.generationMs } : {}),
    ...(turn.ttftMs === undefined ? {} : { ttftMs: turn.ttftMs }),
    requestCount: turn.requestCount,
    toolCallCount: turn.tools.length,
  }
}

/** Accumulates one session's turn metrics from raw DSH events in arrival order. */
export class DshTurnTelemetry {
  readonly #now: () => Date
  readonly #turns: GenerationSpeedTurn[] = []
  #historyTruncated = false
  #turn: TurnState | undefined
  #step: StepState | undefined
  #latestTrace: GenerationSpeedTrace | undefined
  #lastCompletedTurn: DshLastCompletedTurn | undefined

  constructor(now: () => Date = () => new Date()) {
    this.#now = now
  }

  get lastCompletedTurn(): DshLastCompletedTurn | undefined {
    return this.#lastCompletedTurn
  }

  /** Collected turns so far, or `undefined` until the first turn starts. */
  snapshot(): GenerationSpeedTelemetry | undefined {
    const turns = this.#turn === undefined ? this.#turns : [...this.#turns, summarize(this.#turn)]
    if (turns.length === 0) return undefined
    return {
      turns,
      ...(this.#latestTrace === undefined ? {} : { latestTurn: this.#latestTrace }),
      ...(this.#historyTruncated ? { historyTruncated: true } : {}),
    }
  }

  /** Live provider chunks carry their own timestamp; remember the first text token of the open step. */
  noteDelta(params: Record<string, unknown>): void {
    const text = str(params['text'])
    if (text === undefined || text.length === 0) return
    const step = this.#step
    if (step === undefined) return
    const at = toMs(params['time']) ?? this.#now().getTime()
    if (step.firstTokenAt === undefined || at < step.firstTokenAt) step.firstTokenAt = at
  }

  /** Feed one raw DSH session event (durable log line or live notification payload). */
  ingest(raw: unknown): void {
    const event = asRecord(raw)
    if (event === undefined) return
    const type = str(event['type'])
    if (type === undefined) return
    const data = asRecord(event['data']) ?? {}
    const at = toMs(event['time']) ?? this.#now().getTime()
    switch (type) {
      case 'turn/start': {
        const index = num(data['turn']) ?? (this.#turns.length + 1)
        if (this.#turn !== undefined) this.#endTurn(at)
        this.#beginTurn(index, at)
        return
      }
      case 'step/start': {
        if (this.#turn !== undefined) this.#step = { startedAt: at }
        return
      }
      case 'assistant/attempt': {
        const step = this.#step
        if (step === undefined) return
        const first = firstTokenInStream(data['stream'])
        if (first !== undefined && (step.firstTokenAt === undefined || first < step.firstTokenAt)) step.firstTokenAt = first
        return
      }
      case 'assistant/message': {
        this.#completeRequest(data, at)
        return
      }
      case 'tool/call': {
        if (this.#turn === undefined) this.#beginTurn(this.#turns.length + 1, at)
        const turn = this.#turn!
        const id = str(data['callId']) ?? `tool-${turn.tools.length + 1}`
        turn.tools.push({ id, tool: str(data['name']) ?? 'tool', startedAt: at })
        return
      }
      case 'tool/result': {
        const turn = this.#turn
        if (turn === undefined) return
        const message = asRecord(data['message'])
        const id = str(message?.['toolCallId']) ?? str(data['callId'])
        if (id === undefined) return
        const index = turn.tools.findIndex(tool => tool.id === id)
        if (index >= 0) turn.tools[index] = { ...turn.tools[index]!, completedAt: at }
        return
      }
      case 'turn/end': {
        this.#endTurn(at)
        return
      }
      default:
        return
    }
  }

  #beginTurn(number: number, startedAt: number): void {
    this.#step = undefined
    this.#turn = {
      number,
      startedAt,
      requests: [],
      tools: [],
      requestCount: 0,
      outputTokens: 0,
      inputTokens: 0,
      totalTokens: 0,
      withUsage: 0,
      generationMs: 0,
      generationKnown: true,
    }
  }

  #completeRequest(data: Record<string, unknown>, completedAt: number): void {
    if (this.#turn === undefined) this.#beginTurn(this.#turns.length + 1, this.#step?.startedAt ?? completedAt)
    const turn = this.#turn!
    const step = this.#step
    this.#step = undefined
    const usage = parseUsage(data['usage'])
    const message = asRecord(data['message'])
    const id = str(message?.['id']) ?? `request-${turn.requests.length + 1}`
    const startedAt = Math.min(step?.startedAt ?? turn.startedAt, completedAt)
    let firstTokenAt = step?.firstTokenAt ?? firstTokenInStream(data['stream'])
    if (firstTokenAt !== undefined) firstTokenAt = Math.max(startedAt, Math.min(firstTokenAt, completedAt))
    const ttftMs = firstTokenAt === undefined ? undefined : Math.max(0, firstTokenAt - startedAt)
    const generationMs = firstTokenAt === undefined ? undefined : Math.max(0, completedAt - firstTokenAt)
    turn.requests.push({
      id,
      startedAt,
      completedAt,
      outputTokens: usage?.output ?? 0,
      ...(ttftMs === undefined ? {} : { ttftMs }),
      ...(generationMs === undefined ? {} : { generationMs }),
    })
    turn.requestCount += 1
    if (turn.requestCount === 1 && ttftMs !== undefined) turn.ttftMs = ttftMs
    if (generationMs === undefined) turn.generationKnown = false
    else turn.generationMs += generationMs
    if (usage !== undefined) {
      turn.withUsage += 1
      turn.outputTokens += usage.output
      turn.inputTokens += usage.input
      turn.totalTokens += usage.total
      const durationMs = Math.max(0, completedAt - startedAt)
      const completed: DshLastCompletedTurn = {
        input: usage.input,
        output: usage.output,
        reasoning: usage.reasoning,
        cacheRead: usage.cacheRead,
        cacheWrite: usage.cacheWrite,
        total: usage.total,
        cost: 0,
        completedAt: iso(completedAt),
        ...(durationMs > 0 ? {
          durationMs,
          ...(usage.output > 0 ? { tps: usage.output / (durationMs / 1000) } : {}),
        } : {}),
      }
      this.#lastCompletedTurn = completed
    }
  }

  #endTurn(completedAt: number): void {
    const turn = this.#turn
    if (turn === undefined) return
    this.#turn = undefined
    this.#step = undefined
    const endedAt = Math.max(turn.startedAt, completedAt)
    const summary = summarize(turn, endedAt)
    const index = this.#turns.findIndex(entry => entry.id === summary.id)
    if (index >= 0) this.#turns.splice(index, 1, summary)
    else this.#turns.push(summary)
    while (this.#turns.length > TURN_LIMIT) {
      this.#turns.shift()
      this.#historyTruncated = true
    }
    this.#latestTrace = {
      ...summary,
      requests: turn.requests.map(request => ({ ...request })),
      tools: turn.tools.map(tool => ({ ...tool })),
      phase: 'idle',
    }
  }
}