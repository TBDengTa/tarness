/**
 * Vocabulary of the engine configuration bridge.
 *
 * The user fills one provider record — protocol, base URL, credential
 * reference, models — and this package renders it into whatever each external
 * engine reads. Credentials are never rendered: every output carries an
 * environment-variable name, and the host injects the value into the child
 * process.
 *
 * @module @tarness/dsh-harness-config/types
 */

/** Engines with a known configuration format. */
export type KnownEngine = 'codex' | 'opencode' | 'claude' | 'kimi' | 'minimax'

/** Any engine id; `KnownEngine` lists the ones with a dedicated renderer. */
export type EngineId = string

/** One provider record, as the unified model settings hold it. */
export interface EngineProfile {
  /** Engine whose configuration should be produced. */
  engine: EngineId
  /** Provider route name; also the key inside the engine's config. */
  providerId: string
  /** Human-readable provider name for engine pickers. */
  displayName?: string
  /** Wire protocol the endpoint speaks. */
  protocol: 'openai' | 'anthropic'
  /** Gateway or official endpoint, with or without a trailing slash. */
  baseUrl: string
  /** Environment variable that carries the credential at run time. */
  apiKeyEnv: string
  /** Model to select by default in this engine. */
  model: string
  /** Codex-only wire selection; defaults to `chat` for relay gateways. */
  wireApi?: 'chat' | 'responses'
  /**
   * Context window in tokens. Required by Kimi Code (`max_context_size` in its
   * `config.toml` must be an integer ≥ 1); ignored by other renderers.
   */
  maxContextSize?: number
  /** Fallback rendering for engines without a known format. */
  template?: { path: string; contents: string }
  /**
   * Extra MCP servers written into engines whose config format supports them
   * (Codex `config.toml` `[mcp_servers.<name>]`). The Tarness server entry is
   * `{ name: 'tarness', command: 'node', args: ['.../mcp-server-tarness/lib/stdio.js'], env: {...} }`.
   */
  mcpServers?: readonly EngineMcpServer[]
}

/** One stdio MCP server entry to mount in an engine's startup configuration. */
export interface EngineMcpServer {
  /** Logical server name inside the engine config. */
  readonly name: string
  /** Executable the engine spawns. */
  readonly command: string
  /** Arguments passed to the executable. */
  readonly args?: readonly string[]
  /** Extra environment variables; secrets are supplied by the host at launch. */
  readonly env?: Readonly<Record<string, string>>
}

/** A rendered configuration file inside the isolated engine home. */
export interface EngineConfigFile {
  kind: 'file'
  /** Path relative to the isolated engine home. */
  path: string
  /** Serialized contents. */
  contents: string
  /** Serialization used, for diagnostics. */
  format: 'toml' | 'json'
}

/** A rendered environment for engines configured only through variables. */
export interface EngineConfigEnv {
  kind: 'env'
  /** Variables to inject into the child process. */
  vars: Record<string, string>
  /** Variable the host must fill from the credential store at launch. */
  secretFrom?: { target: string; source: string }
}

/** The bridge cannot render this engine. */
export interface EngineConfigUnsupported {
  kind: 'unsupported'
  /** Why no configuration was produced. */
  reason: string
}

/** Result of one render. */
export type EngineConfig = EngineConfigFile | EngineConfigEnv | EngineConfigUnsupported
