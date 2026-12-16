/**
 * Isolated environment construction for bundled engines.
 *
 * Bundled engines must never read the user's own `~/.codex`, `~/.kimi-code`,
 * or `~/.minimax-code`, nor inherit credentials the user exported for another
 * tool. This module scrubs those names and points every engine at a directory
 * owned by Tarness.
 *
 * @module @tarness/dsh-harness-runtime/env
 */

import { join } from 'node:path'

/** Environment variables each known engine reads for its home directory. */
const ENGINE_HOME_VARIABLES: Readonly<Record<string, readonly string[]>> = {
  codex: ['CODEX_HOME'],
  kimi: ['KIMI_CODE_HOME'],
  minimax: ['MINIMAX_DATA_DIR', 'MAVIS_DATA_DIR'],
  claude: ['CLAUDE_CONFIG_DIR'],
  opencode: ['OPENCODE_CONFIG_DIR'],
}

const ALL_HOME_VARIABLES: readonly string[] = Object.values(ENGINE_HOME_VARIABLES).flat()

/** Credential-shaped variables are never inherited implicitly. */
const CREDENTIAL_NAME = /(?:API_?KEY|TOKEN|SECRET|PASSWORD)/iu

/**
 * Return the environment variables that relocate one engine's home directory.
 * @param engine - engine id, for example `codex`, `kimi`, or `minimax`.
 * @returns the variable names the engine honors; empty when unknown.
 */
export function engineHomeVariables(engine: string): readonly string[] {
  return ENGINE_HOME_VARIABLES[engine.toLowerCase()] ?? []
}

/**
 * Build the environment entries that point one engine at an isolated home.
 * @param engine - engine id.
 * @param homeDir - absolute isolated home directory.
 * @returns environment entries for the engine's home variables.
 */
export function engineHomeEnv(engine: string, homeDir: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const name of engineHomeVariables(engine)) env[name] = homeDir
  return env
}

/**
 * Build a scrubbed environment for one bundled engine child process.
 *
 * The base environment keeps ordinary system variables (PATH, locale, proxy,
 * certificates) but drops every engine home variable and credential-shaped
 * variable. Explicit engine configuration is layered next, then Tarness-owned
 * isolation values win: `HOME`/`USERPROFILE`, temp directories, and the
 * engine-specific home variable all point inside the Tarness data directory.
 * @param input - engine id, isolated directories, base and explicit environments.
 * @returns a fresh environment object safe to hand to the child spawn.
 */
export function buildIsolatedEngineEnvironment(input: {
  engine: string
  homeDir: string
  tempDir: string
  baseEnv?: NodeJS.ProcessEnv
  extraEnv?: Readonly<Record<string, string>>
}): Record<string, string> {
  const engine = input.engine.toLowerCase()
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(input.baseEnv ?? process.env)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (ALL_HOME_VARIABLES.some(name => name.toUpperCase() === upper)) continue
    if (CREDENTIAL_NAME.test(key)) continue
    env[key] = value
  }
  if (input.extraEnv !== undefined) {
    for (const [key, value] of Object.entries(input.extraEnv)) env[key] = value
  }
  // Isolation wins over inherited or explicitly supplied home locations.
  for (const name of ALL_HOME_VARIABLES) Reflect.deleteProperty(env, name)
  env.HOME = input.homeDir
  env.USERPROFILE = input.homeDir
  env.TMP = input.tempDir
  env.TEMP = input.tempDir
  env.TMPDIR = input.tempDir
  env.XDG_CONFIG_HOME = join(input.homeDir, 'config')
  env.XDG_DATA_HOME = join(input.homeDir, 'data')
  env.XDG_CACHE_HOME = join(input.homeDir, 'cache')
  env.XDG_STATE_HOME = join(input.homeDir, 'state')
  Object.assign(env, engineHomeEnv(engine, input.homeDir))
  return env
}
