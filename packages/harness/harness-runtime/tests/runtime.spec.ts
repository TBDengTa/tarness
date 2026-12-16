import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildIsolatedEngineEnvironment,
  engineHomeEnv,
  engineHomeVariables,
  parseBundledEngineManifest,
  resolveBundledNodeExecutable,
  resolveBuiltinMcpServers,
  resolveEngineCommand,
  safeEngineEntryPath,
} from '../src/index.ts'
import type { BundledEngineManifest } from '../src/index.ts'

function manifest(overrides: Partial<BundledEngineManifest> = {}): BundledEngineManifest {
  return {
    schemaVersion: 1,
    platform: 'win32',
    arch: 'x64',
    engines: {
      codex: {
        version: '0.151.0',
        license: 'Apache-2.0',
        entry: 'codex.exe',
        runtime: 'native',
      },
    },
    ...overrides,
  }
}

const p = (...parts: string[]): string => resolve(join(...parts))

describe('resolveBundledNodeExecutable', () => {
  it('returns a bundled node runtime when the manifest ships one', () => {
    const root = p('/app', 'resources', 'engines')
    const archRoot = p(root, 'win32-x64')
    const manifestPath = p(archRoot, 'manifest.json')
    const nodePath = p(archRoot, 'node', 'node.exe')
    const files = new Set([manifestPath, nodePath])
    const resolved = resolveBundledNodeExecutable({
      runtimeRoots: [root],
      platform: 'win32',
      arch: 'x64',
      exists: path => files.has(path),
      readFile: () => JSON.stringify(manifest({ node: 'node/node.exe' })),
    })
    expect(resolved).toEqual({ command: nodePath, env: {}, source: 'bundled' })
  })

  it('falls back to the host executable when no bundle exists', () => {
    const resolved = resolveBundledNodeExecutable({
      runtimeRoots: ['/never'],
      platform: 'win32',
      arch: 'x64',
      exists: () => false,
    })
    expect(resolved.command).toBe(process.execPath)
    expect(resolved.source).toBe('host')
    if (process.versions.electron !== undefined) expect(resolved.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' })
  })
})

describe('resolveBuiltinMcpServers', () => {
  it('returns existing built-in MCP entries and skips packages whose stdio entry is missing', () => {
    const paths = new Map<string, string>([
      ['@tarness/dsh-mcp-server-tarness/stdio', p('/app', 'mcp', 'tarness', 'stdio.js')],
      ['@tarness/dsh-mcp-server-database/stdio', p('/app', 'mcp', 'database', 'stdio.js')],
      ['@tarness/dsh-mcp-server-api/stdio', p('/app', 'mcp', 'api', 'stdio.js')],
      ['@tarness/dsh-mcp-server-design/stdio', p('/app', 'mcp', 'design', 'stdio.js')],
    ])
    const existing = new Set([paths.get('@tarness/dsh-mcp-server-tarness/stdio')!, paths.get('@tarness/dsh-mcp-server-design/stdio')!])
    const servers = resolveBuiltinMcpServers({
      resolveEntry: specifier => paths.get(specifier) ?? '',
      exists: path => existing.has(path),
      node: { runtimeRoots: ['/never'], platform: 'win32', arch: 'x64', exists: () => false },
    })
    expect(servers.map(server => server.name)).toEqual(['tarness', 'tarness-design'])
    for (const server of servers) {
      expect(server.command).toBe(process.execPath)
      expect(server.args).toHaveLength(1)
      expect(server.args[0]).toContain('stdio.js')
    }
  })

  it('tolerates packages that cannot be resolved', () => {
    expect(resolveBuiltinMcpServers({
      resolveEntry: () => { throw new Error('not installed') },
      exists: () => true,
      node: { runtimeRoots: ['/never'], exists: () => false },
    })).toEqual([])
  })
})

describe('resolveEngineCommand', () => {
  it('prefers the bundled entry even when configuration keeps the bare default command', () => {
    const root = p('/app', 'resources', 'engines')
    const archRoot = p(root, 'win32-x64')
    const manifestPath = p(archRoot, 'manifest.json')
    const codexPath = p(archRoot, 'codex', 'codex.exe')
    const files = new Set([manifestPath, codexPath])
    const readFile = (path: string): string => {
      if (path === manifestPath) return JSON.stringify(manifest())
      throw new Error('unexpected read')
    }
    const resolved = resolveEngineCommand({
      engine: 'codex',
      explicitCommand: 'codex',
      args: ['app-server', '--stdio'],
      runtimeRoots: [root],
      platform: 'win32',
      arch: 'x64',
      exists: path => files.has(path),
      readFile,
    })
    expect(resolved.source).toBe('bundled')
    expect(resolved.bundled).toBe(true)
    expect(resolved.command).toBe(codexPath)
    expect(resolved.args).toEqual(['app-server', '--stdio'])
    expect(resolved.version).toBe('0.151.0')
    expect(resolved.license).toBe('Apache-2.0')
    expect(resolved.issues).toEqual([])
  })

  it('keeps an explicit non-default command ahead of the bundle', () => {
    const resolved = resolveEngineCommand({
      engine: 'codex',
      explicitCommand: p('/opt', 'custom', 'codex'),
      args: ['app-server'],
      runtimeRoots: ['/never'],
      exists: () => false,
    })
    expect(resolved.source).toBe('explicit')
    expect(resolved.command).toBe(p('/opt', 'custom', 'codex'))
    expect(resolved.args).toEqual(['app-server'])
    expect(resolved.bundled).toBe(false)
  })

  it('launches a node-runtime entry through the bundled node executable and keeps the script first', () => {
    const root = p('/bundles')
    const archRoot = p(root, 'linux-x64')
    const manifestPath = p(archRoot, 'manifest.json')
    const nodePath = p(archRoot, 'node', 'bin', 'node')
    const scriptPath = p(archRoot, 'kimi', 'bin', 'kimi.js')
    const files = new Set([manifestPath, nodePath, scriptPath])
    const readFile = (): string => JSON.stringify(manifest({
      platform: 'linux',
      arch: 'x64',
      node: 'node/bin/node',
      engines: {
        kimi: {
          version: '2.0.0',
          license: 'Apache-2.0',
          entry: 'bin/kimi.js',
          runtime: 'node',
        },
      },
    }))
    const resolved = resolveEngineCommand({
      engine: 'kimi',
      args: ['acp'],
      runtimeRoots: [root],
      platform: 'linux',
      arch: 'x64',
      exists: path => files.has(path),
      readFile,
    })
    expect(resolved.source).toBe('bundled')
    expect(resolved.command).toBe(nodePath)
    expect(resolved.args).toEqual([scriptPath, 'acp'])
    expect(resolved.env).toEqual({})
  })

  it('falls back to the host node with ELECTRON_RUN_AS_NODE when no node runtime is bundled', () => {
    const root = p('/app', 'resources', 'engines')
    const archRoot = p(root, 'win32-x64')
    const manifestPath = p(archRoot, 'manifest.json')
    const scriptPath = p(archRoot, 'minimax', 'bin', 'mcode.js')
    const files = new Set([manifestPath, scriptPath])
    const readFile = (): string => JSON.stringify(manifest({
      engines: {
        minimax: {
          version: '0.6.13',
          license: 'MIT',
          entry: 'bin/mcode.js',
          runtime: 'node',
        },
      },
    }))
    const resolved = resolveEngineCommand({
      engine: 'minimax',
      args: ['acp'],
      runtimeRoots: [root],
      platform: 'win32',
      arch: 'x64',
      env: {},
      exists: path => files.has(path),
      readFile,
    })
    expect(resolved.source).toBe('bundled')
    expect(resolved.command).toBe(process.execPath)
    expect(resolved.args).toEqual([scriptPath, 'acp'])
    expect(resolved.env.ELECTRON_RUN_AS_NODE).toBe(process.versions.electron === undefined ? undefined : '1')
  })

  it('records manifest problems and falls through to the next root and PATH fallback', () => {
    const first = p('/first')
    const second = p('/second')
    const firstManifest = p(first, 'win32-x64', 'manifest.json')
    const secondManifest = p(second, 'win32-x64', 'manifest.json')
    const files = new Set([firstManifest, secondManifest])
    const readFile = (path: string): string => {
      if (path === firstManifest) return '{not json'
      if (path === secondManifest) {
        return JSON.stringify(manifest({
          platform: 'darwin',
          arch: 'arm64',
        }))
      }
      throw new Error('unexpected read')
    }
    const resolved = resolveEngineCommand({
      engine: 'codex',
      runtimeRoots: [first, second],
      platform: 'win32',
      arch: 'x64',
      exists: path => files.has(path),
      readFile,
    })
    expect(resolved.source).toBe('path')
    expect(resolved.command).toBe('codex')
    expect(resolved.issues).toHaveLength(2)
    expect(resolved.issues[0]).toContain('invalid JSON')
    expect(resolved.issues[1]).toContain('built for darwin-arm64')
  })

  it('reports a missing entry file and refuses path traversal', () => {
    const root = p('/bundles')
    const manifestPath = p(root, 'win32-x64', 'manifest.json')
    const readFile = (): string => JSON.stringify(manifest({
      engines: {
        codex: { version: '1', license: 'MIT', entry: '../evil.exe' },
      },
    }))
    const escaped = resolveEngineCommand({
      engine: 'codex',
      runtimeRoots: [root],
      platform: 'win32',
      arch: 'x64',
      exists: path => path === manifestPath,
      readFile,
    })
    expect(escaped.source).toBe('path')
    expect(escaped.issues[0]).toContain('unsafe segment')

    const missing = resolveEngineCommand({
      engine: 'codex',
      runtimeRoots: [root],
      platform: 'win32',
      arch: 'x64',
      exists: path => path === manifestPath,
      readFile: () => JSON.stringify(manifest()),
    })
    expect(missing.source).toBe('path')
    expect(missing.issues[0]).toContain('entry file is missing')
  })

  it('uses per-engine fallback names when no bundle exists', () => {
    expect(resolveEngineCommand({ engine: 'minimax', runtimeRoots: ['/none'], exists: () => false }).command).toBe('mcode')
    expect(resolveEngineCommand({ engine: 'kimi', runtimeRoots: ['/none'], exists: () => false }).command).toBe('kimi')
  })
})

describe('manifest and path validation', () => {
  it('rejects bad schema versions and platform mismatches', () => {
    expect(() => parseBundledEngineManifest('{"schemaVersion":2}', { platform: 'win32', arch: 'x64' })).toThrow('schemaVersion')
    expect(() => parseBundledEngineManifest(JSON.stringify(manifest()), { platform: 'linux', arch: 'x64' })).toThrow('built for win32-x64')
  })

  it('keeps entry paths inside their engine directory', () => {
    expect(safeEngineEntryPath(p('/bundle', 'codex'), 'bin/codex.exe')).toBe(p('/bundle', 'codex', 'bin', 'codex.exe'))
    expect(() => safeEngineEntryPath('/bundle/codex', '/abs')).toThrow('relative POSIX path')
    expect(() => safeEngineEntryPath('/bundle/codex', 'bin\\codex.exe')).toThrow('relative POSIX path')
    expect(() => safeEngineEntryPath('/bundle/codex', 'a/../b')).toThrow('unsafe segment')
  })
})

describe('isolated engine environment', () => {
  it('maps each engine to its own home variable', () => {
    expect(engineHomeVariables('codex')).toEqual(['CODEX_HOME'])
    expect(engineHomeVariables('kimi')).toEqual(['KIMI_CODE_HOME'])
    expect(engineHomeVariables('minimax')).toEqual(['MINIMAX_DATA_DIR', 'MAVIS_DATA_DIR'])
    expect(engineHomeEnv('kimi', '/data/kimi')).toEqual({ KIMI_CODE_HOME: '/data/kimi' })
  })

  it('scrubs inherited homes and credentials while keeping ordinary system variables', () => {
    const env = buildIsolatedEngineEnvironment({
      engine: 'kimi',
      homeDir: '/tarness-data/kimi/profile',
      tempDir: '/tarness-data/kimi/tmp',
      baseEnv: {
        PATH: '/usr/bin',
        HOME: '/home/user',
        USERPROFILE: 'C:\\Users\\user',
        CODEX_HOME: '/home/user/.codex',
        KIMI_CODE_HOME: '/home/user/.kimi-code',
        OPENAI_API_KEY: 'sk-user-openai',
        MOONSHOT_API_KEY: 'sk-user-moonshot',
        HTTPS_PROXY: 'http://127.0.0.1:7890',
      },
      extraEnv: {
        TARNESS_MODEL_KEY: 'sk-configured',
        KIMI_CODE_HOME: '/home/user/.kimi-code',
        CODEX_HOME: '/home/user/.codex',
      },
    })
    expect(env.PATH).toBe('/usr/bin')
    expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
    expect(env.HOME).toBe('/tarness-data/kimi/profile')
    expect(env.USERPROFILE).toBe('/tarness-data/kimi/profile')
    expect(env.KIMI_CODE_HOME).toBe('/tarness-data/kimi/profile')
    expect(env.TMP).toBe('/tarness-data/kimi/tmp')
    expect(env.TEMP).toBe('/tarness-data/kimi/tmp')
    expect(env.TARNESS_MODEL_KEY).toBe('sk-configured')
    expect(env.CODEX_HOME).toBeUndefined()
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.MOONSHOT_API_KEY).toBeUndefined()
  })
})
