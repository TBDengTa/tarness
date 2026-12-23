import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { BotRunView, BotSummaryView, BotUpsertInput, ModelConfigReadModel, StudioClient, WorkspaceId, WorkspaceListReadModel, WorkspaceRecord } from "@tarness/client-contract";
import { clampRoleThinking, roleThinkingControl } from "@tarness/client-contract";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { MODEL_THINKING } from "../preview/modelConfigFixtures";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Select } from "../ui/Select";
import { botWindowEntries, botWindowGroup, closeBotWindow, toggleBotWindow, useBotDock } from "./botWindows";
import { BotModelPicker, isModelCatalog, type BotModelPatch } from "./BotModelPicker";
import { BotsTopbar } from "./BotsTopbar";
import {
  DEFAULT_TARNESS_AVATAR,
  TARNESS_AVATAR_IDS,
  isTarnessAvatarId,
  tarnessAvatarName,
} from "./tarness/avatars";
import {
  BOT_POLL_MS,
  BotAvatar,
  BotComposer,
  BotThread,
  EMPTY_BOT_LIST,
  relativeTime,
  runTitle,
  triggerIcon,
  type BotListModel,
} from "./BotChatParts";
import {
  BOT_CONNECTOR_NAMES,
  BOT_TEMPLATE_SKILL_TEXTS,
  BOT_TEMPLATES,
  botTemplateEventParts,
  botTemplateGroups,
  botTemplateMatch,
  type BotTemplate,
  type BotTemplateCategory,
} from "./orca";
import { BOT_TEMPLATE_SKILL_TITLES_ZH, botTemplateSkillLine, localizeBotTemplate, zhBotTemplateEventParts } from "./orca-zh";
import { BOT_TEMPLATE_SKILL_TEXTS_ZH } from "./orca-zh-skills";
import { BOT_TRIGGER_OPTIONS, botTriggerLabel, templateAvatarId } from "./templates";
import { BOT_AGENT_OPTIONS, DEFAULT_BOT_AGENT, botAgentLabel, isBuiltinBotAgent } from "./agents";

export type { BotListModel } from "./BotChatParts";

const BOT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
const NOTICE_MS = 6_000;

type PanelTab = "home" | "connectors" | "chats" | "files";

const PANEL_TABS: ReadonlyArray<{ readonly id: PanelTab; readonly zh: string; readonly en: string }> = [
  { id: "home", zh: "主页", en: "Home" },
  { id: "connectors", zh: "连接器", en: "Connectors" },
  { id: "chats", zh: "对话", en: "Chats" },
  { id: "files", zh: "文件", en: "Files" },
];

const TEMPLATE_CATEGORY_COPY: Readonly<Record<BotTemplateCategory, { readonly zh: string; readonly en: string }>> = {
  coding: { zh: "编码", en: "Coding" },
  releases: { zh: "发布", en: "Releases" },
  support: { zh: "支持", en: "Support" },
  planning: { zh: "规划", en: "Planning" },
  ops: { zh: "运营", en: "Ops" },
  personal: { zh: "个人", en: "Personal" },
};

interface BotDraft {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly mascot: string;
  /** Bound workspace id (Orca's bot project binding); empty = follow the active project. */
  readonly projectId: string;
  /** Model selector (`provider/id`); empty = the chat default role. */
  readonly model: string;
  /** Thinking level; empty = the model's default. */
  readonly thinking: string;
  readonly triggers: readonly string[];
  readonly labels: string;
  readonly agent: string;
  readonly baseBranch: string;
  readonly worktreeRoot: string;
  readonly soul: string;
  readonly memory: string;
}

interface EditorState {
  readonly mode: "create" | "edit";
  readonly step: "template" | "form";
  readonly draft: BotDraft;
}

function slugId(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}

function uniqueId(base: string, taken: ReadonlySet<string>): string {
  const seed = slugId(base) || "bot";
  if (!taken.has(seed)) return seed;
  for (let index = 2; index < 100; index += 1) {
    const next = `${seed.slice(0, 45)}-${index}`;
    if (!taken.has(next)) return next;
  }
  return `${seed.slice(0, 42)}-${Date.now().toString(36)}`;
}

/* Orca template events → Tarness trigger kinds (see BOT_TRIGGER_OPTIONS). */
function triggerForOrcaEvent(source: string, event: string): string | null {
  if (source === "github") {
    if (event === "ci_failed") return "github.check_failed";
    if (event === "issue_opened") return "github.issue";
    return "github.pull_request";
  }
  if (source === "linear") return "linear.issue";
  if (source === "slack") return "slack.mention";
  if (source === "webhook") return "webhook";
  return null;
}

function templateTriggers(template: BotTemplate): string[] {
  const triggers: string[] = [];
  const add = (kind: string) => { if (!triggers.includes(kind)) triggers.push(kind); };
  for (const event of template.events) {
    const kind = triggerForOrcaEvent(event.source, event.event);
    if (kind !== null) add(kind);
  }
  if (template.schedules.length > 0) add("schedule");
  return triggers;
}

/** The template's own words and the full markdown of every Orca skill it brings become the Soul (in Chinese when the UI is Chinese). */
function templateSoul(template: BotTemplate, zh: boolean): string {
  const lines: string[] = zh
    ? [
      `# ${template.name}`,
      "",
      template.line,
      "",
      `第一次对话：${template.firstChat}`,
      "",
      `- 关注：${template.watches}`,
      `- 负责：${template.does}`,
      `- 汇报：${template.reports}`,
    ]
    : [
      `# ${template.name}`,
      "",
      template.line,
      "",
      `First chat: ${template.firstChat}`,
      "",
      `- Watches: ${template.watches}`,
      `- Does: ${template.does}`,
      `- Reports: ${template.reports}`,
    ];
  if (template.needsSetup !== undefined) lines.push(zh ? `- 需手动设置：${template.needsSetup}` : `- Needs setup: ${template.needsSetup}`);
  lines.push("", zh ? "## 它会发什么" : "## What a good post looks like", "", `> ${template.example[0]}`, `> ${template.example[1]}`);
  for (const skill of template.skills) {
    lines.push("", zh ? `## 技能：${skill}` : `## Skill: ${skill}`, "", zh ? BOT_TEMPLATE_SKILL_TEXTS_ZH[skill] : BOT_TEMPLATE_SKILL_TEXTS[skill]);
  }
  return lines.join("\n");
}

function draftFromTemplate(template: BotTemplate, taken: ReadonlySet<string>, zh: boolean): BotDraft {
  return {
    id: uniqueId(template.id, taken),
    name: template.name,
    purpose: template.line,
    mascot: templateAvatarId(template.mascot),
    projectId: "",
    model: "",
    thinking: "",
    triggers: templateTriggers(template),
    labels: "",
    agent: DEFAULT_BOT_AGENT,
    baseBranch: "main",
    worktreeRoot: ".worktrees",
    soul: templateSoul(template, zh),
    memory: "",
  };
}

function blankDraft(taken: ReadonlySet<string>): BotDraft {
  return {
    id: uniqueId("my-bot", taken),
    name: "",
    purpose: "",
    mascot: DEFAULT_TARNESS_AVATAR,
    projectId: "",
    model: "",
    thinking: "",
    triggers: [],
    labels: "",
    agent: DEFAULT_BOT_AGENT,
    baseBranch: "main",
    worktreeRoot: ".worktrees",
    soul: "",
    memory: "",
  };
}

function draftFromBot(bot: BotSummaryView): BotDraft {
  return {
    id: bot.id,
    name: bot.name,
    purpose: bot.purpose,
    mascot: bot.mascot ?? "",
    projectId: bot.projectId ?? "",
    model: bot.model ?? "",
    thinking: bot.thinking ?? "",
    triggers: [...bot.triggers],
    labels: bot.labels.join(", "),
    agent: bot.agent,
    baseBranch: bot.baseBranch,
    worktreeRoot: bot.worktreeRoot,
    soul: bot.soul,
    memory: bot.memory,
  };
}

function draftToInput(draft: BotDraft): BotUpsertInput {
  return {
    id: draft.id.trim(),
    name: draft.name.trim(),
    purpose: draft.purpose.trim(),
    ...(draft.mascot === "" ? {} : { mascot: draft.mascot }),
    ...(draft.projectId === "" ? {} : { projectId: draft.projectId }),
    ...(draft.model === "" ? {} : { model: draft.model }),
    ...(draft.thinking === "" ? {} : { thinking: draft.thinking }),
    triggers: [...draft.triggers],
    labels: draft.labels.split(",").map((label) => label.trim()).filter((label) => label !== ""),
    agent: draft.agent.trim() || DEFAULT_BOT_AGENT,
    baseBranch: draft.baseBranch.trim() || "main",
    worktreeRoot: draft.worktreeRoot.trim() || ".worktrees",
    soul: draft.soul,
    memory: draft.memory,
  };
}

interface BotInputOverrides {
  readonly triggers?: readonly string[];
  /** `null` clears the bound project. */
  readonly projectId?: string | null;
  /** `null` clears the stored model. */
  readonly model?: string | null;
  /** `null` clears the stored thinking level. */
  readonly thinking?: string | null;
}

function botToInput(bot: BotSummaryView, overrides: BotInputOverrides = {}): BotUpsertInput {
  const triggers = overrides.triggers ?? bot.triggers;
  const projectId = overrides.projectId === undefined ? bot.projectId ?? "" : overrides.projectId ?? "";
  const model = overrides.model === undefined ? bot.model ?? "" : overrides.model ?? "";
  const thinking = overrides.thinking === undefined ? bot.thinking ?? "" : overrides.thinking ?? "";
  return {
    id: bot.id,
    name: bot.name,
    purpose: bot.purpose,
    ...(bot.mascot === undefined || bot.mascot === "" ? {} : { mascot: bot.mascot }),
    ...(projectId === "" ? {} : { projectId }),
    ...(model === "" ? {} : { model }),
    ...(thinking === "" ? {} : { thinking }),
    triggers: [...triggers],
    labels: [...bot.labels],
    agent: bot.agent,
    baseBranch: bot.baseBranch,
    worktreeRoot: bot.worktreeRoot,
    soul: bot.soul,
    memory: bot.memory,
  };
}

/** Chat models from the model catalog, grouped by provider for the editor's model <select>. */
function catalogModelGroups(catalog: ModelConfigReadModel | null): ReadonlyArray<{ readonly providerName: string; readonly models: ReadonlyArray<{ readonly selector: string; readonly name: string }> }> {
  if (catalog === null) return [];
  const groups: Array<{ providerName: string; models: Array<{ selector: string; name: string }> }> = [];
  const seen = new Set<string>();
  for (const provider of catalog.providers) {
    if (provider.enabled === false) continue;
    const models: Array<{ selector: string; name: string }> = [];
    for (const model of provider.models) {
      if ((model.kind ?? "chat") !== "chat" || seen.has(model.selector)) continue;
      seen.add(model.selector);
      models.push({ selector: model.selector, name: model.name });
    }
    if (models.length > 0) groups.push({ providerName: provider.name, models });
  }
  return groups;
}

function memoryNotes(memory: string): number {
  return memory.split("\n").filter((line) => line.trim().startsWith("- ")).length;
}

/**
 * Bots workspace built on Orca's real Bots source (https://github.com/stablyai/orca, MIT):
 * the template picker is Orca's 24-template catalog and mascots (see ./orca), the
 * selected bot's chat sits in the middle with a composer that dispatches a manual
 * ask, and the bot's Home / Connectors / Chats / Files sit on the right. Each bot
 * can also pop out into its own OMP window: `bot:<id>` is a dock instance panel pinned
 * through DockStore (`omp.dock.v1` pins) and rendered by the shared WindowFrame family.
 */
export function BotsPage({
  client,
  visible = true,
  workspaces,
  theme,
  onToggleTheme,
  onHome,
  onOpenGit,
}: {
  readonly client?: StudioClient | null | undefined;
  readonly visible?: boolean;
  /** Workspace inventory from the shell; when omitted the page asks `projects.list` itself. */
  readonly workspaces?: WorkspaceListReadModel | null | undefined;
  readonly theme?: "light" | "dark";
  readonly onToggleTheme?: () => void;
  readonly onHome?: () => void;
  readonly onOpenGit?: () => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  const [data, setData] = useState<BotListModel>(EMPTY_BOT_LIST);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [panelTab, setPanelTab] = useState<PanelTab>("home");
  const [askText, setAskText] = useState("");
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState("");
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BotSummaryView | null>(null);
  const [pending, setPending] = useState(false);
  const [connectorBusy, setConnectorBusy] = useState<string | null>(null);
  const [projectBusy, setProjectBusy] = useState(false);
  const [projectList, setProjectList] = useState<WorkspaceListReadModel | null>(workspaces ?? null);
  const [modelCatalog, setModelCatalog] = useState<ModelConfigReadModel | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const dock = useBotDock();
  const botWindows = dock ? botWindowEntries(dock) : [];
  const canFloatBots = dock !== null;

  const load = useCallback(async (silent = false) => {
    if (!client || !visible) return;
    if (!silent) setLoading(true);
    try {
      const next = await client.query("bot.list", {});
      setData(next);
      if (!silent) setError("");
    } catch (cause) {
      if (!silent) setError(hostErrorMessage(cause, copy("读取 Bots 失败", "Failed to load bots")));
    } finally {
      if (!silent) setLoading(false);
    }
  }, [client, visible, zh]);

  useEffect(() => { void load(); }, [load]);

  /* The project picker and the branch crumb need the workspace inventory. The shell
     normally hands it in; standalone (tests, embeds) we read `projects.list` ourselves. */
  useEffect(() => {
    if (workspaces !== undefined) {
      setProjectList(workspaces);
      return;
    }
    if (!client) return;
    let cancelled = false;
    client.query("projects.list", {}).then((next) => {
      if (cancelled) return;
      if (next && Array.isArray(next.workspaces)) setProjectList(next);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [client, workspaces]);

  /* The editor's model <select> needs the catalog; only fetch once the form is opened. */
  const editorOpen = editor !== null;
  useEffect(() => {
    if (!client || !editorOpen || modelCatalog !== null) return;
    let cancelled = false;
    client.query("models.get", {}).then((next) => {
      if (cancelled) return;
      if (isModelCatalog(next)) setModelCatalog(next);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [client, editorOpen, modelCatalog]);

  /* Runs are started in the background (a runtime session does the work), so
     the list refreshes quietly to pick up new events and failures. */
  useEffect(() => {
    if (!client || !visible) return;
    const timer = setInterval(() => { void load(true); }, BOT_POLL_MS);
    return () => clearInterval(timer);
  }, [client, visible, load]);

  useEffect(() => {
    if (notice === "") return;
    const timer = setTimeout(() => setNotice(""), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const bots = data.bots;
  const runs = data.runs;
  const selected = bots.find((bot) => bot.id === selectedId) ?? bots[0] ?? null;

  const runsByBot = useMemo(() => {
    const map = new Map<string, BotRunView[]>();
    for (const run of runs) {
      const bucket = map.get(run.botId);
      if (bucket === undefined) map.set(run.botId, [run]);
      else bucket.push(run);
    }
    return map;
  }, [runs]);

  const normalizedQuery = query.trim().toLowerCase();
  const visibleBots = normalizedQuery === ""
    ? bots
    : bots.filter((bot) => `${bot.name} ${bot.id} ${bot.purpose}`.toLowerCase().includes(normalizedQuery));

  const selectedRuns = selected === null ? EMPTY_BOT_LIST.runs : runsByBot.get(selected.id) ?? EMPTY_BOT_LIST.runs;
  const selectedRunCount = selectedRuns.length;
  const selectedWindow = selected === null || dock === null
    ? undefined
    : botWindowGroup(dock, selected.id);

  const workspaceRecords: readonly WorkspaceRecord[] = projectList?.workspaces ?? [];
  const activeWorkspaceId: WorkspaceId | undefined = projectList?.activeWorkspaceId;
  const boundProjectId = selected?.projectId ?? "";
  const boundWorkspace = boundProjectId === "" ? undefined : workspaceRecords.find((workspace) => workspace.workspaceId === boundProjectId);
  const selectedProjectName = boundProjectId !== "" ? boundWorkspace?.name ?? boundProjectId : undefined;

  /** Save a patch onto an existing bot definition and refresh the list. */
  const patchBot = async (bot: BotSummaryView, overrides: BotInputOverrides): Promise<boolean> => {
    if (!client) return false;
    setError("");
    try {
      const handle = await client.command("bot.save", botToInput(bot, overrides));
      await waitReceipt<{ readonly bot: BotSummaryView }>(client, handle.requestId);
      await load(true);
      return true;
    } catch (cause) {
      setError(hostErrorMessage(cause, copy("保存 Bot 失败", "Could not save the bot")));
      return false;
    }
  };

  const bindProject = (bot: BotSummaryView, projectId: string | null) => {
    if (projectBusy) return;
    setProjectBusy(true);
    void patchBot(bot, { projectId }).then((saved) => {
      if (!saved) return;
      if (projectId === null) {
        setNotice(copy(`${bot.name} 已解除项目绑定，将跟随当前项目。`, `${bot.name} is unbound and will follow the active project.`));
        return;
      }
      const target = workspaceRecords.find((workspace) => workspace.workspaceId === projectId);
      setNotice(copy(`${bot.name} 已连接到项目「${target?.name ?? projectId}」。`, `${bot.name} is now connected to ${target?.name ?? projectId}.`));
    }).finally(() => setProjectBusy(false));
  };

  const patchModel = (bot: BotSummaryView, patch: BotModelPatch): Promise<boolean> => {
    const overrides: { model?: string | null; thinking?: string | null } = {};
    if (patch.model !== undefined) overrides.model = patch.model;
    if (patch.thinking !== undefined) overrides.thinking = patch.thinking;
    return patchBot(bot, overrides);
  };

  useEffect(() => {
    const node = threadRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [selected?.id, selectedRunCount]);

  const openCreate = (step: "template" | "form" = "template") => {
    setError("");
    setNotice("");
    setEditor({ mode: "create", step, draft: blankDraft(new Set(bots.map((bot) => bot.id))) });
  };

  const openEdit = (bot: BotSummaryView) => {
    setError("");
    setNotice("");
    setEditor({ mode: "edit", step: "form", draft: draftFromBot(bot) });
  };

  const openBotWindow = (bot: BotSummaryView) => {
    if (dock === null) return;
    toggleBotWindow(dock.store, bot.id);
  };

  const saveDraft = async (draft: BotDraft) => {
    if (!client) return;
    const cleanId = draft.id.trim();
    if (!BOT_ID_PATTERN.test(cleanId)) {
      throw new Error(copy("ID 只能包含小写字母、数字和连字符", "ID must use lowercase letters, digits and hyphens"));
    }
    if (draft.name.trim() === "") throw new Error(copy("请填写 Bot 名称", "Bot name is required"));
    if (draft.purpose.trim() === "") throw new Error(copy("请用一句话说明它是谁、负责什么", "Say who the bot is and what it does"));
    if (editor?.mode === "create" && bots.some((bot) => bot.id === cleanId)) {
      throw new Error(copy(`ID「${cleanId}」已被占用`, `The id "${cleanId}" is already taken`));
    }
    const handle = await client.command("bot.save", draftToInput(draft));
    const receipt = await waitReceipt<{ readonly bot: BotSummaryView }>(client, handle.requestId);
    setEditor(null);
    setSelectedId(receipt.bot.id);
    setPanelTab("home");
    setNotice(copy(`已保存 ${receipt.bot.name}，定义文件位于 profile 的 bots 目录。`, `Saved ${receipt.bot.name}; the definition lives in the profile bots directory.`));
    await load(true);
  };

  const askBot = async (bot: BotSummaryView, raw: string) => {
    if (!client) return;
    const lines = raw.split("\n");
    const firstIndex = lines.findIndex((line) => line.trim() !== "");
    if (firstIndex < 0) {
      setAskError(copy("先写清楚要它做什么", "Describe the task first"));
      return;
    }
    const title = lines[firstIndex]!.trim();
    const body = lines.slice(firstIndex + 1).join("\n").trim();
    setAsking(true);
    setAskError("");
    try {
      const handle = await client.command("bot.run", {
        id: bot.id,
        title,
        ...(body === "" ? {} : { body }),
      });
      const receipt = await waitReceipt<{ readonly run: BotRunView }>(client, handle.requestId);
      setAskText("");
      if (receipt.run.status === "started") {
        setNotice(copy(`已交给 ${bot.name}：分支 ${receipt.run.branch}`, `Handed to ${bot.name}: branch ${receipt.run.branch}`));
      }
      await load(true);
    } catch (cause) {
      setAskError(hostErrorMessage(cause, copy("派单失败", "Run failed")));
    } finally {
      setAsking(false);
    }
  };

  const deleteBot = async (bot: BotSummaryView) => {
    if (!client) return;
    const handle = await client.command("bot.delete", { id: bot.id });
    await waitReceipt<{ readonly deleted: boolean; readonly id: string }>(client, handle.requestId);
    if (dock !== null) closeBotWindow(dock.store, bot.id);
    setDeleteTarget(null);
    if (selectedId === bot.id) setSelectedId(null);
    setNotice(copy(`已删除 ${bot.name}。`, `Deleted ${bot.name}.`));
    await load(true);
  };

  const toggleTrigger = async (bot: BotSummaryView, kind: string) => {
    if (!client || connectorBusy !== null) return;
    const triggers = bot.triggers.includes(kind)
      ? bot.triggers.filter((item) => item !== kind)
      : [...bot.triggers, kind];
    setConnectorBusy(kind);
    setError("");
    try {
      const handle = await client.command("bot.save", botToInput(bot, { triggers }));
      await waitReceipt<{ readonly bot: BotSummaryView }>(client, handle.requestId);
      await load(true);
    } catch (cause) {
      setError(hostErrorMessage(cause, copy("更新连接器失败", "Could not update the connector")));
    } finally {
      setConnectorBusy(null);
    }
  };

  const selectBot = (bot: BotSummaryView) => {
    setSelectedId(bot.id);
    setAskError("");
  };

  let mainBody: ReactNode;
  if (selected === null) {
    if (loading) {
      mainBody = (
        <div className="bots-welcome" role="status">
          <span className="spinner" aria-hidden="true" />
          <p>{copy("正在读取你的 Bots…", "Loading your bots…")}</p>
        </div>
      );
    } else {
      mainBody = (
        <div className="bots-welcome">
          <BotAvatar id="welcome" mascot={DEFAULT_TARNESS_AVATAR} size="lg" />
          <h2>{copy("还没有 Bot", "No bots yet")}</h2>
          <p>{copy(
            `从 Orca 的 ${BOT_TEMPLATES.length} 个官方模板里挑一个，或者从空白 Bot 开始。每个 Bot 都有自己的职责、记忆和触发方式。`,
            `Pick one of Orca's ${BOT_TEMPLATES.length} official templates, or start from a blank bot. Each bot has its own purpose, memory and triggers.`,
          )}</p>
          <Button variant="primary" onClick={() => openCreate()} disabled={!client}>
            <Icon name="plus" extra="sm" /> {copy("新建 Bot", "New bot")}
          </Button>
        </div>
      );
    }
  } else {
    mainBody = (
      <section className="bots-chat" aria-label={copy(`${selected.name} 对话`, `${selected.name} chat`)}>
        <header className="bots-chat-head">
          <BotAvatar id={selected.id} mascot={selected.mascot} size="md" />
          <div className="bots-chat-title">
            <h2 className="bots-chat-name">{selected.name}</h2>
            <p className="bots-chat-purpose">{selected.purpose}</p>
            <p className="bots-chat-meta">
              <Icon name="folder" extra="sm" />
              {selectedProjectName ?? copy("跟随当前项目", "Follows the active project")}
              {selected.model === undefined || selected.model === "" ? null : (
                <>
                  <span className="bots-sep">·</span>
                  <Icon name="cpu" extra="sm" />
                  {selected.model}
                </>
              )}
            </p>
          </div>
          <Button size="small" className="bots-edit-btn" onClick={() => openEdit(selected)} disabled={!client}>
            <Icon name="pencil" extra="sm" /> {copy("编辑", "Edit")}
          </Button>
        </header>
        <BotThread bot={selected} runs={selectedRuns} zh={zh} threadRef={threadRef} />
        <BotComposer
          bot={selected}
          zh={zh}
          value={askText}
          onChange={(next) => { setAskText(next); if (askError !== "") setAskError(""); }}
          sending={asking}
          error={askError}
          disabled={!client}
          {...(selectedProjectName === undefined ? {} : { projectName: selectedProjectName })}
          modelBar={<BotModelPicker client={client} bot={selected} onPatch={(patch) => patchModel(selected, patch)} />}
          onSubmit={() => { void askBot(selected, askText); }}
        />
      </section>
    );
  }

  return (
    <div className="bots-page-shell">
      <BotsTopbar
        client={client}
        bot={selected}
        workspaces={workspaceRecords}
        {...(activeWorkspaceId === undefined ? {} : { activeWorkspaceId })}
        projectBusy={projectBusy}
        loading={loading}
        windowOpen={selectedWindow !== undefined}
        canFloat={canFloatBots}
        clientReady={client !== null && client !== undefined}
        {...(theme === undefined ? {} : { theme })}
        {...(onToggleTheme === undefined ? {} : { onToggleTheme })}
        {...(onHome === undefined ? {} : { onHome })}
        {...(onOpenGit === undefined ? {} : { onOpenGit })}
        onBindProject={bindProject}
        onNewBot={() => openCreate()}
        onEditBot={openEdit}
        onOpenWindow={openBotWindow}
        onRefresh={() => { void load(); }}
        onDeleteBot={(bot) => { setError(""); setDeleteTarget(bot); }}
      />
      <div className="bots-shell">
      <aside className="bots-side" aria-label={copy("Bots 侧栏", "Bots sidebar")}>
        <label className="bots-search">
          <Icon name="search" extra="sm" />
          <input
            className="bots-search-input"
            type="search"
            value={query}
            placeholder={copy("搜索 Bots", "Search bots")}
            aria-label={copy("搜索 Bots", "Search bots")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="bots-side-head">
          <span className="bots-side-title">Bots</span>
          <span className="bots-side-count">{bots.length}</span>
          <IconButton
            icon="plus"
            size="small"
            label={copy("新建 Bot", "New bot")}
            data-tip={copy("新建 Bot", "New bot")}
            onClick={() => openCreate()}
            disabled={!client}
          />
        </div>
        <div className="bots-list" aria-label={copy("Bot 列表", "Bot list")}>
          {visibleBots.map((bot) => {
            const botRuns = runsByBot.get(bot.id) ?? EMPTY_BOT_LIST.runs;
            const latest = botRuns[0];
            const working = botRuns.some((run) => run.status === "started");
            return (
              <BotRow
                key={bot.id}
                bot={bot}
                latest={latest}
                working={working}
                active={selected?.id === bot.id}
                inWindow={botWindows.some((entry) => entry.botId === bot.id)}
                zh={zh}
                onSelect={() => selectBot(bot)}
              />
            );
          })}
          {visibleBots.length === 0 && bots.length > 0 ? (
            <p className="bots-side-empty">{copy("没有匹配的 Bot", "No bots match your search")}</p>
          ) : null}
          {bots.length === 0 && !loading ? (
            <p className="bots-side-empty">{copy("点击右上角 + 新建第一个 Bot", "Use + above to create your first bot")}</p>
          ) : null}
        </div>
        {data.diagnostics.length > 0 ? (
          <div className="bots-side-notes" role="status">
            <strong>{copy("定义文件提示", "Definition notes")}</strong>
            {data.diagnostics.map((line, index) => <p key={index}>{line}</p>)}
          </div>
        ) : null}
      </aside>

      <main className="bots-main" aria-label={copy("Bot 对话", "Bot chat")}>
        {error !== "" ? <p role="alert" className="bots-banner is-error"><Icon name="alert" extra="sm" /> {error}</p> : null}
        {notice !== "" ? <p role="status" className="bots-banner"><Icon name="check" extra="sm" /> {notice}</p> : null}
        {mainBody}
      </main>

      {selected === null ? (
        <aside className="bots-panel" aria-label={copy("Bot 面板", "Bot panel")}>
          <p className="bots-panel-lead">{copy("选中一个 Bot 后，这里会显示它的主页、连接器、对话和文件。", "Select a bot to see its Home, Connectors, Chats and Files here.")}</p>
        </aside>
      ) : (
        <BotPanel
          bot={selected}
          runs={selectedRuns}
          zh={zh}
          tab={panelTab}
          onTab={setPanelTab}
          onToggleTrigger={(kind) => { void toggleTrigger(selected, kind); }}
          connectorBusy={connectorBusy}
          clientReady={client !== null && client !== undefined}
        />
      )}

      {editor ? (
        <BotEditorDialog
          editor={editor}
          zh={zh}
          taken={new Set(bots.map((bot) => bot.id))}
          workspaces={workspaceRecords}
          modelCatalog={modelCatalog}
          pending={pending}
          onDraftChange={(draft) => setEditor((current) => current === null ? null : { ...current, draft })}
          onStep={(step) => setEditor((current) => current === null ? null : { ...current, step })}
          onClose={() => { if (!pending) setEditor(null); }}
          onSave={async (draft) => {
            setPending(true);
            try {
              await saveDraft(draft);
            } finally {
              setPending(false);
            }
          }}
        />
      ) : null}

      {deleteTarget ? (
        <Dialog
          className="bots-dialog"
          title={copy(`删除 ${deleteTarget.name}？`, `Delete ${deleteTarget.name}?`)}
          description={copy("会删除 profile 的 bots 目录里对应的 markdown 定义，已有工作树和会话不受影响。", "This removes the markdown definition from the profile bots directory; existing worktrees and sessions are left alone.")}
          onClose={() => { if (!pending) setDeleteTarget(null); }}
          footer={<>
            <Button onClick={() => setDeleteTarget(null)} disabled={pending}>{copy("取消", "Cancel")}</Button>
            <Button variant="danger-solid" loading={pending} onClick={async () => {
              setPending(true);
              setError("");
              try {
                await deleteBot(deleteTarget);
              } catch (cause) {
                setError(hostErrorMessage(cause, copy("删除失败", "Delete failed")));
                setDeleteTarget(null);
              } finally {
                setPending(false);
              }
            }}>{copy("删除", "Delete")}</Button>
          </>}
        >
          <p className="bots-dialog-note"><code>{deleteTarget.id}.md</code></p>
        </Dialog>
      ) : null}
      </div>
    </div>
  );
}

function BotRow({
  bot,
  latest,
  working,
  active,
  inWindow,
  zh,
  onSelect,
}: {
  readonly bot: BotSummaryView;
  readonly latest: BotRunView | undefined;
  readonly working: boolean;
  readonly active: boolean;
  readonly inWindow: boolean;
  readonly zh: boolean;
  readonly onSelect: () => void;
}) {
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  const activity = latest === undefined ? copy("开始对话", "Start a chat") : runTitle(latest, zh);
  const time = latest === undefined ? "" : relativeTime(latest.at, zh);
  const icon = latest === undefined ? "message" : triggerIcon(latest.eventKind);
  return (
    <button
      type="button"
      className={`bots-row${active ? " is-active" : ""}`}
      data-active={active || undefined}
      data-working={working || undefined}
      aria-current={active ? "true" : undefined}
      onClick={onSelect}
    >
      <BotAvatar id={bot.id} mascot={bot.mascot} size="md" />
      <span className="bots-row-body">
        <span className="bots-row-top">
          <span className="bots-row-name">{bot.name}</span>
          {inWindow ? <span className="bots-row-window" title={copy("已在独立窗口中打开", "Open in its own window")} aria-hidden="true"><Icon name="external" extra="sm" /></span> : null}
          <span className="bots-row-time">{time}</span>
        </span>
        <span className="bots-row-activity">
          <Icon name={icon} extra="sm" />
          <span className="bots-row-activity-text">{activity}</span>
          {working ? <span className="spinner" aria-hidden="true" /> : null}
        </span>
      </span>
    </button>
  );
}

function BotPanel({
  bot,
  runs,
  zh,
  tab,
  onTab,
  onToggleTrigger,
  connectorBusy,
  clientReady,
}: {
  readonly bot: BotSummaryView;
  readonly runs: readonly BotRunView[];
  readonly zh: boolean;
  readonly tab: PanelTab;
  readonly onTab: (tab: PanelTab) => void;
  readonly onToggleTrigger: (kind: string) => void;
  readonly connectorBusy: string | null;
  readonly clientReady: boolean;
}) {
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  return (
    <aside className="bots-panel" aria-label={copy("Bot 面板", "Bot panel")}>
      <div className="bots-panel-tabs" role="tablist" aria-label={copy("Bot 面板", "Bot panel")}>
        {PANEL_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`bots-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls={`bots-panel-${item.id}`}
            className="bots-tab"
            data-active={tab === item.id || undefined}
            onClick={() => onTab(item.id)}
          >
            {zh ? item.zh : item.en}
          </button>
        ))}
      </div>
      <div className="bots-panel-body" role="tabpanel" id={`bots-panel-${tab}`} aria-labelledby={`bots-tab-${tab}`}>
        {tab === "home" ? <BotHomeTab bot={bot} runs={runs} zh={zh} /> : null}
        {tab === "connectors" ? <BotConnectorsTab bot={bot} zh={zh} onToggle={onToggleTrigger} busy={connectorBusy} clientReady={clientReady} /> : null}
        {tab === "chats" ? <BotChatsTab runs={runs} zh={zh} /> : null}
        {tab === "files" ? <BotFilesTab bot={bot} zh={zh} /> : null}
      </div>
    </aside>
  );
}

function BotHomeTab({ bot, runs, zh }: { readonly bot: BotSummaryView; readonly runs: readonly BotRunView[]; readonly zh: boolean }) {
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  const failed = runs.filter((run) => run.status === "failed");
  const started = runs.filter((run) => run.status === "started");
  const notes = memoryNotes(bot.memory);
  return (
    <div className="bots-home">
      {failed.length === 0 && started.length === 0 ? (
        <p className="bots-panel-lead">{copy(
          "这里会汇总需要你处理的事情、进行中的任务和自动化。",
          "This is where things that need you, work in progress and automations show up.",
        )}</p>
      ) : null}
      {failed.length > 0 ? (
        <section className="bots-panel-section" aria-label={copy("需要你", "Needs you")}>
          <h3 className="bots-panel-heading">
            <span className="bots-dot is-red" aria-hidden="true" /> {copy("需要你", "Needs you")}
            <span className="bots-panel-count">{failed.length}</span>
          </h3>
          {failed.map((run) => (
            <article key={run.id} className="bots-item" data-status="failed">
              <div className="bots-item-top">
                <span className="bots-item-title">{runTitle(run, zh)}</span>
                <span className="bots-item-time">{relativeTime(run.at, zh)}</span>
              </div>
              <p className="bots-item-sub">{run.error ?? botTriggerLabel(run.eventKind, zh)}</p>
            </article>
          ))}
        </section>
      ) : null}
      {started.length > 0 ? (
        <section className="bots-panel-section" aria-label={copy("进行中", "In progress")}>
          <h3 className="bots-panel-heading">
            <span className="bots-dot is-amber" aria-hidden="true" /> {copy("进行中", "In progress")}
            <span className="bots-panel-count">{started.length}</span>
          </h3>
          {started.map((run) => (
            <article key={run.id} className="bots-item" data-status="started">
              <div className="bots-item-top">
                <span className="spinner" aria-hidden="true" />
                <span className="bots-item-title">{runTitle(run, zh)}</span>
                <span className="bots-item-time">{relativeTime(run.at, zh)}</span>
              </div>
              <p className="bots-item-sub">
                <Icon name={triggerIcon(run.eventKind)} extra="sm" /> {botTriggerLabel(run.eventKind, zh)}
                {run.branch === "" ? null : (
                  <>
                    <span className="bots-sep">·</span>
                    <code className="bots-code">{run.branch}</code>
                  </>
                )}
              </p>
            </article>
          ))}
        </section>
      ) : null}
      <section className="bots-panel-section" aria-label={copy("自动化", "Automations")}>
        <h3 className="bots-panel-heading">
          <span className="bots-dot is-accent" aria-hidden="true" /> {copy("自动化", "Automations")}
          <span className="bots-panel-count">{bot.triggers.length}</span>
        </h3>
        {bot.triggers.length === 0 ? (
          <p className="bots-panel-empty">{copy(
            "还没有自动化。到「连接器」里接入 GitHub、Slack、Linear、Webhook 或定时计划。",
            "No automations yet. Connect GitHub, Slack, Linear, a webhook or a schedule under Connectors.",
          )}</p>
        ) : (
          bot.triggers.map((kind) => {
            const option = BOT_TRIGGER_OPTIONS.find((item) => item.id === kind);
            let hint = "";
            if (option !== undefined) hint = zh ? option.hintZh : option.hintEn;
            return (
              <article key={kind} className="bots-item">
                <div className="bots-item-top">
                  <span className="bots-item-icon" aria-hidden="true"><Icon name={triggerIcon(kind)} extra="sm" /></span>
                  <span className="bots-item-title">{botTriggerLabel(kind, zh)}</span>
                </div>
                <p className="bots-item-sub">{hint}</p>
              </article>
            );
          })
        )}
      </section>
      <section className="bots-panel-section" aria-label={copy("记忆", "Memory")}>
        <h3 className="bots-panel-heading">
          <span className="bots-dot is-teal" aria-hidden="true" /> {copy("记忆", "Memory")}
        </h3>
        <p className="bots-panel-empty">{copy(
          `已积累 ${notes} 条记忆；每次运行后自动追加一行，可以在「文件」里查看。`,
          `${notes} notes so far — one is appended after every run. Open Files to read them.`,
        )}</p>
      </section>
    </div>
  );
}

function BotConnectorsTab({
  bot,
  zh,
  onToggle,
  busy,
  clientReady,
}: {
  readonly bot: BotSummaryView;
  readonly zh: boolean;
  readonly onToggle: (kind: string) => void;
  readonly busy: string | null;
  readonly clientReady: boolean;
}) {
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  return (
    <div className="bots-connectors">
      <p className="bots-panel-lead">{copy(
        "把 Bot 接到它该接活的地方；在对话里直接提问始终可用。",
        "Connect where the bot gets its work. Asking in chat always works.",
      )}</p>
      <article className="bots-connector is-on">
        <span className="bots-item-icon" aria-hidden="true"><Icon name="message" extra="sm" /></span>
        <div className="bots-connector-body">
          <div className="bots-connector-top">
            <span className="bots-connector-name">{copy("对话", "Chat")}</span>
            <span className="bots-connector-state">{copy("始终开启", "Always on")}</span>
          </div>
          <p className="bots-connector-hint">{copy(
            "在中间给 TA 发消息，会新建工作树并启动一个会话。",
            "Message the bot in the middle panel: it cuts a worktree and starts a session.",
          )}</p>
        </div>
      </article>
      {BOT_TRIGGER_OPTIONS.map((option) => {
        const connected = bot.triggers.includes(option.id);
        const toggleLabel = connected
          ? copy(`断开 ${option.zh}`, `Disconnect ${option.en}`)
          : copy(`连接 ${option.zh}`, `Connect ${option.en}`);
        const stateText = connected ? copy("已连接", "Connected") : copy("未连接", "Not connected");
        const name = zh ? option.zh : option.en;
        const hint = zh ? option.hintZh : option.hintEn;
        return (
          <article key={option.id} className={`bots-connector${connected ? " is-on" : ""}`}>
            <span className="bots-item-icon" aria-hidden="true"><Icon name={triggerIcon(option.id)} extra="sm" /></span>
            <div className="bots-connector-body">
              <div className="bots-connector-top">
                <span className="bots-connector-name">{name}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={connected}
                  aria-label={toggleLabel}
                  className="bots-switch"
                  disabled={!clientReady || busy !== null}
                  onClick={() => onToggle(option.id)}
                >
                  <span className="bots-switch-knob" aria-hidden="true" />
                </button>
              </div>
              <p className="bots-connector-hint">{hint}</p>
              <span className="bots-connector-state">{stateText}</span>
            </div>
          </article>
        );
      })}
      {bot.labels.length > 0 ? (
        <p className="bots-connector-labels">
          {copy("标签过滤：", "Label filter: ")}{bot.labels.map((label) => `#${label}`).join("  ")}
        </p>
      ) : null}
    </div>
  );
}

function BotChatsTab({ runs, zh }: { readonly runs: readonly BotRunView[]; readonly zh: boolean }) {
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  const chats = runs.filter((run) => run.eventKind === "manual");
  return (
    <div className="bots-chats">
      {chats.length === 0 ? (
        <p className="bots-panel-empty">{copy("还没有对话。在下面给 TA 发第一条消息。", "No chats yet. Send the first message below.")}</p>
      ) : (
        chats.map((run) => {
          const statusText = run.status === "failed" ? copy("失败", "Failed") : copy("已启动", "Started");
          return (
            <article key={run.id} className="bots-chat-item" data-status={run.status}>
              <span className="bots-item-icon" aria-hidden="true"><Icon name="message" extra="sm" /></span>
              <div className="bots-connector-body">
                <div className="bots-item-top">
                  <span className="bots-item-title">{runTitle(run, zh)}</span>
                  <span className="bots-item-time">{relativeTime(run.at, zh)}</span>
                </div>
                <p className="bots-item-sub">
                  {statusText}
                  {run.branch === "" ? null : (
                    <>
                      <span className="bots-sep">·</span>
                      <code className="bots-code">{run.branch}</code>
                    </>
                  )}
                </p>
              </div>
            </article>
          );
        })
      )}
    </div>
  );
}

function BotFilesTab({ bot, zh }: { readonly bot: BotSummaryView; readonly zh: boolean }) {
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  return (
    <div className="bots-files">
      <dl className="bots-defs">
        <div><dt>{copy("项目", "Project")}</dt><dd>{bot.projectId === undefined ? <span>{copy("跟随当前项目", "Follows active project")}</span> : <code className="bots-code">{bot.projectId}</code>}</dd></div>
        <div><dt>{copy("模型", "Model")}</dt><dd>{bot.model === undefined ? <span>{copy("跟随默认角色", "Default role")}</span> : <code className="bots-code">{bot.model}</code>}{bot.thinking === undefined ? null : <span> · {bot.thinking}</span>}</dd></div>
        <div><dt>{copy("驱动 Agent", "Agent")}</dt><dd>{botAgentLabel(bot.agent)}</dd></div>
        <div><dt>{copy("基线分支", "Base branch")}</dt><dd><code className="bots-code">{bot.baseBranch}</code></dd></div>
        <div><dt>{copy("工作树目录", "Worktree root")}</dt><dd><code className="bots-code">{bot.worktreeRoot}</code></dd></div>
      </dl>
      <section className="bots-file" aria-label="Soul">
        <h3 className="bots-file-name"><Icon name="doc" extra="sm" /> {bot.id}.md <span className="bots-file-section">SOUL</span></h3>
        {bot.soul.trim() === ""
          ? <p className="bots-panel-empty">{copy("还没有写 Soul。", "No Soul written yet.")}</p>
          : <pre className="bots-file-pre">{bot.soul}</pre>}
      </section>
      <section className="bots-file" aria-label="Memory">
        <h3 className="bots-file-name"><Icon name="doc" extra="sm" /> {bot.id}.md <span className="bots-file-section">MEMORY</span></h3>
        {bot.memory.trim() === ""
          ? <p className="bots-panel-empty">{copy("还没有记忆，第一次运行后会写进来。", "No memory yet — the first run will add a line.")}</p>
          : <pre className="bots-file-pre">{bot.memory}</pre>}
      </section>
      <p className="bots-panel-empty">{copy(
        "定义文件位于 profile 的 bots 目录，改动会立即落盘。",
        "The definition lives in the profile bots directory; changes are written straight to disk.",
      )}</p>
    </div>
  );
}

/**
 * Orca's real template catalog (vendored from stablyai/orca): grouped by category, searched with
 * Orca's botTemplateMatch/botTemplateGroups, with a detail pane showing the template's first
 * chat, what it watches/does/reports, example posts, connectors, skills, schedules and events.
 */
function OrcaTemplatePicker({ zh, taken, onPick, onBlank }: {
  readonly zh: boolean;
  readonly taken: ReadonlySet<string>;
  readonly onPick: (draft: BotDraft) => void;
  readonly onBlank: () => void;
}) {
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>(BOT_TEMPLATES[0]?.id ?? "");
  const categoryLabel = (category: BotTemplateCategory) => (zh ? TEMPLATE_CATEGORY_COPY[category].zh : TEMPLATE_CATEGORY_COPY[category].en);
  const shown = (template: BotTemplate) => localizeBotTemplate(template, zh);
  const groups = botTemplateGroups((template) => botTemplateMatch(shown(template), query, categoryLabel) !== null)
    .map((group) => ({ ...group, templates: group.templates.map(shown) }));
  const selected = BOT_TEMPLATES.map(shown).find((template) => template.id === selectedId) ?? BOT_TEMPLATES[0] ?? null;
  return (
    <div className="bots-template-picker">
      <div className="bots-template-side">
        <label className="bots-search">
          <Icon name="search" extra="sm" />
          <input
            className="bots-search-input"
            type="search"
            value={query}
            placeholder={copy("搜索模板（按名称、应用、定时……）", "Search templates (name, app, schedule…)")}
            aria-label={copy("搜索模板", "Search templates")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="bots-template-list" role="group" aria-label={copy("Bot 模板", "Bot templates")}>
          {groups.map((group) => (
            <section key={group.category} className="bots-template-group" aria-label={categoryLabel(group.category)}>
              <h4 className="bots-template-category">{categoryLabel(group.category)}</h4>
              {group.templates.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  className="bots-template-row"
                  aria-pressed={selected?.id === template.id}
                  data-active={selected?.id === template.id || undefined}
                  onClick={() => setSelectedId(template.id)}
                >
                  <BotAvatar id={template.id} mascot={templateAvatarId(template.mascot)} size="sm" />
                  <span className="bots-template-row-copy">
                    <span className="bots-template-row-name">{template.name}</span>
                    <span className="bots-template-row-line">{template.line}</span>
                  </span>
                </button>
              ))}
            </section>
          ))}
          {groups.length === 0 ? (
            <p className="bots-side-empty">{copy("没有匹配的模板", "No templates match your search")}</p>
          ) : null}
          <button type="button" className="bots-template-blank" onClick={onBlank}>
            <Icon name="plus" extra="sm" />
            <span className="bots-template-row-copy">
              <span className="bots-template-row-name">{copy("空白 Bot", "Blank bot")}</span>
              <span className="bots-template-row-line">{copy("不预置任何职责与触发，完全自己写。", "No preset purpose or triggers — write everything yourself.")}</span>
            </span>
          </button>
        </div>
      </div>
      {selected === null
        ? <div className="bots-template-detail" />
        : <OrcaTemplateDetail template={selected} zh={zh} onPick={(template) => onPick(draftFromTemplate(template, taken, zh))} />}
    </div>
  );
}

function OrcaTemplateDetail({ template, zh, onPick }: {
  readonly template: BotTemplate;
  readonly zh: boolean;
  readonly onPick: (template: BotTemplate) => void;
}) {
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  const categoryLabel = zh ? TEMPLATE_CATEGORY_COPY[template.category].zh : TEMPLATE_CATEGORY_COPY[template.category].en;
  return (
    <article className="bots-template-detail" aria-label={copy(`${template.name} 模板详情`, `${template.name} template details`)}>
      <header className="bots-template-detail-head">
        <BotAvatar id={template.id} mascot={templateAvatarId(template.mascot)} size="lg" />
        <div className="bots-template-detail-copy">
          <span className="bots-template-detail-category">{categoryLabel}</span>
          <h3 className="bots-template-detail-name">{template.name}</h3>
          <p className="bots-template-detail-line">{template.line}</p>
        </div>
      </header>
      <section className="bots-form-section">
        <h4 className="bots-form-heading">{copy("第一次对话", "First chat")}</h4>
        <p className="bots-template-detail-text">{template.firstChat}</p>
      </section>
      <dl className="bots-template-facts">
        <div><dt>{copy("关注", "Watches")}</dt><dd>{template.watches}</dd></div>
        <div><dt>{copy("负责", "Does")}</dt><dd>{template.does}</dd></div>
        <div><dt>{copy("汇报", "Reports")}</dt><dd>{template.reports}</dd></div>
        {template.needsSetup === undefined ? null : (
          <div><dt>{copy("需手动设置", "Needs setup")}</dt><dd>{template.needsSetup}</dd></div>
        )}
      </dl>
      <section className="bots-form-section">
        <h4 className="bots-form-heading">{copy("它会发什么", "What it posts")}</h4>
        <ul className="bots-template-example">
          {template.example.map((line, index) => <li key={index}>{line}</li>)}
        </ul>
      </section>
      <section className="bots-form-section">
        <h4 className="bots-form-heading">{copy("自带内容", "Comes with")}</h4>
        {template.connectors.length > 0 ? (
          <div className="bots-chip-row">
            {template.connectors.map((connector) => (
              <Badge key={connector} tone="neutral">{BOT_CONNECTOR_NAMES[connector]}</Badge>
            ))}
          </div>
        ) : null}
        <ul className="bots-template-comings">
          {template.skills.map((skill) => (
            <li key={skill}>
              <strong>{zh ? `${BOT_TEMPLATE_SKILL_TITLES_ZH[skill]}（${skill}）` : skill}</strong>
              <span>{botTemplateSkillLine(skill, zh)}</span>
            </li>
          ))}
          {template.schedules.map((schedule) => (
            <li key={schedule.id}>
              <strong>{schedule.when}</strong>
              <span>{schedule.what} <code className="bots-code">{schedule.rrule}</code></span>
            </li>
          ))}
          {template.events.map((event) => {
            const parts = zh ? zhBotTemplateEventParts(event.name) : botTemplateEventParts(event.name);
            return (
              <li key={event.id}>
                <strong>{parts.trigger}</strong>
                {parts.action === null ? null : <span>{parts.action}</span>}
              </li>
            );
          })}
        </ul>
      </section>
      <footer className="bots-template-detail-foot">
        <Button variant="primary" onClick={() => onPick(template)}>
          {copy("使用这个模板", "Use template")}
        </Button>
      </footer>
    </article>
  );
}

function BotEditorDialog({
  editor,
  zh,
  taken,
  workspaces,
  modelCatalog,
  pending,
  onDraftChange,
  onStep,
  onClose,
  onSave,
}: {
  readonly editor: EditorState;
  readonly zh: boolean;
  readonly taken: ReadonlySet<string>;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly modelCatalog: ModelConfigReadModel | null;
  readonly pending: boolean;
  readonly onDraftChange: (draft: BotDraft) => void;
  readonly onStep: (step: "template" | "form") => void;
  readonly onClose: () => void;
  readonly onSave: (draft: BotDraft) => Promise<void>;
}) {
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  const [error, setError] = useState("");
  const nameId = useId();
  const draft = editor.draft;
  const set = <K extends keyof BotDraft>(key: K, value: BotDraft[K]) => onDraftChange({ ...draft, [key]: value });
  const modelGroups = catalogModelGroups(modelCatalog);
  /* Keep a stored project/model selectable even when it isn't in the current catalog/list (e.g. a saved bot edited later). */
  const projectListed = draft.projectId === "" || workspaces.some((workspace) => workspace.workspaceId === draft.projectId);
  const modelListed = draft.model === "" || modelGroups.some((group) => group.models.some((model) => model.selector === draft.model));
  const selectedCandidate = useMemo(
    () => modelCatalog?.availableModels.find((model) => model.selector === draft.model),
    [modelCatalog, draft.model],
  );
  const thinkingControl = roleThinkingControl(selectedCandidate);
  const thinkingItems = selectedCandidate !== undefined && !thinkingControl.disabled
    ? MODEL_THINKING.filter((item) => thinkingControl.ids.includes(item.id))
    : MODEL_THINKING;
  const toggleTrigger = (kind: string) => {
    set("triggers", draft.triggers.includes(kind) ? draft.triggers.filter((item) => item !== kind) : [...draft.triggers, kind]);
  };
  const picking = editor.mode === "create" && editor.step === "template";
  const title = editor.mode === "edit"
    ? copy(`编辑 ${draft.name || draft.id}`, `Edit ${draft.name || draft.id}`)
    : copy("新建 Bot", "New bot");

  const errorNode = error !== "" ? <p role="alert" className="bots-form-error">{error}</p> : null;
  const backButton = editor.mode === "create"
    ? <Button onClick={() => { setError(""); onStep("template"); }} disabled={pending}>{copy("返回模板", "Back to templates")}</Button>
    : null;
  const footer = picking ? (
    <Button onClick={onClose} disabled={pending}>{copy("取消", "Cancel")}</Button>
  ) : (
    <>
      {backButton}
      <Button onClick={onClose} disabled={pending}>{copy("取消", "Cancel")}</Button>
      <Button variant="primary" loading={pending} onClick={async () => {
        setError("");
        try {
          await onSave(draft);
        } catch (cause) {
          setError(hostErrorMessage(cause, copy("保存失败", "Save failed")));
        }
      }}>{copy("保存 Bot", "Save bot")}</Button>
    </>
  );

  const templates = (
    <OrcaTemplatePicker
      zh={zh}
      taken={taken}
      onPick={(next) => { setError(""); onDraftChange(next); onStep("form"); }}
      onBlank={() => { setError(""); onDraftChange(blankDraft(taken)); onStep("form"); }}
    />
  );

  const previewName = draft.name.trim() === "" ? copy("新的 Bot", "New bot") : draft.name;
  const previewPurpose = draft.purpose.trim() === "" ? copy("一句话说明它是谁、负责什么", "One line on who it is and what it does") : draft.purpose;

  const form = (
    <div className="bots-form">
      <div className="bots-form-preview">
        <BotAvatar id={draft.id || "bot"} mascot={draft.mascot === "" ? undefined : draft.mascot} size="lg" />
        <div className="bots-form-preview-copy">
          <strong>{previewName}</strong>
          <span>{previewPurpose}</span>
        </div>
      </div>

      <section className="bots-form-section">
        <h4 className="bots-form-heading">{copy("它是谁、负责什么", "Who it is and what it does")}</h4>
        <div className="bots-field">
          <span>{copy("头像（LOGO 表情风格）", "Picture (logo-face style)")}</span>
          <div className="bots-mascot-picker" role="group" aria-label={copy("Tarness 头像", "Tarness avatars")}>
            {TARNESS_AVATAR_IDS.map((avatarId) => {
              const active = draft.mascot === avatarId;
              return (
                <button
                  key={avatarId}
                  type="button"
                  className="bots-mascot-option"
                  aria-label={copy(`Tarness 头像 ${tarnessAvatarName(avatarId, zh)}`, `Tarness avatar ${tarnessAvatarName(avatarId, zh)}`)}
                  aria-pressed={active}
                  data-active={active || undefined}
                  disabled={pending}
                  onClick={() => set("mascot", avatarId)}
                >
                  <BotAvatar id={draft.id || "bot"} mascot={avatarId} size="sm" />
                </button>
              );
            })}
          </div>
          {draft.mascot !== "" && !isTarnessAvatarId(draft.mascot) ? (
            <span className="bots-field-hint">{copy("当前用的是旧版 Orca 吉祥物头像，点选上面任意一个即可换成 Tarness 风格。", "This bot still uses a legacy Orca mascot; pick one above to switch to the Tarness style.")}</span>
          ) : null}
        </div>
        <div className="bots-form-row">
          <label className="bots-field" htmlFor={nameId}>
            <span>{copy("名称", "Name")}</span>
            <input id={nameId} className="input" value={draft.name} disabled={pending} placeholder={copy("缺陷分诊", "Bug Triage")} onChange={(event) => set("name", event.target.value)} />
          </label>
          <label className="bots-field">
            <span>{copy("ID（小写字母、数字、连字符）", "ID (lowercase, digits, hyphens)")}</span>
            <input className="input mono" value={draft.id} disabled={editor.mode === "edit" || pending} placeholder="bug-triage" onChange={(event) => set("id", event.target.value)} />
          </label>
        </div>
        <label className="bots-field">
          <span>{copy("职责（一句话说明它是谁、做什么）", "Purpose (who it is and what it does)")}</span>
          <textarea className="input bots-textarea" rows={2} value={draft.purpose} disabled={pending} placeholder={copy("新缺陷进来时先复现、定位，再给出最小修复", "Reproduces and locates new bugs, then proposes the smallest fix")} onChange={(event) => set("purpose", event.target.value)} />
        </label>
      </section>

      <section className="bots-form-section">
        <h4 className="bots-form-heading">{copy("在哪里运行", "Where it runs")}</h4>
        <div className="bots-form-row">
          <label className="bots-field">
            <span>{copy("连接项目（会话与工作树建在这个项目里）", "Connected project (sessions and worktrees are created in it)")}</span>
            <Select
              aria-label={copy("连接项目（会话与工作树建在这个项目里）", "Connected project (sessions and worktrees are created in it)")}
              value={draft.projectId}
              disabled={pending}
              onChange={(event) => set("projectId", event.target.value)}
            >
              <option value="">{copy("跟随当前项目", "Follow the active project")}</option>
              {projectListed ? null : <option value={draft.projectId}>{draft.projectId}</option>}
              {workspaces.map((workspace) => (
                <option key={workspace.workspaceId} value={workspace.workspaceId}>{workspace.name}</option>
              ))}
            </Select>
          </label>
          <label className="bots-field">
            <span>{copy("模型", "Model")}</span>
            <Select
              aria-label={copy("模型", "Model")}
              value={draft.model}
              disabled={pending}
              onChange={(event) => {
                const nextModel = event.target.value;
                const candidate = modelCatalog?.availableModels.find((model) => model.selector === nextModel);
                const nextThinking = nextModel === "" ? "" : (clampRoleThinking(draft.thinking, candidate) ?? "");
                onDraftChange({ ...draft, model: nextModel, thinking: nextThinking });
              }}
            >
              <option value="">{copy("跟随默认角色", "Use the default role")}</option>
              {modelListed ? null : <option value={draft.model}>{draft.model}</option>}
              {modelGroups.map((group) => (
                <optgroup key={group.providerName} label={group.providerName}>
                  {group.models.map((model) => (
                    <option key={model.selector} value={model.selector}>{model.name}</option>
                  ))}
                </optgroup>
              ))}
            </Select>
          </label>
          <label className="bots-field">
            <span>{copy("思考强度", "Reasoning effort")}</span>
            <Select
              aria-label={copy("思考强度", "Reasoning effort")}
              value={draft.thinking}
              disabled={pending || draft.model === ""}
              onChange={(event) => set("thinking", event.target.value)}
            >
              <option value="">{copy("跟随模型默认", "Model default")}</option>
              {thinkingItems.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
            </Select>
          </label>
        </div>
        <div className="bots-form-row bots-form-row-three">
          <label className="bots-field">
            <span>{copy("驱动 Agent（内置）", "Agent (built-in)")}</span>
            <Select
              aria-label={copy("驱动 Agent", "Agent")}
              value={draft.agent}
              disabled={pending}
              onChange={(event) => set("agent", event.target.value)}
            >
              {draft.agent !== "" && !isBuiltinBotAgent(draft.agent) ? (
                <option value={draft.agent}>{copy(`${botAgentLabel(draft.agent)}（旧标识 ${draft.agent}）`, `${botAgentLabel(draft.agent)} (legacy ${draft.agent})`)}</option>
              ) : null}
              {BOT_AGENT_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </Select>
          </label>
          <label className="bots-field">
            <span>{copy("基线分支", "Base branch")}</span>
            <input className="input mono" value={draft.baseBranch} disabled={pending} placeholder="main" onChange={(event) => set("baseBranch", event.target.value)} />
          </label>
          <label className="bots-field">
            <span>{copy("工作树根目录", "Worktree root")}</span>
            <input className="input mono" value={draft.worktreeRoot} disabled={pending} placeholder=".worktrees" onChange={(event) => set("worktreeRoot", event.target.value)} />
          </label>
        </div>
      </section>

      <section className="bots-form-section">
        <h4 className="bots-form-heading">{copy("何时接活", "Where it gets work")}</h4>
        <div className="bots-field">
          <span>{copy("连接器 / 触发方式（对话提问始终可用）", "Connectors / triggers (asking in chat always works)")}</span>
          <div className="bots-trigger-picker" role="group" aria-label={copy("触发方式", "Triggers")}>
            {BOT_TRIGGER_OPTIONS.map((option) => {
              const active = draft.triggers.includes(option.id);
              return (
                <button key={option.id} type="button" className="bots-trigger-chip" aria-pressed={active} data-active={active || undefined} disabled={pending} title={zh ? option.hintZh : option.hintEn} onClick={() => toggleTrigger(option.id)}>
                  <Icon name={active ? "check" : "plus"} extra="sm" /> {zh ? option.zh : option.en}
                </button>
              );
            })}
          </div>
        </div>
        <label className="bots-field">
          <span>{copy("标签过滤（逗号分隔，留空不限制）", "Label filter (comma separated)")}</span>
          <input className="input" value={draft.labels} disabled={pending} placeholder="bug, needs-repro" onChange={(event) => set("labels", event.target.value)} />
        </label>
      </section>

      <section className="bots-form-section">
        <h4 className="bots-form-heading">{copy("Soul 与 Memory", "Soul & Memory")}</h4>
        <label className="bots-field">
          <span>{copy("Soul（长期指令：它的性格与做事方式）", "Soul (standing instructions)")}</span>
          <textarea className="input bots-textarea" rows={6} value={draft.soul} disabled={pending} placeholder={copy("先复现问题，再动代码……", "Reproduce first, then change code...")} onChange={(event) => set("soul", event.target.value)} />
        </label>
        <label className="bots-field">
          <span>{copy("Memory（积累的记忆，每次运行后自动追加一行）", "Memory (notes appended after each run)")}</span>
          <textarea className="input bots-textarea" rows={3} value={draft.memory} disabled={pending} placeholder={copy("- 2026-12-16 记录一条经验", "- 2026-12-16 something learned")} onChange={(event) => set("memory", event.target.value)} />
        </label>
      </section>
      {errorNode}
    </div>
  );

  const description = picking
    ? copy("模板来自 Orca 官方模板库（stablyai/orca，MIT）：选定后会把模板说明和自带技能的完整 Markdown 写进 Soul，保存前都可以改。", "Templates are Orca's official catalog (stablyai/orca, MIT): picking one prefills the Soul with the template text and the full markdown of its skills — everything stays editable before saving.")
    : copy("定义会保存为 profile 的 bots 目录下的 Markdown 文件：front matter 负责接线，正文是 Soul 与 Memory。", "Saved as a Markdown file in the profile bots directory: front matter wires it up, the body holds Soul and Memory.");

  return (
    <Dialog
      className={`bots-dialog${picking ? " is-templates" : ""}`}
      title={title}
      description={description}
      onClose={onClose}
      footer={footer}
    >
      {picking ? templates : form}
    </Dialog>
  );
}