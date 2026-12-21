import { describe, expect, it } from 'vitest'
import type { GenerateOptions, RequestMessage, StreamChunk } from '@tarness/dsh-llm'
import type { HarnessEvent, HarnessSession } from '@tarness/dsh-harness'
import type { HarnessSessionRegistry, HarnessBindInput, HarnessBindResult } from '@tarness/dsh-harness-session-registry'
import type { HarnessRouteDecision, HarnessRoutes } from '@tarness/dsh-harness-routes'
import { engineStream } from '../src/index.ts'

function userMessage(text: string): RequestMessage {
  return { role: 'user', content: [{ type: 'text', text }] } as unknown as RequestMessage
}

function options(overrides: Partial<GenerateOptions> = {}): GenerateOptions {
  return {
    provider: 'moonshot',
    model: 'kimi-k2',
    messages: [userMessage('把 README 改成中文')],
    sessionId: 's1' as GenerateOptions['sessionId'],
    ...overrides,
  } as GenerateOptions
}

function routes(decision: Partial<HarnessRouteDecision>): HarnessRoutes {
  return {
    resolve: () => ({ harness: 'kimi', reason: 'prefix', available: true, effective: 'kimi', ...decision }),
  } as unknown as HarnessRoutes
}

function sessionWith(events: readonly HarnessEvent[], sent: string[]): HarnessSession {
  return {
    events: {
      async* [Symbol.asyncIterator]() {
        for (const event of events) {
          await Promise.resolve()
          yield event
        }
      },
    },
    send: (input) => {
      sent.push(input.text)
      return Promise.resolve()
    },
    cancel: () => Promise.resolve(),
    dispose: () => Promise.resolve(),
  }
}

function sessionsWith(
  session: HarnessSession,
  bound: HarnessBindInput[] = [],
  existing?: { harness: string; model: string },
): HarnessSessionRegistry {
  return {
    bind: (input: HarnessBindInput): Promise<HarnessBindResult> => {
      bound.push(input)
      return Promise.resolve({
        binding: {
          sessionId: input.sessionId,
          harness: input.harness,
          model: input.model,
          session,
          request: input,
          boundAt: 0,
        },
        plan: { mode: 'none', at: 'immediate', to: input.harness },
        reused: false,
      })
    },
    get: () => existing as never,
  } as unknown as HarnessSessionRegistry
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = []
  for await (const chunk of stream) out.push(chunk)
  return out
}

const base = { cwd: '/tmp/project', systemPrompt: 'be brief' }

describe('engineStream', () => {
  it('ignores requests without a session id', () => {
    const { sessionId: _sessionId, ...withoutSession } = options()
    const selection = engineStream({
      ...base,
      options: withoutSession,
      routes: routes({}),
      sessions: sessionsWith(sessionWith([], [])),
    })
    expect(selection).toBeUndefined()
  })

  it('ignores models served by the native loop', () => {
    const selection = engineStream({
      ...base,
      options: options(),
      routes: routes({ harness: 'native', effective: 'native' }),
      sessions: sessionsWith(sessionWith([], [])),
    })
    expect(selection).toBeUndefined()
  })

  it('ignores models whose engine is not installed', () => {
    const selection = engineStream({
      ...base,
      options: options(),
      routes: routes({ available: false }),
      sessions: sessionsWith(sessionWith([], [])),
    })
    expect(selection).toBeUndefined()
  })

  it('ignores requests that carry no user text', () => {
    const selection = engineStream({
      ...base,
      options: options({ messages: [{ role: 'system', content: [{ type: 'text', text: 'x' }] } as unknown as RequestMessage] }),
      routes: routes({}),
      sessions: sessionsWith(sessionWith([], [])),
    })
    expect(selection).toBeUndefined()
  })

  it('translates engine text into one block plus a stop finish', async () => {
    const sent: string[] = []
    const stream = engineStream({
      ...base,
      options: options(),
      routes: routes({}),
      sessions: sessionsWith(sessionWith([
        { type: 'chunk', text: '好的' },
        { type: 'chunk', text: '，开始吧' },
        { type: 'done', reason: 'completed' },
      ], sent)),
    })

    const chunks = await collect(stream!)

    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: '好的' },
      { type: 'text-delta', index: 0, text: '，开始吧' },
      { type: 'block-end', index: 0, block: { type: 'text', text: '好的，开始吧' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
    expect(sent).toEqual(['把 README 改成中文'])
  })

  it('forwards usage before the finish', async () => {
    const stream = engineStream({
      ...base,
      options: options(),
      routes: routes({}),
      sessions: sessionsWith(sessionWith([
        { type: 'chunk', text: 'ok' },
        { type: 'usage', inputTokens: 12, outputTokens: 3 },
        { type: 'done', reason: 'completed' },
      ], [])),
    })

    const chunks = await collect(stream!)

    expect(chunks.at(-2)).toEqual({ type: 'usage', usage: { inputTokens: 12, outputTokens: 3 } })
  })

  it('reports a max-tokens finish', async () => {
    const stream = engineStream({
      ...base,
      options: options(),
      routes: routes({}),
      sessions: sessionsWith(sessionWith([
        { type: 'chunk', text: 'partial' },
        { type: 'done', reason: 'max-tokens' },
      ], [])),
    })

    const chunks = await collect(stream!)

    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'max-tokens' } })
  })

  it('drops engine tool traffic the native loop would re-execute', async () => {
    const stream = engineStream({
      ...base,
      options: options(),
      routes: routes({}),
      sessions: sessionsWith(sessionWith([
        { type: 'tool-call', callId: 'c1', name: 'bash', input: { command: 'ls' } },
        { type: 'tool-result', callId: 'c1', output: 'a.txt' },
        { type: 'chunk', text: '只有一个文件' },
        { type: 'done', reason: 'completed' },
      ], [])),
    })

    const chunks = await collect(stream!)

    expect(chunks.map(chunk => chunk.type)).toEqual(['block-start', 'text-delta', 'block-end', 'finish'])
  })

  it('surfaces engine tool traffic without turning it into loop tool blocks', async () => {
    const seen: unknown[] = []
    const stream = engineStream({
      ...base,
      options: options(),
      routes: routes({}),
      sessions: sessionsWith(sessionWith([
        { type: 'tool-call', callId: 'c1', name: 'bash', input: { command: 'ls' } },
        { type: 'tool-result', callId: 'c1', output: 'a.txt' },
        { type: 'tool-call', callId: 'c2', name: 'read', input: 'notes.md' },
        { type: 'tool-result', callId: 'c2', output: { lines: 3 }, isError: true },
        { type: 'chunk', text: '只有一个文件' },
        { type: 'done', reason: 'completed' },
      ], [])),
      onToolActivity: (activity) => {
        seen.push(activity)
      },
    })

    const chunks = await collect(stream!)

    expect(seen).toEqual([
      { sessionId: 's1', harness: 'kimi', phase: 'call', callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' },
      { sessionId: 's1', harness: 'kimi', phase: 'result', callId: 'c1', output: 'a.txt' },
      { sessionId: 's1', harness: 'kimi', phase: 'call', callId: 'c2', name: 'read', arguments: '"notes.md"' },
      { sessionId: 's1', harness: 'kimi', phase: 'result', callId: 'c2', output: '{"lines":3}', isError: true },
    ])
    expect(chunks.some(chunk => chunk.type === 'tool-call-delta')).toBe(false)
  })

  it('surfaces engine errors as a rejected stream', async () => {
    const stream = engineStream({
      ...base,
      options: options(),
      routes: routes({}),
      sessions: sessionsWith(sessionWith([{ type: 'error', message: 'engine crashed' }], [])),
    })

    await expect(collect(stream!)).rejects.toThrow('engine crashed')
  })

  it('binds with the resolved engine and the request model', async () => {
    const bound: HarnessBindInput[] = []
    const stream = engineStream({
      ...base,
      options: options(),
      routes: routes({}),
      sessions: sessionsWith(sessionWith([{ type: 'done', reason: 'completed' }], []), bound),
    })

    await collect(stream!)

    expect(bound).toHaveLength(1)
    expect(bound[0]?.harness).toBe('kimi')
    expect(bound[0]?.model).toBe('kimi-k2')
    expect(bound[0]?.sessionId).toBe('s1')
    expect(bound[0]?.cwd).toBe('/tmp/project')
    expect(bound[0]?.systemPrompt).toBe('be brief')
  })

  it('briefs a fresh engine with the conversation it never saw', async () => {
    const bound: HarnessBindInput[] = []
    const stream = engineStream({
      ...base,
      options: options({
        messages: [
          userMessage('先看一下仓库结构'),
          { role: 'assistant', content: [{ type: 'text', text: '有 packages 和 apps 两个目录' }] } as unknown as RequestMessage,
          userMessage('把 README 改成中文'),
        ],
      }),
      routes: routes({}),
      sessions: sessionsWith(sessionWith([{ type: 'done', reason: 'completed' }], []), bound),
    })

    await collect(stream!)

    const instruction = bound[0]?.systemPrompt ?? ''
    expect(instruction.startsWith('be brief')).toBe(true)
    expect(instruction).toContain('先看一下仓库结构')
    expect(instruction).toContain('有 packages 和 apps 两个目录')
    expect(instruction).not.toContain('把 README 改成中文')
  })

  it('does not brief an engine that already holds the conversation', async () => {
    const bound: HarnessBindInput[] = []
    const stream = engineStream({
      ...base,
      options: options({
        messages: [
          userMessage('先看一下仓库结构'),
          userMessage('把 README 改成中文'),
        ],
      }),
      routes: routes({}),
      sessions: sessionsWith(sessionWith([{ type: 'done', reason: 'completed' }], []), bound, {
        harness: 'kimi',
        model: 'kimi-k2',
      }),
    })

    await collect(stream!)

    expect(bound[0]?.systemPrompt).toBe('be brief')
  })
})
