import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@tarness/cordis'
import type { HarnessProvider } from '@tarness/dsh-harness'
import type { SubprocessSpawnSpec } from '@tarness/dsh-subprocess'

// Vendor schemastery is published as declarations in this checkout, so a value
// import of it reaches cosmokit's absent runtime entry. The stub covers exactly
// the chainable surface the Config schema is built from.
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

const { apply } = await import('../src/index.ts')
type Config = import('../src/index.ts').Config

interface FakeHost {
  ctx: Context
  registrations: HarnessProvider[]
  spawnSpecs: SubprocessSpawnSpec[]
  terminations: { count: number }
}

function fakeHost(answers: (method: string, id: number) => unknown): FakeHost {
  const registrations: HarnessProvider[] = []
  const spawnSpecs: SubprocessSpawnSpec[] = []
  const terminations = { count: 0 }

  const ctx = {
    harnesses: {
      register(provider: HarnessProvider): () => void {
        registrations.push(provider)
        return () => {}
      },
    },
    subprocess: {
      spawn(spec: SubprocessSpawnSpec) {
        spawnSpecs.push(spec)
        const stdin = new PassThrough()
        const stdout = new PassThrough()
        stdin.on('data', (chunk: Buffer) => {
          for (const line of chunk.toString('utf8').split('\n')) {
            if (line.trim().length === 0) continue
            const message = JSON.parse(line) as { id?: number; method?: string }
            if (message.id === undefined || message.method === undefined) continue
            const result = answers(message.method, message.id)
            if (result !== undefined) {
              stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`)
            } else {
              // An engine that never answers looks, to the transport, like one
              // that exited: the stream ends and pending requests reject.
              setTimeout(() => { stdout.end() }, 0)
            }
          }
        })
        return {
          stdin,
          stdout,
          stderr: new PassThrough(),
          terminate: () => { terminations.count += 1 },
        }
      },
    },
    effect(fn: () => () => void): void {
      fn()
    },
  } as unknown as Context

  return { ctx, registrations, spawnSpecs, terminations }
}

const config: Config = {
  providerName: 'kimi',
  family: 'moonshot',
  command: 'kimi',
  args: ['acp'],
  permission: 'never',
  env: { KIMI_HOME: '/data/engines/kimi/relay' },
  graceMs: 5_000,
}

describe('harness-acp plugin', () => {
  it('publishes one provider under the configured name', () => {
    const host = fakeHost(() => undefined)
    apply(host.ctx, config)

    expect(host.registrations).toHaveLength(1)
    const provider = host.registrations[0]
    expect(provider?.id).toBe('kimi')
    expect(provider?.family).toBe('moonshot')
    expect(provider?.capabilities.streaming).toBe(true)
  })

  it('spawns the configured command through the subprocess seam', async () => {
    const host = fakeHost((method) => {
      if (method === 'initialize') return {}
      if (method === 'session/new') return { sessionId: 'acp-1' }
      return undefined
    })
    apply(host.ctx, config)

    const session = await host.registrations[0]!.start({
      sessionId: 's-1',
      cwd: '/workspace',
      provider: 'relay',
      model: 'kimi-k2',
    })

    const spec = host.spawnSpecs[0]
    expect(spec?.argv).toEqual(['kimi', 'acp'])
    expect(spec?.cwd).toBe('/workspace')
    expect(spec?.stdio).toEqual({ stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
    expect(spec?.graceMs).toBe(5_000)
    expect(spec?.env).toEqual({ KIMI_HOME: '/data/engines/kimi/relay' })
    await session.dispose()
  })

  it('merges the per-session environment over the configured one', async () => {
    const host = fakeHost((method) => {
      if (method === 'initialize') return {}
      if (method === 'session/new') return { sessionId: 'acp-1' }
      return undefined
    })
    apply(host.ctx, config)

    const session = await host.registrations[0]!.start({
      sessionId: 's-1',
      cwd: '/w',
      provider: 'relay',
      model: 'kimi-k2',
      env: { TARNESS_ENGINE_KEY: 'sk-test' },
    })

    expect(host.spawnSpecs[0]?.env).toEqual({
      KIMI_HOME: '/data/engines/kimi/relay',
      TARNESS_ENGINE_KEY: 'sk-test',
    })
    await session.dispose()
  })

  it('terminates the managed range when the engine never answers', async () => {
    const host = fakeHost(() => undefined)
    apply(host.ctx, config)

    await expect(host.registrations[0]!.start({
      sessionId: 's-1',
      cwd: '/w',
      provider: 'relay',
      model: 'kimi-k2',
    })).rejects.toThrow(/ended|closed/u)
    expect(host.terminations.count).toBe(1)
  })
})
