/**
 * Resolve which executable launches one engine.
 *
 * Order: an explicitly configured non-default command, then desktop-bundled
 * runtimes under `resources/engines/<platform>-<arch>/`, then the development
 * cache under `.cache/desktop-engines/`, and finally a PATH fallback with the
 * engine's usual command name. Bundled entries always resolve to an absolute
 * executable path and never go through a shell.
 *
 * @module @tarness/dsh-harness-runtime/resolve
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseBundledEngineManifest, safeEngineEntryPath } from './manifest.ts'
import type {
  BundledEngineEntry,
  BundledEngineManifest,
  ResolveEngineOptions,
  ResolvedEngineCommand,
  ResolvedNodeExecutable,
} from './types.ts'

/** Default command names used when no bundle is present. */
export const DEFAULT_ENGINE_COMMANDS: Readonly<Record<string, string>> = {
  codex: 'codex',
  kimi: 'kimi',
  minimax: 'mcode',
  claude: 'claude',
  opencode: 'opencode',
  gemini: 'gemini',
  qwen: 'qwen',
}

function defaultRuntimeRoots(env: NodeJS.ProcessEnv): string[] {
  const roots: string[] = []
  const configured = env.TARNESS_BUNDLED_ENGINES_ROOT
  if (configured !== undefined && configured.trim().length > 0) roots.push(resolve(configured))
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (typeof resourcesPath === 'string' && resourcesPath.length > 0) roots.push(join(resourcesPath, 'engines'))
  const execDir = dirname(process.execPath)
  roots.push(join(execDir, 'resources', 'engines'))
  // The development cache is skipped under Vitest so unit tests stay independent
  // of whether a local packaging run has already populated `.cache`.
  if (env.VITEST !== 'true') roots.push(resolve(process.cwd(), '.cache', 'desktop-engines'))
  return [...new Set(roots)]
}

function isDefaultBareCommand(command: string, engine: string, defaultCommand: string): boolean {
  if (/[\\/]/u.test(command) || /^[A-Za-z]:/u.test(command)) return false
  const known = [engine, defaultCommand, DEFAULT_ENGINE_COMMANDS[engine.toLowerCase()]]
  return known.some(name => name !== undefined && name.toLowerCase() === command.toLowerCase())
}

function nodeInvocation(
  manifest: BundledEngineManifest,
  archRoot: string,
  engineEntryPath: string,
  args: readonly string[],
  options: ResolveEngineOptions,
  exists: (path: string) => boolean,
): { command: string; args: string[]; env: Record<string, string> } {
  const env = options.env ?? process.env
  const candidates: string[] = []
  if (options.nodeExecutable !== undefined && options.nodeExecutable.length > 0) candidates.push(options.nodeExecutable)
  if (env.TARNESS_NODE_RUNTIME !== undefined && env.TARNESS_NODE_RUNTIME.length > 0) candidates.push(env.TARNESS_NODE_RUNTIME)
  if (manifest.node !== undefined && manifest.node.length > 0) {
    candidates.push(safeEngineEntryPath(archRoot, manifest.node))
  }
  for (const candidate of candidates) {
    if (!exists(candidate)) continue
    return { command: candidate, args: [engineEntryPath, ...args], env: {} }
  }
  const electron = process.versions.electron
  if (typeof electron === 'string' && electron.length > 0) {
    return {
      command: process.execPath,
      args: [engineEntryPath, ...args],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    }
  }
  return { command: process.execPath, args: [engineEntryPath, ...args], env: {} }
}

function bundledInvocation(
  manifest: BundledEngineManifest,
  archRoot: string,
  engineDir: string,
  entry: BundledEngineEntry,
  args: readonly string[],
  options: ResolveEngineOptions,
  exists: (path: string) => boolean,
): { command: string; args: string[]; env: Record<string, string> } {
  const engineEntryPath = safeEngineEntryPath(engineDir, entry.entry)
  if (!exists(engineEntryPath)) throw new Error(`entry file is missing: ${engineEntryPath}`)
  if (entry.runtime === 'node') return nodeInvocation(manifest, archRoot, engineEntryPath, args, options, exists)
  return { command: engineEntryPath, args: [...args], env: {} }
}

/**
 * Resolve the executable and complete argument vector for one engine.
 * @param options - engine id, optional explicit command, arguments, and test seams.
 * @returns the chosen command, its arguments, and non-fatal manifest issues.
 */
/**
 * Resolve the Node executable used for node-runtime engines and built-in MCP servers.
 * Prefers a bundled Node runtime from the desktop bundle manifest, then the
 * current Electron binary in Node mode, then the host Node executable.
 * @param options - optional runtime roots, environment, and test seams.
 * @returns an absolute command, any mode environment, and the source.
 */
export function resolveBundledNodeExecutable(
  options: Omit<ResolveEngineOptions, 'engine'> = {},
): ResolvedNodeExecutable {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const exists = options.exists ?? existsSync
  const readFile = options.readFile ?? ((path: string) => readFileSync(path, 'utf8'))
  const roots = options.runtimeRoots ?? defaultRuntimeRoots(env)
  const archName = `${platform}-${arch}`
  for (const root of roots) {
    const archRoot = join(root, archName)
    const manifestPath = join(archRoot, 'manifest.json')
    if (!exists(manifestPath)) continue
    try {
      const manifest = parseBundledEngineManifest(readFile(manifestPath), { platform, arch })
      if (manifest.node === undefined) continue
      const nodePath = safeEngineEntryPath(archRoot, manifest.node)
      if (exists(nodePath)) return { command: nodePath, env: {}, source: 'bundled' }
    } catch {
      continue
    }
  }
  const electron = process.versions.electron
  if (typeof electron === 'string' && electron.length > 0) {
    return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' }, source: 'host' }
  }
  return { command: process.execPath, env: {}, source: 'host' }
}

export function resolveEngineCommand(options: ResolveEngineOptions): ResolvedEngineCommand {
  const engine = options.engine.toLowerCase()
  const defaultCommand = options.defaultCommand ?? DEFAULT_ENGINE_COMMANDS[engine] ?? engine
  const args = [...(options.args ?? [])]
  const explicit = options.explicitCommand?.trim() ?? ''
  if (explicit.length > 0 && !isDefaultBareCommand(explicit, engine, defaultCommand)) {
    return {
      engine,
      command: explicit,
      args,
      source: 'explicit',
      bundled: false,
      env: {},
      issues: [],
    }
  }

  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const exists = options.exists ?? existsSync
  const readFile = options.readFile ?? ((path: string) => readFileSync(path, 'utf8'))
  const roots = options.runtimeRoots ?? defaultRuntimeRoots(env)
  const issues: string[] = []
  const archName = `${platform}-${arch}`

  for (const root of roots) {
    const archRoot = join(root, archName)
    const manifestPath = join(archRoot, 'manifest.json')
    if (!exists(manifestPath)) continue
    let manifest: BundledEngineManifest
    try {
      manifest = parseBundledEngineManifest(readFile(manifestPath), { platform, arch })
    } catch (error: unknown) {
      issues.push(`${manifestPath}: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    const entry = manifest.engines[engine]
    if (entry === undefined) {
      issues.push(`${manifestPath}: no entry for engine "${engine}"`)
      continue
    }
    const engineDir = join(archRoot, engine)
    try {
      const invocation = bundledInvocation(manifest, archRoot, engineDir, entry, args, options, exists)
      return {
        engine,
        command: invocation.command,
        args: invocation.args,
        source: 'bundled',
        bundled: true,
        version: entry.version,
        license: entry.license,
        env: invocation.env,
        issues,
      }
    } catch (error: unknown) {
      issues.push(`${manifestPath}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return {
    engine,
    command: defaultCommand,
    args,
    source: 'path',
    bundled: false,
    env: {},
    issues,
  }
}
