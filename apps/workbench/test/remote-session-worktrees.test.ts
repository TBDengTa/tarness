import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorkspaceId } from "@tarness/client-contract";
import type { StudioOperation } from "@tarness/studio-protocol";

import { createRemoteSessionWorktrees, type RemoteSessionWorktreeGit } from "../src/remote-session-worktrees.js";
import { createDesktopSemanticCommands } from "../src/session-commands.js";

const WORKSPACE = "ws-1" as WorkspaceId;
const REMOTE_ROW = { path: "/srv/app-wt/feat-x", head: "abc123", branch: "feat-x" };

function fakeGit(overrides: Partial<RemoteSessionWorktreeGit> = {}) {
  const calls: string[] = [];
  const git: RemoteSessionWorktreeGit = {
    async listRemoteWorktrees({ workspaceId }) {
      calls.push(`list:${workspaceId}`);
      return { host: "build@example.com", remote: "origin", repoPath: "/srv/app", entries: [{ path: "/srv/app", head: "main", branch: "main" }, REMOTE_ROW] };
    },
    async remoteWorktree({ workspaceId, branch }) {
      calls.push(`add:${workspaceId}:${branch}`);
      return { remote: "origin", host: "build@example.com", repoPath: "/srv/app", path: `/srv/app-wt/${branch}`, branch, head: "abc123" };
    },
    async removeRemoteWorktree({ workspaceId, path }) {
      calls.push(`remove:${workspaceId}:${path}`);
      return { host: "build@example.com", path };
    },
    ...overrides,
  };
  return { git, calls };
}

describe("remote session worktrees", () => {
  it("lists ssh worktrees with transport and target, excluding the main checkout", async () => {
    const { git } = fakeGit();
    let now = 1_000;
    const port = createRemoteSessionWorktrees({ git, workspaceId: () => WORKSPACE, now: () => now });
    const result = await port.list({ sessionId: "session-1" });
    assert.equal(result.worktrees.length, 1);
    const row = result.worktrees[0]!;
    assert.equal(row.transport, "ssh");
    assert.equal(row.target, "build@example.com");
    assert.equal(row.directory, "/srv/app-wt/feat-x");
    assert.equal(row.branch, "feat-x");
    assert.equal(row.id, "ssh:build@example.com:/srv/app-wt/feat-x");
    assert.equal(row.hasCommits, true);
  });

  it("creates on the remote host with a generated branch when omitted", async () => {
    const { git, calls } = fakeGit();
    const port = createRemoteSessionWorktrees({ git, workspaceId: async () => WORKSPACE, now: () => 1_000 });
    const created = await port.create({ sessionId: "session-1" });
    assert.equal(created.worktree.transport, "ssh");
    assert.match(created.worktree.branch, /^wt\/session-1-/u);
    assert.equal(created.worktree.directory, `/srv/app-wt/${created.worktree.branch}`);
    assert.ok(calls.some(call => call.startsWith("add:ws-1:wt/")));

    const named = await port.create({ sessionId: "session-1", branch: "feat/ssh" });
    assert.equal(named.worktree.branch, "feat/ssh");
    assert.equal(named.worktree.directory, "/srv/app-wt/feat/ssh");
  });

  it("prepares a removal token and applies it through removeRemoteWorktree", async () => {
    const { git, calls } = fakeGit();
    let now = 1_000;
    const port = createRemoteSessionWorktrees({ git, workspaceId: () => WORKSPACE, now: () => now });
    const preview = await port.prepareRemove({ sessionId: "session-1", id: "ssh:build@example.com:/srv/app-wt/feat-x" });
    assert.equal(preview.keepBranch, true);
    assert.equal(preview.expiresAt, 301_000);
    assert.equal(preview.worktree.directory, "/srv/app-wt/feat-x");
    const removed = await port.applyRemove({ sessionId: "session-1", token: preview.token });
    assert.deepEqual(removed, { removed: true, messages: ["Removed /srv/app-wt/feat-x on build@example.com"] });
    assert.equal(calls.at(-1), "remove:ws-1:/srv/app-wt/feat-x");
  });

  it("refuses an unknown worktree and an expired token", async () => {
    const { git } = fakeGit();
    let now = 1_000;
    const port = createRemoteSessionWorktrees({ git, workspaceId: () => WORKSPACE, now: () => now });
    await assert.rejects(port.prepareRemove({ sessionId: "session-1", id: "ssh:missing" }), /no longer available/u);
    const preview = await port.prepareRemove({ sessionId: "session-1", id: "ssh:build@example.com:/srv/app-wt/feat-x" });
    now += 300_001;
    await assert.rejects(port.applyRemove({ sessionId: "session-1", token: preview.token }), /expired/u);
  });

  it("requires an active workspace", async () => {
    const { git } = fakeGit();
    const port = createRemoteSessionWorktrees({ git, workspaceId: () => undefined });
    await assert.rejects(port.list({ sessionId: "session-1" }), /Select a project/u);
  });
});

describe("session command transport routing", () => {
  function service(overrides: { remotePort?: ReturnType<typeof createRemoteSessionWorktrees> } = {}) {
    const forwarded: StudioOperation[] = [];
    const session = {
      controller: {
        publication: () => ({ snapshot: { runtimeEpoch: "epoch-1", stateVersion: 3, sessionId: "session-1" } }),
        invoke: async (request: { operation: StudioOperation }) => {
          forwarded.push(request.operation);
          return { status: "completed", result: { worktrees: [], truncated: false } };
        },
      },
      hello: () => ({}),
    };
    const commands = createDesktopSemanticCommands({
      sessionRef: { current: session as never },
      catalog: {} as never,
      remoteSessionWorktrees: overrides.remotePort,
    } as never);
    return { commands, forwarded };
  }

  it("routes transport ssh list/create to the remote port without touching Runtime", async () => {
    const { git } = fakeGit();
    const port = createRemoteSessionWorktrees({ git, workspaceId: () => WORKSPACE });
    const { commands, forwarded } = service({ remotePort: port });
    const listed = await commands.invoke!({ kind: "worktrees.session.list", sessionId: "session-1", transport: "ssh" } as StudioOperation, "r1" as never) as { result: { worktrees: unknown[] } };
    assert.equal(listed.result.worktrees.length, 1);
    const created = await commands.invoke!({ kind: "worktrees.session.create", sessionId: "session-1", branch: "feat-ssh", transport: "ssh" } as StudioOperation, "r2" as never) as { result: { worktree: { transport: string } } };
    assert.equal(created.result.worktree.transport, "ssh");
    assert.equal(forwarded.length, 0);
  });

  it("strips the transport field before forwarding local worktree operations", async () => {
    const { commands, forwarded } = service();
    await commands.invoke!({ kind: "worktrees.session.list", sessionId: "session-1", transport: "local" } as StudioOperation, "r3" as never);
    assert.deepEqual(forwarded[0], { kind: "worktrees.session.list", sessionId: "session-1" });
    assert.equal("transport" in (forwarded[0] as object), false);
  });

  it("fails closed when ssh transport is requested on a Host without the port", async () => {
    const { commands, forwarded } = service();
    await assert.rejects(
      async () => { await commands.invoke!({ kind: "worktrees.session.list", sessionId: "session-1", transport: "ssh" } as StudioOperation, "r4" as never); },
      /SSH worktrees are unavailable/u,
    );
    assert.equal(forwarded.length, 0);
  });
});
