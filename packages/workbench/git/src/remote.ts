/**
 * Git over SSH, restricted to worktree plumbing.
 *
 * Agents can run on a remote box, which only helps if their working directory
 * is a real worktree there. The workbench therefore needs three remote
 * operations and nothing else: create a worktree, list them, remove one.
 *
 * Everything here builds an argv array; nothing executes. That keeps the
 * command construction testable on a machine with no remote host, and it keeps
 * the decision to connect in the host process, where the connection pool and
 * the user's credentials already live. Arguments are shell-quoted because ssh
 * hands the tail of its argv to a remote login shell — without quoting, a
 * branch called `feat/x; rm -rf ~` would be a working remote command.
 */

/** Where a remote repository lives and how to reach the machine. */
export interface RemoteTarget {
  readonly host: string
  readonly user?: string
  /** TCP port for ssh; omitted means the client default. */
  readonly port?: number
  /** Absolute path of the repository on the remote machine. */
  readonly repoPath: string
  /** Extra `ssh -o key=value` options, e.g. `['ConnectTimeout=10']`. */
  readonly options?: readonly string[]
}

/** Raised when a value cannot be passed to a remote shell safely. */
export class RemoteFailure extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RemoteFailure'
  }
}

/** Quote one word for a POSIX shell. */
export function shellQuote(value: string): string {
  if (/[\0\n\r]/.test(value)) throw new RemoteFailure('remote arguments cannot contain newlines or NUL')
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value) && value !== '') return value
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/** `user@host`, or bare `host` when no user is configured. */
export function destination(target: RemoteTarget): string {
  if (target.host.trim() === '') throw new RemoteFailure('remote target needs a host')
  return target.user === undefined || target.user === '' ? target.host : `${target.user}@${target.host}`
}

/**
 * Wrap a git invocation so it runs on the remote machine.
 * @returns argv for `execFile('ssh', argv)`.
 */
export function sshArgv(target: RemoteTarget, gitArgs: readonly string[]): string[] {
  if (!target.repoPath.startsWith('/')) {
    throw new RemoteFailure(`remote repository path must be absolute: ${target.repoPath}`)
  }
  const argv: string[] = ['ssh']
  if (target.port !== undefined) argv.push('-p', String(target.port))
  for (const option of target.options ?? []) argv.push('-o', option)
  // `--` terminates ssh's own options; it must come *before* the destination,
  // because everything after the destination is the remote command. Placed after,
  // it became the command's first word and every remote git call died on
  // `--: command not found`.
  argv.push('-o', 'BatchMode=yes', '--', destination(target))
  argv.push('git', '-C', shellQuote(target.repoPath))
  for (const arg of gitArgs) argv.push(shellQuote(arg))
  return argv
}

export interface RemoteWorktreeAddOptions {
  /** Directory to create, absolute or relative to the remote repository root. */
  readonly path: string
  /** Branch to check out; created from `base` when it does not exist yet. */
  readonly branch: string
  /** Start point for a new branch. */
  readonly base?: string
}

/** `git worktree add -b <branch> <path> [<base>]`, run remotely. */
export function worktreeAddArgv(target: RemoteTarget, options: RemoteWorktreeAddOptions): string[] {
  const argv = ['worktree', 'add']
  if (options.base !== undefined) argv.push('-b', options.branch, options.path, options.base)
  else argv.push(options.path, options.branch)
  return sshArgv(target, argv)
}

/**
 * `git worktree list --porcelain`, run remotely.
 *
 * Porcelain output is the only machine-readable form git offers here, and it
 * stays stable across versions, unlike the aligned table.
 */
export function worktreeListArgv(target: RemoteTarget): string[] {
  return sshArgv(target, ['worktree', 'list', '--porcelain'])
}

/** `git worktree remove`, run remotely; `force` only when the caller says so. */
export function worktreeRemoveArgv(
  target: RemoteTarget,
  worktreePath: string,
  options: { force?: boolean } = {},
): string[] {
  const argv = ['worktree', 'remove']
  if (options.force === true) argv.push('--force')
  argv.push(worktreePath)
  return sshArgv(target, argv)
}

/** One entry of `git worktree list --porcelain`. */
export interface RemoteWorktree {
  readonly path: string
  readonly head: string | null
  readonly branch: string | null
  readonly bare: boolean
  readonly detached: boolean
  readonly prunable: boolean
}

/**
 * Read porcelain worktree output into records.
 * @param text - stdout of `git worktree list --porcelain`.
 */
export function parseWorktreeList(text: string): RemoteWorktree[] {
  const result: RemoteWorktree[] = []
  let path: string | null = null
  let head: string | null = null
  let branch: string | null = null
  let bare = false
  let detached = false
  let prunable = false

  const flush = (): void => {
    if (path === null) return
    result.push({ path, head, branch, bare, detached, prunable })
    path = null
    head = null
    branch = null
    bare = false
    detached = false
    prunable = false
  }

  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (line === '') {
      flush()
      continue
    }
    if (line.startsWith('worktree ')) {
      flush()
      path = line.slice('worktree '.length)
      continue
    }
    if (line.startsWith('HEAD ')) {
      head = line.slice('HEAD '.length)
      continue
    }
    if (line.startsWith('branch ')) {
      branch = line.slice('branch '.length).replace(/^refs\/heads\//, '')
      continue
    }
    if (line === 'bare') bare = true
    else if (line === 'detached') detached = true
    else if (line.startsWith('prunable')) prunable = true
  }
  flush()
  return result
}