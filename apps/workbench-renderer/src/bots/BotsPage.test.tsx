import { contractFixtures } from "@tarness/testkit";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { BotRunView, BotSummaryView, StudioClient } from "@tarness/client-contract";
import { I18nProvider } from "../i18n";
import { DockProvider } from "../dock/DockContext";
import { DockFloatingLayer } from "../dock/DockRegions";
import { DockStore } from "../dock/store";
import { WORKBENCH_PANELS } from "../panels/registry";
import { BotsNativeWindowLayer } from "./BotsNativeWindow";
import { botWindowGroup, botWindowPanels } from "./botWindows";
import { BotsPage, type BotListModel } from "./BotsPage";
import { BOT_TEMPLATES } from "./orca";
import { BOT_AGENT_OPTIONS } from "./agents";
import { DEFAULT_TARNESS_AVATAR, TARNESS_AVATAR_IDS } from "./tarness/avatars";
import { templateAvatarId } from "./templates";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (globalThis as { ompStudioChrome?: unknown }).ompStudioChrome;
});

const PROJECTS = {
  workspaces: [
    { workspaceId: "ws-tarness", name: "tarness", lastOpenedAt: "2026-12-20T08:00:00.000Z", active: true },
    { workspaceId: "ws-lighthouse", name: "lighthouse", lastOpenedAt: "2026-12-18T08:00:00.000Z", active: false },
  ],
  activeWorkspaceId: "ws-tarness",
};

const GPT_MODEL = {
  provider: "openai", id: "gpt-5.2", selector: "openai/gpt-5.2", name: "GPT-5.2",
  reasoning: true, image: true, tools: true, contextWindow: 400_000,
  thinkingConfig: { mode: "effort", efforts: ["low", "medium", "high"], defaultLevel: "medium" },
};
const OPUS_MODEL = {
  provider: "anthropic", id: "claude-opus-4.6", selector: "anthropic/claude-opus-4.6", name: "Claude Opus 4.6",
  reasoning: true, image: true, tools: true, contextWindow: 200_000,
  thinkingConfig: { mode: "effort", efforts: ["low", "medium", "high", "max"], defaultLevel: "high" },
};
const MODELS_FIXTURE = contractFixtures.queryResponses["models.get"];
const MODEL_CATALOG = {
  ...(MODELS_FIXTURE.ok ? MODELS_FIXTURE.result : {}),
  providers: [
    { id: "openai", name: "OpenAI", local: false, enabled: true, configured: true, models: [GPT_MODEL] },
    { id: "anthropic", name: "Anthropic", local: false, enabled: true, configured: true, models: [OPUS_MODEL] },
  ],
  roles: [
    { id: "default", alias: "default", name: "Default", desc: "Default chat role", builtin: true, primary: "openai/gpt-5.2", thinking: "medium", scope: "global" },
    { id: "slow", alias: "slow", name: "Slow", desc: "Deep reasoning role", builtin: true, primary: "anthropic/claude-opus-4.6", thinking: "high", scope: "global" },
  ],
  availableModels: [GPT_MODEL, OPUS_MODEL],
};

const GIT_SUMMARY = {
  workspaceId: "ws-tarness", isRepository: true, branch: "main", detached: false,
  ahead: 1, behind: 0, changedFiles: 2, sampledAt: "2026-12-20T08:00:00.000Z",
};

interface CommandState {
  readonly status: "completed";
  readonly result: unknown;
}

function makeClient(initial: BotListModel) {
  let bots: BotSummaryView[] = [...initial.bots];
  let runs: BotRunView[] = [...initial.runs];
  const commands: Record<string, CommandState> = {};
  let counter = 0;
  const command = vi.fn(async (name: string, input: unknown) => {
    counter += 1;
    const requestId = `req-${counter}`;
    if (name === "bot.save") {
      const saved = input as BotSummaryView;
      bots = [...bots.filter((bot) => bot.id !== saved.id), saved];
      commands[requestId] = { status: "completed", result: { bot: saved } };
    } else if (name === "bot.delete") {
      const { id } = input as { id: string };
      bots = bots.filter((bot) => bot.id !== id);
      commands[requestId] = { status: "completed", result: { deleted: true, id } };
    } else if (name === "bot.run") {
      const { id, title } = input as { id: string; title: string };
      const run: BotRunView = {
        id: `run-new-${counter}`,
        botId: id,
        eventKind: "manual",
        eventId: "fix-crash-k3j2",
        title,
        branch: `bot/${id}/fix-crash-k3j2`,
        worktreePath: `.worktrees/${id}/manual-fix-crash-k3j2`,
        status: "started",
        at: "2026-12-16T08:00:00.000Z",
        sessionId: "session-9",
      };
      runs = [run, ...runs];
      commands[requestId] = { status: "completed", result: { run } };
    } else {
      throw new Error(`unexpected command ${name}`);
    }
    return { requestId };
  });
  const query = vi.fn(async (name: string) => {
    if (name === "bot.list") return { bots: [...bots], runs: [...runs], diagnostics: [...initial.diagnostics] };
    if (name === "projects.list") return PROJECTS;
    if (name === "models.get") return MODEL_CATALOG;
    if (name === "git.repository.summary") return GIT_SUMMARY;
    throw new Error(`unexpected query ${name}`);
  });
  const client = {
    query,
    command,
    getState: () => ({ commands }),
    onState: () => () => {},
    subscribe: () => () => {},
  } as unknown as StudioClient;
  return { client, command, query };
}

const TRIAGE: BotSummaryView = {
  id: "triage",
  name: "Triage",
  purpose: "Sort incoming issues",
  triggers: ["github.issue", "webhook"],
  labels: ["bug"],
  agent: "codex",
  baseBranch: "main",
  worktreeRoot: "bots/triage",
  soul: "Read the issue first.",
  memory: "- 2026-12-16 fixed one bug",
};

const EXISTING_RUNS: readonly BotRunView[] = [
  {
    id: "run-manual", botId: "triage", eventKind: "manual", eventId: "fix-login-crash", title: "Fix the login crash",
    branch: "bot/triage/fix-login-crash", worktreePath: "bots/triage/fix-login-crash", status: "started",
    at: "2026-12-16T08:00:00.000Z", sessionId: "session-1",
  },
  {
    id: "run-failed", botId: "triage", eventKind: "webhook", eventId: "delivery-9", title: "Stripe: invoice.failed",
    branch: "", worktreePath: "", status: "failed", error: "No active workspace for bot run",
    at: "2026-12-16T07:00:00.000Z",
  },
  {
    id: "run-issue", botId: "triage", eventKind: "github.issue", eventId: "repo#1", title: "Crash on launch",
    branch: "bot/triage/repo-1", worktreePath: "bots/triage/repo-1", status: "started",
    at: "2026-12-16T06:00:00.000Z",
  },
];

it("creates a bot from Orca's real template catalog and opens it in the workspace", async () => {
  const { client, command, query } = makeClient({ bots: [], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);
  await waitFor(() => expect(screen.getByText("No bots yet")).toBeTruthy());
  fireEvent.click(within(screen.getByRole("main", { name: "Bot chat" })).getByRole("button", { name: "New bot" }));
  const templates = screen.getByRole("group", { name: "Bot templates" });
  expect(BOT_TEMPLATES).toHaveLength(24);
  expect(within(templates).getAllByRole("button")).toHaveLength(25);
  // Orca's catalog search (botTemplateMatch / botTemplateGroups) filters the grouped list.
  fireEvent.change(screen.getByRole("searchbox", { name: "Search templates" }), { target: { value: "linear" } });
  expect(within(templates).queryByRole("button", { name: /Pull request review/ })).toBeNull();
  fireEvent.change(screen.getByRole("searchbox", { name: "Search templates" }), { target: { value: "" } });
  fireEvent.click(within(templates).getByRole("button", { name: /Pull request review/ }));
  // Detail pane shows Orca's template fields: first chat, watchers/does/reports, example, comes with.
  const detail = screen.getByRole("article", { name: "Pull request review template details" });
  expect(within(detail).getByText(/Pull requests waiting on your review/)).toBeTruthy();
  expect(within(detail).getByText(/Reviews each one and lists risky changes/)).toBeTruthy();
  expect(within(detail).getByText(/pr-review-checklist/)).toBeTruthy();
  expect(within(detail).getByText(/the retry counter is never reset/)).toBeTruthy();
  fireEvent.click(within(detail).getByRole("button", { name: "Use template" }));
  expect(screen.getByDisplayValue("pr-review")).toBeTruthy();
  expect(screen.getByRole("button", { name: "GitHub PR" }).getAttribute("aria-pressed")).toBe("true");
  // Avatars use the Tarness "logo face" family only: the template's avatar maps to a Tarness tile.
  const templateAvatar = templateAvatarId("B1");
  expect(templateAvatar).toBe("tarness:ink");
  expect(screen.getByRole("button", { name: "Tarness avatar Ink Black" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(screen.getByRole("group", { name: "Tarness avatars" })).getAllByRole("button")).toHaveLength(TARNESS_AVATAR_IDS.length);
  expect(screen.queryByRole("group", { name: "Pick a mascot" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Tarness avatar Cat" }));
  expect(screen.getByRole("button", { name: "Tarness avatar Cat" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Save bot" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.save", expect.objectContaining({
    id: "pr-review",
    name: "Pull request review",
    mascot: "tarness:cat",
    triggers: ["github.pull_request"],
  })));
  const saved = command.mock.calls.find(([name]) => name === "bot.save")?.[1] as { soul: string; mascot?: string };
  expect(saved.soul).toContain("## Skill: pr-review-checklist");
  expect(saved.soul).toContain("name: pr-review-checklist");
  await waitFor(() => expect(screen.getByText(/Saved Pull request review/)).toBeTruthy());
  expect(screen.getByRole("heading", { name: "Pull request review" })).toBeTruthy();
  expect(query).toHaveBeenCalledWith("bot.list", {});
});

it("pops a bot out into its own window as a pinned OMP dock panel rendered by the shared window frame", async () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const box = this.classList.contains("adaptive-workbench") ? { x: 0, y: 0, width: 1400, height: 900 } : { x: 0, y: 0, width: 400, height: 280 };
    return new DOMRect(box.x, box.y, box.width, box.height);
  });
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
    return [this.getBoundingClientRect()] as unknown as DOMRectList;
  });
  const store = new DockStore(null);
  const { client } = makeClient({ bots: [TRIAGE], runs: [], diagnostics: [] });
  render(
    <I18nProvider forcedLanguage="en">
      <DockProvider definitions={WORKBENCH_PANELS} store={store}>
        <div className="adaptive-workbench" />
        <BotsPage client={client} />
        <BotsNativeWindowLayer client={client} />
        <DockFloatingLayer />
      </DockProvider>
    </I18nProvider>,
  );
  await screen.findByRole("heading", { name: "Triage" });
  const open = screen.getByRole("button", { name: "Open in separate window" });
  expect(open.hasAttribute("disabled")).toBe(false);
  fireEvent.click(open);
  // The bot is a dock instance panel pinned to a native window (`window` pin mode), persisted by DockStore.
  await waitFor(() => expect(botWindowPanels(store.getSnapshot())).toEqual(["bot:triage"]));
  expect(botWindowGroup(store.getSnapshot(), "triage")?.pin?.mode).toBe("window");
  expect(screen.getByRole("button", { name: "Focus bot window" }).getAttribute("aria-pressed")).toBe("true");
  // Without the desktop shell the same pin renders through the shared FloatWindow + DockSlot pipeline.
  const win = await screen.findByRole("region", { name: "Triage floating window" });
  expect(win.querySelector('[data-dock-slot="bot:triage"]')).toBeTruthy();
  // The panel body is hosted by PanelHosts and tagged with the managed window id (`data-dock-window`).
  const host = await waitFor(() => {
    const node = document.querySelector<HTMLElement>('.dock-panel-content[data-panel="bot:triage"]');
    expect(node).toBeTruthy();
    return node!;
  });
  expect(host.dataset.dockWindow).toMatch(/^tool:standalone:/);
  expect(host.dataset.dockRegion).toBe("float");
  expect(await within(host).findByRole("region", { name: "Triage chat" })).toBeTruthy();
  expect(await within(host).findByLabelText("Message Triage")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Focus bot window" }));
  // One window per bot: focusing again does not create a second entry.
  expect(botWindowPanels(store.getSnapshot())).toEqual(["bot:triage"]);
  expect(store.getSnapshot().layout.floats.filter((group) => group.panels.includes("bot:triage"))).toHaveLength(1);
  // Closing the window removes the panel and its pin from the dock (no hidden return address).
  store.dispatch({ type: "bot-close", panels: ["bot:triage"] });
  await waitFor(() => expect(botWindowPanels(store.getSnapshot())).toEqual([]));
  expect(store.getSnapshot().layout.hidden["bot:triage"]).toBeUndefined();
  expect(screen.getByRole("button", { name: "Open in separate window" }).getAttribute("aria-pressed")).toBe("false");
  store.dispose();
});

it("shows the bot list, chat thread and Home panel, and sends a manual ask from the composer", async () => {
  const { client, command } = makeClient({
    bots: [TRIAGE],
    runs: EXISTING_RUNS,
    diagnostics: ["ignored notes.txt"],
  });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);

  const sidebar = await screen.findByRole("complementary", { name: "Bots sidebar" });
  const row = await within(sidebar).findByRole("button", { name: /Triage/ });
  expect(row.getAttribute("aria-current")).toBe("true");
  expect(within(sidebar).getByText("ignored notes.txt")).toBeTruthy();

  expect(screen.getByRole("heading", { name: "Triage" })).toBeTruthy();
  expect(screen.getByText("Sort incoming issues")).toBeTruthy();
  const thread = screen.getByRole("log", { name: "Conversation" });
  expect(within(thread).getByText("Fix the login crash")).toBeTruthy();
  expect(within(thread).getByText("On it — started working on this.")).toBeTruthy();
  expect(within(thread).getByText("Crash on launch")).toBeTruthy();

  const panel = screen.getByRole("complementary", { name: "Bot panel" });
  expect(within(panel).getByText("Needs you")).toBeTruthy();
  expect(within(panel).getByText("No active workspace for bot run")).toBeTruthy();
  expect(within(panel).getByText("In progress")).toBeTruthy();
  expect(within(panel).getByText("Automations")).toBeTruthy();

  fireEvent.change(screen.getByLabelText("Message Triage"), { target: { value: "Fix the crash\nRepro attached" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.run", { id: "triage", title: "Fix the crash", body: "Repro attached" }));
  await waitFor(() => expect(screen.getByText(/Handed to Triage/)).toBeTruthy());
  await waitFor(() => expect(screen.getAllByText("Fix the crash").length).toBeGreaterThan(0));

  fireEvent.click(within(panel).getByRole("tab", { name: "Chats" }));
  expect(within(panel).getByText("Fix the login crash")).toBeTruthy();
  fireEvent.click(within(panel).getByRole("tab", { name: "Files" }));
  expect(within(panel).getByText("Read the issue first.")).toBeTruthy();
  expect(within(panel).getByText("- 2026-12-16 fixed one bug")).toBeTruthy();
});

it("connects and disconnects triggers from the Connectors tab", async () => {
  const { client, command } = makeClient({ bots: [TRIAGE], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);
  await screen.findByRole("heading", { name: "Triage" });
  const panel = screen.getByRole("complementary", { name: "Bot panel" });
  fireEvent.click(within(panel).getByRole("tab", { name: "Connectors" }));

  expect(within(panel).getByText("Always on")).toBeTruthy();
  const issueSwitch = within(panel).getByRole("switch", { name: "Disconnect GitHub issue" });
  expect(issueSwitch.getAttribute("aria-checked")).toBe("true");
  const slackSwitch = within(panel).getByRole("switch", { name: "Connect Slack mention" });
  expect(slackSwitch.getAttribute("aria-checked")).toBe("false");

  fireEvent.click(slackSwitch);
  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.save", expect.objectContaining({
    id: "triage",
    triggers: ["github.issue", "webhook", "slack.mention"],
  })));
  await waitFor(() => expect(within(panel).getByRole("switch", { name: "Disconnect Slack mention" }).getAttribute("aria-checked")).toBe("true"));

  fireEvent.click(within(panel).getByRole("switch", { name: "Disconnect GitHub issue" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.save", expect.objectContaining({
    triggers: ["webhook", "slack.mention"],
  })));
});

it("filters the bot list with the sidebar search", async () => {
  const other: BotSummaryView = { ...TRIAGE, id: "reviewer", name: "Reviewer", purpose: "Review pull requests", triggers: [], labels: [] };
  const { client } = makeClient({ bots: [TRIAGE, other], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);
  const sidebar = await screen.findByRole("complementary", { name: "Bots sidebar" });
  await within(sidebar).findByRole("button", { name: /Reviewer/ });
  fireEvent.change(within(sidebar).getByRole("searchbox", { name: "Search bots" }), { target: { value: "review" } });
  expect(within(sidebar).queryByRole("button", { name: /Triage/ })).toBeNull();
  expect(within(sidebar).getByRole("button", { name: /Reviewer/ })).toBeTruthy();
});

it("deletes a bot after confirming", async () => {
  const { client, command } = makeClient({ bots: [TRIAGE], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);
  await screen.findByRole("heading", { name: "Triage" });
  const nav = screen.getByRole("navigation", { name: "Current location" });
  fireEvent.click(within(nav).getByRole("button", { name: /Triage/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete bot" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("triage.md")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.delete", { id: "triage" }));
  await waitFor(() => expect(screen.getByText("No bots yet")).toBeTruthy());
});

it("edits an existing bot with its soul and memory prefilled", async () => {
  const { client, command } = makeClient({ bots: [TRIAGE], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);
  await screen.findByRole("heading", { name: "Triage" });
  fireEvent.click(screen.getByRole("button", { name: "Edit bot" }));
  expect(screen.getByDisplayValue("Read the issue first.")).toBeTruthy();
  expect(screen.getByDisplayValue("- 2026-12-16 fixed one bug")).toBeTruthy();
  expect(screen.getByDisplayValue("triage").hasAttribute("disabled")).toBe(true);
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Triage Pro" } });
  fireEvent.click(screen.getByRole("button", { name: "Save bot" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.save", expect.objectContaining({ id: "triage", name: "Triage Pro" })));
});

it("offers only Tarness logo-face avatars (brand tiles + animals) and saves the picked one", async () => {
  const { client, command } = makeClient({ bots: [TRIAGE], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);
  await screen.findByRole("heading", { name: "Triage" });
  const sidebar = screen.getByRole("complementary", { name: "Bots sidebar" });
  fireEvent.click(within(sidebar).getByRole("button", { name: "New bot" }));
  fireEvent.click(within(screen.getByRole("group", { name: "Bot templates" })).getByRole("button", { name: /Blank bot/ }));

  const dialog = screen.getByRole("dialog");
  const tarnessGroup = within(dialog).getByRole("group", { name: "Tarness avatars" });
  expect(within(tarnessGroup).getAllByRole("button")).toHaveLength(TARNESS_AVATAR_IDS.length);
  expect(TARNESS_AVATAR_IDS).toEqual([
    "tarness:orange", "tarness:ink", "tarness:cat", "tarness:shiba",
    "tarness:panda", "tarness:penguin", "tarness:rabbit", "tarness:frog",
  ]);
  expect(DEFAULT_TARNESS_AVATAR).toBe("tarness:orange");
  expect(within(tarnessGroup).getByRole("button", { name: "Tarness avatar Brand Orange" }).getAttribute("aria-pressed")).toBe("true");
  // No Orca mascot picker anymore — the avatar family is Tarness-only.
  expect(within(dialog).queryByRole("group", { name: "Pick a mascot" })).toBeNull();

  fireEvent.click(within(tarnessGroup).getByRole("button", { name: "Tarness avatar Cat" }));
  expect(within(tarnessGroup).getByRole("button", { name: "Tarness avatar Cat" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Cat Bot" } });
  fireEvent.change(within(dialog).getByLabelText("Purpose (who it is and what it does)"), { target: { value: "Watches the repo" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save bot" }));

  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.save", expect.objectContaining({
    id: "my-bot",
    name: "Cat Bot",
    mascot: "tarness:cat",
  })));
  // The new bot's avatar renders the Tarness animal tile in the sidebar and chat.
  expect(await within(screen.getByRole("complementary", { name: "Bots sidebar" })).findByRole("button", { name: /Cat Bot/ })).toBeTruthy();
  expect(document.querySelector(".bots-avatar.is-tarness img")).toBeTruthy();
});

it("lets a bot created from a template be edited right away from the chat header", async () => {
  const { client, command } = makeClient({ bots: [], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);
  await waitFor(() => expect(screen.getByText("No bots yet")).toBeTruthy());
  fireEvent.click(within(screen.getByRole("main", { name: "Bot chat" })).getByRole("button", { name: "New bot" }));
  fireEvent.click(within(screen.getByRole("group", { name: "Bot templates" })).getByRole("button", { name: /Bug investigation/ }));
  fireEvent.click(within(screen.getByRole("article", { name: "Bug investigation template details" })).getByRole("button", { name: "Use template" }));
  fireEvent.click(screen.getByRole("button", { name: "Save bot" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Bug investigation" })).toBeTruthy());

  // The chat header carries a visible Edit button; it opens the editor prefilled with the saved bot.
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(screen.getByDisplayValue("Bug investigation")).toBeTruthy();
  expect(screen.getByDisplayValue("bug-investigation").hasAttribute("disabled")).toBe(true);
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Bug investigator" } });
  fireEvent.click(screen.getByRole("button", { name: "Save bot" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.save", expect.objectContaining({
    id: "bug-investigation",
    name: "Bug investigator",
  })));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Bug investigator" })).toBeTruthy());
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps a saved bot's project, model and thinking editable even when they leave the current lists", async () => {
  const legacy: BotSummaryView = {
    ...TRIAGE,
    mascot: "S2",
    projectId: "ws-gone",
    model: "our-free-model/qodercn/Qwen3.8-Flash",
    thinking: "low",
  };
  const { client, command } = makeClient({ bots: [legacy], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);
  await screen.findByRole("heading", { name: "Triage" });
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const dialog = screen.getByRole("dialog");
  // Legacy bots still show the mascot note so the user knows they can switch to the Tarness style.
  expect(within(dialog).getByText(/legacy Orca mascot/i)).toBeTruthy();
  const projectSelect = within(dialog).getByRole("combobox", { name: "Connected project (sessions and worktrees are created in it)" });
  const modelSelect = within(dialog).getByRole("combobox", { name: "Model" });
  const thinkingSelect = within(dialog).getByRole("combobox", { name: "Reasoning effort" });
  expect(projectSelect.textContent).toContain("ws-gone");
  expect(modelSelect.textContent).toContain("our-free-model/qodercn/Qwen3.8-Flash");
  expect(thinkingSelect.textContent).toContain("Low");
  fireEvent.click(modelSelect);
  expect(await within(dialog).findByRole("option", { name: "Claude Opus 4.6" })).toBeTruthy();
  fireEvent.click(modelSelect);
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Triage Kept" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save bot" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.save", expect.objectContaining({
    id: "triage",
    name: "Triage Kept",
    projectId: "ws-gone",
    model: "our-free-model/qodercn/Qwen3.8-Flash",
    thinking: "low",
  })));
});

it("shows the template catalog in Chinese, including the template text and skill markdown written into Soul", async () => {
  const { client, command } = makeClient({ bots: [TRIAGE], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="zh"><BotsPage client={client} /></I18nProvider>);
  await screen.findByRole("heading", { name: "Triage" });
  const sidebar = screen.getByRole("complementary", { name: "Bots 侧栏" });
  fireEvent.click(within(sidebar).getByRole("button", { name: "新建 Bot" }));
  const templates = screen.getByRole("group", { name: "Bot 模板" });
  // Template names and descriptions are Chinese; searching by Chinese words works.
  expect(within(templates).getByRole("button", { name: /PR 审查/ })).toBeTruthy();
  expect(within(templates).getByText("审查请你评审的 Pull Request，并列出有风险的改动。")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索模板" }), { target: { value: "缺陷" } });
  expect(within(templates).queryByRole("button", { name: /PR 审查/ })).toBeNull();
  expect(within(templates).getByRole("button", { name: /缺陷调查/ })).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索模板" }), { target: { value: "PR" } });
  fireEvent.click(within(templates).getByRole("button", { name: /PR 审查/ }));

  const detail = screen.getByRole("article", { name: "PR 审查 模板详情" });
  expect(within(detail).getByText(/你选定的仓库里正等你评审的 Pull Request/)).toBeTruthy();
  expect(within(detail).getByText(/逐一审查，列明有风险的改动和缺失的测试/)).toBeTruthy();
  // Skill one-liner and event name are Chinese too.
  expect(within(detail).getByText("通读 diff，检查行为变化、缺失的测试和有风险的改动；每条发现都指明位置。")).toBeTruthy();
  expect(within(detail).getByText("有人请你评审 Pull Request 时")).toBeTruthy();
  expect(within(detail).getByText("完成评审并贴到这里")).toBeTruthy();
  expect(within(detail).queryByText(/Pull requests waiting on your review/)).toBeNull();

  fireEvent.click(within(detail).getByRole("button", { name: "使用这个模板" }));
  expect(screen.getByDisplayValue("PR 审查")).toBeTruthy();
  expect(screen.getByDisplayValue("pr-review")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Tarness 头像 曜石黑" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "保存 Bot" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.save", expect.objectContaining({
    id: "pr-review",
    name: "PR 审查",
    purpose: "审查请你评审的 Pull Request，并列出有风险的改动。",
    mascot: "tarness:ink",
  })));
  const saved = command.mock.calls.find(([name]) => name === "bot.save")?.[1] as { soul: string };
  expect(saved.soul).toContain("第一次对话：先问你要覆盖哪些仓库");
  expect(saved.soul).toContain("- 关注：你选定的仓库里正等你评审的 Pull Request");
  expect(saved.soul).toContain("## 技能：pr-review-checklist");
  expect(saved.soul).toContain("# 审查 Pull Request");
  expect(saved.soul).not.toContain("Watches:");
});

it("connects and unbinds the selected bot's project from the top bar", async () => {
  const { client, command } = makeClient({ bots: [TRIAGE], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);
  await screen.findByRole("heading", { name: "Triage" });
  const nav = screen.getByRole("navigation", { name: "Current location" });
  // Unbound: the project crumb follows the active workspace and the branch crumb reads its git summary.
  const projectCrumb = await within(nav).findByRole("button", { name: "tarness" });
  expect(await within(nav).findByRole("button", { name: "main" })).toBeTruthy();

  fireEvent.click(projectCrumb);
  fireEvent.click(screen.getByRole("menuitem", { name: "lighthouse" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.save", expect.objectContaining({
    id: "triage",
    projectId: "ws-lighthouse",
  })));
  // After the save reloads the list the top bar shows the bound project.
  await waitFor(() => expect(within(nav).getByRole("button", { name: "lighthouse" })).toBeTruthy());
  expect(screen.getByText("lighthouse", { selector: ".bots-chat-meta" })).toBeTruthy();

  fireEvent.click(within(nav).getByRole("button", { name: "lighthouse" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Unbind project (follow the active project)" }));
  await waitFor(() => {
    const saves = command.mock.calls.filter(([name]) => name === "bot.save");
    expect(saves.length).toBe(2);
    const lastInput = saves[saves.length - 1]?.[1] as Record<string, unknown>;
    expect(lastInput.id).toBe("triage");
    expect(lastInput.projectId).toBeUndefined();
  });
  await waitFor(() => expect(within(nav).getByRole("button", { name: "tarness" })).toBeTruthy());
});

it("picks model and reasoning effort in the bot editor", async () => {
  const { client, command } = makeClient({ bots: [TRIAGE], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);
  await screen.findByRole("heading", { name: "Triage" });
  fireEvent.click(screen.getByRole("button", { name: "Edit bot" }));
  const dialog = screen.getByRole("dialog");

  // The catalog arrives asynchronously; the model Select is grouped by provider once it does.
  const projectSelect = within(dialog).getByRole("combobox", { name: "Connected project (sessions and worktrees are created in it)" });
  const modelSelect = within(dialog).getByRole("combobox", { name: "Model" });
  fireEvent.click(modelSelect);
  const opusOption = await within(dialog).findByRole("option", { name: "Claude Opus 4.6" });
  expect(within(dialog).getByRole("group", { name: "Anthropic" })).toBeTruthy();
  fireEvent.click(opusOption);
  fireEvent.click(projectSelect);
  fireEvent.click(within(dialog).getByRole("option", { name: "lighthouse" }));
  const thinkingSelect = within(dialog).getByRole("combobox", { name: "Reasoning effort" }) as HTMLButtonElement;
  expect(thinkingSelect.disabled).toBe(false);
  fireEvent.click(thinkingSelect);
  fireEvent.click(within(dialog).getByRole("option", { name: "High" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Save bot" }));

  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.save", expect.objectContaining({
    id: "triage",
    projectId: "ws-lighthouse",
    model: "anthropic/claude-opus-4.6",
    thinking: "high",
  })));
});

it("offers Orca's built-in agents in the editor and saves the picked one", async () => {
  const { client, command } = makeClient({ bots: [TRIAGE], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);
  await screen.findByRole("heading", { name: "Triage" });
  fireEvent.click(screen.getByRole("button", { name: "Edit bot" }));
  const dialog = screen.getByRole("dialog");
  const agentSelect = within(dialog).getByRole("combobox", { name: "Agent" });
  // The stored id (`codex`) is shown by its Orca product name instead of the raw slug.
  expect(agentSelect.textContent).toContain("Codex CLI");
  fireEvent.click(agentSelect);
  expect(within(dialog).getAllByRole("option")).toHaveLength(BOT_AGENT_OPTIONS.length);
  // More than 10 built-in agents: the shared Select adds a search box.
  fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search options" }), { target: { value: "claude" } });
  fireEvent.click(within(dialog).getByRole("option", { name: "Claude Code" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Save bot" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.save", expect.objectContaining({
    id: "triage",
    agent: "claude",
  })));
});

it("keeps a legacy claude-code agent selectable while showing its built-in name", async () => {
  const legacy: BotSummaryView = { ...TRIAGE, agent: "claude-code" };
  const { client, command } = makeClient({ bots: [legacy], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);
  await screen.findByRole("heading", { name: "Triage" });
  fireEvent.click(screen.getByRole("button", { name: "Edit bot" }));
  const dialog = screen.getByRole("dialog");
  const agentSelect = within(dialog).getByRole("combobox", { name: "Agent" });
  expect(agentSelect.textContent).toContain("Claude Code");
  expect(agentSelect.textContent).toContain("claude-code");
  fireEvent.click(agentSelect);
  expect(within(dialog).getByRole("option", { name: "Claude Code (legacy claude-code)" })).toBeTruthy();
  fireEvent.click(agentSelect);
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Triage Legacy" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save bot" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.save", expect.objectContaining({
    id: "triage",
    agent: "claude-code",
  })));
});

it("switches the bot's model from the composer pill and persists it on the bot", async () => {
  const { client, command } = makeClient({ bots: [TRIAGE], runs: [], diagnostics: [] });
  render(<I18nProvider forcedLanguage="en"><BotsPage client={client} /></I18nProvider>);
  await screen.findByRole("heading", { name: "Triage" });
  const modelPill = await screen.findByRole("button", { name: "Select model" });
  // Unbound to a model: the pill shows the catalog's default role.
  await waitFor(() => expect(modelPill.getAttribute("aria-description")).toBe("Default · GPT-5.2"));
  // The thinking pill reflects the default model's default level.
  expect(screen.getByRole("button", { name: "Reasoning effort" }).getAttribute("aria-description")).toBe("Medium");

  fireEvent.click(modelPill);
  fireEvent.click(await screen.findByRole("menuitemradio", { name: /Slow/ }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("bot.save", expect.objectContaining({
    id: "triage",
    model: "anthropic/claude-opus-4.6",
    thinking: "high",
  })));
  await waitFor(() => expect(screen.getByRole("button", { name: "Select model" }).getAttribute("aria-description")).toBe("Claude Opus 4.6"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Reasoning effort" }).getAttribute("aria-description")).toBe("High"));
});