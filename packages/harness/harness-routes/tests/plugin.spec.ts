import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@tarness/cordis'
import { HarnessRegistry } from '@tarness/dsh-harness'

// Vendor schemastery ships declarations in this checkout, so a value import of
// it reaches cosmokit's absent runtime entry. The stub covers the chainable
// surface the Config schema is built from.
const schemaNode: Record<string, unknown> = {}
schemaNode.default = () => schemaNode
schemaNode.required = () => schemaNode
const field = () => schemaNode

vi.mock('@tarness/schemastery', () => ({
  default: {
    object: field,
    string: field,
    number: field,
    array: field,
    dict: field,
    union: field,
  },
}))

const { apply } = await import('../src/plugin.ts')
const { HarnessRoutes } = await import('../src/routes.ts')

const contexts: Context[] = []
afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.fiber.dispose()
})

function host(): Context {
  const ctx = new Context()
  contexts.push(ctx)
  new HarnessRegistry(ctx)
  return ctx
}

function service(ctx: Context): InstanceType<typeof HarnessRoutes> {
  return (ctx as unknown as { harnessRoutes: InstanceType<typeof HarnessRoutes> }).harnessRoutes
}

describe('harness routes plugin', () => {
  it('installs the service under the configured fallback', () => {
    const ctx = host()
    apply(ctx, { fallback: 'claude', rules: [], catalog: [] })
    expect(service(ctx).resolve({ provider: 'relay', model: 'unknown-model' })).toMatchObject({
      harness: 'claude',
      reason: 'fallback',
    })
  })

  it('lets a configured rule win over the built-in brand rules', () => {
    const ctx = host()
    apply(ctx, {
      fallback: 'native',
      rules: [{ provider: '', modelPrefix: 'kimi', harness: 'native' }],
      catalog: [],
    })
    expect(service(ctx).resolve({ provider: 'relay', model: 'kimi-k2' })).toMatchObject({
      harness: 'native',
      reason: 'rule',
    })
  })

  it('honours configured aliases', () => {
    const ctx = host()
    apply(ctx, {
      fallback: 'native',
      rules: [],
      catalog: [{ provider: 'relay', model: 'k2', harness: 'kimi', aliases: ['k2-turbo'] }],
    })
    expect(service(ctx).resolve({ provider: 'relay', model: 'k2-turbo' })).toMatchObject({
      harness: 'kimi',
      reason: 'catalog',
    })
  })

  it('refuses a rule that constrains nothing', () => {
    const ctx = host()
    expect(() => {
      apply(ctx, {
        fallback: 'native',
        rules: [{ provider: '', modelPrefix: '', harness: 'kimi' }],
        catalog: [],
      })
    }).toThrow(/provider or a modelPrefix/u)
  })
})
