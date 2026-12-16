import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@tarness/cordis'
import { HarnessError, HarnessRegistry } from '@tarness/dsh-harness'
import { HarnessRoutes } from '@tarness/dsh-harness-routes'
import { NATIVE_HARNESS_ID, NativeHarness } from '../src/index.ts'
import { apply } from '../src/plugin.ts'

const contexts: Context[] = []
afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.fiber.dispose()
})

describe('NativeHarness', () => {
  it('registers under the native id and the native family with no external capabilities', () => {
    const harness = new NativeHarness()

    expect(harness.id).toBe(NATIVE_HARNESS_ID)
    expect(harness.family).toBe('native')
    expect(harness.capabilities).toEqual({
      streaming: false,
      toolEvents: false,
      permission: 'none',
      resume: false,
      usage: false,
      modelOverride: false,
      mcp: false,
    })
  })

  it('refuses to start a session because the native loop runs inside the host', async () => {
    const harness = new NativeHarness()

    const started = harness.start({ sessionId: 's-1', cwd: '/w', provider: 'relay', model: 'm' })

    await expect(started).rejects.toBeInstanceOf(HarnessError)
    await expect(harness.start({ sessionId: 's-1', cwd: '/w', provider: 'relay', model: 'm' }))
      .rejects.toMatchObject({ code: 'unsupported-capability' })
  })

  it('lets routing treat the native loop as the installed floor', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const registry = new HarnessRegistry(ctx)
    registry.register(new NativeHarness())
    const routes = new HarnessRoutes(ctx)

    expect(routes.resolve({ provider: 'relay', model: 'gpt-4o' })).toMatchObject({
      harness: 'native',
      available: true,
      effective: 'native',
      reason: 'fallback',
    })
    expect(routes.resolve({ provider: 'relay', model: 'kimi-k2' })).toMatchObject({
      harness: 'kimi',
      available: false,
      effective: 'native',
      degradedFrom: 'kimi',
    })
  })

  it('is still refused for an interactive permission request by the registry capability gate', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const registry = new HarnessRegistry(ctx)
    registry.register(new NativeHarness())

    await expect(registry.start('native', {
      sessionId: 's-1',
      cwd: '/w',
      provider: 'relay',
      model: 'm',
      permission: 'ask',
    })).rejects.toMatchObject({ code: 'unsupported-capability' })
  })
})

describe('harness-native plugin', () => {
  it('publishes the native driver into the harness registry', () => {
    const ctx = new Context()
    contexts.push(ctx)
    const registry = new HarnessRegistry(ctx)

    apply(ctx)

    expect(registry.get('native')).toBeInstanceOf(NativeHarness)
    expect(registry.list().map(provider => provider.id)).toEqual(['native'])
  })
})
