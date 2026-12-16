/**
 * ACP harness provider: spawns an external engine and publishes a session.
 *
 * Transport and protocol are injected — `spawn` starts the child, `connect`
 * wraps it in an ACP connection — so the provider owns only the ACP handshake
 * sequence and the failure rule that a child which cannot finish `initialize`
 * or `session/new` is reaped before the error escapes.
 *
 * @module @tarness/dsh-harness-acp/provider
 */

import type {
  HarnessCapabilities,
  HarnessProvider,
  HarnessSession,
  HarnessStartRequest,
} from '@tarness/dsh-harness'
import type { AcpAgentConnection } from './connection.ts'
import { AcpHarnessSession } from './session.ts'
import type { AcpPermissionPolicy, AcpPermissionPrompt, AcpPermissionVerdict } from './session.ts'

/** ACP protocol revision this provider speaks. */
export const ACP_PROTOCOL_VERSION = 1

/** What to launch and how to reach it. */
export interface AcpSpawnSpec {
  /** Engine executable. */
  command: string
  /** Arguments appended to the command. */
  args: readonly string[]
  /** Working directory for the child process. */
  cwd: string
  /** Extra environment layered over the scrubbed parent environment. */
  env: Readonly<Record<string, string>>
}

/** Minimal child handle the provider needs; the host owns the real process. */
export interface AcpChildProcess {
  /** Child stdin, consumed by the injected `connect`. */
  readonly stdin?: unknown
  /** Child stdout, consumed by the injected `connect`. */
  readonly stdout?: unknown
  /** Terminate the child; called only when the handshake fails. */
  kill(): void
}

/** One stdio MCP server declaration in ACP `session/new` format. */
export interface AcpMcpServerDeclaration {
  /** Logical server name exposed to the engine. */
  name: string
  /** Absolute executable path; ACP requires an absolute command. */
  command: string
  /** Arguments passed to the executable. */
  args?: readonly string[]
  /** Ordered environment entries passed to the child. */
  env?: readonly { name: string; value: string }[]
}

/** Construction options for one ACP-backed engine. */
export interface AcpHarnessOptions {
  /** Conversation family shared with sibling engines. */
  family: string
  /** Engine executable. */
  command: string
  /** Arguments appended to the command. */
  args?: readonly string[]
  /** Extra environment for the child, typically gateway credentials. */
  env?: Readonly<Record<string, string>>
  /** Stdio MCP servers mounted when the engine creates a session. */
  mcpServers?: readonly AcpMcpServerDeclaration[]
  /** Permission answer policy; defaults to `never`. */
  permission?: AcpPermissionPolicy
  /**
   * Answer one interactive permission prompt; used when the effective policy
   * is `ask` (configured here or requested per session). Without it an `ask`
   * session fails closed and denies every prompt.
   */
  ask?: (prompt: AcpPermissionPrompt) => Promise<AcpPermissionVerdict>
  /** Start the child process. */
  spawn: (spec: AcpSpawnSpec) => Promise<AcpChildProcess>
  /** Wrap the child in an ACP connection. */
  connect: (child: AcpChildProcess) => Promise<AcpAgentConnection>
}

/** One ACP-driven engine. */
export class AcpHarness implements HarnessProvider {
  readonly capabilities: HarnessCapabilities = {
    streaming: true,
    toolEvents: true,
    // ACP engines raise `session/request_permission` prompts, so an `ask`
    // policy can be answered interactively instead of being refused up front.
    permission: 'interactive',
    resume: false,
    usage: false,
    modelOverride: true,
    mcp: true,
  }

  readonly family: string

  constructor(readonly id: string, private readonly options: AcpHarnessOptions) {
    this.family = options.family
  }

  /**
   * Spawn the engine, finish the ACP handshake, and publish the session.
   * @param request - session identity, working directory, and credentials.
   * @returns a live session; the child is reaped when the handshake fails.
   */
  async start(request: HarnessStartRequest): Promise<HarnessSession> {
    const child = await this.options.spawn({
      command: this.options.command,
      args: this.options.args ?? [],
      cwd: request.cwd,
      env: { ...this.options.env, ...request.env },
    })

    try {
      const connection = await this.options.connect(child)
      await connection.request('initialize', {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {},
      })
      const created = await connection.request('session/new', {
        cwd: request.cwd,
        mcpServers: (this.options.mcpServers ?? []).map(server => ({
          name: server.name,
          command: server.command,
          args: [...(server.args ?? [])],
          env: [...(server.env ?? [])],
        })),
      })
      const sessionId = (created as { sessionId?: unknown }).sessionId
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        throw new Error('ACP engine returned no session id')
      }
      // A request-level policy wins over the provider default: dispatch
      // passes the session's `permission` so one engine can serve sessions
      // that ask, auto-approve, or refuse without reconfiguration.
      const permission = request.permission ?? this.options.permission
      const options = {
        ...permission === undefined ? {} : { permission },
        ...this.options.ask === undefined ? {} : { ask: this.options.ask },
      }
      return new AcpHarnessSession(connection, sessionId, options)
    } catch (error: unknown) {
      child.kill()
      throw error
    }
  }
}
