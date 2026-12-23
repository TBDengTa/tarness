/**
 * Tarness 品牌头像（LOGO 表情风格）：
 * - 官方 LOGO 瓦片：品牌橙（默认）、曜石黑；
 * - 同表情小动物：小猫、柴犬、熊猫、企鹅、兔子、青蛙（扁平圆角瓦片 + 半眯横眼 + 双斜杠小嘴）。
 *
 * `mascot` 字段取值 `tarness:<name>`（如 `tarness:orange`），后端 `bot-service.ts`
 * 用同一规则 `/^tarness:[a-z0-9-]{1,24}$/` 校验。旧数据里的 Orca 吉祥物编号仍可渲染。
 */

const AVATAR_URLS = import.meta.glob("./avatars/tarness-*.png", {
  query: "?url&no-inline",
  import: "default",
  eager: true,
}) as Record<string, string>;

export const TARNESS_AVATAR_IDS = [
  "tarness:orange",
  "tarness:ink",
  "tarness:cat",
  "tarness:shiba",
  "tarness:panda",
  "tarness:penguin",
  "tarness:rabbit",
  "tarness:frog",
] as const;

export type TarnessAvatarId = (typeof TARNESS_AVATAR_IDS)[number];

export const DEFAULT_TARNESS_AVATAR: TarnessAvatarId = "tarness:orange";

/** 中英文显示名（选择器 aria-label / 提示用）。 */
export const TARNESS_AVATAR_NAMES: Readonly<Record<TarnessAvatarId, { readonly zh: string; readonly en: string }>> = {
  "tarness:orange": { zh: "品牌橙", en: "Brand Orange" },
  "tarness:ink": { zh: "曜石黑", en: "Ink Black" },
  "tarness:cat": { zh: "小猫", en: "Cat" },
  "tarness:shiba": { zh: "柴犬", en: "Shiba" },
  "tarness:panda": { zh: "熊猫", en: "Panda" },
  "tarness:penguin": { zh: "企鹅", en: "Penguin" },
  "tarness:rabbit": { zh: "兔子", en: "Rabbit" },
  "tarness:frog": { zh: "青蛙", en: "Frog" },
};

export function isTarnessAvatarId(value: string): value is TarnessAvatarId {
  return (TARNESS_AVATAR_IDS as readonly string[]).includes(value);
}

export function tarnessAvatarUrl(id: TarnessAvatarId): string | undefined {
  return AVATAR_URLS[`./avatars/${id.replace(":", "-")}.png`];
}

export function tarnessAvatarName(id: TarnessAvatarId, zh: boolean): string {
  const names = TARNESS_AVATAR_NAMES[id];
  return zh ? names.zh : names.en;
}