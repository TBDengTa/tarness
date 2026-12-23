/**
 * Bot 独立窗口的内容层（OMP 原生浮窗由 DockFloatingLayer → NativeFloat / FloatWindow 渲染，
 * 窗口状态与 pin 在 DockStore 里，见 ./botWindows.ts）。
 *
 * BotsNativeWindowLayer 做两件事：
 * 1. 把当前打开的 `bot:<id>` 面板登记为 OMP 动态面板定义（标题 = Bot 名，关闭 = `bot-close`）；
 * 2. 为每个面板挂一个 `<DockPanel id>`，把对话内容接到 DockSlot / PanelHosts 上。
 * 其他窗口（或在 DockProvider 之外）渲染时直接不输出。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { BotRunView, BotSummaryView, BotUpsertInput, StudioClient, WorkspaceRecord } from "@tarness/client-contract";
import { DockPanel } from "../dock/DockContext";
import type { BotPanelId, PanelDefinition } from "../dock/types";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { BotModelPicker, type BotModelPatch } from "./BotModelPicker";
import {
  BOT_POLL_MS,
  BotAvatar,
  BotComposer,
  BotThread,
  EMPTY_BOT_LIST,
  type BotListModel,
} from "./BotChatParts";
import {
  BOT_WINDOW_MIN,
  botPanelBotId,
  botWindowPanels,
  closeBotWindow,
  useBotDock,
} from "./botWindows";

const NOTICE_MS = 6_000;

function inputWithModel(bot: BotSummaryView, patch: BotModelPatch): BotUpsertInput {
  const model = patch.model === undefined ? bot.model ?? "" : patch.model ?? "";
  const thinking = patch.thinking === undefined ? bot.thinking ?? "" : patch.thinking ?? "";
  return {
    id: bot.id,
    name: bot.name,
    purpose: bot.purpose,
    ...(bot.mascot === undefined || bot.mascot === "" ? {} : { mascot: bot.mascot }),
    ...(bot.projectId === undefined || bot.projectId === "" ? {} : { projectId: bot.projectId }),
    ...(model === "" ? {} : { model }),
    ...(thinking === "" ? {} : { thinking }),
    triggers: [...bot.triggers],
    labels: [...bot.labels],
    agent: bot.agent,
    baseBranch: bot.baseBranch,
    worktreeRoot: bot.worktreeRoot,
    soul: bot.soul,
    memory: bot.memory,
  };
}

/** 一个 Bot 窗口的对话内容：读取 bot.list、发手动派单、改模型 / 思考强度。 */
function BotWindowBody({ panel, client }: { readonly panel: BotPanelId; readonly client?: StudioClient | null | undefined }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  const dock = useBotDock();
  const store = dock?.store;
  const botId = botPanelBotId(panel);
  const [data, setData] = useState<BotListModel>(EMPTY_BOT_LIST);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [askText, setAskText] = useState("");
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState("");
  const [workspaces, setWorkspaces] = useState<readonly WorkspaceRecord[]>([]);
  const threadRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    client.query("projects.list", {}).then((next) => {
      if (!cancelled && next && Array.isArray(next.workspaces)) setWorkspaces(next.workspaces);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [client]);

  const load = useCallback(async (silent = false) => {
    if (!client) return;
    try {
      const next = await client.query("bot.list", {});
      setData(next);
      if (!silent) setError("");
    } catch (cause) {
      if (!silent) setError(hostErrorMessage(cause, copy("读取 Bots 失败", "Failed to load bots")));
    } finally {
      if (!silent) setLoaded(true);
    }
  }, [client, zh]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!client) return;
    const timer = setInterval(() => { void load(true); }, BOT_POLL_MS);
    return () => clearInterval(timer);
  }, [client, load]);

  useEffect(() => {
    if (notice === "") return;
    const timer = setTimeout(() => setNotice(""), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const bot = data.bots.find((item) => item.id === botId);
  const runs = useMemo(
    () => data.runs.filter((run) => run.botId === botId),
    [data.runs, botId],
  );

  useEffect(() => {
    const node = threadRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [runs.length, botId]);

  const closeWindow = () => { if (store) closeBotWindow(store, botId); };

  const ask = async (target: BotSummaryView, raw: string) => {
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
        id: target.id,
        title,
        ...(body === "" ? {} : { body }),
      });
      const receipt = await waitReceipt<{ readonly run: BotRunView }>(client, handle.requestId);
      setAskText("");
      if (receipt.run.status === "started") {
        setNotice(copy(`已交给 ${target.name}：分支 ${receipt.run.branch}`, `Handed to ${target.name}: branch ${receipt.run.branch}`));
      }
      await load(true);
    } catch (cause) {
      setAskError(hostErrorMessage(cause, copy("派单失败", "Run failed")));
    } finally {
      setAsking(false);
    }
  };

  const patchModel = async (target: BotSummaryView, patch: BotModelPatch): Promise<boolean> => {
    if (!client) return false;
    try {
      const handle = await client.command("bot.save", inputWithModel(target, patch));
      await waitReceipt<{ readonly bot: BotSummaryView }>(client, handle.requestId);
      await load(true);
      return true;
    } catch (cause) {
      setError(hostErrorMessage(cause, copy("保存模型失败", "Could not save the model")));
      return false;
    }
  };

  let body: ReactNode;
  if (client === null || client === undefined) {
    body = (
      <div className="bots-welcome" role="status">
        <p>{copy("未连接工作台，无法读取这个 Bot。", "Not connected to the workbench, so this bot cannot be loaded.")}</p>
      </div>
    );
  } else if (!loaded) {
    body = (
      <div className="bots-welcome" role="status">
        <span className="spinner" aria-hidden="true" />
        <p>{copy("正在读取这个 Bot…", "Loading this bot…")}</p>
      </div>
    );
  } else if (bot === undefined) {
    body = (
      <div className="bots-welcome">
        <BotAvatar id={botId} size="lg" />
        <h2>{copy("找不到这个 Bot", "Bot not found")}</h2>
        <p>{copy("它可能已经被删除或改名，关闭这个窗口即可。", "It may have been deleted or renamed — close this window when you're ready.")}</p>
        <Button onClick={closeWindow}>{copy("关闭窗口", "Close window")}</Button>
      </div>
    );
  } else {
    body = (
      <section className="bots-chat" aria-label={copy(`${bot.name} 对话`, `${bot.name} chat`)}>
        <header className="bots-chat-head">
          <BotAvatar id={bot.id} mascot={bot.mascot} size="md" />
          <div className="bots-chat-title">
            <h2 className="bots-chat-name">{bot.name}</h2>
            <p className="bots-chat-purpose">{bot.purpose}</p>
            <p className="bots-chat-meta">
              <Icon name="folder" extra="sm" />
              {bot.projectId === undefined || bot.projectId === ""
                ? copy("跟随当前项目", "Follows the active project")
                : workspaces.find((workspace) => workspace.workspaceId === bot.projectId)?.name ?? bot.projectId}
            </p>
          </div>
          <div className="bots-chat-actions">
            <IconButton label={copy("刷新", "Refresh")} icon="refresh" size="small" onClick={() => void load()} />
          </div>
        </header>
        {error !== "" ? <p role="alert" className="bots-banner is-error"><Icon name="alert" extra="sm" /> {error}</p> : null}
        {notice !== "" ? <p role="status" className="bots-banner"><Icon name="check" extra="sm" /> {notice}</p> : null}
        <BotThread bot={bot} runs={runs} zh={zh} threadRef={threadRef} />
        <BotComposer
          bot={bot}
          zh={zh}
          value={askText}
          onChange={(next) => { setAskText(next); if (askError !== "") setAskError(""); }}
          sending={asking}
          error={askError}
          disabled={client === null || client === undefined}
          {...(bot.projectId === undefined || bot.projectId === ""
            ? {}
            : { projectName: workspaces.find((workspace) => workspace.workspaceId === bot.projectId)?.name ?? bot.projectId })}
          modelBar={<BotModelPicker client={client} bot={bot} onPatch={(patch) => patchModel(bot, patch)} />}
          onSubmit={() => { void ask(bot, askText); }}
        />
      </section>
    );
  }

  return <div className="bots-native-surface">{body}</div>;
}

/**
 * 所有打开着的 Bot 窗口：向 DockContext 登记 `bot:<id>` 面板定义，并挂载它们的内容面板。
 * 只有主工作台窗口（AppShell 里 isMainSurfaceWindow）会渲染本层。
 */
export function BotsNativeWindowLayer({ client }: { readonly client?: StudioClient | null | undefined }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const dock = useBotDock();
  const store = dock?.store;
  const setBotPanelDefinitions = dock?.setBotPanelDefinitions;
  const panels = dock ? botWindowPanels(dock) : [];
  const panelKey = panels.join(",");
  const [titles, setTitles] = useState<Readonly<Record<string, string>>>({});
  const titleKey = JSON.stringify(titles);

  useEffect(() => {
    if (!client || panelKey === "") return;
    let cancelled = false;
    const loadTitles = async () => {
      try {
        const next = await client.query("bot.list", {});
        if (cancelled) return;
        const map: Record<string, string> = {};
        for (const bot of next.bots) map[bot.id] = bot.name;
        setTitles(map);
      } catch {
        // 标题只是装饰：读不到名字时窗口退回默认的「Bot 窗口」。
      }
    };
    void loadTitles();
    const timer = setInterval(() => { void loadTitles(); }, BOT_POLL_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [client, panelKey]);

  useEffect(() => {
    if (!setBotPanelDefinitions) return;
    const definitions: PanelDefinition[] = panels.map((panel) => {
      const botId = botPanelBotId(panel);
      const name = titles[botId];
      const shown = name ?? (zh ? "Bot 窗口" : "Bot window");
      return {
        id: panel,
        title: shown,
        icon: "bot",
        initialHeight: 560,
        minHeight: BOT_WINDOW_MIN.height,
        compactLabel: (name ?? "Bot").slice(0, 2),
        close: {
          run: () => { if (store) closeBotWindow(store, botId); },
          label: zh ? `关闭 ${name ?? "Bot"}` : `Close ${name ?? "Bot"}`,
          tip: zh ? "关闭 Bot 窗口" : "Close bot window",
        },
      };
    });
    setBotPanelDefinitions(definitions);
  }, [setBotPanelDefinitions, store, panelKey, titleKey, zh]);

  if (!dock || panels.length === 0) return null;
  return (
    <>
      {panels.map((panel) => (
        <DockPanel key={panel} id={panel}>
          <BotWindowBody panel={panel} client={client} />
        </DockPanel>
      ))}
    </>
  );
}