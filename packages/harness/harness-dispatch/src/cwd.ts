/**
 * Resolve the working directory an engine session starts in.
 *
 * Sessions move between directories (worktrees, including SSH worktrees) by
 * appending `workspace-root/change`; the working-directory service projects
 * that into the current local directory and, when a non-local environment is
 * selected, the environment handle and remote directory. Dispatch reads that
 * projection instead of requiring callers to pass `cwd` by hand.
 *
 * @module @tarness/dsh-harness-dispatch/cwd
 */

import { brandString } from '@tarness/dsh-brand'
import type { SessionId } from '@tarness/dsh-session'
import type {} from '@tarness/dsh-session'
import type {} from '@tarness/dsh-working-directory'

/** Directory facts projected from one live session. */
export interface DispatchDirectoryFacts {
  /** Original project directory recorded in the session header. */
  readonly headerCwd?: string
  /** Current local directory after worktree moves. */
  readonly localCwd?: string
  /** Selected non-local environment, when the session moved to a worktree on another host. */
  readonly environment?: { readonly id: string; readonly cwd: string }
}

/** Resolved engine working directory. */
export interface DispatchDirectory extends DispatchDirectoryFacts {
  /** Directory the engine process should use. */
  readonly cwd: string
  /** Where the directory came from. */
  readonly source: 'environment' | 'session' | 'header' | 'fallback'
}

/**
 * Choose the engine directory from projected facts.
 * @param facts - directory facts; every field is optional.
 * @param fallback - directory used when the session has no recorded directory.
 * @returns the directory and where it came from.
 */
export function pickDispatchDirectory(facts: DispatchDirectoryFacts, fallback: string): DispatchDirectory {
  if (facts.environment !== undefined) {
    return { ...facts, cwd: facts.environment.cwd, source: 'environment' }
  }
  if (facts.localCwd !== undefined && facts.localCwd.length > 0) {
    return { ...facts, cwd: facts.localCwd, source: 'session' }
  }
  if (facts.headerCwd !== undefined && facts.headerCwd.length > 0) {
    return { ...facts, cwd: facts.headerCwd, source: 'header' }
  }
  return { ...facts, cwd: fallback, source: 'fallback' }
}

/**
 * Read the live session's directory facts from host services.
 * @param ctx - host context; missing services degrade to no facts.
 * @param sessionId - session identity owned by the caller.
 * @returns projected facts, or an empty object when the session is not live.
 */
export function readSessionDirectoryFacts(
  ctx: { get(name: string): unknown },
  sessionId: string,
): DispatchDirectoryFacts {
  const sessions = ctx.get('sessions') as { get(id: SessionId): import('@tarness/dsh-session').Session | undefined } | undefined
  const session = sessions?.get(brandString<SessionId>(sessionId))
  if (session === undefined) return {}
  const headerCwd = session.header.cwd
  const workingDirectory = ctx.get('workingDirectory') as import('@tarness/dsh-working-directory').WorkingDirectoryService | undefined
  if (workingDirectory === undefined) {
    return headerCwd === undefined ? {} : { headerCwd }
  }
  const environment = workingDirectory.environment(session)
  const localCwd = workingDirectory.get(session)
  return {
    ...(headerCwd === undefined ? {} : { headerCwd }),
    ...(localCwd.length === 0 ? {} : { localCwd }),
    ...(environment === undefined ? {} : { environment }),
  }
}
