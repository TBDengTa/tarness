/**
 * Run one command on a remote host and bring back what it printed.
 *
 * Two properties matter more than speed here. First, a request must never hang
 * the workbench: ssh gets a deadline and is killed when it passes, because a
 * vanished host otherwise waits forever on a TCP retransmit. Second, output is
 * bounded: a remote `yes` would otherwise fill memory before anyone could stop
 * it, so stdout and stderr are capped and the truncation is reported rather than
 * hidden.
 *
 * @module @tarness/ssh/exec
 */

import { spawn as nodeSpawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'
import { SshFailure, shellQuote, sshBaseArgv, type RemoteTarget } from './target.js'

/** Output cap per stream; a truncated result says so instead of pretending. */
export const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024

/** Default deadline for one remote command. */
export const DEFAULT_TIMEOUT_MS = 30_000

/** What one remote command produced. */
export interface RemoteResult {
  /** Exit status the remote shell reported, or `null` when ssh itself failed to start. */
  readonly code: number | null
  /** Captured stdout, possibly truncated. */
  readonly stdout: string
  /** Captured stderr, possibly truncated. */
  readonly stderr: string
  /** True when either stream hit {@link RemoteExecutionOptions.maxOutputBytes}. */
  readonly truncated: boolean
  /** True when the deadline passed and ssh was killed. */
  readonly timedOut: boolean
  /** True when the failure came from the connection (ssh exit 255), not the command. */
  readonly connectionFailed: boolean
}

/** Knobs for one execution. */
export interface RemoteExecutionOptions {
  /** Deadline in milliseconds; the child is killed with SIGKILL when it passes. */
  readonly timeoutMs?: number
  /** Per-stream byte cap. */
  readonly maxOutputBytes?: number
  /** Overrides `process.env` for the child (tests, proxies). */
  readonly env?: NodeJS.ProcessEnv
  /** Injected spawn; tests substitute a fake so nothing leaves the machine. */
  readonly spawn?: typeof nodeSpawn
}

/**
 * Run one shell command on the remote host.
 *
 * The command goes through `sh -lc` on the remote side with the caller's
 * quoting preserved: ssh joins its argv into a single string, so the words are
 * quoted once here and the remote shell sees exactly what was intended.
 *
 * @param target - where to run.
 * @param command - shell command text; executed by the remote login shell.
 * @param options - deadline, caps and injection points.
 * @returns the exit status and both streams.
 * @throws SshFailure when the command is empty or carries NUL.
 */
export async function runRemote(
  target: RemoteTarget,
  command: string,
  options: RemoteExecutionOptions = {},
): Promise<RemoteResult> {
  if (command.trim() === '') throw new SshFailure('remote command must not be empty')
  if (command.includes('\0')) throw new SshFailure('remote command cannot contain NUL')
  return await runArgv([...sshBaseArgv(target), '--', command], options)
}

/**
 * Run an already-built argv to completion and capture what it printed.
 *
 * `runRemote` is the convenient shape — a target and a command string — but
 * callers that build a full ssh line themselves (`@tarness/git`'s remote
 * worktree argv, for one) would otherwise have to re-quote their arguments into
 * a string just to have them taken apart again. This is the same execution,
 * skipping that round trip: the words reach ssh exactly as built, so the two
 * modules cannot disagree about quoting.
 *
 * @param argv - the complete argv, `argv[0]` being the program.
 * @param options - deadline, caps and injection points.
 * @returns the exit status and both streams.
 * @throws SshFailure when the argv is empty, contains NUL, or ssh cannot start.
 */
export async function runArgv(
  argv: readonly string[],
  options: RemoteExecutionOptions = {},
): Promise<RemoteResult> {
  if (argv.length === 0) throw new SshFailure('a command needs at least one argv entry')
  if (argv.some(word => word.includes('\0'))) throw new SshFailure('argv entries cannot contain NUL')
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new SshFailure('timeoutMs must be a positive integer')
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0) throw new SshFailure('maxOutputBytes must be a positive integer')

  const spawn = options.spawn ?? nodeSpawn
  const child = spawn(argv[0]!, argv.slice(1), {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: options.env ?? process.env,
  }) as ChildProcessByStdio<null, Readable, Readable>

  const stdout: Buffer[] = []
  const stderr: Buffer[] = []
  let stdoutBytes = 0
  let stderrBytes = 0
  let truncated = false
  let timedOut = false

  const collect = (chunks: Buffer[], value: Buffer, seen: number): number => {
    if (seen >= maxOutputBytes) {
      truncated = true
      return seen
    }
    const room = maxOutputBytes - seen
    if (value.length > room) truncated = true
    chunks.push(room >= value.length ? value : value.subarray(0, room))
    return seen + Math.min(value.length, room)
  }

  child.stdout.on('data', (chunk: Buffer) => {
    stdoutBytes = collect(stdout, chunk, stdoutBytes)
  })
  child.stderr.on('data', (chunk: Buffer) => {
    stderrBytes = collect(stderr, chunk, stderrBytes)
  })

  const timer = setTimeout(() => {
    timedOut = true
    // SIGKILL, not SIGTERM: a stuck ssh may ignore the polite signal.
    child.kill('SIGKILL')
  }, timeoutMs)
  // A pending timer must not keep the process alive after the child settled.
  timer.unref?.()

  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', (error: Error) => reject(new SshFailure(`ssh could not start: ${error.message}`)))
    child.once('close', (exitCode: number | null) => resolve(exitCode))
  }).finally(() => clearTimeout(timer))

  return {
    code,
    stdout: Buffer.concat(stdout).toString('utf8'),
    stderr: Buffer.concat(stderr).toString('utf8'),
    truncated,
    timedOut,
    // ssh reserves 255 for its own failures, so a 255 never comes from the command.
    connectionFailed: code === 255,
  }
}

/**
 * Quote a list of words into one remote command line.
 * @param words - the words, unquoted.
 * @returns the single command string.
 */
export function remoteCommandLine(words: readonly string[]): string {
  if (words.length === 0) throw new SshFailure('remote command needs at least one word')
  return words.map(shellQuote).join(' ')
}