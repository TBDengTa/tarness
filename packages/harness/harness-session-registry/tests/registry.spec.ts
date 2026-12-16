import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@tarness/cordis'
import { HarnessRegistry } from '@tarness/dsh-harness'
import type {
  HarnessCapabilities,
  HarnessProvider,
  HarnessSession,
  HarnessStartRequest,
} from '@tarness/dsh-harness'
import { HarnessSessionRegistry } from '../src/index.ts'
import type { HarnessBindInput } from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.fiber.dispose()
})

const capabilities: HarnessCapabilities = {
  streaming: true,
  toolEvents: true,
  permission: 'auto',
  resume: false,
  usage: false,
  modelOverride: true,
  mcp: false,
}

interface EngineState {
  starts: HarnessStartRequest[]
  disposes: number
}

function engine(
  id: string,
  family: string,
  overrides: Partial<HarnessCapabilities> = {},
): { provider: HarnessProvider; state: EngineState } {
  const state: EngineState = { starts: [], disposes: 0 }
  const provider: HarnessProvider = {
    id,
    family,
    capabilities: { ...capabilities, ...overrides },
    start: async (request: HarnessStartRequest) => {
      state.starts.push(request)
      const session: HarnessSession = {
        events: {
          async* [Symbol.asyncIterator]() {
            await Promise.resolve()
            yield { type: 'done', reason: 'completed' } as const
          },
        },
        send: () => Promise.resolve(),
        cancel: () => Promise.resolve(),
        dispose: () => {
          state.disposes += 1
          return Promise.resolve()
        },
      }
      return session
    },
  }
  return { provider, state }
}

function setup(): {
  ctx: Context
  sessions: HarnessSessionRegistry
  kimi: EngineState
  claude: EngineState
} {
  const ctx = new Context()
  contexts.push(ctx)
  new HarnessRegistry(ctx)
  const sessions = new HarnessSessionRegistry(ctx)
  const kimi = engine('kimi', 'acp')
  const claude = engine('claude', 'claude-code')
  ctx.harnesses.register(kimi.provider)
  ctx.harnesses.register(claude.provider)
  return { ctx, sessions, kimi: kimi.state, claude: claude.state }
}

function request(sessionId: string, harness: string, model: string): HarnessBindInput {
  return { sessionId, harness, model, cwd: '/tmp/work', provider: 'moonshot' }
}

describe('HarnessSessionRegistry', () => {
  it('binds on the first call and reuses an unchanged model', async () => {
    const { sessions, kimi } = setup()

    const first = await sessions.bind(request('s1', 'kimi', 'kimi-k2'))
    const second = await sessions.bind(request('s1', 'kimi', 'kimi-k2'))

    expect(first.reused).toBe(false)
    expect(first.plan.mode).toBe('none')
    expect(second.reused).toBe(true)
    expect(kimi.starts).toHaveLength(1)
    expect(sessions.get('s1')?.harness).toBe('kimi')
  })

  it('overrides the model in place when the engine accepts overrides', async () => {
    const { ctx, sessions, kimi } = setup()
    const rebound: string[][] = []
    ctx.on('harness/rebound', (sessionId, harness, previousModel, model) => {
      rebound.push([sessionId, harness, previousModel, model])
    })

    await sessions.bind(request('s1', 'kimi', 'kimi-k2'))
    const second = await sessions.bind(request('s1', 'kimi', 'kimi-k2-thinking'))

    expect(second.reused).toBe(true)
    expect(second.plan.mode).toBe('none')
    expect(kimi.starts).toHaveLength(1)
    expect(kimi.disposes).toBe(0)
    expect(sessions.get('s1')?.model).toBe('kimi-k2-thinking')
    expect(rebound).toEqual([['s1', 'kimi', 'kimi-k2', 'kimi-k2-thinking']])
  })

  it('restarts a fixed-model engine when the model changes', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    new HarnessRegistry(ctx)
    const sessions = new HarnessSessionRegistry(ctx)
    const fixed = engine('kimi', 'acp', { modelOverride: false })
    ctx.harnesses.register(fixed.provider)

    await sessions.bind(request('s1', 'kimi', 'kimi-k2'))
    const second = await sessions.bind(request('s1', 'kimi', 'kimi-k2-thinking'))

    expect(second.reused).toBe(false)
    expect(fixed.state.starts).toHaveLength(2)
    expect(fixed.state.disposes).toBe(1)
  })

  it('restarts when the harness changes and reports a handoff', async () => {
    const { sessions, kimi, claude } = setup()

    await sessions.bind(request('s1', 'kimi', 'kimi-k2'))
    const second = await sessions.bind(request('s1', 'claude', 'claude-sonnet-4-5'))

    expect(second.reused).toBe(false)
    expect(second.plan.mode).toBe('handoff')
    expect(second.plan.at).toBe('turn-end')
    expect(second.plan.from).toBe('kimi')
    expect(second.binding.harness).toBe('claude')
    expect(kimi.disposes).toBe(1)
    expect(claude.starts).toHaveLength(1)
  })

  it('keeps one engine per session', async () => {
    const { sessions, kimi } = setup()

    await sessions.bind(request('s1', 'kimi', 'kimi-k2'))
    await sessions.bind(request('s2', 'kimi', 'kimi-k2'))

    expect(kimi.starts).toHaveLength(2)
    expect(sessions.list()).toHaveLength(2)
  })

  it('releases on demand and stays idempotent', async () => {
    const { sessions, kimi } = setup()
    await sessions.bind(request('s1', 'kimi', 'kimi-k2'))

    await sessions.release('s1')
    await sessions.release('s1')
    await sessions.release('never-bound')

    expect(sessions.get('s1')).toBeUndefined()
    expect(kimi.disposes).toBe(1)
  })

  it('rejects an engine that is not registered', async () => {
    const { sessions } = setup()

    await expect(sessions.bind(request('s1', 'opencode', 'gpt-5'))).rejects.toThrow(/not registered/)
    expect(sessions.get('s1')).toBeUndefined()
  })

  it('serializes concurrent binds into one engine start', async () => {
    const { sessions, kimi } = setup()

    const [a, b] = await Promise.all([
      sessions.bind(request('s1', 'kimi', 'kimi-k2')),
      sessions.bind(request('s1', 'kimi', 'kimi-k2')),
    ])

    expect(kimi.starts).toHaveLength(1)
    expect(a.binding).toBe(b.binding)
  })

  it('releases every binding on shutdown', async () => {
    const { sessions, kimi, claude } = setup()
    await sessions.bind(request('s1', 'kimi', 'kimi-k2'))
    await sessions.bind(request('s2', 'claude', 'claude-sonnet-4-5'))

    await sessions.releaseAll()

    expect(sessions.list()).toHaveLength(0)
    expect(kimi.disposes).toBe(1)
    expect(claude.disposes).toBe(1)
  })
})

describe('HarnessSessionRegistry switch history', () => {
  it('records bind, in-place model change, cross-engine switch, and release in order', async () => {
    const { sessions } = setup()

    await sessions.bind(request('s1', 'kimi', 'kimi-k2'))
    await sessions.bind(request('s1', 'kimi', 'kimi-k2-thinking'))
    await sessions.bind(request('s1', 'claude', 'claude-sonnet-4-5'))
    await sessions.release('s1')

    expect(sessions.history('s1').map(entry => ({
      kind: entry.kind,
      harness: entry.harness,
      ...entry.model === undefined ? {} : { model: entry.model },
      ...entry.previousHarness === undefined ? {} : { previousHarness: entry.previousHarness },
      ...entry.previousModel === undefined ? {} : { previousModel: entry.previousModel },
    }))).toEqual([
      { kind: 'bind', harness: 'kimi', model: 'kimi-k2' },
      { kind: 'model', harness: 'kimi', model: 'kimi-k2-thinking', previousModel: 'kimi-k2' },
      { kind: 'release', harness: 'kimi' },
      { kind: 'switch', harness: 'claude', model: 'claude-sonnet-4-5', previousHarness: 'kimi' },
      { kind: 'release', harness: 'claude' },
    ])
  })

  it('does not record a reused bind and keeps history per session', async () => {
    const { sessions } = setup()

    await sessions.bind(request('s1', 'kimi', 'kimi-k2'))
    await sessions.bind(request('s1', 'kimi', 'kimi-k2'))

    expect(sessions.history('s1')).toHaveLength(1)
    expect(sessions.history('never-bound')).toEqual([])
    expect(sessions.get('s1')?.harness).toBe('kimi')
  })

  it('returns a detached copy of the history', async () => {
    const { sessions } = setup()
    await sessions.bind(request('s1', 'kimi', 'kimi-k2'))

    const first = sessions.history('s1') as unknown[]
    first.push({ injected: true })

    expect(sessions.history('s1')).toHaveLength(1)
  })
})
