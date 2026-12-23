/**
 * Tarness desktop runtime host.
 *
 * The desktop spawns this process with the same studio-host argv the old
 * bundled runtime accepted. Instead of proxying to OMP, it starts the dsh SDK
 * kernel (`dsh --profile sdk` over stdio JSON-RPC) and serves the studio
 * bridge on the endpoint the desktop provided.
 */

import { existsSync, readdirSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brandString } from '@tarness/dsh-brand'
import { DeepSeekHarness } from '@tarness/dsh-sdk-client'
import { nativeSessionFiles, readNativeTranscript, SdkKernelPort, serveStudioBridge } from '@tarness/bridge'
import type { KernelApprovalDecision, KernelApprovalRequest } from '@tarness/bridge'
import type { RuntimeEpoch, SessionId } from '@tarness/studio-protocol'
import { DSH_RUNTIME_IDENTITY } from './identity.js'
import { writeRuntimeProvidersPatch } from './provider-registry.js'
import { DshRuntimeBridgeProvider } from './runtime-provider.js'
import { DshRuntimeSettingsStore, writeRuntimeSettingsPatch } from './runtime-settings.js'

interface RuntimeArguments {
  readonly mode: string | undefined
  readonly cwd: string
  readonly bridgeEndpoint: string
  readonly bridgeTokenFile: string
  readonly runtimeEpoch: number
  readonly resumeSessionId: string | undefined
  readonly sessionId: string | undefined
  readonly model: string | undefined
}

function parseRuntimeArguments(argv: readonly string[]): RuntimeArguments {
  let mode: string | undefined
  let cwd: string | undefined
  let bridgeEndpoint: string | undefined
  let bridgeTokenFile: string | undefined
  let runtimeEpoch = 1
  let resumeSessionId: string | undefined
  let sessionId: string | undefined
  let model: string | undefined
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const next = (): string => {
      const value = argv[index + 1]
      if (value === undefined) throw new Error(`tarness-runtime: missing value for ${String(arg)}`)
      index += 1
      return value
    }
    switch (arg) {
      case '--mode':
        mode = next()
        break
      case '--cwd':
        cwd = next()
        break
      case '--bridge-endpoint':
        bridgeEndpoint = next()
        break
      case '--bridge-token-file':
        bridgeTokenFile = next()
        break
      case '--bridge-runtime-epoch':
        runtimeEpoch = Number(next())
        break
      case '--resume':
        resumeSessionId = next()
        break
      case '--session-id':
        sessionId = next()
        break
      case '--model':
        model = next()
        break
      case '--no-context-files':
      case '--preset':
        if (arg === '--preset') next()
        break
      default:
        // Unknown flags are ignored so the desktop can add harmless switches
        // without breaking older runtime hosts.
        break
    }
  }
  if (cwd === undefined || cwd.length === 0) throw new Error('tarness-runtime: --cwd is required')
  if (bridgeEndpoint === undefined || bridgeEndpoint.length === 0) throw new Error('tarness-runtime: --bridge-endpoint is required')
  if (bridgeTokenFile === undefined || bridgeTokenFile.length === 0) throw new Error('tarness-runtime: --bridge-token-file is required')
  if (!Number.isSafeInteger(runtimeEpoch) || runtimeEpoch < 1) throw new Error('tarness-runtime: --bridge-runtime-epoch must be a positive integer')
  return { mode, cwd, bridgeEndpoint, bridgeTokenFile, runtimeEpoch, resumeSessionId, sessionId, model }
}

function resolveDshBin(): string {
  const configured = process.env.TARNESS_DSH_BIN
  if (configured !== undefined && configured.length > 0) return resolve(configured)
  const require = createRequire(import.meta.url)
  const manifest = require.resolve('@tarness/dsh/package.json')
  return resolve(dirname(manifest), 'lib', 'bin.js')
}

function resolveDshHome(tokenFile: string): string {
  const configured = process.env.TARNESS_DSH_HOME
  if (configured !== undefined && configured.length > 0) return resolve(configured)
  // token file lives at <profileDirectory>/bridge/<name>.token.
  return resolve(dirname(dirname(tokenFile)), 'dsh-home')
}

const BUILTIN_MCP_PACKAGES: ReadonlyArray<{ readonly name: string; readonly packageName: string }> = [
  { name: 'tarness', packageName: '@tarness/dsh-mcp-server-tarness' },
  { name: 'tarness-database', packageName: '@tarness/dsh-mcp-server-database' },
  { name: 'tarness-api', packageName: '@tarness/dsh-mcp-server-api' },
  { name: 'tarness-design', packageName: '@tarness/dsh-mcp-server-design' },
]

/** Name of the desktop capability prefs file written by the Host adapter. */
const CAPABILITIES_FILE = 'tarness-capabilities.json'

interface CustomMcpPrefs {
  readonly name?: string
  readonly command?: string
  readonly args?: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string>>
}

interface CapabilityPrefs {
  readonly disabledMcp?: ReadonlyArray<string>
  readonly customMcp?: Readonly<Record<string, CustomMcpPrefs>>
  readonly disabledLocalPlugins?: ReadonlyArray<string>
}

async function readCapabilityPrefs(dshHome: string): Promise<CapabilityPrefs> {
  try {
    return JSON.parse(await readFile(join(dshHome, CAPABILITIES_FILE), 'utf8')) as CapabilityPrefs
  } catch {
    return {}
  }
}

/**
 * Build a profile patch that mounts the four built-in MCP servers into the
 * SDK's `mcp-manager` row. Entries resolve from the packaged app; their
 * `enabled` flag follows the desktop capability preferences.
 */
async function writeBuiltinMcpPatch(dshHome: string): Promise<string | undefined> {
  const require = createRequire(import.meta.url)
  let skillsDir: string | undefined
  try {
    const skillManifest = require.resolve('@tarness/dsh-skill-builtin/package.json')
    const assets = join(dirname(skillManifest), 'assets')
    if (existsSync(assets)) skillsDir = assets
  } catch {
    // Development checkout fallback: packages/skill/skill-builtin/assets.
    const devAssets = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..', 'packages/skill/skill-builtin/assets')
    if (existsSync(devAssets)) skillsDir = devAssets
  }
  const prefs = await readCapabilityPrefs(dshHome)
  const disabled = new Set(prefs.disabledMcp ?? [])
  const servers: Record<string, unknown> = {}
  for (const entry of BUILTIN_MCP_PACKAGES) {
    let script: string
    try {
      script = require.resolve(`${entry.packageName}/stdio`)
    } catch {
      const devPackage = entry.packageName.replace('@tarness/dsh-', '')
      const devScript = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..', 'packages/mcp', devPackage, 'lib/stdio.js')
      if (!existsSync(devScript)) continue
      script = devScript
    }
    if (!existsSync(script)) continue
    const env: Record<string, string> = {}
    if (entry.name === 'tarness' && skillsDir !== undefined) {
      const configured = process.env.TARNESS_MCP_SKILLS_DIR
      env.TARNESS_MCP_SKILLS_DIR = configured && configured.length > 0
        ? `${skillsDir}${delimiter}${configured}`
        : skillsDir
    }
    servers[entry.name] = {
      transport: 'stdio',
      command: process.execPath,
      args: [script],
      env,
      enabled: !disabled.has(entry.name),
      toolLoading: 'eager',
    }
  }
  for (const [key, custom] of Object.entries(prefs.customMcp ?? {})) {
    if (custom === null || typeof custom !== 'object') continue
    const name = typeof custom.name === 'string' && custom.name.length > 0 ? custom.name : key
    const command = typeof custom.command === 'string' && custom.command.length > 0 ? custom.command : process.execPath
    const args = Array.isArray(custom.args) ? custom.args.filter((arg): arg is string => typeof arg === 'string') : []
    const env: Record<string, string> = {}
    for (const [envKey, envValue] of Object.entries(custom.env ?? {})) {
      if (typeof envValue === 'string') env[envKey] = envValue
    }
    servers[name] = {
      transport: 'stdio',
      command,
      args,
      env,
      enabled: !disabled.has(name),
      toolLoading: 'eager',
    }
  }
  if (Object.keys(servers).length === 0) return undefined
  const lines = [
    '# Generated by Tarness desktop runtime: built-in MCP servers.',
    '- id: mcp-manager',
    '  config:',
    '    servers:',
  ]
  for (const [name, config] of Object.entries(servers)) {
    lines.push(`      ${name}: ${JSON.stringify(config)}`)
  }
  const patchPath = join(dshHome, 'builtin-mcp.patch.yml')
  await writeFile(patchPath, `${lines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 })
  return patchPath
}

async function writeLocalPluginPatch(dshHome: string): Promise<string> {
  const prefs = await readCapabilityPrefs(dshHome)
  const disabled = new Set(prefs.disabledLocalPlugins ?? [])
  const root = join(dshHome, 'local-plugins')
  const entries: string[] = []
  try {
    for (const item of readdirSync(root, { withFileTypes: true })) {
      if (item.isDirectory()) entries.push(item.name)
    }
  } catch {
    // No user-created plugins yet.
  }
  entries.sort()
  const lines = ['# Generated by Tarness desktop runtime: user-created local plugins.', '- insert:']
  let count = 0
  for (const slug of entries) {
    try {
      const manifest = JSON.parse(await readFile(join(root, slug, 'package.json'), 'utf8')) as {
        name?: unknown
        dsh?: { bundle?: { template?: unknown } }
      }
      if (typeof manifest.name !== 'string' || manifest.name.length === 0 || disabled.has(manifest.name)) continue
      if (!existsSync(join(root, slug, 'index.js'))) continue
      const template = typeof manifest.dsh?.bundle?.template === 'string' ? manifest.dsh.bundle.template : 'tool'
      lines.push(`    - id: ${manifest.name}`)
      lines.push(`      name: ${JSON.stringify(`./local-plugins/${slug}/index.js`)}`)
      lines.push('      config:')
      lines.push(`        template: ${JSON.stringify(template)}`)
      count += 1
    } catch {
      // Skip incomplete plugin directories.
    }
  }
  const patchPath = join(dshHome, 'local-plugins.patch.yml')
  const content = count === 0 ? '[]\n' : `${lines.join('\n')}\n`
  await writeFile(patchPath, content, { encoding: 'utf8', mode: 0o600 })
  return patchPath
}

async function resolveRuntimePatches(dshHome: string, settings: DshRuntimeSettingsStore, providersPatch?: string): Promise<string[]> {
  const patch = fileURLToPath(new URL('../runtime.patch.yml', import.meta.url))
  const patches = [patch]
  const mcpPatch = await writeBuiltinMcpPatch(dshHome)
  if (mcpPatch !== undefined) patches.push(mcpPatch)
  patches.push(await writeRuntimeSettingsPatch(dshHome, settings))
  patches.push(await writeLocalPluginPatch(dshHome))
  if (providersPatch !== undefined) patches.push(providersPatch)
  return patches
}

function modelRoute(raw: string | undefined): { provider: string; model: string } {
  const fallbackProvider = process.env.TARNESS_DSH_PROVIDER ?? 'deepseek-official'
  const fallbackModel = process.env.TARNESS_DSH_MODEL ?? 'deepseek-v4-flash'
  if (raw === undefined || raw.trim().length === 0) {
    return { provider: fallbackProvider, model: fallbackModel }
  }
  const trimmed = raw.trim()
  const separator = trimmed.indexOf('/')
  if (separator > 0 && separator < trimmed.length - 1) {
    return { provider: trimmed.slice(0, separator), model: trimmed.slice(separator + 1) }
  }
  return { provider: fallbackProvider, model: trimmed }
}

async function main(): Promise<void> {
  const args = parseRuntimeArguments(process.argv.slice(2))
  const token = (await readFile(args.bridgeTokenFile, 'utf8')).trim()
  if (token.length === 0) throw new Error('tarness-runtime: bridge token file is empty')

  const dshHome = resolveDshHome(args.bridgeTokenFile)
  await mkdir(dshHome, { recursive: true, mode: 0o700 })
  const adoptedSession = (args.resumeSessionId ?? args.sessionId) as SessionId | undefined
  const historyFile = args.resumeSessionId === undefined ? undefined :
    (await nativeSessionFiles(join(dshHome, 'sessions'), args.cwd, args.resumeSessionId))[0]
  const history = historyFile ? await readNativeTranscript(historyFile) : undefined
  const persisted = args.model === undefined ? history?.route : undefined
  const route = persisted ?? modelRoute(args.model)
  const runtimeSettings = new DshRuntimeSettingsStore(dshHome)
  // Custom providers live in models.yml; expose them to the kernel's pi-ai
  // adapter as provider rows and hand their keys over through the child env.
  const providerRegistration = await writeRuntimeProvidersPatch(dshHome)
  let deliverApproval: (request: KernelApprovalRequest) => Promise<KernelApprovalDecision> =
    () => Promise.reject(new Error('Kernel is not ready for approval requests'))
  const harness = new DeepSeekHarness({
    cwd: args.cwd,
    processCwd: args.cwd,
    dshBin: resolveDshBin(),
    dshHome,
    provider: route.provider,
    model: route.model,
    ...(persisted?.reasoningEffort === undefined ? {} : {
      reasoningEffort: brandString<NonNullable<ConstructorParameters<typeof DeepSeekHarness>[0]>['reasoningEffort'] & string>(persisted.reasoningEffort),
    }),
    patches: await resolveRuntimePatches(dshHome, runtimeSettings, providerRegistration.patchPath),
    env: { ...process.env, ...providerRegistration.env,
      TARNESS_CANVAS_LINK: (await readCapabilityPrefs(dshHome)).disabledMcp?.includes('tarness-canvas') ? '' : join(dshHome, 'canvas-chat.json') },
    assistantDeltas: true,
    approvalRequests: true,
    onApprovalRequest: async (request) => ({ outcome: await deliverApproval(request) }),
    initializeTimeoutMs: 20_000,
  })

  const kernel = new SdkKernelPort({
    harness: {
      start: async () => {
        await harness.start()
        if (args.resumeSessionId !== undefined) await harness.resumeSession(args.resumeSessionId)
      },
      session: (id?: string) => harness.session(id),
      close: async () => { await harness.close() },
      client: {
        subscribeSessionTree: (sessionId: string) => harness.client.subscribeSessionTree(sessionId),
        prompt: (sessionId: string, blocks: readonly { readonly type: 'text'; readonly text: string }[]) =>
          harness.client.prompt(sessionId, blocks.map(block => ({ type: 'text' as const, text: block.text }))),
        setModel: (sessionId: string, route: { provider: string; model: string }) => harness.client.setModel(sessionId, route),
        setServiceTier: async (sessionId, route, tier) => {
          await harness.client.request('session/desktop-tier', { sessionId, provider: route.provider, model: route.model, tier })
        },
        requestContext: async (sessionId: string) => await harness.client.request('session/desktop-context', { sessionId }) as
          import('@tarness/bridge').KernelRequestContext | null,
        loopCondition: async (sessionId: string, command: string) =>
          await harness.client.request('session/desktop-loop-condition', { sessionId, command }, 35_000) === true,
        goal: async (sessionId: string, action: string, objective?: string, budget?: number) => {
          const result = await harness.client.request('session/desktop-goal', { sessionId, action, objective, budget })
          return result as import('@tarness/studio-protocol').GoalState
        },
        abort: async (sessionId: string) => {
          await harness.client.request('session/desktop-abort', { sessionId })
        },
        fork: async (sessionId: string, mode: string, index: number, role: string) => {
          const id = await harness.client.request('session/desktop-fork', { sessionId, mode, index, role })
          if (typeof id !== 'string' || !id) throw new Error('Missing fork identity')
          return id
        },
        operatorCommand: async (sessionId: string, line: string) => {
          const result = await harness.client.request('session/operator-command', { sessionId, line }, 180_000)
          if (!result || typeof result !== 'object' || !('ok' in result) || typeof result.ok !== 'boolean') {
            throw new Error('Unexpected kernel command response')
          }
          return { ok: result.ok, ...('text' in result && typeof result.text === 'string' ? { text: result.text } : {}) }
        },
        getModel: (sessionId: string) => harness.client.getModel(sessionId),
        setThinking: (sessionId: string, level: string) => harness.client.setThinking(sessionId, level),
        getSampling: (sessionId: string) => harness.client.getSampling(sessionId),
        setSampling: (sessionId: string, parameter: 'temperature' | 'topP' | 'topK', value: number | null) => harness.client.setSampling(sessionId, parameter, value),
        subscribe: (filter?: Parameters<typeof harness.client.subscribe>[0]) => harness.client.subscribe(filter),
      },
    },
    identity: DSH_RUNTIME_IDENTITY,
  })
  deliverApproval = request => kernel.handleApprovalRequest(request)
  const runtimeProvider = new DshRuntimeBridgeProvider({
    dshHome,
    route,
    settings: runtimeSettings,
    applyKernelPermission: mode => kernel.setApprovalMode(mode),
  })
  let closing = false
  const shutdown = async (host: Awaited<ReturnType<typeof serveStudioBridge>>, code = 0): Promise<void> => {
    if (closing) return
    closing = true
    try {
      await host.close()
    } catch {
      // Best effort: the kernel close below still attempts cleanup.
    }
    try {
      await kernel.close()
    } catch {
      // The bridge is already gone; nothing else to do on exit.
    }
    process.exit(code)
  }

  const host = await serveStudioBridge({
    path: args.bridgeEndpoint,
    token,
    kernel,
    runtimeEpoch: args.runtimeEpoch as RuntimeEpoch,
    runtimeSettings: runtimeProvider,
    ...(history === undefined ? {} : { history: history.items }),
    ...(history?.telemetry === undefined ? {} : { telemetry: history.telemetry }),
    ...(adoptedSession === undefined ? {} : { sessionId: adoptedSession }),
    onShutdown: () => {
      void shutdown(host, 0)
    },
  })

  process.once('SIGTERM', () => { void shutdown(host, 0) })
  process.once('SIGINT', () => { void shutdown(host, 0) })
  process.once('beforeExit', () => {
    if (!closing) void shutdown(host, 0)
  })
  process.stderr.write(`[tarness-runtime] dsh bridge ready ${args.bridgeEndpoint} epoch=${args.runtimeEpoch}\n`)
}

main().catch((error: unknown) => {
  process.stderr.write(`[tarness-runtime] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exit(1)
})
