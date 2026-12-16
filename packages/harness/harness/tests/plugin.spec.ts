import { describe, expect, it } from 'vitest'
import { Context } from '@tarness/cordis'
import { HarnessRegistry } from '../src/index.ts'
import * as plugin from '../src/plugin.ts'

describe('harness registry plugin', () => {
  it('publishes ctx.harnesses and disposes it with the fiber', async () => {
    const ctx = new Context()
    plugin.apply(ctx)

    expect(ctx.harnesses).toBeInstanceOf(HarnessRegistry)
    await ctx.fiber.dispose()
  })
})
