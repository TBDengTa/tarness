import { describe, expect, it } from 'vitest'
import { Context } from '@tarness/cordis'
import * as registryPlugin from '../../harness/src/plugin.ts'
import { HarnessDispatch } from '../src/index.ts'
import * as plugin from '../src/plugin.ts'

describe('harness dispatch plugin', () => {
  it('publishes ctx.harnessDispatch when the registry is present', async () => {
    const ctx = new Context()
    registryPlugin.apply(ctx)
    plugin.apply(ctx)

    expect(ctx.harnessDispatch).toBeInstanceOf(HarnessDispatch)
    await ctx.fiber.dispose()
  })
})
