/**
 * Vocabulary of the harness capability seam.
 *
 * A harness is the agent loop that owns a conversation. Providers register
 * under a stable id, declare what they can do, and hand back a session that
 * streams normalized events. The seam deliberately carries no provider-specific
 * field: anything a single engine needs stays inside that engine's package.
 *
 * @module @tarness/dsh-harness/types
 */

/** Stable identifier of one harness registration, e.g. `native`, `kimi`, `codex`. */
export type HarnessId = string

/**
 * What a provider promises to its callers. The registry consults these flags
 * before starting a session, so a caller never asks for behavior an engine
 * cannot deliver.
 */
export interface HarnessCapabilities {
  /** Emits incremental assistant text. */
  streaming: boolean
  /** Emits `tool-call` and `tool-result` events that a workbench can render. */
  toolEvents: boolean
  /** How the engine answers permission requests. */
  permission: 'none' | 'interactive' | 'auto'
  /** Accepts a `resumeSessionId` and continues an existing conversation. */
  resume: boolean
  /** Emits `usage` events carrying token or cost figures. */
  usage: boolean
  /** Accepts a `model` override per session. */
  modelOverride: boolean
  /** Can mount Model Context Protocol servers. */
  mcp: boolean
}

/** Who answers a permission request raised by the engine. */
export type HarnessPermissionMode = 'never' | 'auto' | 'ask'

/** One request to establish a session. */
export interface HarnessStartRequest {
  /** Session identity owned by the caller; the engine only echoes it. */
  sessionId: string
  /** Working directory the engine may read and write. */
  cwd: string
  /** Provider route name of the selected model. */
  provider: string
  /** Model identifier as the provider exposes it. */
  model: string
  /** Gateway or official endpoint; the engine never rewrites it. */
  baseUrl?: string
  /** Credential injected per session; never persisted by the engine. */
  apiKey?: string
  /** Explicit child environment layered over a scrubbed parent environment. */
  env?: Readonly<Record<string, string>>
  /** Instruction text the engine prepends to its own system prompt. */
  systemPrompt?: string
  /** Permission policy for this session. */
  permission?: HarnessPermissionMode
  /** Existing engine conversation to continue, when `resume` is declared. */
  resumeSessionId?: string
}

/** One user turn handed to an established session. */
export interface HarnessInput {
  /** Text of the turn; engines that accept images carry them in their own package. */
  text: string
}

/** Why a session stopped producing. */
export type HarnessStopReason = 'completed' | 'max-tokens' | 'refusal' | 'aborted' | 'error'

/** Normalized event stream. Every engine maps its native protocol onto these. */
export type HarnessEvent =
  | { type: 'chunk'; text: string }
  | { type: 'tool-call'; callId: string; name: string; input: unknown }
  | { type: 'tool-result'; callId: string; output: unknown; isError?: boolean }
  | { type: 'permission'; requestId: string; tool: string; allow: boolean }
  | { type: 'usage'; inputTokens?: number; outputTokens?: number; costUsd?: number }
  | { type: 'done'; reason: HarnessStopReason }
  | { type: 'error'; message: string }

/** One live engine conversation. */
export interface HarnessSession {
  /** Ordered events; terminates after exactly one `done` or one `error`. */
  readonly events: AsyncIterable<HarnessEvent>
  /** Submit one user turn. */
  send(input: HarnessInput): Promise<void>
  /** Stop the current turn; the session stays usable when the engine allows it. */
  cancel(reason?: string): Promise<void>
  /** Release the engine process or connection. Idempotent. */
  dispose(): Promise<void>
}

/** One registered engine. */
export interface HarnessProvider {
  /** Registration name; unique across the registry. */
  readonly id: HarnessId
  /** Conversation-format family; ids in one family share history and tools. */
  readonly family: string
  /** Declared behavior, validated at registration and before start. */
  readonly capabilities: HarnessCapabilities
  /** Establish a session; rejects without side effects when the engine is unavailable. */
  start(request: HarnessStartRequest): Promise<HarnessSession>
}
