import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@tarness/cordis'
import LlmRuntime from '@tarness/dsh-llm'
import { HarnessRegistry } from '@tarness/dsh-harness'
import type { HarnessCapabilities, HarnessProvider, HarnessStartRequest } from '@tarness/dsh-harness'
import { HarnessRoutes } from '@tarness/dsh-harness-routes'
import * as LlmPiAi from '@tarness/dsh-llm-pi-ai'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import { Config, resolveProfiles } from '../src/config.ts'
import type { Options } from '../src/config.ts'
import type { PiAiCatalogModel } from '../src/catalog.ts'
import { catalogModels } from '../src/catalog.ts'

const KEY_ENV = 'PI_HARNESS_TEST_KEY'

beforeEach(() => {
  vi.stubEnv(KEY_ENV, 'test-key')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

/** A route pi-ai ships nothing for: its models are declared outright. */
function declared(models: Record<string, unknown>[]): Options {
  return {
    providers: {
      'acme-gateway': {
        apiKeyEnv: KEY_ENV,
        api: 'openai-completions',
        baseURL: 'https://acme.test/v1',
        models: models as never,
      },
    },
  }
}

/** Parse a scope through the runtime schema, as a configuration write does. */
function parse(models: Record<string, unknown>[]): Options {
  const parsed = Config({ providers: { 'acme-gateway': declared(models).providers!['acme-gateway'] } })
  return { providers: parsed.providers.get() as Options['providers'] }
}

/** The materialized catalog entries of the one declared route. */
function materialized(models: Record<string, unknown>[]): readonly PiAiCatalogModel[] {
  const profile = resolveProfiles(declared(models).providers).get('acme-gateway')
  return profile?.piProvider?.getModels() ?? []
}

describe('model routing declarations', () => {
  it('parses harness and alias from a model entry and keeps them in the catalog', () => {
    const parsed = parse([{ id: 'kimi-k2', harness: 'kimi', alias: ['kimi-k2-latest', 'moonshot-k2'] }])
    const profile = resolveProfiles(parsed.providers).get('acme-gateway')!
    const model: PiAiCatalogModel | undefined = profile.piProvider!.getModels()[0]

    expect(model).toMatchObject({
      id: 'kimi-k2',
      harness: 'kimi',
      alias: ['kimi-k2-latest', 'moonshot-k2'],
    })
  })

  it('leaves an undeclared entry without either field', () => {
    const [model] = materialized([{ id: 'plain-model' }])

    expect(model).toBeDefined()
    expect(model?.harness).toBeUndefined()
    expect(model?.alias).toBeUndefined()
    expect('harness' in model!).toBe(false)
    expect('alias' in model!).toBe(false)
  })

  it('treats an absent alias list as no aliases', () => {
    // schemastery materializes an absent array as `[]`; resolution must read
    // that as "not declared" rather than attach an empty alias list.
    const parsed = parse([{ id: 'kimi-k2', harness: 'kimi' }])
    const profile = resolveProfiles(parsed.providers).get('acme-gateway')!
    const model: PiAiCatalogModel | undefined = profile.piProvider!.getModels()[0]

    expect(model.harness).toBe('kimi')
    expect('alias' in model).toBe(false)
  })

  it('applies declarations written as a model override', () => {
    const id = [...catalogModels('openai').keys()][0]!
    const profile = resolveProfiles({
      openai: {
        apiKeyEnv: KEY_ENV,
        modelOverrides: {
          [id]: { harness: 'codex', alias: ['codex-2026'] },
        },
      },
    }).get('openai')
    const model: PiAiCatalogModel | undefined = profile?.piProvider?.getModels().find(entry => entry.id === id)

    expect(model?.harness).toBe('codex')
    expect(model?.alias).toEqual(['codex-2026'])
  })

  it('rejects an empty harness id and an empty alias entry', () => {
    expect(() => resolveProfiles(declared([{ id: 'm', harness: '' }]).providers)).toThrow(/empty harness/)
    expect(() => resolveProfiles(declared([{ id: 'm', harness: 'kimi', alias: [''] }]).providers))
      .toThrow(/empty alias/)
  })

  it('carries the declaration to the model directory and resolved model info', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, declared([{ id: 'kimi-k2', name: 'Kimi K2', harness: 'kimi', alias: ['kimi-k2-latest'] }]))

    expect(await ctx.llm.listModels('acme-gateway')).toEqual([{
      provider: 'acme-gateway',
      id: 'kimi-k2',
      name: 'Kimi K2',
      inputModalities: ['text'],
      harness: 'kimi',
      alias: ['kimi-k2-latest'],
    }])
    expect(await ctx.llm.resolveModelInfo('acme-gateway', 'kimi-k2')).toMatchObject({
      id: 'kimi-k2',
      harness: 'kimi',
      alias: ['kimi-k2-latest'],
    })
    await ctx.fiber.dispose()
  })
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

describe('model declarations feeding the routing table', () => {
  it('routes a model to the harness its entry declares', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const registry = new HarnessRegistry(ctx)
    registry.register(engine('kimi', 'moonshot'))
    registry.register(engine('native', 'native'))
    new HarnessRoutes(ctx)
    await ctx.plugin(LlmPiAi, declared([{ id: 'custom-model', harness: 'kimi', alias: ['custom-alias'] }]))

    const routes = ctx.get('harnessRoutes') as HarnessRoutes
    expect(routes.resolve({ provider: 'acme-gateway', model: 'custom-model' })).toMatchObject({
      harness: 'kimi',
      reason: 'catalog',
      available: true,
      effective: 'kimi',
    })
    expect(routes.resolve({ provider: 'acme-gateway', model: 'custom-alias' })).toMatchObject({
      harness: 'kimi',
      reason: 'catalog',
    })
    expect(routes.describe().catalog).toEqual([{
      provider: 'acme-gateway',
      model: 'custom-model',
      harness: 'kimi',
      aliases: ['custom-alias'],
    }])
    await ctx.fiber.dispose()
  })

  it('withdraws the declaration when the profiles are reconfigured', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const registry = new HarnessRegistry(ctx)
    registry.register(engine('kimi', 'moonshot'))
    registry.register(engine('native', 'native'))
    new HarnessRoutes(ctx)
    const live = await liveConfig(ctx, LlmPiAi, declared([{ id: 'custom-model', harness: 'kimi' }]))
    const routes = ctx.get('harnessRoutes') as HarnessRoutes
    expect(routes.describe().catalog).toHaveLength(1)

    await live.update({ providers: declared([{ id: 'custom-model' }]).providers })

    expect(routes.describe().catalog).toEqual([])
    await ctx.fiber.dispose()
  })

  it('mounts without a routing table and declares nothing', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, declared([{ id: 'custom-model', harness: 'kimi' }]))

    expect(ctx.get('harnessRoutes')).toBeUndefined()
    await ctx.fiber.dispose()
  })
})
