import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@tarness/cordis'
import { HarnessRegistry } from '@tarness/dsh-harness'
import type { HarnessCapabilities, HarnessProvider, HarnessSession } from '@tarness/dsh-harness'
import * as plugin from '../src/plugin.ts'

const contexts: Context[] = []
afterEach(async () => {
  while (contexts.length > 0) {
    const ctx = contexts.pop()!
    try {
      await ctx.fiber.dispose()
    } catch {
      // already disposed by the test itself
    }
  }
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

function provider(onDispose: () => void): HarnessProvider {
  return {
    id: 'kimi',
    family: 'acp',
    capabilities,
    start: () => {
      const session: HarnessSession = {
        events: {
          async* [Symbol.asyncIterator]() {
            await Promise.resolve()
            yield { type: 'done', reason: 'completed' } as const
          },
        },
        send: () => Promise.resolve(),
        cancel: () => Promise.resolve(),
        dispose: () => {
          onDispose()
          return Promise.resolve()
        },
      }
      return Promise.resolve(session)
    },
  }
}

describe('harness-session-registry plugin', () => {
  it('mounts the service on the host context', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(HarnessRegistry)
    await ctx.plugin(plugin)

    expect(ctx.harnessSessions).toBeDefined()
  })

  it('releases every binding when the fiber unloads', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(HarnessRegistry)
    let disposes = 0
    ctx.harnesses.register(provider(() => {
      disposes += 1
    }))
    await ctx.plugin(plugin)

    await ctx.harnessSessions.bind({ sessionId: 's1', harness: 'kimi', model: 'kimi-k2', cwd: '/tmp', provider: 'moonshot' })
    expect(ctx.harnessSessions.list()).toHaveLength(1)

    await ctx.fiber.dispose()
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(disposes).toBe(1)
  })
})
