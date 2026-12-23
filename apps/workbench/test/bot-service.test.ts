import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { WorkspaceId } from "@tarness/client-contract";
import { createBotService, loadBotDirectory, type BotRunLauncher, type BotWebhookRuntime } from "../src/bot-service.js";

const WORKSPACE = "ws-1" as WorkspaceId;

function botFile(overrides: Record<string, string> = {}, memory = ""): string {
  const fields: Record<string, string> = {
    id: "triage",
    name: "Triage Bot",
    purpose: "Triage incoming issues",
    triggers: "github.issue, webhook, schedule, github.pull_request",
    labels: "",
    agent: "codex",
    baseBranch: "main",
    worktreeRoot: "../wt",
    ...overrides,
  };
  return [
    "---",
    ...Object.entries(fields).map(([key, value]) => (key === "triggers" || key === "labels") ? `${key}: [${value}]` : `${key}: ${value}`),
    "---",
    "## Soul",
    "",
    "You triage issues carefully.",
    "",
    "## Memory",
    "",
    memory,
  ].join("\n");
}

async function withDirectory<T>(run: (directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "tarness-bots-"));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function recordingLauncher(): { launcher: BotRunLauncher; worktrees: unknown[]; sessions: unknown[] } {
  const worktrees: unknown[] = [];
  const sessions: unknown[] = [];
  return {
    worktrees,
    sessions,
    launcher: {
      async createWorktree(input) {
        worktrees.push(input);
        return { workspaceId: "ws-2" as WorkspaceId, cwd: "/repo/wt" };
      },
      async startSession(input) {
        sessions.push(input);
        return { sessionId: "session-1" };
      },
    },
  };
}

describe("tarness bot service", () => {
  it("loads definitions from disk and reports invalid or duplicate files", async () => {
    await withDirectory(async (directory) => {
      await writeFile(join(directory, "triage.md"), botFile());
      await writeFile(join(directory, "dup.md"), botFile());
      await writeFile(join(directory, "broken.md"), "---\nid: broken\n---\n");
      await writeFile(join(directory, "notes.txt"), "ignored");
      await writeFile(join(directory, "_draft.md"), "ignored");
      const snapshot = await loadBotDirectory(directory);
      assert.equal(snapshot.bots.length, 1);
      assert.equal(snapshot.bots[0]!.bot.id, "triage");
      assert.ok(snapshot.diagnostics.some(line => line.includes("duplicate bot id")));
      assert.ok(snapshot.diagnostics.some(line => line.startsWith("broken.md:")));
    });
  });

  it("dispatches a matching event into one worktree and one session, then remembers it", async () => {
    await withDirectory(async (directory) => {
      await writeFile(join(directory, "triage.md"), botFile());
      const { launcher, worktrees, sessions } = recordingLauncher();
      const service = createBotService({
        directory,
        workspaceId: () => WORKSPACE,
        launcher,
        now: () => new Date("2026-12-16T08:00:00.000Z"),
      });
      const event = {
        kind: "github.issue" as const,
        id: "42",
        author: "water",
        title: "Crash on launch",
        body: "Steps to reproduce",
        labels: ["bug"],
        repository: "TBDengTa/tarness",
      };
      const runs = await service.dispatch(event);
      assert.equal(runs.length, 1);
      assert.equal(runs[0]!.status, "started");
      assert.equal(runs[0]!.sessionId, "session-1");
      assert.match(runs[0]!.branch, /^bot\/triage\/42$/);
      assert.deepEqual(worktrees[0], {
        workspaceId: WORKSPACE,
        branch: "bot/triage/42",
        worktreePath: "../wt/triage/github-42",
        baseBranch: "main",
      });
      assert.equal(sessions.length, 1);
      const session = sessions[0] as { workspaceId: string; cwd: string; prompt: string; title: string; agent: string };
      assert.equal(session.workspaceId, "ws-2");
      assert.equal(session.cwd, "/repo/wt");
      assert.equal(session.agent, "codex");
      assert.equal(session.title, "Triage Bot: Crash on launch");
      assert.match(session.prompt, /You triage issues carefully/);
      assert.match(session.prompt, /Crash on launch/);
      assert.match(session.prompt, /Work on branch `bot\/triage\/42` in `..\/wt\/triage\/github-42`/);

      const updated = await readFile(join(directory, "triage.md"), "utf8");
      assert.match(updated, /## Memory/);
      assert.match(updated, /- 2026-12-16 github\.issue 42: Crash on launch/);

      const again = await service.dispatch(event);
      assert.deepEqual(again, []);
      assert.equal(worktrees.length, 1);
      assert.equal(sessions.length, 1);
    });
  });

  it("filters by labels and records handler failures without marking the event handled", async () => {
    await withDirectory(async (directory) => {
      await writeFile(join(directory, "bugs.md"), botFile({ id: "bugs", name: "Bug Bot", labels: "bug" }));
      let fail = true;
      const { launcher, worktrees } = recordingLauncher();
      const flaky: BotRunLauncher = {
        createWorktree: async (input) => {
          if (fail) throw new Error("worktree step failed");
          return launcher.createWorktree(input);
        },
        startSession: launcher.startSession,
      };
      const service = createBotService({ directory, workspaceId: () => WORKSPACE, launcher: flaky });
      const ignored = await service.dispatch({ kind: "github.issue", id: "7", author: "a", title: "No label", labels: ["docs"] });
      assert.deepEqual(ignored, []);
      const failed = await service.dispatch({ kind: "github.issue", id: "8", author: "a", title: "Labeled", labels: ["bug"] });
      assert.equal(failed[0]!.status, "failed");
      assert.equal(failed[0]!.error, "worktree step failed");
      fail = false;
      const retried = await service.dispatch({ kind: "github.issue", id: "8", author: "a", title: "Labeled", labels: ["bug"] });
      assert.equal(retried[0]!.status, "started");
      assert.equal(worktrees.length, 1);
    });
  });

  it("fails cleanly when there is no active workspace or launcher", async () => {
    await withDirectory(async (directory) => {
      await writeFile(join(directory, "triage.md"), botFile());
      const noWorkspace = createBotService({ directory, workspaceId: () => undefined, launcher: recordingLauncher().launcher });
      const first = await noWorkspace.dispatch({ kind: "webhook", id: "wh-1", author: "ci", title: "Ping" });
      assert.equal(first[0]!.status, "failed");
      assert.match(first[0]!.error!, /No active workspace/);
      const noLauncher = createBotService({ directory, workspaceId: () => WORKSPACE });
      const second = await noLauncher.dispatch({ kind: "webhook", id: "wh-2", author: "ci", title: "Ping" });
      assert.equal(second[0]!.status, "failed");
      assert.match(second[0]!.error!, /launcher is unavailable/);
    });
  });

  it("bridges webhook runtime, github lifecycle events and schedule sources", async () => {
    await withDirectory(async (directory) => {
      await writeFile(join(directory, "triage.md"), botFile());
      const { launcher, sessions } = recordingLauncher();
      const service = createBotService({ directory, workspaceId: () => WORKSPACE, launcher });
      let rule: { id: string; kind: string; run(delivery: unknown, signal: AbortSignal): Promise<null> | null } | undefined;
      const runtime: BotWebhookRuntime = {
        register(input) {
          rule = input as typeof rule;
          return () => undefined;
        },
      };
      service.attachWebhook(runtime);
      assert.equal(rule?.id, "tarness.bots.webhook");
      await rule!.run({ deliveryId: "del-1", source: "ci", kind: "push" }, new AbortController().signal);
      assert.equal(sessions.length, 1);
      assert.match((sessions[0] as { prompt: string }).prompt, /Incoming webhook/);

      let listener: ((event: { kind: "github.pull_request"; id: string; title: string; author: string; url?: string; labels?: string[] }) => void) | undefined;
      service.attachGithubEvents({ onBotEvent(next) { listener = next as typeof listener; return () => undefined; } });
      listener!({ kind: "github.pull_request", id: "TBDengTa/tarness#9", title: "Add SSH worktrees", author: "water", url: "https://github.com/TBDengTa/tarness/pull/9" });
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(sessions.length, 2);
      assert.match((sessions[1] as { prompt: string }).prompt, /Add SSH worktrees/);

      const stop = service.attachSchedule({
        due: async () => [{ id: "nightly-2026-12-16", title: "Nightly triage" }],
      }, { intervalMs: 10, immediate: true });
      await new Promise(resolve => setTimeout(resolve, 40));
      stop();
      assert.ok(sessions.length >= 3);
      assert.ok((sessions[sessions.length - 1] as { prompt: string }).prompt.includes("Nightly triage"));

      const snapshot = await service.list();
      assert.equal(snapshot.bots.length, 1);
      assert.equal(snapshot.bots[0]!.name, "Triage Bot");
      assert.ok(snapshot.runs.length >= 3);
      assert.ok(snapshot.runs.every(run => run.status === "started"));
    });
  });

  it("lists an empty directory without diagnostics", async () => {
    await withDirectory(async (directory) => {
      await mkdir(join(directory, "nested"), { recursive: true });
      const service = createBotService({ directory, workspaceId: () => WORKSPACE });
      assert.deepEqual(await service.list(), { bots: [], runs: [], diagnostics: [] });
    });
  });

  it("saves, edits and removes bot definitions on disk", async () => {
    await withDirectory(async (directory) => {
      const service = createBotService({ directory, workspaceId: () => WORKSPACE });
      const saved = await service.save({
        id: "reviewer",
        name: "PR Reviewer",
        purpose: "Reviews incoming pull requests",
        mascot: "B1",
        projectId: "pIkC3OZlPfItMY7FEtQ8Cg",
        model: "anthropic/claude-sonnet-4-5",
        thinking: "high",
        triggers: ["github.pull_request", "github.pull_request"],
        labels: ["ready, review"],
        agent: "claude-code",
        baseBranch: "main",
        worktreeRoot: ".worktrees",
        soul: "Read the diff before commenting.",
        memory: "",
      });
      assert.equal(saved.bot.id, "reviewer");
      assert.equal(saved.bot.mascot, "B1");
      assert.equal(saved.bot.projectId, "pIkC3OZlPfItMY7FEtQ8Cg");
      assert.equal(saved.bot.model, "anthropic/claude-sonnet-4-5");
      assert.equal(saved.bot.thinking, "high");
      assert.deepEqual(saved.bot.triggers, ["github.pull_request"]);
      assert.deepEqual(saved.bot.labels, ["ready review"]);
      const file = await readFile(join(directory, "reviewer.md"), "utf8");
      assert.match(file, /id: reviewer/);
      assert.match(file, /^mascot: B1$/m);
      assert.match(file, /^projectId: pIkC3OZlPfItMY7FEtQ8Cg$/m);
      assert.match(file, /^model: anthropic\/claude-sonnet-4-5$/m);
      assert.match(file, /^thinking: high$/m);
      assert.match(file, /## Soul\n\nRead the diff before commenting\./);

      const edited = await service.save({
        ...saved.bot,
        mascot: "tarness:orange",
        purpose: "Reviews every pull request",
        triggers: [...saved.bot.triggers],
        labels: [...saved.bot.labels],
      });
      assert.equal(edited.bot.purpose, "Reviews every pull request");
      assert.equal(edited.bot.mascot, "tarness:orange");
      assert.equal(edited.bot.projectId, "pIkC3OZlPfItMY7FEtQ8Cg");
      assert.match(await readFile(join(directory, "reviewer.md"), "utf8"), /^mascot: tarness:orange$/m);
      const listed = await service.list();
      assert.equal(listed.bots.length, 1);
      assert.equal(listed.bots[0]!.soul, "Read the diff before commenting.");
      assert.deepEqual(await service.remove({ id: "reviewer" }), { deleted: true, id: "reviewer" });
      assert.deepEqual((await service.list()).bots, []);
      assert.deepEqual(await service.remove({ id: "reviewer" }), { deleted: false, id: "reviewer" });
    });
  });

  it("rejects invalid bot editor input", async () => {
    await withDirectory(async (directory) => {
      const service = createBotService({ directory, workspaceId: () => WORKSPACE });
      const base = {
        id: "Bad Id", name: "N", purpose: "P", triggers: [], labels: [],
        agent: "", baseBranch: "", worktreeRoot: "", soul: "", memory: "",
      };
      await assert.rejects(() => service.save(base), /Bot id/);
      await assert.rejects(() => service.save({ ...base, id: "ok", name: " " }), /name is required/);
      await assert.rejects(() => service.save({ ...base, id: "ok", triggers: ["carrier.pigeon"] }), /unknown trigger/);
      await assert.rejects(() => service.save({ ...base, id: "ok", name: "N", purpose: "P", mascot: "not-a-mascot" }), /unknown mascot/);
      await assert.rejects(() => service.save({ ...base, id: "ok", name: "N", purpose: "P", projectId: "has space" }), /invalid projectId/);
      await assert.rejects(() => service.save({ ...base, id: "ok", name: "N", purpose: "P", model: "no-slash" }), /provider\/model/);
      await assert.rejects(() => service.save({ ...base, id: "ok", name: "N", purpose: "P", thinking: "turbo" }), /unknown thinking level/);
    });
  });

  it("rejects binding a bot to a project the Host does not know", async () => {
    await withDirectory(async (directory) => {
      const service = createBotService({ directory, workspaceId: () => WORKSPACE, hasProject: (id) => id === WORKSPACE });
      const base = {
        id: "ok", name: "N", purpose: "P", triggers: [], labels: [],
        agent: "", baseBranch: "", worktreeRoot: "", soul: "", memory: "",
      };
      await assert.rejects(() => service.save({ ...base, projectId: "missing-project" }), /unknown project/);
      const saved = await service.save({ ...base, projectId: WORKSPACE });
      assert.equal(saved.bot.projectId, WORKSPACE);
    });
  });

  it("runs a project-bound bot in its project with its chosen model and thinking", async () => {
    await withDirectory(async (directory) => {
      await writeFile(join(directory, "triage.md"), botFile({
        projectId: "pIkC3OZlPfItMY7FEtQ8Cg",
        model: "anthropic/claude-sonnet-4-5",
        thinking: "high",
      }));
      const { launcher, worktrees, sessions } = recordingLauncher();
      const service = createBotService({ directory, workspaceId: () => WORKSPACE, launcher });
      const { run } = await service.run({ id: "triage", title: "Pinned project run" });
      assert.equal(run.status, "started");
      assert.equal((worktrees[0] as { workspaceId: string }).workspaceId, "pIkC3OZlPfItMY7FEtQ8Cg");
      const session = sessions[0] as { model?: string; thinking?: string };
      assert.equal(session.model, "anthropic/claude-sonnet-4-5");
      assert.equal(session.thinking, "high");
    });
  });

  it("runs a bot manually, remembers it and restores run history after restart", async () => {
    await withDirectory(async (directory) => {
      await writeFile(join(directory, "triage.md"), botFile({ triggers: "github.issue", labels: "bug" }));
      const { launcher, worktrees, sessions } = recordingLauncher();
      const service = createBotService({
        directory,
        workspaceId: () => WORKSPACE,
        launcher,
        now: () => new Date("2026-12-16T08:00:00.000Z"),
      });
      const { run } = await service.run({ id: "triage", title: "Fix login crash", body: "Repro steps attached" });
      assert.equal(run.status, "started");
      assert.equal(run.eventKind, "manual");
      assert.equal(run.title, "Fix login crash");
      assert.match(run.branch, /^bot\/triage\/fix-login-crash-/);
      assert.match(run.worktreePath, /^\.\.\/wt\/triage\/manual-fix-login-crash-/);
      assert.equal(worktrees.length, 1);
      assert.equal(sessions.length, 1);
      const session = sessions[0] as { prompt: string; title: string; agent: string };
      assert.equal(session.title, "Triage Bot: Fix login crash");
      assert.equal(session.agent, "codex");
      assert.match(session.prompt, /## Incoming request/);
      assert.match(session.prompt, /Repro steps attached/);
      const memory = await readFile(join(directory, "triage.md"), "utf8");
      assert.match(memory, /- 2026-12-16 manual fix-login-crash-/);

      const restored = createBotService({ directory, workspaceId: () => WORKSPACE });
      const listed = await restored.list();
      assert.equal(listed.runs.length, 1);
      assert.equal(listed.runs[0]!.id, run.id);
      assert.equal(listed.runs[0]!.eventKind, "manual");
      assert.equal(listed.runs[0]!.title, "Fix login crash");

      await assert.rejects(() => service.run({ id: "missing", title: "x" }), /does not exist/);
      await assert.rejects(() => service.run({ id: "triage", title: "   " }), /Describe the task/);
    });
  });
});
