/**
 * What a remote SSH target is, and the argv prefix every operation shares.
 *
 * Tarness deliberately drives the user's own OpenSSH client instead of bundling
 * a library: `~/.ssh/config`, agent forwarding, hardware keys, ProxyJump and
 * known_hosts already work there, and nothing native has to be compiled into
 * the app. The cost is that every argv this module builds is handed to a remote
 * login shell, so quoting is not cosmetic — see {@link shellQuote}.
 *
 * @module @tarness/ssh/target
 */

/** Where a remote command runs and how to reach the machine. */
export interface RemoteTarget {
  /** Host or `Host` alias from the user's ssh config. */
  readonly host: string
  /** Login user; omitted keeps whatever the config or the local user decides. */
  readonly user?: string
  /** TCP port; omitted keeps the config default. */
  readonly port?: number
  /** Extra `-o key=value` pairs, e.g. `['ProxyJump=bastion']`. */
  readonly options?: readonly string[]
}

/** Raised when a value cannot be sent over ssh safely or is not usable. */
export class SshFailure extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SshFailure'
  }
}

/** Options appended to every connection unless the caller set its own. */
const DEFAULT_OPTIONS: readonly string[] = [
  // A prompt would hang a background request forever; fail instead.
  'BatchMode=yes',
  'ConnectTimeout=10',
]

/**
 * Quote one word for a POSIX shell.
 *
 * `ssh host cmd arg` does not run `cmd` directly: ssh joins its argv into one
 * string and the remote login shell parses it again. So a branch named
 * `feat/x; rm -rf ~` would be a working remote command without this.
 *
 * @param value - the word to quote.
 * @returns the word, safe to place in a remote command line.
 */
export function shellQuote(value: string): string {
  if (/[\0\n\r]/.test(value)) throw new SshFailure('remote arguments cannot contain newlines or NUL')
  if (value !== '' && /^[A-Za-z0-9_@%+=:,./-]+$/u.test(value)) return value
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/**
 * `user@host`, or bare `host` when no user is configured.
 * @param target - the remote target.
 * @returns the ssh destination argument.
 */
export function destination(target: RemoteTarget): string {
  if (target.host.trim() === '') throw new SshFailure('remote target needs a host')
  if (/[\s\0]/.test(target.host)) throw new SshFailure('remote host cannot contain whitespace or NUL')
  if (target.user !== undefined && /[\s@\0]/.test(target.user)) {
    throw new SshFailure('remote user cannot contain whitespace, "@" or NUL')
  }
  return target.user === undefined || target.user === '' ? target.host : `${target.user}@${target.host}`
}

/**
 * Connection options for one target, caller options first, defaults after.
 * @param target - the remote target.
 * @returns the validated `-o` values.
 */
export function connectionOptions(target: RemoteTarget): string[] {
  const options = [...(target.options ?? [])]
  for (const option of options) {
    if (!/^[A-Za-z][A-Za-z0-9]*=[^\s\0]*$/u.test(option)) throw new SshFailure(`ssh option must read Key=value: ${option}`)
  }
  const names = new Set(options.map(option => option.slice(0, option.indexOf('=')).toLowerCase()))
  for (const fallback of DEFAULT_OPTIONS) {
    const name = fallback.slice(0, fallback.indexOf('=')).toLowerCase()
    if (!names.has(name)) options.push(fallback)
  }
  return options
}

/**
 * Validate a remote absolute path.
 * @param path - the candidate path.
 * @returns the path unchanged.
 */
export function remotePath(path: string): string {
  if (!path.startsWith('/')) throw new SshFailure(`remote path must be absolute: ${path}`)
  if (/[\0\n\r]/u.test(path)) throw new SshFailure('remote path cannot contain newlines or NUL')
  return path
}

/**
 * argv for one ssh invocation, without the remote command itself.
 * @param target - the remote target.
 * @returns `['ssh', ...]`, ready for `spawn` with the command appended.
 */
export function sshBaseArgv(target: RemoteTarget): string[] {
  const argv = ['ssh']
  if (target.port !== undefined) {
    if (!Number.isSafeInteger(target.port) || target.port < 1 || target.port > 65_535) {
      throw new SshFailure(`ssh port is out of range: ${String(target.port)}`)
    }
    argv.push('-p', String(target.port))
  }
  for (const option of connectionOptions(target)) argv.push('-o', option)
  argv.push(destination(target))
  return argv
}

/**
 * argv for `scp` between this machine and a remote target.
 * @param direction - `to` uploads, `from` downloads.
 * @param localPath - local absolute path.
 * @param target - the remote target.
 * @param remote - remote absolute path.
 * @returns `['scp', ...]`.
 */
export function scpArgv(
  direction: 'to' | 'from',
  localPath: string,
  target: RemoteTarget,
  remote: string,
): string[] {
  if (!localPath.startsWith('/') && !/^[A-Za-z]:[\\/]/u.test(localPath)) {
    throw new SshFailure(`local path must be absolute: ${localPath}`)
  }
  const argv = ['scp', '-q']
  if (target.port !== undefined) argv.push('-P', String(target.port))
  for (const option of connectionOptions(target)) argv.push('-o', option)
  // The remote side is `host:path`; scp parses the colon itself, so a path with
  // spaces has to be quoted by the caller-visible shell only on the remote end.
  const endpoint = `${destination(target)}:${remotePath(remote)}`
  if (direction === 'to') argv.push(localPath, endpoint)
  else argv.push(endpoint, localPath)
  return argv
}
/**
 * Refuse remote work unless the operator turned it on.
 *
 * SSH is a door into other machines, so absence of a setting means closed: a
 * fresh install must not be able to reach anything until someone enables it
 * deliberately. The host calls this before building any argv.
 *
 * @param settings - the workbench settings document.
 * @throws SshFailure when the feature is not explicitly enabled.
 */
export function requireSshEnabled(settings: { readonly ssh?: { readonly enabled?: boolean } } | undefined): void {
  if (settings?.ssh?.enabled !== true) {
    throw new SshFailure('SSH is disabled; enable it in Settings > Remote before connecting')
  }
}
