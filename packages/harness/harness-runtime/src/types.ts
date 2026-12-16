/**
 * Public types for the bundled engine runtime resolver.
 *
 * @module @tarness/dsh-harness-runtime/types
 */

/** One engine entry recorded in a desktop bundle manifest. */
export interface BundledEngineEntry {
  /** Engine version shipped in the bundle. */
  version: string
  /** License identifier or expression recorded for notices. */
  license: string
  /** Where the engine came from, for example `npm:@openai/codex@0.151.0`. */
  source?: string
  /** Entry file relative to the engine directory. */
  entry: string
  /** How the entry is launched; defaults to `native`. */
  runtime?: 'native' | 'node'
}

/** Manifest stored at `<runtimeRoot>/<platform>-<arch>/manifest.json`. */
export interface BundledEngineManifest {
  /** Manifest schema version; only `1` is accepted. */
  schemaVersion: 1
  /** Target operating system, for example `win32`. */
  platform: string
  /** Target CPU architecture, for example `x64`. */
  arch: string
  /** Optional bundled Node runtime relative to the architecture root. */
  node?: string
  /** Engine entries keyed by engine id. */
  engines: Record<string, BundledEngineEntry>
}

/** Inputs to {@link resolveEngineCommand}. */
export interface ResolveEngineOptions {
  /** Engine id, for example `codex`, `kimi`, or `minimax`. */
  engine: string
  /** Explicit command from configuration; bare default names still prefer the bundle. */
  explicitCommand?: string
  /** Command name used for PATH fallback; defaults by engine. */
  defaultCommand?: string
  /** Engine arguments appended after any runtime prefix. */
  args?: readonly string[]
  /** Candidate bundled roots, each containing `<platform>-<arch>/manifest.json`. */
  runtimeRoots?: readonly string[]
  /** Host platform; defaults to `process.platform`. */
  platform?: string
  /** Host architecture; defaults to `process.arch`. */
  arch?: string
  /** Environment used for bundled runtime hints; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv
  /** Existence probe used by tests; defaults to `existsSync`. */
  exists?: (path: string) => boolean
  /** File reader used by tests; defaults to `readFileSync(path, 'utf8')`. */
  readFile?: (path: string) => string
  /** Node executable override for `runtime: 'node'` entries. */
  nodeExecutable?: string
}

/** Where a resolved engine command comes from. */
export type EngineCommandSource = 'explicit' | 'bundled' | 'path'

/** Result of resolving one engine command. */
export interface ResolvedEngineCommand {
  /** Engine id that was resolved. */
  engine: string
  /** Executable to spawn. */
  command: string
  /** Complete argument vector for the spawn call. */
  args: string[]
  /** Resolution source. */
  source: EngineCommandSource
  /** True when the command came from a bundled runtime. */
  bundled: boolean
  /** Bundled engine version when known. */
  version?: string
  /** Bundled engine license when known. */
  license?: string
  /** Extra environment required by the resolved command (for example `ELECTRON_RUN_AS_NODE`). */
  env: Record<string, string>
  /** Non-fatal manifest problems encountered while scanning candidate roots. */
  issues: string[]
}

/** Resolved Node runtime used to launch node-based engines and built-in MCP servers. */
export interface ResolvedNodeExecutable {
  /** Absolute node executable path. */
  command: string
  /** Extra environment required to treat the executable as Node (for Electron). */
  env: Record<string, string>
  /** Whether the executable came from a desktop bundle or the host runtime. */
  source: 'bundled' | 'host'
}

/** Inputs for building an isolated child environment. */
export interface IsolatedEngineEnvironmentInput {
  /** Engine id used to select its home variable. */
  engine: string
  /** Isolated engine home directory. */
  homeDir: string
  /** Isolated temporary directory. */
  tempDir: string
  /** Base environment; defaults to `process.env`. */
  baseEnv?: NodeJS.ProcessEnv
  /** Explicit environment from model/provider configuration, applied before isolation overrides. */
  extraEnv?: Readonly<Record<string, string>>
}
