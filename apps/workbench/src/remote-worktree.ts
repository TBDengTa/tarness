/**
 * Creating, listing and removing git worktrees on a machine reached over ssh.
 *
 * The logic is the same as `@tarness/git`'s `RemoteWorktrees`, and the reasons it
 * exists in the app as well are in `src/remote-target.ts`: no dependency edge
 * yet. What differs is the tail — this module also owns the process, because in
 * the app that is a detail of the host, not of a renderer.
 *
 * Three decisions carry the weight:
 *
 * - **Quoting.** `ssh host -- git worktree add /srv/x feat/y` does not run git
 *   directly: ssh joins its argv into one string and the remote login shell
 *   parses it again. A branch called `feat/x; rm -rf ~` would therefore be a
 *   working command without quoting, so every word is quoted here.
 * - **Exit status, not stderr.** `git worktree add` prints progress to stderr on
 *   success (`Preparing worktree…`), so stderr content proves nothing.
 * - **Last line of stderr.** Git puts the reason after the progress and hints;
 *   reporting the first line reports the least specific one.
 *
 * `BatchMode=yes` is always set: a background call that stops at a password
 * prompt hangs the workbench forever.
 */

import { spawn } from "node:child_process";

import type { RemoteTarget } from "./remote-target.js";

/** What one remote command produced. */
export interface RemoteCommandResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** True when the deadline passed and ssh was killed. */
  readonly timedOut?: boolean;
}

/** Runs an argv. Tests pass a fake so nothing leaves the machine. */
export type RemoteCommandRunner = (argv: readonly string[]) => Promise<RemoteCommandResult>;

/** Which layer failed. */
export type RemoteWorktreeFailureKind = "connection" | "timeout" | "command" | "parse" | "notfound";

/** Raised when a remote worktree operation cannot be completed. */
export class RemoteWorktreeFailure extends Error {
  readonly kind: RemoteWorktreeFailureKind;
  readonly code: number | null;

  constructor(kind: RemoteWorktreeFailureKind, message: string, code: number | null = null) {
    super(message);
    this.name = "RemoteWorktreeFailure";
    this.kind = kind;
    this.code = code;
  }
}

/** A worktree as `git worktree list --porcelain` reports it. */
export interface RemoteWorktreeEntry {
  readonly path: string;
  readonly head: string | null;
  readonly branch: string | null;
}

/** Longest stderr snippet placed in a message. */
const MAX_DETAIL = 400;

/** Default deadline for one remote command; long enough for a real worktree add. */
export const DEFAULT_REMOTE_TIMEOUT_MS = 60_000;

/** Output cap per stream — a runaway remote command must not fill memory. */
const MAX_OUTPUT_BYTES = 256 * 1024;

/**
 * Quote one word for a POSIX shell.
 *
 * @param value - the word.
 * @returns the word, safe inside a remote command line.
 * @throws {RemoteWorktreeFailure} when the word contains a newline or NUL, which
 *   no amount of quoting can make safe.
 */
export function shellWord(value: string): string {
  if (/[\0\n\r]/u.test(value)) {
    throw new RemoteWorktreeFailure("command", "remote arguments cannot contain newlines or NUL");
  }
  if (value !== "" && /^[A-Za-z0-9_@%+=:,./-]+$/u.test(value)) return value;
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** `user@host`, or bare `host`. */
export function remoteDestination(target: RemoteTarget): string {
  const host = target.host.trim();
  if (host === "") throw new RemoteWorktreeFailure("connection", "a remote target needs a host");
  return target.user === undefined || target.user === "" ? host : `${target.user}@${host}`;
}

/**
 * The ssh argv for one remote git command.
 *
 * @param target - where the repository lives.
 * @param gitArgs - git arguments, unquoted.
 * @returns argv for `spawn(argv[0], argv.slice(1))`.
 */
export function remoteGitArgv(target: RemoteTarget, gitArgs: readonly string[]): string[] {
  if (!target.repoPath.startsWith("/")) {
    throw new RemoteWorktreeFailure("command", `remote repository path must be absolute: ${target.repoPath}`);
  }
  const argv = ["ssh"];
  if (target.port !== undefined) argv.push("-p", String(target.port));
  // `--` ends ssh's own options, so it must precede the destination: everything
  // after the destination is the remote command, and a leading `--` there would
  // be the first word the remote shell tries to execute.
  argv.push("-o", "BatchMode=yes", "--", remoteDestination(target));
  argv.push("git", "-C", shellWord(target.repoPath));
  for (const arg of gitArgs) argv.push(shellWord(arg));
  return argv;
}

/**
 * The useful part of a failed command's stderr.
 * @param stderr - captured stderr.
 * @returns the last non-empty line, capped.
 */
export function failureDetail(stderr: string): string {
  const lines = stderr
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const last = lines.at(-1) ?? "";
  return last.length > MAX_DETAIL ? `${last.slice(0, MAX_DETAIL)}…` : last;
}

/**
 * Read `git worktree list --porcelain`.
 * @param text - stdout of the command.
 * @returns entries in git's order.
 */
export function parseWorktreePorcelain(text: string): RemoteWorktreeEntry[] {
  const entries: RemoteWorktreeEntry[] = [];
  let path: string | null = null;
  let head: string | null = null;
  let branch: string | null = null;

  const flush = (): void => {
    if (path === null) return;
    entries.push({ path, head, branch });
    path = null;
    head = null;
    branch = null;
  };

  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/u, "");
    if (line === "") {
      flush();
      continue;
    }
    const space = line.indexOf(" ");
    const key = space === -1 ? line : line.slice(0, space);
    const rest = space === -1 ? "" : line.slice(space + 1);
    if (key === "worktree") {
      flush();
      path = rest;
    } else if (key === "HEAD") {
      head = rest;
    } else if (key === "branch") {
      branch = rest.replace(/^refs\/heads\//u, "");
    }
  }
  flush();
  return entries;
}

/**
 * A path as the remote machine spells it.
 * @param target - remote repository, the base for relative paths.
 * @param path - absolute, or relative to the repository root.
 * @returns an absolute path, no trailing slash.
 */
export function resolveRemotePath(target: RemoteTarget, path: string): string {
  const trimmed = path.trim();
  if (trimmed === "") throw new RemoteWorktreeFailure("command", "a remote worktree path cannot be empty");
  const absolute = trimmed.startsWith("/")
    ? trimmed
    : `${target.repoPath.replace(/\/+$/u, "")}/${trimmed.replace(/^\.\//u, "")}`;
  return absolute.replace(/\/+$/u, "");
}

/**
 * Find one entry, exactly or by a unique directory name.
 *
 * The fallback exists for a repository reached through a symlink: git reports the
 * resolved path while the caller passed the symlinked one. It refuses when two
 * worktrees share a name, because picking one at random would operate on the
 * wrong checkout.
 *
 * @param entries - parsed listing.
 * @param absolute - resolved path.
 * @returns the entry, or `undefined`.
 */
export function findRemoteWorktree(
  entries: readonly RemoteWorktreeEntry[],
  absolute: string,
): RemoteWorktreeEntry | undefined {
  const normalized = entries.map((entry) => entry.path.replace(/\/+$/u, ""));
  const exact = normalized.indexOf(absolute);
  if (exact !== -1) return entries[exact];
  const wanted = absolute.slice(absolute.lastIndexOf("/") + 1);
  if (wanted === "") return undefined;
  const matches: number[] = [];
  normalized.forEach((path, index) => {
    if (path.slice(path.lastIndexOf("/") + 1) === wanted) matches.push(index);
  });
  return matches.length === 1 ? entries[matches[0]!] : undefined;
}

/** A branch name usable inside a directory name. */
function branchSlug(branch: string): string {
  return branch.replace(/[^A-Za-z0-9._-]+/gu, "-").replace(/^-+|-+$/gu, "");
}

/** Three operations over one remote repository. */
export class RemoteWorktrees {
  readonly #target: RemoteTarget;
  readonly #run: RemoteCommandRunner;

  /**
   * @param target - which repository, on which host.
   * @param run - executes an argv.
   */
  constructor(target: RemoteTarget, run: RemoteCommandRunner) {
    this.#target = target;
    this.#run = run;
  }

  /** The target this client talks to, for messages and for the result. */
  get target(): RemoteTarget {
    return this.#target;
  }

  /**
   * Run one git command remotely and insist it succeeded.
   * @param argv - built by {@link remoteGitArgv}.
   * @param phase - word used in the failure message.
   * @returns stdout.
   */
  async #execute(argv: readonly string[], phase: string): Promise<string> {
    const result = await this.#run(argv);
    if (result.timedOut === true) {
      throw new RemoteWorktreeFailure("timeout", `${phase}: the remote host did not answer in time`, result.code);
    }
    if (result.code === 255) {
      const detail = failureDetail(result.stderr);
      throw new RemoteWorktreeFailure(
        "connection",
        `${phase}: could not reach ${this.#target.host}${detail === "" ? "" : `: ${detail}`}`,
        result.code,
      );
    }
    if (result.code === null) {
      throw new RemoteWorktreeFailure("connection", `${phase}: the remote command never started`, null);
    }
    if (result.code !== 0) {
      throw new RemoteWorktreeFailure(
        "command",
        `${phase}: ${failureDetail(result.stderr) || `git exited ${result.code}`}`,
        result.code,
      );
    }
    return result.stdout;
  }

  /**
   * Every worktree of the remote repository.
   * @returns parsed entries.
   */
  async list(): Promise<RemoteWorktreeEntry[]> {
    const stdout = await this.#execute(remoteGitArgv(this.#target, ["worktree", "list", "--porcelain"]), "listing remote worktrees");
    return parseWorktreePorcelain(stdout);
  }

  /**
   * Create a worktree and return the entry git now reports.
   *
   * Listing afterwards is not redundant: it turns a relative path into the
   * absolute one git resolved, and proves the worktree exists. A zero exit with
   * no matching entry is a failure, not a success with an empty result.
   *
   * @param options - branch, optional path, optional start point.
   * @returns the created entry.
   */
  async add(options: { readonly branch: string; readonly path?: string; readonly base?: string }): Promise<RemoteWorktreeEntry> {
    const branch = options.branch.trim();
    if (branch === "") throw new RemoteWorktreeFailure("command", "a branch name is required");
    const slug = branchSlug(branch);
    if (slug === "") throw new RemoteWorktreeFailure("command", `"${branch}" cannot be turned into a directory name`);
    const path = resolveRemotePath(this.#target, options.path ?? `${this.#target.repoPath}-wt/${slug}`);
    const gitArgs = options.base === undefined
      ? ["worktree", "add", path, branch]
      : ["worktree", "add", "-b", branch, path, options.base];
    await this.#execute(remoteGitArgv(this.#target, gitArgs), `creating worktree ${path}`);
    const created = findRemoteWorktree(await this.list(), path);
    if (created === undefined) {
      throw new RemoteWorktreeFailure("notfound", `git reported success but ${path} is not in the remote worktree list`);
    }
    return created;
  }

  /**
   * Remove a worktree.
   * @param path - absolute, or relative to the remote repository.
   * @param options - `force` discards local modifications.
   */
  async remove(path: string, options: { readonly force?: boolean } = {}): Promise<void> {
    const absolute = resolveRemotePath(this.#target, path);
    const gitArgs = ["worktree", "remove"];
    if (options.force === true) gitArgs.push("--force");
    gitArgs.push(absolute);
    await this.#execute(remoteGitArgv(this.#target, gitArgs), `removing worktree ${absolute}`);
  }
}

/**
 * A runner backed by the local `ssh` binary.
 *
 * Kept next to the client rather than in the service so the service never has to
 * know how a process is started — and so tests can hand in a fake instead.
 *
 * @param options - deadline and, for tests, an injected spawn.
 * @returns a runner.
 */
export function spawnRemoteRunner(options: {
  readonly timeoutMs?: number;
  readonly spawn?: typeof spawn;
} = {}): RemoteCommandRunner {
  const timeoutMs = options.timeoutMs ?? DEFAULT_REMOTE_TIMEOUT_MS;
  const spawnProcess = options.spawn ?? spawn;
  return async (argv) => {
    const [file, ...args] = argv;
    if (file === undefined) throw new RemoteWorktreeFailure("connection", "an empty command was passed to ssh");
    return await new Promise<RemoteCommandResult>((resolve) => {
      const child = spawnProcess(file, args, { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        // SIGKILL: a stuck ssh may ignore the polite signal.
        child.kill("SIGKILL");
      }, timeoutMs);
      timer.unref?.();
      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk.toString("utf8");
      });
      child.once("error", (error: Error) => {
        clearTimeout(timer);
        resolve({ code: null, stdout, stderr: `${stderr}${error.message}`, timedOut });
      });
      child.once("close", (code: number | null) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr, timedOut });
      });
    });
  };
}