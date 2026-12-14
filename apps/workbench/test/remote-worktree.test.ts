/**
 * The remote worktree path is argv construction, one process, and a lot of
 * interpretation, so a fake runner covers everything that can go wrong without
 * touching a network: which exit codes mean what, that success with stderr output
 * is still success, and that a branch name cannot escape its quoting.
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";

import { parseRemoteList, parseSshRemote, resolveRemoteTarget, type RemoteTarget } from "../src/remote-target.js";
import {
  RemoteWorktreeFailure,
  RemoteWorktrees,
  failureDetail,
  findRemoteWorktree,
  parseWorktreePorcelain,
  remoteGitArgv,
  resolveRemotePath,
  shellWord,
  spawnRemoteRunner,
  type RemoteCommandResult,
} from "../src/remote-worktree.js";

const target: RemoteTarget = { host: "box.example", user: "dev", port: 2222, repoPath: "/srv/app" };

function scripted(...replies: RemoteCommandResult[]): {
  calls: string[][];
  run: (argv: readonly string[]) => Promise<RemoteCommandResult>;
} {
  const calls: string[][] = [];
  let index = 0;
  return {
    calls,
    run: async (argv) => {
      calls.push([...argv]);
      const reply = replies[index];
      index += 1;
      if (reply === undefined) throw new Error(`unexpected command: ${argv.join(" ")}`);
      return reply;
    },
  };
}

const ok = (stdout = "", stderr = ""): RemoteCommandResult => ({ code: 0, stdout, stderr });

const PORCELAIN = [
  "worktree /srv/app",
  "HEAD 1111111111111111111111111111111111111111",
  "branch refs/heads/main",
  "",
  "worktree /srv/app-wt/feat-remote",
  "HEAD 2222222222222222222222222222222222222222",
  "branch refs/heads/feat/remote",
  "",
].join("\n");

function isFailure(kind: RemoteWorktreeFailure["kind"]) {
  return (error: unknown): boolean => error instanceof RemoteWorktreeFailure && error.kind === kind;
}

describe("remote target", () => {
  it("reads both ssh forms and strips .git", () => {
    assert.deepEqual(parseSshRemote("git@box.example:/srv/app.git"), {
      host: "box.example",
      user: "git",
      repoPath: "/srv/app",
    });
    assert.deepEqual(parseSshRemote("ssh://dev@box.example:2222/srv/app.git"), {
      host: "box.example",
      user: "dev",
      port: 2222,
      repoPath: "/srv/app",
    });
  });

  it("refuses everything that is not ssh, rather than inventing a host", () => {
    assert.equal(parseSshRemote("https://github.com/acme/app.git"), undefined);
    assert.equal(parseSshRemote("/srv/app"), undefined);
    assert.equal(parseSshRemote("ssh://box:0/srv/app"), undefined);
  });

  it("takes one entry per remote and prefers origin", () => {
    const remotes = parseRemoteList([
      "origin\tgit@box:/srv/app.git (fetch)",
      "origin\tgit@box:/srv/app.git (push)",
      "upstream\thttps://github.com/acme/app.git (fetch)",
    ].join("\n"));
    assert.deepEqual(remotes.map((entry) => entry.name), ["origin", "upstream"]);
    assert.equal(resolveRemoteTarget(remotes)?.target.repoPath, "/srv/app");
    assert.equal(resolveRemoteTarget([{ name: "origin", url: "https://x/y.git" }]), undefined);
  });
});

describe("argv", () => {
  it("quotes words a shell would act on, and refuses line breaks", () => {
    assert.equal(shellWord("feat/x"), "feat/x");
    assert.equal(shellWord("feat/x; rm -rf ~"), "'feat/x; rm -rf ~'");
    assert.equal(shellWord("it's"), "'it'\\''s'");
    assert.throws(() => shellWord("a\nb"), isFailure("command"));
  });

  it("puts BatchMode, the port and the command after --", () => {
    const argv = remoteGitArgv(target, ["worktree", "list", "--porcelain"]);
    assert.equal(argv[0], "ssh");
    assert.ok(argv.includes("-p") && argv.includes("2222"));
    assert.ok(argv.includes("BatchMode=yes"));
    assert.equal(argv[argv.indexOf("--") + 1], "dev@box.example");
    assert.deepEqual(argv.slice(argv.indexOf("--") + 2), ["git", "-C", "/srv/app", "worktree", "list", "--porcelain"]);
    assert.equal(argv.at(-1), "--porcelain");
  });

  it("refuses a relative remote repository path", () => {
    assert.throws(() => remoteGitArgv({ ...target, repoPath: "srv/app" }, ["status"]), isFailure("command"));
  });
});

describe("interpretation", () => {
  it("takes the last stderr line, because git puts the reason there", () => {
    const stderr = "Preparing worktree\nHEAD is now at 123\nfatal: a branch named 'x' already exists\n";
    assert.equal(failureDetail(stderr), "fatal: a branch named 'x' already exists");
  });

  it("parses a multi-entry porcelain listing", () => {
    const entries = parseWorktreePorcelain(PORCELAIN);
    assert.equal(entries.length, 2);
    assert.equal(entries[1]?.branch, "feat/remote");
    assert.equal(entries[1]?.head, "2222222222222222222222222222222222222222");
  });

  it("resolves relative paths against the remote repository", () => {
    assert.equal(resolveRemotePath(target, "wt/feat"), "/srv/app/wt/feat");
    assert.equal(resolveRemotePath(target, "/abs/path/"), "/abs/path");
  });

  it("matches by exact path, then by a unique directory name only", () => {
    const entries = parseWorktreePorcelain(PORCELAIN);
    assert.equal(findRemoteWorktree(entries, "/srv/app-wt/feat-remote")?.branch, "feat/remote");
    assert.equal(findRemoteWorktree(entries, "/data/feat-remote")?.path, "/srv/app-wt/feat-remote");
    assert.equal(findRemoteWorktree(entries, "/data/feat-remot"), undefined);
    const duplicated = [
      { path: "/a/wt", head: null, branch: null },
      { path: "/b/wt", head: null, branch: null },
    ];
    assert.equal(findRemoteWorktree(duplicated, "/c/wt"), undefined);
  });
});

describe("RemoteWorktrees", () => {
  it("lists, mapping a 255 to connection and keeping ssh's words", async () => {
    const { run } = scripted({ code: 255, stdout: "", stderr: "ssh: connect to host box.example port 2222: refused\n" });
    await assert.rejects(
      () => new RemoteWorktrees(target, run).list(),
      (error: unknown) => error instanceof RemoteWorktreeFailure && error.kind === "connection" && error.message.includes("refused"),
    );
  });

  it("maps a deadline to timeout and a non-zero status to command", async () => {
    const timedOut = scripted({ code: null, stdout: "", stderr: "", timedOut: true });
    await assert.rejects(() => new RemoteWorktrees(target, timedOut.run).list(), isFailure("timeout"));
    const rejected = scripted({ code: 128, stdout: "", stderr: "fatal: not a git repository\n" });
    await assert.rejects(
      () => new RemoteWorktrees(target, rejected.run).list(),
      (error: unknown) => error instanceof RemoteWorktreeFailure && error.kind === "command" && error.code === 128,
    );
  });

  it("creates, lists, and returns what git reports", async () => {
    const { calls, run } = scripted(ok("", "Preparing worktree\n"), ok(PORCELAIN));
    const created = await new RemoteWorktrees(target, run).add({ branch: "feat/remote" });
    assert.equal(created.path, "/srv/app-wt/feat-remote");
    assert.equal(calls.length, 2);
    assert.ok(calls[0]!.includes("-b") === false);
    assert.ok(calls[0]!.includes("/srv/app-wt/feat-remote"));
  });

  it("passes -b and the base for a new branch", async () => {
    const { calls, run } = scripted(ok(), ok(PORCELAIN));
    await new RemoteWorktrees(target, run).add({ branch: "feat/remote", base: "origin/main" });
    const add = calls[0]!;
    assert.ok(add.includes("-b") && add.includes("origin/main"));
    assert.ok(add.indexOf("origin/main") > add.indexOf("-b"));
  });

  it("does not fail on progress on stderr when the exit code is zero", async () => {
    const { run } = scripted(ok("", "Preparing worktree\nHEAD is now at abc\n"), ok(PORCELAIN));
    assert.equal((await new RemoteWorktrees(target, run).add({ branch: "feat/remote" })).branch, "feat/remote");
  });

  it("refuses to call a zero exit a success when the listing disagrees", async () => {
    const { run } = scripted(ok(), ok(PORCELAIN));
    await assert.rejects(
      () => new RemoteWorktrees(target, run).add({ branch: "other" }),
      isFailure("notfound"),
    );
  });

  it("removes with --force only when asked", async () => {
    const plain = scripted(ok());
    await new RemoteWorktrees(target, plain.run).remove("wt/feat");
    assert.equal(plain.calls[0]!.includes("--force"), false);
    assert.ok(plain.calls[0]!.includes("/srv/app/wt/feat"));
    const forced = scripted(ok());
    await new RemoteWorktrees(target, forced.run).remove("wt/feat", { force: true });
    assert.ok(forced.calls[0]!.includes("--force"));
  });
});

describe("spawnRemoteRunner", () => {
  interface FakeChild extends EventEmitter {
    readonly stdout: PassThrough;
    readonly stderr: PassThrough;
    readonly killed: string[];
    kill(signal: string): boolean;
  }

  function fakeSpawn(): { calls: string[][]; children: FakeChild[]; spawn: never } {
    const calls: string[][] = [];
    const children: FakeChild[] = [];
    const spawn = ((file: string, args: string[]) => {
      calls.push([file, ...args]);
      const child = new EventEmitter() as FakeChild;
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const killed: string[] = [];
      Object.defineProperty(child, "stdout", { value: stdout });
      Object.defineProperty(child, "stderr", { value: stderr });
      Object.defineProperty(child, "killed", { value: killed });
      child.kill = (signal: string) => {
        killed.push(signal);
        return true;
      };
      children.push(child);
      return child;
    }) as unknown as never;
    return { calls, children, spawn };
  }

  it("collects both streams and the exit status", async () => {
    const harness = fakeSpawn();
    const pending = spawnRemoteRunner({ spawn: harness.spawn })(["ssh", "box", "--", "true"]);
    harness.children[0]!.stdout.write("out");
    harness.children[0]!.stderr.write("err");
    harness.children[0]!.emit("close", 0);
    assert.deepEqual(await pending, { code: 0, stdout: "out", stderr: "err", timedOut: false });
    assert.deepEqual(harness.calls[0], ["ssh", "box", "--", "true"]);
  });

  it("kills the child when the deadline passes", async () => {
    const harness = fakeSpawn();
    const pending = spawnRemoteRunner({ spawn: harness.spawn, timeoutMs: 20 })(["ssh", "box"]);
    setTimeout(() => harness.children[0]!.emit("close", null), 40);
    const result = await pending;
    assert.equal(result.timedOut, true);
    assert.deepEqual(harness.children[0]?.killed, ["SIGKILL"]);
  });
});