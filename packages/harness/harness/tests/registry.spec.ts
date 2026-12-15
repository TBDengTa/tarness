import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@tarness/cordis'
import { HarnessError, HarnessRegistry } from '../src/index.ts'
import type {
  HarnessCapabilities,
  HarnessEvent,
  HarnessProvider,
  HarnessSession,
  HarnessStartRequest,
} from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.fiber.dispose()
})

const defaultCapabilities: HarnessCapabilities = {
  streaming: true,
  toolEvents: true,
  permission: 'auto',
  resume: true,
  usage: true,
  modelOverride: true,
  mcp: true,
}

function fakeSession(): HarnessSession {
  const events: HarnessEvent[] = []
  return {
    events: (async function* generate(): AsyncGenerator<HarnessEvent> {
      for (const event of events) yield event
    })(),
    send: async () => {},
    cancel: async () => {},
    dispose: async () => {},
  }
}

function fakeProvider(
  id: string,
  overrides: Partial<HarnessCapabilities> = {},
  family = 'test',
): HarnessProvider & { startMock: ReturnType<typeof vi.fn> } {
  const startMock = vi.fn(async (_request: HarnessStartRequest) => fakeSession())
  return {
    id,
    family,
    capabilities: { ...defaultCapabilities, ...overrides },
    start: startMock,
    startMock,
  }
}

function request(overrides: Partial<HarnessStartRequest> = {}): HarnessStartRequest {
  return {
    sessionId: 'session-1',
    cwd: '/workspace',
    provider: 'relay',
    model: 'kimi-k2',
    ...overrides,
  }
}

async function fixture(): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(HarnessRegistry)
  return ctx
}

describe('HarnessRegistry', () => {
  it('publishes a provider under its id', async () => {
    const ctx = await fixture()
    const provider = fakeProvider('kimi')

    const dispose = ctx.harnesses.register(provider)

    expect(ctx.harnesses.get('kimi')).toBe(provider)
    expect(ctx.harnesses.list()).toEqual([provider])
    dispose()
  })

  it('rejects a duplicate id', async () => {
    const ctx = await fixture()
    ctx.harnesses.register(fakeProvider('kimi'))

    expect(() => ctx.harnesses.register(fakeProvider('kimi')))
      .toThrow(new HarnessError('harness "kimi" is already registered', 'duplicate-harness'))
  })

  it('removes exactly the registration it created', async () => {
    const ctx = await fixture()
    const first = fakeProvider('kimi')
    const second = fakeProvider('kimi')

    const disposeFirst = ctx.harnesses.register(first)
    disposeFirst()
    expect(ctx.harnesses.get('kimi')).toBeUndefined()

    const disposeSecond = ctx.harnesses.register(second)
    disposeFirst()
    expect(ctx.harnesses.get('kimi')).toBe(second)
    disposeSecond()
  })

  it('groups providers by family in registration order', async () => {
    const ctx = await fixture()
    ctx.harnesses.register(fakeProvider('kimi', {}, 'moonshot'))
    ctx.harnesses.register(fakeProvider('kimi-legacy', {}, 'moonshot'))
    ctx.harnesses.register(fakeProvider('codex', {}, 'openai'))

    expect([...ctx.harnesses.families()]).toEqual([
      ['moonshot', ['kimi', 'kimi-legacy']],
      ['openai', ['codex']],
    ])
  })

  it('refuses to start an unknown harness', async () => {
    const ctx = await fixture()

    await expect(ctx.harnesses.start('ghost', request()))
      .rejects.toThrow(new HarnessError('harness "ghost" is not registered', 'unknown-harness'))
  })

  it('refuses an interactive permission request on an engine without it', async () => {
    const ctx = await fixture()
    ctx.harnesses.register(fakeProvider('codex', { permission: 'none' }))

    await expect(ctx.harnesses.start('codex', request({ permission: 'ask' })))
      .rejects.toThrow(/cannot raise interactive permission requests/u)
  })

  it('starts a fixed-model engine instead of refusing it', async () => {
    // `model` is mandatory on every request, so treating `modelOverride: false`
    // as a refusal would make such an engine impossible to start at all.
    const ctx = await fixture()
    const provider = fakeProvider('native', { modelOverride: false })
    ctx.harnesses.register(provider)

    await ctx.harnesses.start('native', request())

    expect(provider.startMock).toHaveBeenCalledTimes(1)
  })

  it('refuses a resume on an engine without resume support', async () => {
    const ctx = await fixture()
    ctx.harnesses.register(fakeProvider('opencode', { resume: false }))

    await expect(ctx.harnesses.start('opencode', request({ resumeSessionId: 'old' })))
      .rejects.toThrow(/cannot resume an existing conversation/u)
  })

  it('starts a session and forwards the request unchanged', async () => {
    const ctx = await fixture()
    const provider = fakeProvider('kimi')
    ctx.harnesses.register(provider)
    const payload = request({ baseUrl: 'https://relay.example.com/v1', apiKey: 'sk-test' })

    const session = await ctx.harnesses.start('kimi', payload)

    expect(provider.startMock).toHaveBeenCalledWith(payload)
    expect(session).toBeDefined()
    await session.dispose()
  })

  it('emits registration and removal events', async () => {
    const ctx = await fixture()
    const registered = vi.fn()
    const removed = vi.fn()
    ctx.on('harness/registered', registered)
    ctx.on('harness/removed', removed)

    const provider = fakeProvider('kimi')
    const dispose = ctx.harnesses.register(provider)
    dispose()

    expect(registered).toHaveBeenCalledWith(provider)
    expect(removed).toHaveBeenCalledWith('kimi')
  })
})
