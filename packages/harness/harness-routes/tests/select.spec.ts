import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@tarness/cordis'
import { HarnessRegistry } from '@tarness/dsh-harness'
import type {
  HarnessCapabilities,
  HarnessProvider,
  HarnessStartRequest,
} from '@tarness/dsh-harness'
import { HarnessRoutes } from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.fiber.dispose()
})

const capabilities: HarnessCapabilities = {
  streaming: true,
  toolEvents: false,
  permission: 'none',
  resume: false,
  usage: false,
  modelOverride: true,
  mcp: false,
}

function engine(id: string, family: string): HarnessProvider {
  return {
    id,
    family,
    capabilities,
    start: (_request: HarnessStartRequest) => Promise.reject(new Error('not started in routing tests')),
  }
}

function host(): { ctx: Context; routes: HarnessRoutes; registry: HarnessRegistry } {
  const ctx = new Context()
  contexts.push(ctx)
  const registry = new HarnessRegistry(ctx)
  const routes = new HarnessRoutes(ctx)
  return { ctx, routes, registry }
}

describe('harness selection', () => {
  it('starts the routed engine when it is registered and capable', async () => {
    const { routes, registry } = host()
    registry.register(engine('kimi', 'moonshot'))

    const selection = await routes.select({ provider: 'relay', model: 'kimi-k2' })

    expect(selection).toEqual({
      decision: { harness: 'kimi', reason: 'rule', available: true, effective: 'kimi' },
      harness: 'kimi',
      degraded: false,
      rejected: [],
    })
  })

  it('degrades to the native loop when the routed engine is not installed', async () => {
    const { routes, registry } = host()
    registry.register(engine('native', 'native'))

    const selection = await routes.select({ provider: 'relay', model: 'kimi-k2' })

    expect(selection.harness).toBe('native')
    expect(selection.degraded).toBe(true)
    expect(selection.rejected).toEqual([{ harness: 'kimi', reason: 'missing' }])
  })

  it('rejects an installed engine the probe measured as unable to serve', async () => {
    const { routes, registry } = host()
    registry.register(engine('codex', 'openai'))
    registry.register(engine('opencode', 'opencode'))
    const canServe = vi.fn((harness: string) => harness !== 'codex')

    const selection = await routes.select(
      { provider: 'relay', model: 'gpt-5-codex' },
      { canServe, prefer: ['opencode'] },
    )

    expect(selection.harness).toBe('opencode')
    expect(selection.degraded).toBe(true)
    expect(selection.rejected).toEqual([{ harness: 'codex', reason: 'incapable' }])
    expect(canServe).toHaveBeenCalledWith('codex')
  })

  it('accepts an asynchronous capability predicate', async () => {
    const { routes, registry } = host()
    registry.register(engine('kimi', 'moonshot'))
    registry.register(engine('native', 'native'))

    const selection = await routes.select(
      { provider: 'relay', model: 'kimi-k2' },
      { canServe: async (harness: string) => harness === 'native' },
    )

    expect(selection.harness).toBe('native')
    expect(selection.rejected).toEqual([{ harness: 'kimi', reason: 'incapable' }])
  })

  it('does not ask whether an unregistered engine can serve', async () => {
    const { routes, registry } = host()
    registry.register(engine('native', 'native'))
    const canServe = vi.fn(() => true)

    await routes.select({ provider: 'relay', model: 'kimi-k2' }, { canServe })

    expect(canServe).not.toHaveBeenCalledWith('kimi')
    expect(canServe).toHaveBeenCalledWith('native')
  })

  it('follows the preference list when several engines could serve', async () => {
    const { routes, registry } = host()
    registry.register(engine('native', 'native'))
    registry.register(engine('minimax', 'minimax'))
    registry.register(engine('opencode', 'opencode'))
    // The relay serves Chat Completions without an event stream: MiniMax needs
    // streaming, OpenCode does not, and the native loop always works.
    const canServe = vi.fn((harness: string) => harness !== 'minimax')

    const selection = await routes.select(
      { provider: 'relay', model: 'MiniMax-M2' },
      { canServe, prefer: ['minimax', 'opencode', 'native'] },
    )

    expect(selection.harness).toBe('opencode')
    expect(selection.rejected).toEqual([{ harness: 'minimax', reason: 'incapable' }])
  })

  it('reports no engine when nothing registered can serve', async () => {
    const { routes } = host()

    const selection = await routes.select({ provider: 'relay', model: 'kimi-k2' })

    expect(selection.harness).toBeUndefined()
    expect(selection.degraded).toBe(true)
    expect(selection.rejected).toEqual([{ harness: 'kimi', reason: 'missing' }])
  })

  it('only consults unlisted engines when a capability predicate is supplied', async () => {
    const { routes, registry } = host()
    registry.register(engine('opencode', 'opencode'))

    const withoutProbe = await routes.select({ provider: 'relay', model: 'kimi-k2' })
    const withProbe = await routes.select(
      { provider: 'relay', model: 'kimi-k2' },
      { canServe: () => true },
    )

    expect(withoutProbe.harness).toBeUndefined()
    expect(withProbe.harness).toBe('opencode')
    expect(withProbe.rejected).toEqual([{ harness: 'kimi', reason: 'missing' }])
  })
})
