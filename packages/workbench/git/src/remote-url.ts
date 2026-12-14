/**
 * Turning a git remote URL into a place to run commands.
 *
 * The remote target for a worktree is not something a user should have to type.
 * If a repository already has `origin` set to `git@box.example:/srv/app.git`,
 * then "where the code lives" is a fact the repository already knows, and asking
 * for it again only creates a second source of truth that can disagree.
 *
 * So this reads the remote URL, and — this is the important half — refuses to
 * guess. Only the two SSH forms are understood: the scp-like shorthand
 * (`user@host:path`) and `ssh://`. An `https://` remote says nothing about where
 * the working tree lives, and a local path says nothing about ssh at all; both
 * return `undefined` so the caller can ask instead of connecting to a host it
 * invented.
 *
 * @module @tarness/git/remote-url
 */

import type { RemoteTarget } from './remote.js'

/** One entry of `git remote -v` / `git remote`, with its URL. */
export interface GitRemoteEntry {
  readonly name: string
  readonly url: string
}

/** A remote that turned out to be usable, plus the name it came from. */
export interface ResolvedRemoteTarget {
  /** Remote name, e.g. `origin`. */
  readonly name: string
  readonly target: RemoteTarget
}

/** `user@host:path`, the scp-like shorthand git accepts. */
const SCP_LIKE = /^(?<user>[A-Za-z0-9._-]+)@(?<host>[A-Za-z0-9._-]+):(?<path>.+)$/u

/** `ssh://user@host:port/path`, with every part optional except the host. */
const SSH_URL = /^ssh:\/\/(?:(?<user>[^@/]+)@)?(?<host>[^:/]+)(?::(?<port>\d+))?\/(?<path>.+)$/u

/**
 * Split a remote URL into an ssh target and a repository path.
 *
 * A `.git` suffix is stripped: the remote path names the bare repository, while
 * worktrees are siblings of the *checkout* on that host, and `git worktree` only
 * accepts a path where a repository already exists. Leaving `.git` on would make
 * every message read `…/app.git-wt-feature`.
 *
 * @param url - the remote URL as git printed it.
 * @returns a target, or `undefined` when the URL is not an ssh form.
 */
export function parseSshRemote(url: string): RemoteTarget | undefined {
  const trimmed = url.trim()
  if (trimmed === '') return undefined

  const ssh = SSH_URL.exec(trimmed)
  if (ssh?.groups !== undefined) {
    const host = ssh.groups.host?.trim() ?? ''
    const path = normalizePath(ssh.groups.path ?? '')
    if (host === '' || path === undefined) return undefined
    const portText = ssh.groups.port
    const port = portText === undefined ? undefined : Number.parseInt(portText, 10)
    if (port !== undefined && (!Number.isInteger(port) || port <= 0 || port > 65_535)) return undefined
    const user = ssh.groups.user?.trim()
    return {
      host,
      ...(user === undefined || user === '' ? {} : { user }),
      ...(port === undefined ? {} : { port }),
      repoPath: path,
    }
  }

  const scp = SCP_LIKE.exec(trimmed)
  if (scp?.groups !== undefined) {
    const host = scp.groups.host?.trim() ?? ''
    const path = normalizePath(scp.groups.path ?? '')
    const user = scp.groups.user?.trim()
    if (host === '' || path === undefined) return undefined
    return { host, ...(user === undefined || user === '' ? {} : { user }), repoPath: path }
  }

  return undefined
}

/**
 * Absolute, no trailing slash, no `.git`.
 * @param raw - the path part of a remote URL.
 * @returns the repository path, or `undefined` when it is not absolute.
 */
function normalizePath(raw: string): string | undefined {
  let path = raw.trim()
  // `git@host:~/repos/app.git` and `ssh://host/~user/app` both name a home path.
  if (path.startsWith('~/')) path = path.slice(2)
  if (!path.startsWith('/')) path = `/${path}`
  path = path.replace(/\/+$/u, '')
  if (path.endsWith('.git')) path = path.slice(0, -4)
  return path === '' ? undefined : path
}

/**
 * Pick the remote to derive a target from.
 *
 * `origin` wins because that is the name every clone gets; otherwise the first
 * remote whose URL parses. A repository with only `https://` remotes yields
 * `undefined` — that is a real answer ("this checkout cannot tell you where the
 * server keeps the repository"), and the caller should prompt rather than
 * connect somewhere arbitrary.
 *
 * @param remotes - output of `git remote -v`, one entry per name.
 * @param preferred - remote name to try first; default `origin`.
 * @returns the chosen remote and its target, or `undefined`.
 */
export function resolveRemoteTarget(
  remotes: readonly GitRemoteEntry[],
  preferred = 'origin',
): ResolvedRemoteTarget | undefined {
  const ordered = [
    ...remotes.filter(entry => entry.name === preferred),
    ...remotes.filter(entry => entry.name !== preferred),
  ]
  for (const entry of ordered) {
    const target = parseSshRemote(entry.url)
    if (target !== undefined) return { name: entry.name, target }
  }
  return undefined
}

/**
 * Parse `git remote -v` output into one entry per remote name.
 *
 * The output repeats every remote twice (fetch and push). Taking the first URL
 * per name is enough: a fetch URL that is ssh is the one that can be reached,
 * and a mismatched push URL is a configuration the caller can override.
 *
 * @param text - stdout of `git remote -v`.
 * @returns entries in the order git printed them.
 */
export function parseRemoteList(text: string): GitRemoteEntry[] {
  const entries: GitRemoteEntry[] = []
  const seen = new Set<string>()
  for (const line of text.replace(/\r\n?/gu, '\n').split('\n')) {
    const match = /^(?<name>\S+)\s+(?<url>\S+)\s+\((?:fetch|push)\)$/u.exec(line.trim())
    if (match?.groups === undefined) continue
    const name = match.groups.name ?? ''
    const url = match.groups.url ?? ''
    if (name === '' || url === '' || seen.has(name)) continue
    seen.add(name)
    entries.push({ name, url })
  }
  return entries
}