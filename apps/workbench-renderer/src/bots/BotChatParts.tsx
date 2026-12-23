import { type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { BotRunView, BotSummaryView } from "@tarness/client-contract";
import { Icon, type IconName } from "../icons";
import { botTriggerLabel } from "./templates";
import { botAgentLabel } from "./agents";
import {
  defaultAvatarColorFor,
  defaultMascotFor,
  isBotMascotId,
  isDarkBotAvatarColor,
  type BotMascotId,
} from "./orca";
import {
  DEFAULT_TARNESS_AVATAR,
  TARNESS_AVATAR_IDS,
  isTarnessAvatarId,
  tarnessAvatarUrl,
  type TarnessAvatarId,
} from "./tarness/avatars";

export interface BotListModel {
  readonly bots: readonly BotSummaryView[];
  readonly runs: readonly BotRunView[];
  readonly diagnostics: readonly string[];
}

export const EMPTY_BOT_LIST: BotListModel = { bots: [], runs: [], diagnostics: [] };
export const BOT_POLL_MS = 15_000;

type BotAvatarSize = "sm" | "md" | "lg";

const AVATAR_SIZE_CLASS: Readonly<Record<BotAvatarSize, string>> = { sm: " is-sm", md: "", lg: " is-lg" };

/* Orca's mascot bitmaps (vendored from stablyai/orca src/shared/bot-mascots). */
const MASCOT_URLS = import.meta.glob("./orca/mascots/*.webp", {
  query: "?url&no-inline",
  import: "default",
  eager: true,
}) as Record<string, string>;

function mascotUrl(name: string): string | undefined {
  return MASCOT_URLS[`./orca/mascots/${name}.webp`];
}

export function resolveBotMascot(id: string, mascot?: string | null): BotMascotId {
  if (mascot !== undefined && mascot !== null && isBotMascotId(mascot)) return mascot;
  return defaultMascotFor(id);
}

/** Stable Tarness "logo face" avatar for bots that never stored one (e.g. older markdown files). */
function fallbackTarnessAvatar(id: string): TarnessAvatarId {
  if (id === "") return DEFAULT_TARNESS_AVATAR;
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0;
  }
  return TARNESS_AVATAR_IDS[hash % TARNESS_AVATAR_IDS.length] ?? DEFAULT_TARNESS_AVATAR;
}

/**
 * A bot's picture: a Tarness "logo face" avatar (brand logo tile or one of the animal tiles),
 * or — for bots created before the Tarness avatars existed — one of Orca's mascots on its tile color.
 */
export function BotAvatar({ id, mascot, size = "md" }: { readonly id: string; readonly mascot?: string | null; readonly size?: BotAvatarSize }) {
  let tarnessId: TarnessAvatarId | null = null;
  if (mascot !== undefined && mascot !== null && isTarnessAvatarId(mascot)) {
    tarnessId = mascot;
  } else if (mascot === undefined || mascot === null || mascot === "") {
    tarnessId = fallbackTarnessAvatar(id);
  }
  if (tarnessId !== null) {
    const tarnessSrc = tarnessAvatarUrl(tarnessId);
    return (
      <span className={`bots-avatar is-tarness${AVATAR_SIZE_CLASS[size]}`} aria-hidden="true">
        {tarnessSrc === undefined ? null : <img className="bots-avatar-img" src={tarnessSrc} alt="" draggable={false} decoding="async" />}
      </span>
    );
  }
  const resolved = resolveBotMascot(id, mascot);
  const tile = defaultAvatarColorFor(id);
  const rim = isDarkBotAvatarColor(tile) ? mascotUrl(`${resolved}-rim`) : undefined;
  const src = mascotUrl(resolved);
  const style = { "--bot-tile": tile } as CSSProperties;
  return (
    <span className={`bots-avatar is-mascot${AVATAR_SIZE_CLASS[size]}`} style={style} aria-hidden="true">
      {rim === undefined ? null : <img className="bots-avatar-img" src={rim} alt="" draggable={false} decoding="async" />}
      {src === undefined ? null : <img className="bots-avatar-img" src={src} alt="" draggable={false} decoding="async" />}
    </span>
  );
}

export const TRIGGER_ICONS: Readonly<Record<string, IconName>> = {
  manual: "message",
  "github.issue": "issue",
  "github.pull_request": "branch",
  "github.check_failed": "alert",
  "linear.issue": "layers",
  "slack.mention": "message",
  webhook: "zap",
  schedule: "clock",
};

export function triggerIcon(kind: string): IconName {
  return TRIGGER_ICONS[kind] ?? "zap";
}

export function runTitle(run: BotRunView, zh: boolean): string {
  const title = run.title?.trim() ?? "";
  if (title !== "") return title;
  if (run.eventKind === "manual") return run.eventId;
  return `${botTriggerLabel(run.eventKind, zh)} · ${run.eventId}`;
}

export function relativeTime(at: string, zh: boolean): string {
  const time = new Date(at).getTime();
  if (Number.isNaN(time)) return "";
  const diff = Date.now() - time;
  if (diff < 60_000) return zh ? "刚刚" : "now";
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  return new Intl.DateTimeFormat(zh ? "zh-CN" : "en-US", { month: "short", day: "numeric" }).format(time);
}

export function BotThread({
  bot,
  runs,
  zh,
  threadRef,
}: {
  readonly bot: BotSummaryView;
  readonly runs: readonly BotRunView[];
  readonly zh: boolean;
  readonly threadRef: RefObject<HTMLDivElement | null>;
}) {
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  const ordered = [...runs].reverse();
  return (
    <div className="bots-thread" ref={threadRef} role="log" aria-label={copy("对话记录", "Conversation")}>
      <div className="bots-msg is-bot">
        <BotAvatar id={bot.id} mascot={bot.mascot} size="sm" />
        <div className="bots-bubble">
          <p>{copy(`你好，我是 ${bot.name}。`, `Hi, I'm ${bot.name}.`)} {bot.purpose}</p>
          <p className="bots-bubble-hint">{copy(
            "直接告诉我任务就可以开始；也可以在右侧「连接器」里接入 GitHub、Slack、Linear 或定时计划。",
            "Tell me what to do and I'll get started — or hook up GitHub, Slack, Linear or a schedule under Connectors on the right.",
          )}</p>
        </div>
      </div>
      {ordered.map((run) => <BotThreadItem key={run.id} run={run} bot={bot} zh={zh} />)}
    </div>
  );
}

function BotThreadItem({ run, bot, zh }: { readonly run: BotRunView; readonly bot: BotSummaryView; readonly zh: boolean }) {
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  const heading = runTitle(run, zh);
  if (run.eventKind !== "manual") {
    let meta = relativeTime(run.at, zh);
    if (run.status === "failed") meta = copy("失败", "Failed");
    return (
      <div className="bots-step" data-status={run.status}>
        <span className="bots-step-icon" aria-hidden="true"><Icon name={triggerIcon(run.eventKind)} extra="sm" /></span>
        <span className="bots-step-body">
          <span className="bots-step-kind">{botTriggerLabel(run.eventKind, zh)}</span>
          <span className="bots-step-title">{heading}</span>
        </span>
        <span className="bots-step-meta">{meta}</span>
      </div>
    );
  }
  const detailText = copy("分支", "Branch");
  const sessionText = copy("会话", "Session");
  let reply: ReactNode;
  if (run.status === "started") {
    reply = (
      <>
        <p>{copy("收到，已经开始处理。", "On it — started working on this.")}</p>
        <p className="bots-bubble-meta">
          <span>{detailText}</span> <code className="bots-code">{run.branch}</code>
          {run.sessionId === undefined ? null : (
            <>
              <span className="bots-sep">·</span>
              <span>{sessionText}</span> <code className="bots-code">{run.sessionId}</code>
            </>
          )}
        </p>
      </>
    );
  } else {
    reply = (
      <p className="bots-bubble-error">
        <Icon name="alert" extra="sm" /> {copy("没能启动：", "Could not start: ")}{run.error ?? copy("未知错误", "unknown error")}
      </p>
    );
  }
  return (
    <div className="bots-exchange">
      <div className="bots-msg is-user">
        <div className="bots-bubble is-user">{heading}</div>
      </div>
      <div className="bots-msg is-bot">
        <BotAvatar id={bot.id} mascot={bot.mascot} size="sm" />
        <div className="bots-bubble">{reply}</div>
      </div>
    </div>
  );
}

export function BotComposer({
  bot,
  zh,
  value,
  onChange,
  onSubmit,
  sending,
  error,
  disabled,
  projectName,
  modelBar,
}: {
  readonly bot: BotSummaryView;
  readonly zh: boolean;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly sending: boolean;
  readonly error: string;
  readonly disabled: boolean;
  /** Display name of the project this bot is bound to, when it has one. */
  readonly projectName?: string;
  /** Model / thinking pills shown at the right of the composer bar (the same widgets as the chat composer). */
  readonly modelBar?: ReactNode;
}) {
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  const agentName = botAgentLabel(bot.agent);
  const where = projectName !== undefined && projectName !== ""
    ? copy(`在 ${projectName} 里开工 · ${agentName}`, `Runs in ${projectName} · ${agentName}`)
    : copy(`会在当前项目里开工 · ${agentName}`, `Runs in the active project · ${agentName}`);
  const submit = () => {
    if (disabled || sending || value.trim() === "") return;
    onSubmit();
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };
  return (
    <form className="bots-composer" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      {error !== "" ? <p role="alert" className="bots-composer-error">{error}</p> : null}
      <textarea
        className="bots-composer-input"
        rows={2}
        value={value}
        placeholder={copy("随便问，@ 提及文件，/ 使用命令", "Ask anything, @ to mention files, / for commands")}
        aria-label={copy(`给 ${bot.name} 发消息`, `Message ${bot.name}`)}
        disabled={disabled || sending}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <div className="bots-composer-bar">
        <span className="bots-composer-hint">
          <Icon name="worktree" extra="sm" /> {where}
        </span>
        <span className="bots-composer-tools">
          {modelBar}
          <button type="submit" className="bots-send" aria-label={copy("发送", "Send")} disabled={disabled || sending || value.trim() === ""}>
            {sending ? <span className="spinner" aria-hidden="true" /> : <Icon name="send" extra="sm" />}
          </button>
        </span>
      </div>
    </form>
  );
}