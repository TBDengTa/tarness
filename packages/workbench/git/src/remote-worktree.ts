/**
 * Running the three remote worktree commands, and reading what came back.
 *
 * `remote.ts` deliberately stops at argv: it builds a command line and hands it
 * to whoever owns the connection. This module is that "whoever" — minus the
 * connection. It takes a runner function, so the whole flow (build argv, run,
 * interpret exit status, parse porcelain, match the worktree just created) is
 * testable without a remote host, and the host process still owns the decision
 * to connect.
 *
 * The interpretation is the substance here. `git worktree add` prints progress
 * to stderr on **success** ("Preparing worktree…"), so stderr content alone says
 * nothing; only the exit status does. Conversely git exits non-zero for reasons
 * that deserve different words ("already exists" versus "no such branch"), and
 * the message the user sees is the last line of stderr, not 200 lines of it.
 *
 * @module @tarness/git/remote-worktree
 */

import {
  RemoteFailure,
  parseWorktreeList,
  worktreeAddArgv,
  worktreeListArgv,
  worktreeRemoveArgv,
  type RemoteTarget,
  type RemoteWorktree,
  type RemoteWorktreeAddOptions,
} from './remote.js'

/** What one remote command produced. Mirrors `@tarness/ssh`'s result without depending on it. */
export interface RemoteCommandResult {
  /** Exit status, or `null` when the process never started. */
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
  /** True when the deadline passed. */
  readonly timedOut?: boolean
  /** True when ssh itself failed (it reserves exit 255), not the remote command. */
  readonly connectionFailed?: boolean
}

/** Runs an argv. `@tarness/ssh`'s `runArgv` satisfies this; tests pass a fake. */
export type RemoteCommandRunner = (argv: readonly string[]) => Promise<RemoteCommandResult>

/** Which layer failed. */
export type RemoteWorktreeFailureKind = 'connection' | 'timeout' | 'command' | 'parse' | 'notfound'

/** Raised when a remote worktree operation cannot be completed. */
export class RemoteWorktreeFailure extends Error {
  readonly kind: RemoteWorktreeFailureKind
  /** Remote exit status, when there was one. */
  readonly code: number | null

  constructor(kind: RemoteWorktreeFailureKind, message: string, code: number | null = null) {
    super(message)
    this.name = 'RemoteWorktreeFailure'
    this.kind = kind
    this.code = code
  }
}

/** Longest stderr snippet placed in a message; the rest is git's own noise. */
const MAX_DETAIL = 400

/**
 * The useful part of a failed command's stderr: the last non-empty line, capped.
 *
 * Git puts the actual reason last ("fatal: a branch named 'x' already exists")
 * after progress output and hints, so taking the head would report the least
 * specific line.
 *
 * @param stderr - captured stderr.
 * @returns one line, or `''` when there is nothing to say.
 */
export function failureDetail(stderr: string): string {
  const lines = stderr
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
  const last = lines.at(-1) ?? ''
  return last.length > MAX_DETAIL ? `${last.slice(0, MAX_DETAIL)}…` : last
}

/**
 * A path as the remote machine will spell it.
 *
 * `git worktree list` always reports absolute paths; callers routinely have a
 * path relative to the repository. Resolving against `repoPath` here means the
 * comparison downstream is a string comparison instead of a guess.
 *
 * @param target - remote repository, whose path is the base.
 * @param path - absolute, or relative to the repository root.
 * @returns an absolute path with no trailing slash.
 */
export function resolveRemotePath(target: RemoteTarget, path: string): string {
  const trimmed = path.trim()
  if (trimmed === '') throw new RemoteFailure('a remote worktree path cannot be empty')
  const absolute = trimmed.startsWith('/')
    ? trimmed
    : `${target.repoPath.replace(/\/+$/u, '')}/${trimmed.replace(/^\.\//u, '')}`
  return absolute.replace(/\/+$/u, '')
}

/**
 * Find one entry in a porcelain listing.
 *
 * Exact match first. A suffix match catches the case where the remote repo path
 * goes through a symlink (git reports the resolved path, the caller passed the
 * symlinked one) — but only on segment boundaries, so `/srv/app-old` never
 * matches `/srv/app`.
 *
 * @param worktrees - parsed listing.
 * @param absolute - resolved absolute path.
 * @returns the entry, or `undefined`.
 */
export function findWorktree(
  worktrees: readonly RemoteWorktree[],
  absolute: string,
): RemoteWorktree | undefined {
  const normalized = worktrees.map(entry => entry.path.replace(/\/+$/u, ''))
  const exact = normalized.indexOf(absolute)
  if (exact !== -1) return worktrees[exact]

  // Fallback: a repository reached through a symlink. Git reports the resolved
  // path while the caller passed the symlinked one, so the prefixes differ and
  // only the last segment is comparable. Accept it only when it is unambiguous —
  // two worktrees could legitimately share a directory name, and picking one at
  // random would silently operate on the wrong checkout.
  const wanted = absolute.slice(absolute.lastIndexOf('/') + 1)
  if (wanted === '') return undefined
  const matches: number[] = []
  normalized.forEach((path, index) => {
    if (path.slice(path.lastIndexOf('/') + 1) === wanted) matches.push(index)
  })
  return matches.length === 1 ? worktrees[matches[0]!] : undefined
}

/** Three operations over one remote repository. */
export class RemoteWorktrees {
  readonly #target: RemoteTarget
  readonly #run: RemoteCommandRunner

  /**
   * @param target - which repository, on which host.
   * @param run - executes an argv; the host passes `runArgv`, tests pass a fake.
   */
  constructor(target: RemoteTarget, run: RemoteCommandRunner) {
    this.#target = target
    this.#run = run
  }

  /**
   * Execute one git command remotely and insist it succeeded.
   * @param argv - built by `remote.ts`.
   * @param phase - word used in the failure message.
   * @returns stdout.
   */
  async #execute(argv: readonly string[], phase: string): Promise<string> {
    const result = await this.#run(argv)
    if (result.connectionFailed === true) {
      throw new RemoteWorktreeFailure(
        'connection',
        `${phase}: could not reach ${this.#target.host}${describe(result.stderr)}`,
        result.code,
      )
    }
    if (result.timedOut === true) {
      throw new RemoteWorktreeFailure('timeout', `${phase}: the remote host did not answer in time`, result.code)
    }
    if (result.code !== 0 && result.code !== null) {
      throw new RemoteWorktreeFailure(
        'command',
        `${phase}: ${failureDetail(result.stderr) || `git exited ${result.code}`}`,
        result.code,
      )
    }
    if (result.code === null) {
      throw new RemoteWorktreeFailure('connection', `${phase}: the remote command never started`, null)
    }
    return result.stdout
  }

  /**
   * Every worktree of the remote repository, the main one included.
   * @returns parsed entries in git's order.
   */
  async list(): Promise<RemoteWorktree[]> {
    const stdout = await this.#execute(worktreeListArgv(this.#target), 'listing remote worktrees')
    const entries = parseWorktreeList(stdout)
    if (entries.length === 0 && stdout.trim() !== '') {
      throw new RemoteWorktreeFailure('parse', 'remote worktree listing could not be parsed')
    }
    return entries
  }

  /**
   * Create a worktree and return the entry git now reports.
   *
   * Listing again afterwards is not redundant: it is the only way to learn the
   * resolved absolute path (the caller may have passed a relative one) and to
   * prove the worktree really exists. A zero exit with no entry is treated as a
   * failure rather than a success with an empty result.
   *
   * @param options - path, branch, optional start point.
   * @returns the created entry.
   * @throws {@link RemoteWorktreeFailure} with `notfound` when git said yes and the listing disagrees.
   */
  async add(options: RemoteWorktreeAddOptions): Promise<RemoteWorktree> {
    const absolute = resolveRemotePath(this.#target, options.path)
    await this.#execute(
      worktreeAddArgv(this.#target, { ...options, path: absolute }),
      `creating worktree ${absolute}`,
    )
    const entries = await this.list()
    const created = findWorktree(entries, absolute)
    if (created === undefined) {
      throw new RemoteWorktreeFailure(
        'notfound',
        `git reported success but ${absolute} is not in the remote worktree list`,
      )
    }
    return created
  }

  /**
   * Remove a worktree.
   * @param path - absolute, or relative to the remote repository.
   * @param options - `force` discards local modifications.
   */
  async remove(path: string, options: { force?: boolean } = {}): Promise<void> {
    const absolute = resolveRemotePath(this.#target, path)
    const args: { force?: boolean } = options.force === true ? { force: true } : {}
    await this.#execute(worktreeRemoveArgv(this.#target, absolute, args), `removing worktree ${absolute}`)
  }
}

/** `: last line`, for a connection failure where the cause is usually ssh's own text. */
function describe(stderr: string): string {
  const detail = failureDetail(stderr)
  return detail === '' ? '' : `: ${detail}`
}