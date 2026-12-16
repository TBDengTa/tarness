import { createRoot } from "react-dom/client";
import "../src/styles/tokens.css";
import "../src/styles/base.css";
import "../src/styles/typography.css";
import "../src/styles/components.css";
import "../src/styles/workbench.css";
// A panel is its component *plus* the sheet next to it: `agents.css` is what
// makes the roster a table instead of one run-on line.
import "../src/agents/agents.css";
import type { StudioAgentSnapshot } from "@tarness/studio-protocol";
import type { StudioClient } from "@tarness/client-contract";
import { I18nProvider } from "../src/i18n";
import { AgentRosterPanel } from "../src/agents/AgentRosterPanel";
import { PreviewModeProvider } from "../src/preview/PreviewContext";
import { GitWorkspaceProvider } from "../src/git/GitWorkspaceContext";
import { GitQuickCard } from "../src/git/GitQuickCard";
import { TokenCounterPane } from "../src/usage/TokenCounterPane";
import { BotsPanel } from "../src/bots/BotsPanel";

/** Three agents: one main, two children, one of them finished. */
const AGENTS: StudioAgentSnapshot[] = [
  {
    agentId: "a-main" as StudioAgentSnapshot["agentId"],
    generation: 1 as StudioAgentSnapshot["generation"],
    kind: "main",
    displayName: "Main",
    status: "running",
    assignment: "把 Git 面板迁到 PanelFrame，先看再说",
    summary: "读 GitStatusPanel 的头部结构，确认工具栏与 actions 的边界",
    startedAt: new Date(Date.now() - 8 * 60_000).toISOString(),
    updatedAt: new Date().toISOString(),
    hasLiveSession: true,
    hasTranscript: true,
    unreadCount: 0,
    activeJobIds: [],
    usage: { tokens: 128_400, requests: 42, tools: 61, cost: 0.42, durationMs: 8 * 60_000, contextTokens: 96_000, contextWindow: 200_000 },
  },
  {
    agentId: "a-1" as StudioAgentSnapshot["agentId"],
    generation: 1 as StudioAgentSnapshot["generation"],
    parentAgentId: "a-main" as StudioAgentSnapshot["agentId"],
    kind: "subagent",
    displayName: "git-status",
    status: "running",
    assignment: "盘点 GitStatusPanel 里被写死的颜色",
    startedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    updatedAt: new Date().toISOString(),
    hasLiveSession: true,
    hasTranscript: true,
    unreadCount: 2,
    activeJobIds: [],
    usage: { tokens: 41_200, requests: 12, tools: 19, cost: 0.11, durationMs: 3 * 60_000 },
  },
  {
    agentId: "a-2" as StudioAgentSnapshot["agentId"],
    generation: 1 as StudioAgentSnapshot["generation"],
    parentAgentId: "a-main" as StudioAgentSnapshot["agentId"],
    kind: "subagent",
    displayName: "review-notes",
    status: "idle",
    assignment: "把两条批注挂到 PatchView 的行上",
    startedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
    updatedAt: new Date().toISOString(),
    hasLiveSession: false,
    hasTranscript: true,
    unreadCount: 0,
    activeJobIds: [],
    usage: { tokens: 8_900, requests: 4, tools: 6, cost: 0.03, durationMs: 95_000 },
  },
];

/**
 * The quick card reads GitHub and Git through a client, but in preview mode it
 * never asks: every read comes from `preview/fixtures`. A client that throws
 * keeps it that way, so a fixture gap shows up as a red box and not as a card
 * that quietly looks fine.
 */
const NO_CLIENT = {
  query: (name: string) => Promise.reject(new Error(`gallery: asked for ${name}`)),
  command: (name: string) => Promise.reject(new Error(`gallery: sent ${name}`)),
  subscribe: () => () => undefined,
} as unknown as StudioClient;

const theme = location.hash.replace("#", "") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;

createRoot(document.getElementById("root")!).render(
  <div className="panels-page">
    <h1>Tarness · 真实面板</h1>
    <p className="panels-note">
      Panels rendered from the real component tree, fed by hand-written data: one component alone,
      without the dock, the session or the provider tree around it. Whole panels inside the real dock
      are checked with the Vite harness pages in the app root, not here.
    </p>
    <div className="panels-grid">
      <section className="panels-frame">
        <I18nProvider forcedLanguage="zh">
          <AgentRosterPanel agents={AGENTS} visible ready onOpen={() => undefined} onMain={() => undefined} />
        </I18nProvider>
      </section>
      <section className="panels-frame panels-frame--card">
        <I18nProvider forcedLanguage="zh">
          <PreviewModeProvider>
            <GitWorkspaceProvider client={NO_CLIENT}>
              <GitQuickCard client={NO_CLIENT} visible worktrees={null}
                onOpen={() => undefined} onReference={() => undefined} onCommitReference={() => undefined} />
            </GitWorkspaceProvider>
          </PreviewModeProvider>
        </I18nProvider>
      </section>
      <section className="panels-frame panels-frame--token">
        <I18nProvider forcedLanguage="zh">
          <PreviewModeProvider>
            <TokenCounterPane client={null} />
          </PreviewModeProvider>
        </I18nProvider>
      </section>
      <section className="panels-frame panels-frame--bots">
        <I18nProvider forcedLanguage="zh">
          <BotsPanel initial={{
            bots: [
              { id: "triage", name: "分诊助手", purpose: "归类新 issue 并启动修复会话", triggers: ["github.issue", "webhook"], labels: ["bug"], agent: "main", baseBranch: "main", worktreeRoot: "bots/triage" },
            ],
            runs: [
              { id: "run-1", botId: "triage", eventKind: "github.issue", eventId: "tarness#42", branch: "bot/triage/tarness-42", worktreePath: "bots/triage/tarness-42", status: "started", at: "2026-12-16T03:00:00.000Z" },
            ],
            diagnostics: [],
          }} />
        </I18nProvider>
      </section>
    </div>
  </div>
);
