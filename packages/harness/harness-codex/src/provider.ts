/**
 * Codex harness provider: spawns the Codex app-server, isolates its home, and
 * publishes one persistent thread as a harness session.
 *
 * The spawn, connection, and environment are injected so the same provider
 * runs on the host subprocess seam, on a real child process in end-to-end
 * tests, and on memory streams in unit tests. When a unified provider profile
 * is supplied, the provider renders the Codex TOML with `harness-config`,
 * writes it into an isolated `CODEX_HOME`, and points the child at it — the
 * user's own `~/.codex` is never read.
 *
 * @module @tarness/dsh-harness-codex/provider
 */

import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type {
  HarnessCapabilities,
  HarnessProvider,
  HarnessSession,
  HarnessStartRequest,
} from '@tarness/dsh-harness'
import { isolatedEngineHome, renderCodexMcpToml, renderEngineConfig } from '@tarness/dsh-harness-config'
import type { EngineMcpServer, EngineProfile } from '@tarness/dsh-harness-config'
import { LineRpc } from './rpc.ts'
import type { CodexConnection } from './rpc.ts'
import { CodexHarnessSession } from './session.ts'
import type {
  CodexHarnessSessionOptions,
  CodexPermissionPolicy,
  CodexPermissionPrompt,
  CodexPermissionVerdict,
} from './session.ts'

/** Default app-server subcommand and transport flag. */
export const CODEX_DEFAULT_ARGS: readonly string[] = ['app-server', '--stdio']

/** A unified provider record addressed to the Codex engine. */
export type CodexEngineProfile = EngineProfile & { engine: 'codex' }

/** What to launch and how to reach the app-server. */
export interface CodexSpawnSpec {
  /** Engine executable. */
  command: string
  /** Arguments appended to the command. */
  args: readonly string[]
  /** Working directory for the child process. */
  cwd: string
  /** Extra environment layered over the provider defaults and isolated home. */
  env: Readonly<Record<string, string>>
}

/** Minimal child handle the provider needs; the host owns the real process. */
export interface CodexChildProcess {
  /** Child stdin, consumed by the connection. */
  readonly stdin: Writable
  /** Child stdout, consumed by the connection. */
  readonly stdout: Readable
  /** Terminate the child. */
  kill(): void
  /** Resolve once the child has exited; awaited by `dispose()`. */
  waitForExit?: () => Promise<void>
}

/** Construction options for a Codex-backed engine. */
export interface CodexHarnessOptions {
  /** Conversation family; defaults to `codex`. */
  family?: string
  /** Engine executable; defaults to `codex`. */
  command?: string
  /** Arguments appended to the command; defaults to `app-server --stdio`. */
  args?: readonly string[]
  /** Extra environment for the child, typically gateway credentials. */
  env?: Readonly<Record<string, string>>
  /** Permission answer policy; defaults to `never`. */
  permission?: CodexPermissionPolicy
  /**
   * Answer one interactive approval prompt; consulted when the effective
   * policy is `ask`. Without it an `ask` session fails closed and declines.
   */
  ask?: (prompt: CodexPermissionPrompt) => Promise<CodexPermissionVerdict>
  /** Unified provider record rendered into the isolated `CODEX_HOME`. */
  profile?: CodexEngineProfile
  /** MCP stdio servers rendered into `config.toml` even when no profile is set. */
  mcpServers?: readonly EngineMcpServer[]
  /** Root under which the isolated `CODEX_HOME` directory is created. */
  engineHomeRoot?: string
  /** Profile id segment of the isolated home; defaults to the profile's provider id. */
  profileId?: string
  /** Start the child process; defaults to a node child process. */
  spawn?: (spec: CodexSpawnSpec) => Promise<CodexChildProcess>
  /** Wrap the child in a Codex connection; defaults to NDJSON over its stdio. */
  connect?: (child: CodexChildProcess) => CodexConnection
}

/**
 * Start a real child process for the app-server.
 * @param spec - executable, arguments, working directory, and environment.
 * @returns a promise of the minimal child handle the provider needs.
 */
/**
 * Resolve the executable and argument vector used to launch an engine command.
 *
 * On Windows, npm installs global CLIs as `.cmd` shims without an extensionless
 * executable, and `spawn('codex')` fails with ENOENT. A bare command therefore
 * runs through `cmd.exe /d /s /c` so PATHEXT resolves the shim; absolute paths
 * and non-Windows hosts spawn the command directly.
 * @param command - configured engine command.
 * @param args - engine arguments.
 * @param platform - host platform; defaults to `process.platform`.
 * @param comspec - Windows command processor; defaults to `ComSpec` or `cmd.exe`.
 * @returns executable and arguments for `spawn`.
 */
export function resolveCodexSpawn(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  comspec: string | undefined = process.env.ComSpec,
): { readonly command: string; readonly args: readonly string[]; readonly viaShell: boolean } {
  const bare = !/[\\/]/u.test(command) && !/^[A-Za-z]:/u.test(command)
  if (platform !== 'win32' || !bare) return { command, args: [...args], viaShell: false }
  return {
    command: comspec ?? 'cmd.exe',
    args: ['/d', '/s', '/c', command, ...args],
    viaShell: true,
  }
}

export function defaultCodexSpawn(spec: CodexSpawnSpec): Promise<CodexChildProcess> {
  const invocation = resolveCodexSpawn(spec.command, spec.args)
  const child = spawn(invocation.command, [...invocation.args], {
    cwd: spec.cwd,
    env: { ...process.env, ...spec.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    detached: false,
  })
  // Drain stderr so a chatty engine never blocks on a full pipe.
  child.stderr.resume()
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => { resolve() })
    child.once('error', () => { resolve() })
  })
  return Promise.resolve({
    stdin: child.stdin,
    stdout: child.stdout,
    kill: () => { child.kill() },
    waitForExit: () => exited,
  })
}

/** The isolated home and rendered config for one provider profile. */
export interface MaterializedCodexHome {
  /** Absolute isolated `CODEX_HOME` directory. */
  readonly home: string
  /** Environment entry pointing the child at the isolated home. */
  readonly env: Record<string, string>
  /** Absolute path of the rendered `config.toml`. */
  readonly configPath: string
}

/**
 * Render the Codex configuration into an isolated home directory.
 * @param input - provider profile and the root under which the home is created.
 * @returns the home path, its environment entry, and the written config path.
 */
export function materializeCodexHome(input: {
  profile: CodexEngineProfile
  engineHomeRoot: string
  profileId?: string
}): MaterializedCodexHome {
  const profileId = input.profileId ?? input.profile.providerId
  const home = isolatedEngineHome(input.engineHomeRoot, 'codex', profileId)
  const rendered = renderEngineConfig(input.profile)
  if (rendered.kind !== 'file') {
    throw new Error(`codex: profile renderer produced ${rendered.kind} instead of a config file`)
  }
  mkdirSync(home, { recursive: true })
  const configPath = join(home, rendered.path)
  writeFileSync(configPath, rendered.contents, 'utf8')
  return { home, env: { CODEX_HOME: home }, configPath }
}

function threadPermissionParams(permission: CodexPermissionPolicy): Record<string, string> {
  switch (permission) {
    case 'never':
      return { approvalPolicy: 'never' }
    case 'auto':
    case 'ask':
      return { approvalPolicy: 'on-request', sandbox: 'workspace-write' }
  }
}

function objectField(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`codex: app-server returned invalid ${label}`)
  }
  return value as Record<string, unknown>
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`codex: app-server returned invalid ${label}`)
  }
  return value
}

/** One Codex app-server engine. */
export class CodexHarness implements HarnessProvider {
  readonly capabilities: HarnessCapabilities = {
    streaming: true,
    toolEvents: true,
    permission: 'interactive',
    resume: false,
    usage: false,
    modelOverride: false,
    mcp: true,
  }

  readonly family: string
  private readonly options: CodexHarnessOptions

  constructor(readonly id: string, options: CodexHarnessOptions = {}) {
    this.options = options
    this.family = options.family ?? 'codex'
  }

  /**
   * Spawn the app-server, finish `initialize` and `thread/start`, and publish
   * one persistent thread. The child is killed when the handshake fails.
   * @param request - session identity, working directory, model, and credentials.
   * @returns a live session; `dispose()` ends the child process.
   */
  async start(request: HarnessStartRequest): Promise<HarnessSession> {
    const env: Record<string, string> = { ...this.options.env }
    if (this.options.profile !== undefined) {
      const root = this.options.engineHomeRoot
      if (root === undefined) {
        throw new Error('codex: engineHomeRoot is required when a profile is configured')
      }
      const configured = this.options.profile.mcpServers ?? []
      const merged = new Map<string, EngineMcpServer>()
      for (const server of configured) merged.set(server.name, server)
      for (const server of this.options.mcpServers ?? []) merged.set(server.name, server)
      const profile = merged.size === 0 ? this.options.profile : { ...this.options.profile, mcpServers: [...merged.values()] }
      const materialized = materializeCodexHome({
        profile,
        engineHomeRoot: root,
        ...this.options.profileId === undefined ? {} : { profileId: this.options.profileId },
      })
      Object.assign(env, materialized.env)
    } else if ((this.options.mcpServers ?? []).length > 0) {
      const root = this.options.engineHomeRoot
      if (root === undefined) {
        throw new Error('codex: engineHomeRoot is required when MCP servers are configured')
      }
      const home = isolatedEngineHome(root, 'codex', this.options.profileId ?? this.id)
      mkdirSync(home, { recursive: true })
      writeFileSync(join(home, 'config.toml'), renderCodexMcpToml(this.options.mcpServers), 'utf8')
      env.CODEX_HOME = home
    }
    if (request.env !== undefined) Object.assign(env, request.env)

    const spawnChild = this.options.spawn ?? defaultCodexSpawn
    const child = await spawnChild({
      command: this.options.command ?? 'codex',
      args: this.options.args ?? CODEX_DEFAULT_ARGS,
      cwd: request.cwd,
      env,
    })
    const connection = this.options.connect !== undefined
      ? this.options.connect(child)
      : new LineRpc(child.stdout, child.stdin)
    const permission = request.permission ?? this.options.permission ?? 'never'

    try {
      const initialized = await connection.request('initialize', {
        clientInfo: { name: 'tarness', title: 'Tarness', version: '0.0.1' },
        capabilities: { experimentalApi: false, requestAttestation: false },
      })
      objectField(initialized, 'initialize response')
      connection.notify('initialized')
      const response = await connection.request('thread/start', {
        cwd: request.cwd,
        ephemeral: false,
        model: request.model,
        ...threadPermissionParams(permission),
      })
      const thread = objectField(objectField(response, 'thread/start response').thread, 'thread/start thread')
      const threadId = nonEmptyString(thread.id, 'thread/start thread id')
      const sessionOptions: CodexHarnessSessionOptions = {
        permission,
        ...this.options.ask === undefined ? {} : { ask: this.options.ask },
        ...request.systemPrompt === undefined ? {} : { instructions: request.systemPrompt },
        release: () => {
          child.kill()
          return child.waitForExit?.()
        },
      }
      return new CodexHarnessSession(connection, threadId, sessionOptions)
    } catch (error: unknown) {
      connection.close()
      child.kill()
      throw error
    }
  }
}
