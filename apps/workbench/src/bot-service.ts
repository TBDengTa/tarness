import { randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { matches, parseBotFile, planRun, remember, renderBotFile, type BotDefinition, type BotEvent } from "@tarness/bot";
import type { BotRunView, BotSummaryView, WorkspaceId } from "@tarness/client-contract";
import type { HostBotService } from "@tarness/host-client-api";
import type { GitHubBotEvent } from "./github-service.js";

export interface BotStoredFile {
  readonly name: string;
  readonly bot: BotDefinition;
}

export interface BotCatalogSnapshot {
  readonly bots: readonly BotStoredFile[];
  readonly diagnostics: readonly string[];
}

/** Read every `*.md` bot file in a directory; invalid files become diagnostics instead of failing the list. */
export async function loadBotDirectory(directory: string): Promise<BotCatalogSnapshot> {
  let names: string[];
  try {
    names = (await readdir(directory, { withFileTypes: true }))
      .filter(entry => entry.isFile() && entry.name.endsWith(".md") && !entry.name.startsWith("_"))
      .map(entry => entry.name)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { bots: [], diagnostics: [] };
    throw error;
  }
  const bots: BotStoredFile[] = [];
  const diagnostics: string[] = [];
  const ids = new Map<string, string>();
  for (const name of names) {
    try {
      const bot = parseBotFile(await readFile(join(directory, name), "utf8"));
      const duplicate = ids.get(bot.id);
      if (duplicate !== undefined) {
        diagnostics.push(`${name}: duplicate bot id "${bot.id}" (already defined by ${duplicate})`);
        continue;
      }
      ids.set(bot.id, name);
      bots.push({ name, bot });
    } catch (error) {
      diagnostics.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { bots, diagnostics };
}

export interface BotWorktreeHandle {
  readonly workspaceId: WorkspaceId;
  readonly cwd?: string;
}

/** Host side effects for one bot run: one worktree, one session. */
export interface BotRunLauncher {
  createWorktree(input: {
    readonly workspaceId: WorkspaceId;
    readonly branch: string;
    readonly worktreePath: string;
    readonly baseBranch: string;
  }): Promise<BotWorktreeHandle>;
  startSession(input: {
    readonly workspaceId: WorkspaceId;
    readonly cwd?: string;
    readonly prompt: string;
    readonly title: string;
    readonly agent: string;
  }): Promise<{ readonly sessionId: string }>;
}

export interface BotWebhookDelivery {
  readonly deliveryId: string;
  readonly source: string;
  readonly kind: string;
  readonly receivedAt?: number;
  readonly [key: string]: unknown;
}

export interface BotWebhookRule {
  readonly id: string;
  readonly kind: string;
  run(delivery: Readonly<BotWebhookDelivery>, signal: AbortSignal): null | Promise<null>;
}

export interface BotWebhookRuntime {
  register(rule: BotWebhookRule): (() => void | Promise<void>) | void;
}

export interface BotGitHubEventSource {
  onBotEvent(listener: (event: GitHubBotEvent) => void): () => void;
}

export interface BotScheduleOccurrence {
  readonly id: string;
  readonly title: string;
  readonly body?: string;
  readonly url?: string;
  readonly at?: string;
}

export interface BotScheduleSource {
  due(now: string): Promise<readonly BotScheduleOccurrence[]> | readonly BotScheduleOccurrence[];
}

export interface BotServiceOptions {
  readonly directory: string;
  readonly workspaceId: () => WorkspaceId | undefined | Promise<WorkspaceId | undefined>;
  readonly launcher?: BotRunLauncher;
  readonly now?: () => Date;
  readonly maxRuns?: number;
}

export type BotListResult = Awaited<ReturnType<HostBotService["list"]>>;

export interface TarnessBotService extends HostBotService {
  list(): Promise<BotListResult>;
  /** Match an event against every bot on disk and start one worktree + session per match. */
  dispatch(event: BotEvent): Promise<BotRunView[]>;
  dispatchWebhook(delivery: BotWebhookDelivery): Promise<BotRunView[]>;
  attachWebhook(runtime: BotWebhookRuntime): (() => void | Promise<void>) | void;
  attachGithubEvents(source: BotGitHubEventSource): () => void;
  dispatchSchedule(occurrence: BotScheduleOccurrence): Promise<BotRunView[]>;
  attachSchedule(source: BotScheduleSource, options?: { readonly intervalMs?: number; readonly immediate?: boolean }): () => void;
}

const MAX_ERROR_LENGTH = 500;

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.length > MAX_ERROR_LENGTH ? raw.slice(0, MAX_ERROR_LENGTH) : raw;
}

function summary(bot: BotDefinition): BotSummaryView {
  return {
    id: bot.id,
    name: bot.name,
    purpose: bot.purpose,
    triggers: [...bot.triggers],
    labels: [...bot.labels],
    agent: bot.agent,
    baseBranch: bot.baseBranch,
    worktreeRoot: bot.worktreeRoot,
  };
}

/**
 * Host-side bot dispatcher.
 *
 * Definitions live as markdown under `directory`; every event is matched with
 * `@tarness/bot`'s `matches()`, planned with `planRun()` (one branch + worktree
 * directory per event), and handed to the injected launcher. The same service
 * accepts schedule occurrences, webhook deliveries and GitHub lifecycle events
 * so bots do not need a second command path.
 */
export function createBotService(options: BotServiceOptions): TarnessBotService {
  const now = options.now ?? (() => new Date());
  const maxRuns = options.maxRuns ?? 100;
  const runs: BotRunView[] = [];
  const seen = new Set<string>();
  const inFlight = new Map<string, Promise<BotRunView>>();
  const persistentDiagnostics: string[] = [];

  const record = (run: BotRunView): BotRunView => {
    runs.unshift(run);
    if (runs.length > maxRuns) runs.length = maxRuns;
    return run;
  };

  const runFor = async (file: BotStoredFile, event: BotEvent): Promise<BotRunView> => {
    const bot = file.bot;
    const at = now().toISOString();
    let plan;
    try {
      plan = planRun(bot, event);
    } catch (error) {
      return record({
        id: randomUUID(), botId: bot.id, eventKind: event.kind, eventId: event.id,
        branch: "", worktreePath: "", status: "failed", error: errorMessage(error), at,
      });
    }
    const failed = (error: string): BotRunView => record({
      id: randomUUID(), botId: bot.id, eventKind: event.kind, eventId: event.id,
      branch: plan.branch, worktreePath: plan.worktreePath, status: "failed", error, at,
    });
    const workspaceId = await options.workspaceId();
    if (workspaceId === undefined) return failed("No active workspace for bot run");
    if (options.launcher === undefined) return failed("Bot runtime launcher is unavailable");
    try {
      const worktree = await options.launcher.createWorktree({
        workspaceId,
        branch: plan.branch,
        worktreePath: plan.worktreePath,
        baseBranch: bot.baseBranch,
      });
      const session = await options.launcher.startSession({
        workspaceId: worktree.workspaceId,
        ...(worktree.cwd === undefined ? {} : { cwd: worktree.cwd }),
        prompt: plan.prompt,
        title: `${bot.name}: ${event.title}`,
        agent: bot.agent,
      });
      try {
        const updated = remember(bot, `${event.kind} ${event.id}: ${event.title}`, at);
        await writeFile(join(options.directory, file.name), renderBotFile(updated), "utf8");
      } catch (error) {
        persistentDiagnostics.unshift(`${file.name}: memory was not written (${errorMessage(error)})`);
        if (persistentDiagnostics.length > 20) persistentDiagnostics.length = 20;
      }
      return record({
        id: randomUUID(), botId: bot.id, eventKind: event.kind, eventId: event.id,
        branch: plan.branch, worktreePath: plan.worktreePath, sessionId: session.sessionId,
        status: "started", at,
      });
    } catch (error) {
      return failed(errorMessage(error));
    }
  };

  const service: TarnessBotService = {
    async list() {
      const snapshot = await loadBotDirectory(options.directory);
      return {
        bots: snapshot.bots.map(file => summary(file.bot)),
        runs: runs.map(run => ({ ...run })),
        diagnostics: [...snapshot.diagnostics, ...persistentDiagnostics],
      };
    },

    async dispatch(event) {
      const snapshot = await loadBotDirectory(options.directory);
      const matched = snapshot.bots.filter(file => matches(file.bot, event));
      const outcomes: BotRunView[] = [];
      for (const file of matched) {
        const key = `${file.bot.id}:${event.kind}:${event.id}`;
        if (seen.has(key)) continue;
        let pending = inFlight.get(key);
        if (pending === undefined) {
          pending = runFor(file, event).then((run) => {
            if (run.status === "started") seen.add(key);
            return run;
          }).finally(() => { inFlight.delete(key); });
          inFlight.set(key, pending);
        }
        outcomes.push(await pending);
      }
      return outcomes;
    },

    async dispatchWebhook(delivery) {
      let body: string;
      try {
        body = JSON.stringify(delivery).slice(0, 8_000);
      } catch {
        body = `${delivery.source} ${delivery.kind}`;
      }
      return service.dispatch({
        kind: "webhook",
        id: delivery.deliveryId,
        author: delivery.source,
        title: `${delivery.source}: ${delivery.kind}`,
        body,
      });
    },

    attachWebhook(runtime) {
      return runtime.register({
        id: "tarness.bots.webhook",
        kind: "tarness.bots",
        run: async (delivery) => {
          await service.dispatchWebhook(delivery);
          return null;
        },
      });
    },

    attachGithubEvents(source) {
      return source.onBotEvent((event) => {
        void service.dispatch({
          kind: event.kind,
          id: event.id,
          author: event.author || "github",
          title: event.title,
          ...(event.body === undefined ? {} : { body: event.body }),
          ...(event.url === undefined ? {} : { url: event.url }),
          ...(event.repository === undefined ? {} : { repository: event.repository }),
          ...(event.labels === undefined ? {} : { labels: [...event.labels] }),
        }).catch(() => undefined);
      });
    },

    async dispatchSchedule(occurrence) {
      return service.dispatch({
        kind: "schedule",
        id: occurrence.id,
        author: "schedule",
        title: occurrence.title,
        ...(occurrence.body === undefined ? {} : { body: occurrence.body }),
        ...(occurrence.url === undefined ? {} : { url: occurrence.url }),
      });
    },

    attachSchedule(source, attachOptions = {}) {
      let stopped = false;
      let busy = false;
      const tick = async (): Promise<void> => {
        if (stopped || busy) return;
        busy = true;
        try {
          const due = await source.due(now().toISOString());
          for (const occurrence of due) {
            if (stopped) break;
            await service.dispatchSchedule(occurrence);
          }
        } catch {
          /* transient source failures are retried on the next tick */
        } finally {
          busy = false;
        }
      };
      const timer = setInterval(() => { void tick(); }, attachOptions.intervalMs ?? 60_000);
      timer.unref?.();
      if (attachOptions.immediate === true) void tick();
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    },
  };
  return service;
}
