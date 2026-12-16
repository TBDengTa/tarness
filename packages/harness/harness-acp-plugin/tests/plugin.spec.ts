import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
    boolean: field,
  },
}))

const { apply } = await import('../src/index.ts')
type Config = import('../src/index.ts').Config

interface FakeHost {
  ctx: Context
  registrations: HarnessProvider[]
  spawnSpecs: SubprocessSpawnSpec[]
  terminations: { count: number }
  /** Send one engine-originated request and wait for the client's answer line. */
  request: (method: string, params: unknown) => Promise<unknown>
  /** Prompts the plugin raised on the harness/permission-request waterfall. */
  prompts: unknown[]
}

function fakeHost(
  answers: (method: string, id: number) => unknown,
  answerer?: (prompt: unknown, next: () => Promise<unknown>) => unknown,
): FakeHost {
  const registrations: HarnessProvider[] = []
  const spawnSpecs: SubprocessSpawnSpec[] = []
  const terminations = { count: 0 }
  const prompts: unknown[] = []
  let currentStdin: PassThrough | undefined
  let currentStdout: PassThrough | undefined
  const pending = new Map<number, (result: unknown) => void>()
  let nextRequestId = 1000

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
        currentStdin = stdin
        currentStdout = stdout
        stdin.on('data', (chunk: Buffer) => {
          for (const line of chunk.toString('utf8').split('\n')) {
            if (line.trim().length === 0) continue
            const message = JSON.parse(line) as { id?: number; method?: string; result?: unknown }
            if (message.id === undefined) continue
            // A response to an engine-originated request: settle the waiter.
            if (message.method === undefined && 'result' in message) {
              pending.get(message.id)?.(message.result)
              pending.delete(message.id)
              continue
            }
            if (message.method === undefined) continue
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
    waterfall(event: string, prompt: unknown, next: () => Promise<unknown>): Promise<unknown> {
      if (event !== 'harness/permission-request') return next()
      prompts.push(prompt)
      return Promise.resolve(answerer === undefined ? next() : answerer(prompt, next))
    },
    effect(fn: () => () => void): void {
      fn()
    },
  } as unknown as Context

  const request = (method: string, params: unknown): Promise<unknown> => {
    const id = nextRequestId++
    if (currentStdout === undefined || currentStdin === undefined) {
      return Promise.reject(new Error('no engine spawned'))
    }
    return new Promise<unknown>((resolve) => {
      pending.set(id, resolve)
      currentStdout!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  return { ctx, registrations, spawnSpecs, terminations, request, prompts }
}

const config: Config = {
  providerName: 'kimi',
  family: 'moonshot',
  command: 'kimi',
  args: ['acp'],
  permission: 'never',
  env: { KIMI_HOME: '/data/engines/kimi/relay' },
  graceMs: 5_000,
  engine: '',
  engineHomeRoot: join(tmpdir(), 'tarness-acp-plugin-tests', 'kimi'),
  profileId: '',
  mcpServers: [],
  mountBuiltinMcp: false,
}

/** The same engine configured to ask the workbench about every permission prompt. */
const askConfig: Config = {
  providerName: 'kimi',
  family: 'moonshot',
  command: 'kimi',
  args: ['acp'],
  permission: 'ask',
  env: { KIMI_HOME: '/data/engines/kimi/relay' },
  graceMs: 5_000,
  engine: '',
  engineHomeRoot: join(tmpdir(), 'tarness-acp-plugin-tests', 'kimi'),
  profileId: '',
  mcpServers: [],
  mountBuiltinMcp: false,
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
    expect(provider?.capabilities.mcp).toBe(true)
  })

  it('mounts configured MCP servers on session/new with node commands resolved', async () => {
    const host = fakeHost((method) => {
      if (method === 'initialize') return {}
      if (method === 'session/new') return { sessionId: 'acp-1' }
      return undefined
    })
    const sessionNewCalls: unknown[] = []
    host.ctx.subprocess.spawn = (): ReturnType<typeof host.ctx.subprocess.spawn> => {
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      stdin.on('data', (chunk: Buffer) => {
        for (const line of chunk.toString('utf8').split('\n')) {
          if (line.trim().length === 0) continue
          const message = JSON.parse(line) as { id?: number; method?: string; params?: unknown }
          if (message.id === undefined || message.method === undefined) continue
          if (message.method === 'initialize') stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} })}\n`)
          if (message.method === 'session/new') {
            sessionNewCalls.push(message.params)
            stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { sessionId: 'acp-1' } })}\n`)
          }
        }
      })
      return { stdin, stdout, stderr: new PassThrough(), terminate: () => {} }
    }
    const customConfig = structuredClone(config)
    customConfig.mcpServers = [{ name: 'custom', command: 'echo', args: ['hello'], env: { A: '1' } }]
    customConfig.mountBuiltinMcp = false
    apply(host.ctx, customConfig)
    const session = await host.registrations[0]!.start({
      sessionId: 's-1',
      cwd: '/workspace',
      provider: 'relay',
      model: 'kimi-k2',
    })
    expect(sessionNewCalls).toHaveLength(1)
    expect(sessionNewCalls[0]).toMatchObject({
      cwd: '/workspace',
      mcpServers: [{ name: 'custom', command: 'echo', args: ['hello'], env: [{ name: 'A', value: '1' }] }],
    })
    await session.dispose()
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
    expect(spec?.env).toMatchObject({ KIMI_HOME: '/data/engines/kimi/relay' })
    expect(spec?.env?.KIMI_CODE_HOME).toBe(join(tmpdir(), 'tarness-acp-plugin-tests', 'kimi', 'kimi', 'kimi'))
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

    expect(host.spawnSpecs[0]?.env).toMatchObject({
      KIMI_HOME: '/data/engines/kimi/relay',
      TARNESS_ENGINE_KEY: 'sk-test',
    })
    expect(host.spawnSpecs[0]?.env?.KIMI_CODE_HOME).toBe(join(tmpdir(), 'tarness-acp-plugin-tests', 'kimi', 'kimi', 'kimi'))
    await session.dispose()
  })

  it('launches a bundled node-runtime Kimi entry through the bundled node and isolates KIMI_CODE_HOME', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tarness-acp-bundle-'))
    const previous = process.env.TARNESS_BUNDLED_ENGINES_ROOT
    try {
      const archRoot = join(root, `${process.platform}-${process.arch}`)
      const nodeDir = join(archRoot, 'node')
      const kimiDir = join(archRoot, 'kimi', 'bin')
      mkdirSync(nodeDir, { recursive: true })
      mkdirSync(kimiDir, { recursive: true })
      const nodeExe = join(nodeDir, process.platform === 'win32' ? 'node.exe' : 'node')
      const kimiEntry = join(kimiDir, 'kimi.js')
      writeFileSync(nodeExe, '')
      writeFileSync(kimiEntry, '')
      writeFileSync(join(archRoot, 'manifest.json'), JSON.stringify({
        schemaVersion: 1,
        platform: process.platform,
        arch: process.arch,
        node: process.platform === 'win32' ? 'node/node.exe' : 'node/node',
        engines: { kimi: { version: '2.0.0', license: 'Apache-2.0', entry: 'bin/kimi.js', runtime: 'node' } },
      }))
      process.env.TARNESS_BUNDLED_ENGINES_ROOT = root
      const host = fakeHost((method) => {
        if (method === 'initialize') return {}
        if (method === 'session/new') return { sessionId: 'acp-1' }
        return undefined
      })
      apply(host.ctx, {
        providerName: config.providerName,
        family: config.family,
        command: config.command,
        args: config.args,
        permission: config.permission,
        env: config.env,
        graceMs: config.graceMs,
        engine: config.engine,
        engineHomeRoot: join(root, 'data'),
        profileId: config.profileId,
        mcpServers: [],
        mountBuiltinMcp: false,
      })
      const session = await host.registrations[0]!.start({
        sessionId: 's-bundle',
        cwd: root,
        provider: 'relay',
        model: 'kimi-k2',
      })
      const spec = host.spawnSpecs[0]
      expect(spec?.argv).toEqual([nodeExe, kimiEntry, 'acp'])
      expect(spec?.env?.KIMI_CODE_HOME).toBe(join(root, 'data', 'kimi', 'kimi'))
      expect(spec?.env?.HOME).toBe(join(root, 'data', 'kimi', 'kimi'))
      await session.dispose()
    } finally {
      if (previous === undefined) Reflect.deleteProperty(process.env, 'TARNESS_BUNDLED_ENGINES_ROOT')
      else process.env.TARNESS_BUNDLED_ENGINES_ROOT = previous
      rmSync(root, { recursive: true, force: true })
    }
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

  it('routes ask permission prompts to the workbench waterfall and returns its verdict', async () => {
    const host = fakeHost((method) => {
      if (method === 'initialize') return {}
      if (method === 'session/new') return { sessionId: 'acp-1' }
      return undefined
    }, () => Promise.resolve('allow'))
    apply(host.ctx, askConfig)

    const session = await host.registrations[0]!.start({
      sessionId: 's-1',
      cwd: '/workspace',
      provider: 'relay',
      model: 'kimi-k2',
    })
    const answer = await host.request('session/request_permission', {
      sessionId: 'acp-1',
      toolCall: { toolCallId: 'c1', kind: 'edit' },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
    })

    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(host.prompts).toEqual([{
      sessionId: 'acp-1',
      requestId: 'c1',
      tool: 'edit',
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
    }])
    await session.dispose()
  })

  it('denies an ask prompt when no waterfall answerer is registered', async () => {
    const host = fakeHost((method) => {
      if (method === 'initialize') return {}
      if (method === 'session/new') return { sessionId: 'acp-1' }
      return undefined
    })
    apply(host.ctx, askConfig)

    const session = await host.registrations[0]!.start({
      sessionId: 's-1',
      cwd: '/workspace',
      provider: 'relay',
      model: 'kimi-k2',
    })
    const answer = await host.request('session/request_permission', {
      toolCall: { toolCallId: 'c1', kind: 'edit' },
      options: [{ optionId: 'allow', kind: 'allow_once' }],
    })

    expect(answer).toEqual({ outcome: { outcome: 'cancelled' } })
    await session.dispose()
  })
})
