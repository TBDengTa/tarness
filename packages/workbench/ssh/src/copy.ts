/**
 * Move one file in either direction with the user's own `scp`.
 *
 * Transfers are deliberately dumb: no resume, no delta, no archive mode. The
 * workbench needs to push a build artifact and pull a log, and both should
 * behave exactly like the command the user would type — same config, same keys,
 * same known_hosts.
 *
 * @module @tarness/ssh/copy
 */

import { spawn as nodeSpawn } from 'node:child_process'
import { scpArgv, SshFailure, type RemoteTarget } from './target.js'

/** Default deadline for one transfer; large files are the caller's problem. */
export const DEFAULT_COPY_TIMEOUT_MS = 10 * 60 * 1000

/** Knobs for one transfer. */
export interface CopyOptions {
  /** Deadline in milliseconds. */
  readonly timeoutMs?: number
  /** Injected spawn; tests substitute a fake. */
  readonly spawn?: typeof nodeSpawn
}

/** Outcome of one transfer. */
export interface CopyResult {
  /** scp exit status. */
  readonly code: number | null
  /** True when the deadline passed and scp was killed. */
  readonly timedOut: boolean
  /** True when scp failed for connection reasons (exit 255). */
  readonly connectionFailed: boolean
  /** scp's own stderr. */
  readonly stderr: string
}

async function copy(
  direction: 'to' | 'from',
  localPath: string,
  target: RemoteTarget,
  remote: string,
  options: CopyOptions,
): Promise<CopyResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_COPY_TIMEOUT_MS
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new SshFailure('timeoutMs must be a positive integer')
  const argv = scpArgv(direction, localPath, target, remote)
  const spawn = options.spawn ?? nodeSpawn
  const child = spawn(argv[0] as string, argv.slice(1), { stdio: ['ignore', 'ignore', 'pipe'] })
  const stderr: Buffer[] = []
  let timedOut = false
  child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk))
  const timer = setTimeout(() => {
    timedOut = true
    child.kill('SIGKILL')
  }, timeoutMs)
  timer.unref?.()
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', (error: Error) => reject(new SshFailure(`scp could not start: ${error.message}`)))
    child.once('close', (exitCode: number | null) => resolve(exitCode))
  }).finally(() => clearTimeout(timer))
  return { code, timedOut, connectionFailed: code === 255, stderr: Buffer.concat(stderr).toString('utf8') }
}

/**
 * Upload one local file.
 * @param target - destination host.
 * @param localPath - absolute local file path.
 * @param remote - absolute remote path.
 * @param options - deadline and injection.
 * @returns the transfer outcome.
 */
export function putFile(
  target: RemoteTarget,
  localPath: string,
  remote: string,
  options: CopyOptions = {},
): Promise<CopyResult> {
  return copy('to', localPath, target, remote, options)
}

/**
 * Download one remote file.
 * @param target - source host.
 * @param remote - absolute remote file path.
 * @param localPath - absolute local destination path.
 * @param options - deadline and injection.
 * @returns the transfer outcome.
 */
export function fetchFile(
  target: RemoteTarget,
  remote: string,
  localPath: string,
  options: CopyOptions = {},
): Promise<CopyResult> {
  return copy('from', localPath, target, remote, options)
}