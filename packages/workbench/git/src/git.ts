import { execFile } from 'node:child_process'

/** A git invocation that exited non-zero, carrying the argv that failed. */
export class GitFailure extends Error {
  readonly argv: readonly string[]
  readonly code: number | null

  constructor(argv: readonly string[], code: number | null, stderr: string) {
    super(stderr.trim() || `git ${argv.join(' ')} exited with ${String(code)}`)
    this.name = 'GitFailure'
    this.argv = argv
    this.code = code
  }
}

export interface GitRunOptions {
  /** Working directory the command runs in; usually a worktree root. */
  readonly cwd: string
  /** Kill the child after this many milliseconds. */
  readonly timeoutMs?: number
  /** Environment overrides; merged over the parent environment. */
  readonly env?: Readonly<Record<string, string>>
}

export interface GitOutput {
  readonly stdout: string
  readonly stderr: string
}

const DEFAULT_TIMEOUT_MS = 20_000
const MAX_BUFFER = 32 * 1024 * 1024

/**
 * Runs one git command and resolves with its raw text output.
 *
 * Everything in this package funnels through here: no shell, no string
 * concatenation, so a path from the renderer can never turn into a second
 * command. Git is asked to stay non-interactive — a credential prompt would
 * otherwise hang the Electron main process.
 */
export function runGit(argv: readonly string[], options: GitRunOptions): Promise<GitOutput> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...argv],
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          ...options.env,
        },
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          const code = typeof error.code === 'number' ? error.code : null
          reject(new GitFailure(argv, code, stderr || error.message))
          return
        }
        resolve({ stdout, stderr })
      },
    )
  })
}

/** Resolves the absolute worktree root that contains `cwd`. */
export async function resolveRepositoryRoot(cwd: string): Promise<string> {
  const { stdout } = await runGit(['rev-parse', '--show-toplevel'], { cwd })
  return stdout.trim()
}
