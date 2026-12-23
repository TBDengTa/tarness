import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { matches, parseBotFile, planRun, remember, renderBotFile, slug, TRIGGER_KINDS, type BotDefinition, type BotEvent, type TriggerKind } from "@tarness/bot";
import { SESSION_THINKING_SELECTORS } from "@tarness/studio-protocol";
import type { BotRunInput, BotRunView, BotSummaryView, BotUpsertInput, WorkspaceId } from "@tarness/client-contract";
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
    /** Model selector (`provider/model`) chosen for the bot; absent = the Runtime's chat default. */
    readonly model?: string;
    /** Thinking level chosen for the bot; absent = the model's default. */
    readonly thinking?: string;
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
  /** Workspace used when a bot has no bound `projectId`. */
  readonly workspaceId: () => WorkspaceId | undefined | Promise<WorkspaceId | undefined>;
  /** Optional project lookup used to reject saving a bot bound to a project that does not exist. */
  readonly hasProject?: (projectId: string) => boolean | Promise<boolean>;
  readonly launcher?: BotRunLauncher;
  readonly now?: () => Date;
  readonly maxRuns?: number;
}

export type BotListResult = Awaited<ReturnType<HostBotService["list"]>>;

export interface TarnessBotService extends HostBotService {
  list(): Promise<BotListResult>;
  /** Create or update one bot definition markdown file. */
  save(input: BotUpsertInput): Promise<{ readonly bot: BotSummaryView }>;
  /** Remove the markdown file behind one bot id. */
  remove(input: { readonly id: string }): Promise<{ readonly deleted: boolean; readonly id: string }>;
  /** Ask one bot to work on a task now: same worktree + session path as event runs. */
  run(input: BotRunInput): Promise<{ readonly run: BotRunView }>;
  /** Match an event against every bot on disk and start one worktree + session per match. */
  dispatch(event: BotEvent): Promise<BotRunView[]>;
  dispatchWebhook(delivery: BotWebhookDelivery): Promise<BotRunView[]>;
  attachWebhook(runtime: BotWebhookRuntime): (() => void | Promise<void>) | void;
  attachGithubEvents(source: BotGitHubEventSource): () => void;
  dispatchSchedule(occurrence: BotScheduleOccurrence): Promise<BotRunView[]>;
  attachSchedule(source: BotScheduleSource, options?: { readonly intervalMs?: number; readonly immediate?: boolean }): () => void;
}

const MAX_ERROR_LENGTH = 500;
const BOT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** Orca mascots (`B1`) or Tarness brand avatars (`tarness:orange`). */
const BOT_MASCOT_PATTERN = /^[A-Z][0-9]$|^tarness:[a-z0-9-]{1,24}$/;
/** Workspace ids as issued by the Host registry (base64url-like short ids). */
const BOT_PROJECT_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
/** Same `provider/model` selector rule as `session.create`. */
const BOT_MODEL_PATTERN = /^[^\s\u0000-\u001f-][^\u0000-\u001f]*\/[^\u0000-\u001f]+$/u;
const BOT_THINKING_LEVELS = new Set<string>(SESSION_THINKING_SELECTORS);
const RUNS_FILE = ".runs.json";

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.length > MAX_ERROR_LENGTH ? raw.slice(0, MAX_ERROR_LENGTH) : raw;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Validate editor input and project it onto the disk definition shape. */
function normalizeBot(input: BotUpsertInput): BotDefinition {
  const id = oneLine(input.id ?? "");
  if (!BOT_ID_PATTERN.test(id)) throw new Error("Bot id must be 1-48 lowercase letters, digits or hyphens");
  const name = oneLine(input.name ?? "");
  if (name === "") throw new Error("Bot name is required");
  const purpose = oneLine(input.purpose ?? "");
  if (purpose === "") throw new Error("Bot purpose is required");
  const triggers: TriggerKind[] = [];
  for (const kind of input.triggers ?? []) {
    if (!(TRIGGER_KINDS as readonly string[]).includes(kind)) throw new Error(`unknown trigger "${kind}"`);
    if (!triggers.includes(kind as TriggerKind)) triggers.push(kind as TriggerKind);
  }
  const labels: string[] = [];
  for (const raw of input.labels ?? []) {
    const label = oneLine(raw).replace(/[,\[\]"']+/g, "");
    if (label !== "" && !labels.includes(label)) labels.push(label);
  }
  const mascot = oneLine(input.mascot ?? "");
  if (mascot !== "" && !BOT_MASCOT_PATTERN.test(mascot)) throw new Error(`unknown mascot "${mascot}"`);
  const projectId = oneLine(input.projectId ?? "");
  if (projectId !== "" && !BOT_PROJECT_PATTERN.test(projectId)) throw new Error(`invalid projectId "${projectId}"`);
  const model = oneLine(input.model ?? "");
  if (model !== "" && !BOT_MODEL_PATTERN.test(model)) throw new Error(`model must use the provider/model form ("${model}")`);
  const thinking = oneLine(input.thinking ?? "");
  if (thinking !== "" && !BOT_THINKING_LEVELS.has(thinking)) throw new Error(`unknown thinking level "${thinking}"`);
  return {
    id,
    name,
    purpose,
    ...(mascot === "" ? {} : { mascot }),
    ...(projectId === "" ? {} : { projectId }),
    ...(model === "" ? {} : { model }),
    ...(thinking === "" ? {} : { thinking }),
    triggers,
    labels,
    agent: oneLine(input.agent ?? "") || "claude",
    baseBranch: oneLine(input.baseBranch ?? "") || "main",
    worktreeRoot: oneLine(input.worktreeRoot ?? "") || ".worktrees",
    soul: (input.soul ?? "").trim(),
    memory: (input.memory ?? "").trim(),
  };
}

function summary(bot: BotDefinition): BotSummaryView {
  return {
    id: bot.id,
    name: bot.name,
    purpose: bot.purpose,
    ...(bot.mascot === undefined ? {} : { mascot: bot.mascot }),
    ...(bot.projectId === undefined ? {} : { projectId: bot.projectId }),
    ...(bot.model === undefined ? {} : { model: bot.model }),
    ...(bot.thinking === undefined ? {} : { thinking: bot.thinking }),
    triggers: [...bot.triggers],
    labels: [...bot.labels],
    agent: bot.agent,
    baseBranch: bot.baseBranch,
    worktreeRoot: bot.worktreeRoot,
    soul: bot.soul,
    memory: bot.memory,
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
  const runsFile = join(options.directory, RUNS_FILE);
  let runsLoaded: Promise<void> | undefined;

  /** Read `.runs.json` once lazily so a restart keeps the run history. */
  const loadRuns = (): Promise<void> => runsLoaded ??= (async () => {
    try {
      const parsed: unknown = JSON.parse(await readFile(runsFile, "utf8"));
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (item === null || typeof item !== "object" || runs.length >= maxRuns) continue;
        const run = item as Partial<BotRunView>;
        if (typeof run.id !== "string" || typeof run.botId !== "string" || typeof run.eventKind !== "string" || typeof run.eventId !== "string" || typeof run.at !== "string") continue;
        const restored: BotRunView = {
          id: run.id,
          botId: run.botId,
          eventKind: run.eventKind,
          eventId: run.eventId,
          ...(typeof run.title === "string" ? { title: run.title } : {}),
          branch: typeof run.branch === "string" ? run.branch : "",
          worktreePath: typeof run.worktreePath === "string" ? run.worktreePath : "",
          status: run.status === "started" ? "started" : "failed",
          at: run.at,
          ...(typeof run.sessionId === "string" ? { sessionId: run.sessionId } : {}),
          ...(typeof run.error === "string" ? { error: run.error } : {}),
        };
        runs.push(restored);
        if (restored.status === "started") seen.add(`${restored.botId}:${restored.eventKind}:${restored.eventId}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        persistentDiagnostics.unshift(`run history was not loaded (${errorMessage(error)})`);
      }
    }
  })();

  const persistRuns = async (): Promise<void> => {
    try {
      await mkdir(options.directory, { recursive: true });
      await writeFile(runsFile, JSON.stringify(runs, null, 2), "utf8");
    } catch (error) {
      persistentDiagnostics.unshift(`run history was not saved (${errorMessage(error)})`);
      if (persistentDiagnostics.length > 20) persistentDiagnostics.length = 20;
    }
  };

  const record = async (run: BotRunView): Promise<BotRunView> => {
    runs.unshift(run);
    if (runs.length > maxRuns) runs.length = maxRuns;
    await persistRuns();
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
        id: randomUUID(), botId: bot.id, eventKind: event.kind, eventId: event.id, title: event.title,
        branch: "", worktreePath: "", status: "failed", error: errorMessage(error), at,
      });
    }
    const failed = (error: string): Promise<BotRunView> => record({
      id: randomUUID(), botId: bot.id, eventKind: event.kind, eventId: event.id, title: event.title,
      branch: plan.branch, worktreePath: plan.worktreePath, status: "failed", error, at,
    });
    const workspaceId = bot.projectId !== undefined && bot.projectId !== ""
      ? (bot.projectId as WorkspaceId)
      : await options.workspaceId();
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
        ...(bot.model === undefined || bot.model === "" ? {} : { model: bot.model }),
        ...(bot.thinking === undefined || bot.thinking === "" ? {} : { thinking: bot.thinking }),
      });
      try {
        const updated = remember(bot, `${event.kind} ${event.id}: ${event.title}`, at);
        await writeFile(join(options.directory, file.name), renderBotFile(updated), "utf8");
      } catch (error) {
        persistentDiagnostics.unshift(`${file.name}: memory was not written (${errorMessage(error)})`);
        if (persistentDiagnostics.length > 20) persistentDiagnostics.length = 20;
      }
      return record({
        id: randomUUID(), botId: bot.id, eventKind: event.kind, eventId: event.id, title: event.title,
        branch: plan.branch, worktreePath: plan.worktreePath, sessionId: session.sessionId,
        status: "started", at,
      });
    } catch (error) {
      return failed(errorMessage(error));
    }
  };

  const service: TarnessBotService = {
    async list() {
      await loadRuns();
      const snapshot = await loadBotDirectory(options.directory);
      return {
        bots: snapshot.bots.map(file => summary(file.bot)),
        runs: runs.map(run => ({ ...run })),
        diagnostics: [...snapshot.diagnostics, ...persistentDiagnostics],
      };
    },

    async save(input) {
      const bot = normalizeBot(input);
      if (bot.projectId !== undefined && options.hasProject !== undefined && !(await options.hasProject(bot.projectId))) {
        throw new Error(`unknown project "${bot.projectId}"`);
      }
      await mkdir(options.directory, { recursive: true });
      const snapshot = await loadBotDirectory(options.directory);
      const existing = snapshot.bots.find(file => file.bot.id === bot.id);
      const fileName = existing?.name ?? `${bot.id}.md`;
      await writeFile(join(options.directory, fileName), renderBotFile(bot), "utf8");
      return { bot: summary(bot) };
    },

    async remove(input) {
      const snapshot = await loadBotDirectory(options.directory);
      const existing = snapshot.bots.find(file => file.bot.id === input.id);
      if (existing === undefined) return { deleted: false, id: input.id };
      await unlink(join(options.directory, existing.name));
      return { deleted: true, id: input.id };
    },

    async run(input) {
      await loadRuns();
      const title = oneLine(input.title ?? "");
      if (title === "") throw new Error("Describe the task before running the bot");
      const snapshot = await loadBotDirectory(options.directory);
      const file = snapshot.bots.find(item => item.bot.id === input.id);
      if (file === undefined) throw new Error(`Bot "${input.id}" does not exist`);
      const body = input.body === undefined ? "" : input.body.trim();
      const event: BotEvent = {
        kind: "manual",
        id: `${slug(title, 28)}-${now().getTime().toString(36)}`,
        author: "you",
        title,
        ...(body === "" ? {} : { body }),
      };
      return { run: await runFor(file, event) };
    },

    async dispatch(event) {
      await loadRuns();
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
