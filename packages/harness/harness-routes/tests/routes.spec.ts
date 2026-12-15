import { afterEach, describe, expect, it } from 'vitest'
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

describe('harness routes', () => {
  it('routes a branded model id to its engine', () => {
    const { routes } = host()
    expect(routes.resolve({ provider: 'relay', model: 'kimi-k2' })).toEqual({
      harness: 'kimi',
      reason: 'rule',
      available: false,
      effective: 'kimi',
    })
  })

  it('matches both published spellings of a vendor prefix', () => {
    const { routes } = host()
    expect(routes.resolve({ provider: 'relay', model: 'MiniMax-M2' }).harness).toBe('minimax')
    expect(routes.resolve({ provider: 'relay', model: 'minimax-m2' }).harness).toBe('minimax')
  })

  it('routes product lines that carry their own loop', () => {
    const { routes } = host()
    expect(routes.resolve({ provider: 'relay', model: 'gpt-5-codex' }).harness).toBe('codex')
    expect(routes.resolve({ provider: 'relay', model: 'claude-sonnet-4' }).harness).toBe('claude')
    expect(routes.resolve({ provider: 'relay', model: 'opencode-alpha' }).harness).toBe('opencode')
  })

  it('keeps a generic compatible model on the native loop', () => {
    const { routes } = host()
    expect(routes.resolve({ provider: 'relay', model: 'gpt-4o' })).toEqual({
      harness: 'native',
      reason: 'fallback',
      available: false,
      effective: 'native',
    })
  })

  it('prefers the model brand over a mixed relay route name', () => {
    const { routes } = host()
    expect(routes.resolve({ provider: 'kimi', model: 'gpt-5-codex' }).harness).toBe('codex')
  })

  it('falls back to the route name when the model carries no brand', () => {
    const { routes } = host()
    expect(routes.resolve({ provider: 'moonshot', model: 'mystery-large' })).toMatchObject({
      harness: 'kimi',
      reason: 'rule',
    })
  })

  it('honours a declared model before any rule', () => {
    const { routes } = host()
    routes.register({ provider: 'relay', model: 'kimi-k2', harness: 'native' })
    expect(routes.resolve({ provider: 'relay', model: 'kimi-k2' })).toMatchObject({
      harness: 'native',
      reason: 'catalog',
    })
  })

  it('honours declared aliases for relay spellings', () => {
    const { routes } = host()
    routes.register({ provider: 'relay', model: 'kimi-k2', harness: 'kimi', aliases: ['kimi-k2-0905'] })
    expect(routes.resolve({ provider: 'relay', model: 'kimi-k2-0905' })).toMatchObject({
      harness: 'kimi',
      reason: 'catalog',
    })
  })

  it('lets a user rule override the built-in brand rule', () => {
    const { routes } = host()
    routes.addRule({ modelPrefix: 'kimi', harness: 'native' })
    expect(routes.resolve({ provider: 'relay', model: 'kimi-k2' }).harness).toBe('native')
  })

  it('lets a session override win over everything', () => {
    const { routes } = host()
    routes.register({ provider: 'relay', model: 'kimi-k2', harness: 'kimi' })
    expect(routes.resolve({ provider: 'relay', model: 'kimi-k2', sessionHarness: 'claude' })).toMatchObject({
      harness: 'claude',
      reason: 'override',
    })
  })

  it('reports a selected engine that is not installed', () => {
    const { routes } = host()
    const decision = routes.resolve({ provider: 'relay', model: 'kimi-k2' })
    expect(decision.available).toBe(false)
    expect(decision.effective).toBe('kimi')
  })

  it('degrades to a registered engine when the selected one is missing', () => {
    const { routes, registry } = host()
    registry.register(engine('native', 'tarness'))
    const decision = routes.resolve({ provider: 'relay', model: 'kimi-k2' })
    expect(decision).toEqual({
      harness: 'kimi',
      reason: 'rule',
      available: false,
      effective: 'native',
      degradedFrom: 'kimi',
    })
  })

  it('reports availability once the selected engine is registered', () => {
    const { routes, registry } = host()
    registry.register(engine('native', 'tarness'))
    registry.register(engine('kimi', 'moonshot'))
    expect(routes.resolve({ provider: 'relay', model: 'kimi-k2' })).toEqual({
      harness: 'kimi',
      reason: 'rule',
      available: true,
      effective: 'kimi',
    })
  })

  it('keeps a declared fallback when native is absent', () => {
    const { routes, registry } = host()
    registry.register(engine('claude', 'anthropic'))
    routes.setFallback('claude')
    const decision = routes.resolve({ provider: 'relay', model: 'unknown-model' })
    expect(decision).toMatchObject({ harness: 'claude', reason: 'fallback', available: true })
  })

  it('lists every harness the table can produce', () => {
    const { routes } = host()
    routes.register({ provider: 'relay', model: 'custom', harness: 'acp-custom' })
    const ids = routes.candidates()
    expect(ids).toContain('acp-custom')
    expect(ids).toContain('kimi')
    expect(ids).toContain('native')
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('removes exactly the declaration a disposer owns', () => {
    const { routes } = host()
    const first = routes.register({ provider: 'relay', model: 'kimi-k2', harness: 'kimi' })
    routes.register({ provider: 'relay', model: 'kimi-k2', harness: 'native' })
    first()
    expect(routes.resolve({ provider: 'relay', model: 'kimi-k2' }).harness).toBe('native')
    expect(routes.describe().catalog).toHaveLength(1)
  })

  it('drops a user rule when its disposer runs', () => {
    const { routes } = host()
    const dispose = routes.addRule({ modelPrefix: 'kimi', harness: 'native' })
    dispose()
    expect(routes.resolve({ provider: 'relay', model: 'kimi-k2' }).harness).toBe('kimi')
    expect(routes.describe().rules.length).toBeGreaterThan(10)
  })
})
