import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@tarness/cordis'
import { HarnessRegistry } from '@tarness/dsh-harness'
import type {
  HarnessCapabilities,
  HarnessProvider,
  HarnessSession,
  HarnessStartRequest,
} from '@tarness/dsh-harness'
import { HarnessRoutes } from '@tarness/dsh-harness-routes'
import { HarnessDispatch } from '../src/index.ts'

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

function fakeSession(): HarnessSession {
  return {
    events: {
      async* [Symbol.asyncIterator]() {
        await Promise.resolve()
        yield { type: 'done', reason: 'completed' } as const
      },
    },
    send: () => Promise.resolve(),
    cancel: () => Promise.resolve(),
    dispose: () => Promise.resolve(),
  }
}

interface Recording {
  requests: HarnessStartRequest[]
}

function engine(id: string, family: string): { provider: HarnessProvider; recording: Recording } {
  const recording: Recording = { requests: [] }
  return {
    recording,
    provider: {
      id,
      family,
      capabilities,
      start: (request: HarnessStartRequest) => {
        recording.requests.push(request)
        return Promise.resolve(fakeSession())
      },
    },
  }
}

function host(): { ctx: Context; dispatch: HarnessDispatch; registry: HarnessRegistry } {
  const ctx = new Context()
  contexts.push(ctx)
  const registry = new HarnessRegistry(ctx)
  new HarnessRoutes(ctx)
  const dispatch = new HarnessDispatch(ctx)
  return { ctx, dispatch, registry }
}

const base = { sessionId: 's-1', cwd: '/workspace', provider: 'relay', model: 'kimi-k2' }

describe('harness dispatch', () => {
  it('leaves a generic compatible model on the native loop without starting an engine', async () => {
    const { dispatch, registry } = host()
    const kimi = engine('kimi', 'moonshot')
    registry.register(kimi.provider)

    const result = await dispatch.open({ ...base, model: 'gpt-4o' })

    expect(result).toEqual({ kind: 'native', reason: 'fallback' })
    expect(kimi.recording.requests).toHaveLength(0)
  })

  it('opens the engine session named by the model brand', async () => {
    const { dispatch, registry } = host()
    const kimi = engine('kimi', 'moonshot')
    registry.register(kimi.provider)

    const result = await dispatch.open(base)

    expect(result.kind).toBe('harness')
    expect(result).toMatchObject({ harness: 'kimi', reason: 'rule' })
    expect(kimi.recording.requests).toEqual([
      { sessionId: 's-1', cwd: '/workspace', provider: 'relay', model: 'kimi-k2' },
    ])
  })

  it('degrades to the native loop when the selected engine is not installed', async () => {
    const { dispatch } = host()

    const result = await dispatch.open(base)

    expect(result).toEqual({ kind: 'native', reason: 'rule', degradedFrom: 'kimi' })
  })

  it('honours an explicit session-level engine', async () => {
    const { dispatch, registry } = host()
    const claude = engine('claude', 'anthropic')
    registry.register(claude.provider)

    const result = await dispatch.open({ ...base, harness: 'claude' })

    expect(result).toMatchObject({ kind: 'harness', harness: 'claude', reason: 'override' })
  })

  it('passes the endpoint, credential, environment, and permission through', async () => {
    const { dispatch, registry } = host()
    const kimi = engine('kimi', 'moonshot')
    registry.register(kimi.provider)

    await dispatch.open({
      ...base,
      baseUrl: 'https://relay.example.com/v1',
      apiKey: 'sk-test',
      env: { KIMI_HOME: '/data/kimi' },
      permission: 'auto',
    })

    expect(kimi.recording.requests[0]).toEqual({
      sessionId: 's-1',
      cwd: '/workspace',
      provider: 'relay',
      model: 'kimi-k2',
      baseUrl: 'https://relay.example.com/v1',
      apiKey: 'sk-test',
      env: { KIMI_HOME: '/data/kimi' },
      permission: 'auto',
    })
  })

  it('propagates a failed engine start instead of silently staying native', async () => {
    const { dispatch, registry } = host()
    registry.register({
      id: 'kimi',
      family: 'moonshot',
      capabilities,
      start: () => Promise.reject(new Error('kimi: command not found')),
    })

    await expect(dispatch.open(base)).rejects.toThrow(/command not found/u)
  })
})
