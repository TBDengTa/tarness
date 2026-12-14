/**
 * Deriving an ssh target from the repository's own remote URL.
 *
 * Deliberately a copy of `packages/workbench/git/src/remote-url.ts`, not an
 * import: `apps/workbench` cannot depend on the workbench packages yet (no
 * workspace edge, no lockfile importer, no `node_modules` link — see
 * `docs/P3-10.md`). The app already carries its own git plumbing for the same
 * reason (`git-process.ts` rather than `@tarness/git`), so this follows the
 * house pattern.
 *
 * Keeping the two in sync is a known cost. When the dependency edge lands, delete
 * this file and import the package; the tests here are written to the same cases
 * so the swap is mechanical.
 *
 * Only the two ssh forms are read. `https://` says nothing about which machine
 * holds a working copy, so it returns `undefined` and the caller asks instead of
 * connecting to a host it invented.
 */

/** One remote, as `git remote -v` reports it. */
export interface GitRemoteEntry {
  readonly name: string;
  readonly url: string;
}

/** Where a remote repository lives and how to reach it. */
export interface RemoteTarget {
  readonly host: string;
  readonly user?: string;
  readonly port?: number;
  /** Absolute path of the repository on the remote machine. */
  readonly repoPath: string;
}

/** A remote that turned out to be reachable over ssh. */
export interface ResolvedRemoteTarget {
  readonly name: string;
  readonly target: RemoteTarget;
}

/** `user@host:path`, the scp-like shorthand git accepts. */
const SCP_LIKE = /^(?<user>[A-Za-z0-9._-]+)@(?<host>[A-Za-z0-9._-]+):(?<path>.+)$/u;

/** `ssh://user@host:port/path`, every part optional except the host. */
const SSH_URL = /^ssh:\/\/(?:(?<user>[^@/]+)@)?(?<host>[^:/]+)(?::(?<port>\d+))?\/(?<path>.+)$/u;

/**
 * Absolute, no trailing slash, no `.git`.
 * @param raw - the path part of a remote URL.
 * @returns the repository path, or `undefined` when nothing is left.
 */
function normalizePath(raw: string): string | undefined {
  let path = raw.trim();
  if (path.startsWith("~/")) path = path.slice(2);
  if (!path.startsWith("/")) path = `/${path}`;
  path = path.replace(/\/+$/u, "");
  if (path.endsWith(".git")) path = path.slice(0, -4);
  return path === "" ? undefined : path;
}

/**
 * Split a remote URL into an ssh target and a repository path.
 *
 * `.git` is stripped because `git worktree add` needs a path that does not exist
 * yet; keeping the suffix would name every worktree `app.git-wt-feature`.
 *
 * @param url - the URL as git printed it.
 * @returns a target, or `undefined` for anything that is not an ssh form.
 */
export function parseSshRemote(url: string): RemoteTarget | undefined {
  const trimmed = url.trim();
  if (trimmed === "") return undefined;

  const ssh = SSH_URL.exec(trimmed);
  if (ssh?.groups !== undefined) {
    const host = ssh.groups.host?.trim() ?? "";
    const path = normalizePath(ssh.groups.path ?? "");
    if (host === "" || path === undefined) return undefined;
    const portText = ssh.groups.port;
    const port = portText === undefined ? undefined : Number.parseInt(portText, 10);
    // An out-of-range port is a typo in the config, not a request for the default.
    if (port !== undefined && (!Number.isInteger(port) || port <= 0 || port > 65_535)) return undefined;
    const user = ssh.groups.user?.trim();
    return {
      host,
      ...(user === undefined || user === "" ? {} : { user }),
      ...(port === undefined ? {} : { port }),
      repoPath: path,
    };
  }

  const scp = SCP_LIKE.exec(trimmed);
  if (scp?.groups !== undefined) {
    const host = scp.groups.host?.trim() ?? "";
    const path = normalizePath(scp.groups.path ?? "");
    const user = scp.groups.user?.trim();
    if (host === "" || path === undefined) return undefined;
    return { host, ...(user === undefined || user === "" ? {} : { user }), repoPath: path };
  }

  return undefined;
}

/**
 * Parse `git remote -v` into one entry per name.
 *
 * Every remote is printed twice (fetch and push). The fetch URL is the one that
 * has to be reachable, so it wins; a differing push URL is a separate config
 * question the caller can override by name.
 *
 * @param text - stdout of `git remote -v`.
 * @returns entries in git's order.
 */
export function parseRemoteList(text: string): GitRemoteEntry[] {
  const entries: GitRemoteEntry[] = [];
  const seen = new Set<string>();
  for (const line of text.replace(/\r\n?/gu, "\n").split("\n")) {
    const match = /^(?<name>\S+)\s+(?<url>\S+)\s+\((?:fetch|push)\)$/u.exec(line.trim());
    if (match?.groups === undefined) continue;
    const name = match.groups.name ?? "";
    const url = match.groups.url ?? "";
    if (name === "" || url === "" || seen.has(name)) continue;
    seen.add(name);
    entries.push({ name, url });
  }
  return entries;
}

/**
 * Pick the remote to derive a target from: `origin` first, then the first that
 * parses. A repository with only https remotes yields `undefined`, which is a
 * real answer — this checkout cannot say where the server keeps the repository.
 *
 * @param remotes - parsed remote list.
 * @param preferred - remote name to try first.
 * @returns the chosen remote and its target, or `undefined`.
 */
export function resolveRemoteTarget(
  remotes: readonly GitRemoteEntry[],
  preferred = "origin",
): ResolvedRemoteTarget | undefined {
  const ordered = [
    ...remotes.filter((entry) => entry.name === preferred),
    ...remotes.filter((entry) => entry.name !== preferred),
  ];
  for (const entry of ordered) {
    const target = parseSshRemote(entry.url);
    if (target !== undefined) return { name: entry.name, target };
  }
  return undefined;
}