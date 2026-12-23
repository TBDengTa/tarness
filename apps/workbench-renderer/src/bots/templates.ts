/**
 * Tarness-side helpers for bots. The bot templates themselves now come
 * from the vendored Orca catalog in `./orca` (stablyai/orca, MIT) instead
 * of a hand-written list.
 */
import {
  DEFAULT_TARNESS_AVATAR,
  TARNESS_AVATAR_IDS,
  type TarnessAvatarId,
} from "./tarness/avatars";

export interface BotTriggerOption {
  readonly id: string;
  readonly zh: string;
  readonly en: string;
  readonly hintZh: string;
  readonly hintEn: string;
}

export const BOT_TRIGGER_OPTIONS: ReadonlyArray<BotTriggerOption> = [
  { id: "github.issue", zh: "GitHub Issue", en: "GitHub issue", hintZh: "新的 Issue 或被重新打开", hintEn: "New or reopened issues" },
  { id: "github.pull_request", zh: "GitHub PR", en: "GitHub PR", hintZh: "PR 创建或更新", hintEn: "Pull request opened or updated" },
  { id: "github.check_failed", zh: "CI 失败", en: "Failed CI check", hintZh: "检查失败时介入", hintEn: "When a check fails" },
  { id: "linear.issue", zh: "Linear 任务", en: "Linear issue", hintZh: "新任务分派", hintEn: "New assigned issues" },
  { id: "slack.mention", zh: "Slack @提及", en: "Slack mention", hintZh: "有人 @ 它时", hintEn: "When someone mentions it" },
  { id: "webhook", zh: "Webhook", en: "Webhook", hintZh: "外部系统推送的载荷", hintEn: "Payloads from external systems" },
  { id: "schedule", zh: "定时", en: "Schedule", hintZh: "按时间计划运行", hintEn: "Runs on a schedule" },
];

/** Human label for a trigger or event kind, including manual asks. */
export function botTriggerLabel(kind: string, zh: boolean): string {
  if (kind === "manual") return zh ? "手动派单" : "Manual ask";
  const found = BOT_TRIGGER_OPTIONS.find((option) => option.id === kind);
  if (found) return zh ? found.zh : found.en;
  return kind;
}

/**
 * Every Orca template mascot (`B1`, `H1`, …) maps to one Tarness "logo face" avatar so
 * template previews and template-created bots stay in the one avatar family.
 */
export function templateAvatarId(mascot: string): TarnessAvatarId {
  const code = mascot.trim().toUpperCase().charCodeAt(0);
  if (Number.isNaN(code)) return DEFAULT_TARNESS_AVATAR;
  return TARNESS_AVATAR_IDS[(code - 65 + TARNESS_AVATAR_IDS.length) % TARNESS_AVATAR_IDS.length] ?? DEFAULT_TARNESS_AVATAR;
}