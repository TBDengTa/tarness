import { PassThrough } from 'node:stream'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@tarness/cordis'
import type { HarnessEvent, HarnessProvider } from '@tarness/dsh-harness'
import { isolatedEngineHome } from '@tarness/dsh-harness-config'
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

const { apply } = await import('../src/plugin.ts')
type Config = import('../src/plugin.ts').Config

interface FakeHost {
  ctx: Context
  registrations: HarnessProvider[]
  spawnSpecs: SubprocessSpawnSpec[]
  terminations: { count: number }
  prompts: unknown[]
  /** Raise one app-server request and wait for the client's answer payload. */
  serverRequest: (id: number, method: string, params: unknown) => Promise<{ result?: unknown; error?: { message?: string } }>
}

function fakeHost(answerer?: (prompt: unknown, next: () => Promise<unknown>) => unknown): FakeHost {
  const registrations: HarnessProvider[] = []
  const spawnSpecs: SubprocessSpawnSpec[] = []
  const terminations = { count: 0 }
  const prompts: unknown[] = []
  const pendingResponses = new Map<number, (frame: { result?: unknown; error?: { message?: string } }) => void>()
  let currentStdin: PassThrough | undefined
  let currentStdout: PassThrough | undefined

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
            const message = JSON.parse(line) as {
              id?: number
              method?: string
              result?: unknown
              error?: { message?: string }
            }
            if (message.method === undefined && message.id !== undefined) {
              const settle = pendingResponses.get(message.id)
              if (settle !== undefined) {
                pendingResponses.delete(message.id)
                settle(message)
              }
              continue
            }
            if (message.id === undefined) continue
            if (message.method === 'initialize') {
              stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { userAgent: 'fake' } })}\n`)
            } else if (message.method === 'thread/start') {
              stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { thread: { id: 'thread-1', ephemeral: false } } })}\n`)
            } else {
              stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `unsupported: ${message.method}` } })}\n`)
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

  const serverRequest = (id: number, method: string, params: unknown) => {
    if (currentStdout === undefined || currentStdin === undefined) {
      return Promise.reject(new Error('no engine spawned'))
    }
    return new Promise<{ result?: unknown; error?: { message?: string } }>((resolve) => {
      pendingResponses.set(id, resolve)
      currentStdout!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  return { ctx, registrations, spawnSpecs, terminations, prompts, serverRequest }
}

function config(overrides: Partial<Config> = {}): Config {
  return {
    providerName: overrides.providerName ?? 'codex',
    family: overrides.family ?? 'codex',
    command: overrides.command ?? 'codex',
    args: overrides.args ?? ['app-server', '--stdio'],
    permission: overrides.permission ?? 'never',
    env: overrides.env ?? {},
    graceMs: overrides.graceMs ?? 5_000,
    model: overrides.model ?? '',
    baseUrl: overrides.baseUrl ?? '',
    apiKeyEnv: overrides.apiKeyEnv ?? '',
    displayName: overrides.displayName ?? '',
    wireApi: overrides.wireApi ?? 'chat',
    engineHomeRoot: overrides.engineHomeRoot ?? join(tmpdir(), 'tarness-codex-plugin-tests'),
    profileId: overrides.profileId ?? '',
    mcpServers: overrides.mcpServers ?? [],
    mountBuiltinMcp: overrides.mountBuiltinMcp ?? false,
  }
}
describe('harness-codex plugin', () => {
  it('publishes one provider under the configured name', () => {
    const host = fakeHost()
    apply(host.ctx, config())

    expect(host.registrations).toHaveLength(1)
    const provider = host.registrations[0]
    expect(provider?.id).toBe('codex')
    expect(provider?.family).toBe('codex')
    expect(provider?.capabilities.toolEvents).toBe(true)
    expect(provider?.capabilities.permission).toBe('interactive')
  })

  it('spawns through the subprocess seam and terminates on dispose', async () => {
    const host = fakeHost()
    apply(host.ctx, config({ env: { RELAY_API_KEY: 'from-host' } }))
    const provider = host.registrations[0]!

    const session = await provider.start({
      sessionId: 's-1',
      cwd: '/work',
      provider: 'relay',
      model: 'gpt-5-codex',
    })

    expect(host.spawnSpecs).toHaveLength(1)
    expect(host.spawnSpecs[0]).toMatchObject({
      argv: ['codex', 'app-server', '--stdio'],
      cwd: '/work',
      graceMs: 5_000,
      env: { RELAY_API_KEY: 'from-host' },
    })
    await session.dispose()
    expect(host.terminations.count).toBe(1)
  })

  it('renders the profile into an isolated CODEX_HOME when profile fields are set', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tarness-codex-plugin-'))
    try {
      const host = fakeHost()
      apply(host.ctx, config({
        model: 'gpt-5-codex',
        baseUrl: 'https://relay.example.com/v1',
        apiKeyEnv: 'RELAY_API_KEY',
        displayName: 'Relay Gateway',
        wireApi: 'responses',
        engineHomeRoot: root,
        profileId: 'relay',
      }))
      const provider = host.registrations[0]!

      const session = await provider.start({
        sessionId: 's-1',
        cwd: '/work',
        provider: 'relay',
        model: 'gpt-5-codex',
      })

      const home = isolatedEngineHome(root, 'codex', 'relay')
      expect(host.spawnSpecs[0]?.env).toMatchObject({ CODEX_HOME: home, HOME: home, USERPROFILE: home })
      expect(host.spawnSpecs[0]?.env?.TEMP).toBe(join(root, '_tmp', 'codex', 'relay'))
      const toml = readFileSync(join(home, 'config.toml'), 'utf8')
      expect(toml).toContain('model = "gpt-5-codex"')
      expect(toml).toContain('model_provider = "relay"')
      expect(toml).toContain('base_url = "https://relay.example.com/v1"')
      expect(toml).toContain('env_key = "RELAY_API_KEY"')
      expect(toml).toContain('wire_api = "responses"')
      await session.dispose()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('prefers the desktop-bundled Codex executable without a shell and isolates its home', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tarness-codex-bundle-'))
    const previous = process.env.TARNESS_BUNDLED_ENGINES_ROOT
    try {
      const archRoot = join(root, `${process.platform}-${process.arch}`)
      const engineDir = join(archRoot, 'codex')
      mkdirSync(engineDir, { recursive: true })
      const executable = join(engineDir, process.platform === 'win32' ? 'codex.exe' : 'codex')
      writeFileSync(executable, '')
      writeFileSync(join(archRoot, 'manifest.json'), JSON.stringify({
        schemaVersion: 1,
        platform: process.platform,
        arch: process.arch,
        engines: { codex: { version: '0.151.0', license: 'Apache-2.0', entry: process.platform === 'win32' ? 'codex.exe' : 'codex' } },
      }))
      process.env.TARNESS_BUNDLED_ENGINES_ROOT = root
      const host = fakeHost()
      apply(host.ctx, config({ engineHomeRoot: join(root, 'data') }))
      const session = await host.registrations[0]!.start({
        sessionId: 's-bundle',
        cwd: root,
        provider: 'relay',
        model: 'gpt-5-codex',
      })
      const spec = host.spawnSpecs[0]
      expect(spec?.argv).toEqual([executable, 'app-server', '--stdio'])
      expect(spec?.env?.CODEX_HOME).toBe(join(root, 'data', 'codex', 'codex'))
      expect(spec?.env?.USERPROFILE).toBe(join(root, 'data', 'codex', 'codex'))
      await session.dispose()
    } finally {
      if (previous === undefined) Reflect.deleteProperty(process.env, 'TARNESS_BUNDLED_ENGINES_ROOT')
      else process.env.TARNESS_BUNDLED_ENGINES_ROOT = previous
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses a profile without an engine home root', () => {
    const host = fakeHost()

    expect(() => {
      apply(host.ctx, config({
        model: 'gpt-5-codex',
        baseUrl: 'https://relay.example.com/v1',
        apiKeyEnv: 'RELAY_API_KEY',
        engineHomeRoot: '',
      }))
    }).toThrow('engineHomeRoot is required')
  })

  it('routes ask-policy approvals through the permission waterfall', async () => {
    const host = fakeHost(() => 'allow')
    apply(host.ctx, config({ permission: 'ask' }))
    const provider = host.registrations[0]!

    const session = await provider.start({
      sessionId: 's-1',
      cwd: '/work',
      provider: 'relay',
      model: 'gpt-5-codex',
    })
    const iterator = session.events[Symbol.asyncIterator]()
    const response = await host.serverRequest(555, 'item/commandExecution/requestApproval', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'cmd-1',
      availableDecisions: ['accept', 'decline', 'cancel'],
    })

    expect(response).toEqual({ jsonrpc: '2.0', id: 555, result: { decision: 'accept' } })
    expect(host.prompts).toHaveLength(1)
    expect(host.prompts[0]).toMatchObject({ sessionId: 'thread-1', requestId: 'cmd-1', tool: 'command_execution' })
    expect(await iterator.next()).toEqual({
      done: false,
      value: { type: 'permission', requestId: 'cmd-1', tool: 'command_execution', allow: true } satisfies HarnessEvent,
    })
    await session.dispose()
  })

  it('renders configured MCP servers into the isolated CODEX_HOME without a profile', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tarness-codex-mcp-'))
    try {
      const host = fakeHost()
      apply(host.ctx, config({
        engineHomeRoot: root,
        mountBuiltinMcp: false,
        mcpServers: [{ name: 'tarness-design', command: 'node', args: ['/opt/tarness/stdio.js'], env: { A: '1' } }],
      }))
      const session = await host.registrations[0]!.start({
        sessionId: 's-mcp',
        cwd: '/work',
        provider: 'relay',
        model: 'gpt-5-codex',
      })
      const home = isolatedEngineHome(root, 'codex', 'codex')
      expect(host.spawnSpecs[0]?.env?.CODEX_HOME).toBe(home)
      const toml = readFileSync(join(home, 'config.toml'), 'utf8')
      expect(toml).toContain('[mcp_servers.tarness-design]')
      expect(toml).toContain('command = ')
      expect(toml).toContain('args = ["/opt/tarness/stdio.js"]')
      expect(toml).toContain('A = "1"')
      await session.dispose()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
