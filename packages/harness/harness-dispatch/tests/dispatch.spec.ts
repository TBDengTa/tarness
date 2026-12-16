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
import type { HarnessDispatchOptions } from '../src/index.ts'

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

function host(options: HarnessDispatchOptions = {}): { ctx: Context; dispatch: HarnessDispatch; registry: HarnessRegistry } {
  const ctx = new Context()
  contexts.push(ctx)
  const registry = new HarnessRegistry(ctx)
  new HarnessRoutes(ctx)
  const dispatch = new HarnessDispatch(ctx, options)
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

    expect(result).toEqual({
      kind: 'native',
      reason: 'rule',
      degradedFrom: 'kimi',
      rejected: [{ harness: 'kimi', reason: 'missing' }],
    })
  })

  it('honours an explicit session-level engine', async () => {
    const { dispatch, registry } = host()
    const claude = engine('claude', 'anthropic')
    registry.register(claude.provider)

    const result = await dispatch.open({ ...base, harness: 'claude' })

    expect(result).toMatchObject({ kind: 'harness', harness: 'claude', reason: 'override' })
  })

  it('passes the endpoint, credential, environment, and permission through', async () => {
    // The probe is stubbed offline: this test is about what reaches the
    // engine, and a real gateway lookup would make it depend on the network.
    const offline: typeof fetch = () => Promise.reject(new Error('offline'))
    const { dispatch, registry } = host({ probeDeps: { fetch: offline } })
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

/** What a fake gateway answers; a missing key means 404. */
interface GatewayAnswers {
  models?: boolean
  /** `sse` answers with an event stream, `json` with a plain JSON body. */
  chat?: 'sse' | 'json'
  responses?: boolean
}

function gateway(answers: GatewayAnswers): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = []
  const fake: typeof fetch = (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push(url)
    if (url.endsWith('/models')) {
      return Promise.resolve(new Response('{}', { status: answers.models === true ? 200 : 404 }))
    }
    if (url.endsWith('/chat/completions')) {
      if (answers.chat === 'sse') {
        return Promise.resolve(new Response('data: {}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } }))
      }
      if (answers.chat === 'json') {
        return Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))
      }
      return Promise.resolve(new Response('{}', { status: 404 }))
    }
    if (url.endsWith('/responses')) {
      return Promise.resolve(new Response('{}', { status: answers.responses === true ? 200 : 404 }))
    }
    return Promise.resolve(new Response('{}', { status: 404 }))
  }
  return { fetch: fake, calls }
}

describe('harness dispatch endpoint probe', () => {
  it('rejects a routed engine the gateway cannot drive and degrades to native', async () => {
    const gw = gateway({ models: true })
    const { dispatch, registry } = host({ probeDeps: { fetch: gw.fetch } })
    const kimi = engine('kimi', 'moonshot')
    registry.register(kimi.provider)

    const result = await dispatch.open({ ...base, baseUrl: 'https://relay.test/v1', apiKey: 'sk-test' })
    await dispatch.open({ ...base, baseUrl: 'https://relay.test/v1', apiKey: 'sk-test' })

    expect(result).toMatchObject({
      kind: 'native',
      reason: 'rule',
      degradedFrom: 'kimi',
      rejected: [{ harness: 'kimi', reason: 'incapable' }],
      probe: {
        capabilities: { models: true, chat: false, stream: false, tools: false, responses: false },
        recommended: [],
        unreachable: false,
      },
    })
    expect(kimi.recording.requests).toHaveLength(0)
    // The second open reused the cached measurement instead of probing again.
    expect(gw.calls).toHaveLength(3)
  })

  it('follows the probe preference order when the routed engine is missing', async () => {
    const gw = gateway({ models: true, chat: 'sse', responses: true })
    const { dispatch, registry } = host({ probeDeps: { fetch: gw.fetch } })
    const opencode = engine('opencode', 'opencode')
    registry.register(opencode.provider)

    const result = await dispatch.open({
      sessionId: 's-2',
      cwd: '/workspace',
      provider: 'relay',
      model: 'gpt-5-codex',
      baseUrl: 'https://relay.test/v1',
      apiKey: 'sk-test',
    })

    expect(result).toMatchObject({
      kind: 'harness',
      harness: 'opencode',
      reason: 'rule',
      degradedFrom: 'codex',
      rejected: [
        { harness: 'codex', reason: 'missing' },
        { harness: 'kimi', reason: 'missing' },
        { harness: 'minimax', reason: 'missing' },
      ],
      probe: {
        capabilities: { models: true, chat: true, stream: true, tools: true, responses: true },
        recommended: ['codex', 'kimi', 'minimax', 'opencode', 'native'],
        unreachable: false,
      },
    })
    expect(opencode.recording.requests).toEqual([{
      sessionId: 's-2',
      cwd: '/workspace',
      provider: 'relay',
      model: 'gpt-5-codex',
      baseUrl: 'https://relay.test/v1',
      apiKey: 'sk-test',
    }])
  })

  it('does not block on an unreachable endpoint and keeps the registration-only selection', async () => {
    let probes = 0
    const offline: typeof fetch = () => {
      probes += 1
      return Promise.reject(new Error('connect ECONNREFUSED'))
    }
    const { dispatch, registry } = host({ probeDeps: { fetch: offline } })
    const kimi = engine('kimi', 'moonshot')
    registry.register(kimi.provider)

    const result = await dispatch.open({ ...base, baseUrl: 'https://relay.test/v1', apiKey: 'sk-test' })

    expect(probes).toBeGreaterThan(0)
    expect(result).toMatchObject({
      kind: 'harness',
      harness: 'kimi',
      probe: {
        capabilities: { models: false, chat: false, stream: false, tools: false, responses: false },
        unreachable: true,
      },
    })
    expect(result).not.toHaveProperty('degradedFrom')
    expect(result).not.toHaveProperty('rejected')
    expect(kimi.recording.requests).toHaveLength(1)
  })

  it('skips probing entirely when the request names no endpoint', async () => {
    const gw = gateway({ models: true, chat: 'sse' })
    const { dispatch, registry } = host({ probeDeps: { fetch: gw.fetch } })
    registry.register(engine('kimi', 'moonshot').provider)

    const result = await dispatch.open(base)

    expect(gw.calls).toHaveLength(0)
    expect(result).not.toHaveProperty('probe')
  })

  it('does not probe when routing already lands on the native loop', async () => {
    const gw = gateway({ models: true, chat: 'sse', responses: true })
    const { dispatch, registry } = host({ probeDeps: { fetch: gw.fetch } })
    registry.register(engine('kimi', 'moonshot').provider)

    const result = await dispatch.open({ ...base, model: 'gpt-4o', baseUrl: 'https://relay.test/v1' })

    expect(gw.calls).toHaveLength(0)
    expect(result).toMatchObject({ kind: 'native', reason: 'fallback' })
  })

  it('remembers the latest dispatch status for status surfaces', async () => {
    const offline: typeof fetch = () => Promise.reject(new Error('connect ECONNREFUSED'))
    const { dispatch } = host({ probeDeps: { fetch: offline } })

    expect(dispatch.status('s-1')).toBeUndefined()
    await dispatch.open({ ...base, baseUrl: 'https://relay.test/v1', apiKey: 'sk-test' })

    expect(dispatch.status('s-1')).toMatchObject({
      harness: 'native',
      requested: 'kimi',
      reason: 'rule',
      degradedFrom: 'kimi',
      rejected: [{ harness: 'kimi', reason: 'missing' }],
      probe: { unreachable: true },
    })
    expect(dispatch.status('s-1')?.at).toEqual(expect.any(Number))
    expect(dispatch.status('s-other')).toBeUndefined()
  })
})
