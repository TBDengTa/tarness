/**
 * Isolated engine homes.
 *
 * An external engine must never read the user's own `~/.codex` or `~/.kimi`:
 * those may hold a different account, and reusing them would silently bind the
 * session to credentials the user never chose here. Every engine therefore gets
 * its own directory per provider profile.
 *
 * @module @tarness/dsh-harness-config/home
 */

import { join } from 'node:path'

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/u

function assertSegment(value: string, what: string): string {
  if (!SAFE_SEGMENT.test(value) || value === '.' || value === '..') {
    throw new Error(`${what} "${value}" is not a safe path segment`)
  }
  return value
}

/**
 * Build the isolated home for one engine profile.
 * @param root - bridge root, typically `<Tarness data>/engines`.
 * @param engine - engine id, used as the first segment.
 * @param profileId - provider profile id, used as the second segment.
 * @returns an absolute path with both segments validated.
 */
export function isolatedEngineHome(root: string, engine: string, profileId: string): string {
  return join(root, assertSegment(engine, 'engine'), assertSegment(profileId, 'profile id'))
}

/**
 * Environment variable that relocates each engine's home directory.
 * @param engine - engine id.
 * @returns the variable name, or undefined when the engine reads a fixed path.
 */
export function engineHomeVariable(engine: string): string | undefined {
  switch (engine) {
    case 'codex': return 'CODEX_HOME'
    case 'claude': return 'CLAUDE_CONFIG_DIR'
    // Official Kimi Code CLI docs (configuration/env-vars): KIMI_CODE_HOME relocates ~/.kimi-code.
    case 'kimi': return 'KIMI_CODE_HOME'
    // Official MiniMax Code CLI docs (configuration): MINIMAX_DATA_DIR relocates ~/.minimax.
    case 'minimax': return 'MINIMAX_DATA_DIR'
    case 'opencode': return 'OPENCODE_CONFIG_DIR'
    default: return undefined
  }
}
