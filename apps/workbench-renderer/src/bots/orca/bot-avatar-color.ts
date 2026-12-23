// Vendored from stablyai/orca `src/shared/bots/bot-avatar-color.ts` @ 0ba654822641f3374a4b437ef0a21597f7dd91c2 (MIT).
// Local changes: Orca's zod schema is dropped so this file has no runtime dependencies.

/** The mascots' own sky blue, shown when a bot has no color. */
export const DEFAULT_BOT_AVATAR_COLOR = '#b3dbf4'

/** The picker's swatches, the default first. */
export const BOT_AVATAR_COLORS = [
  DEFAULT_BOT_AVATAR_COLOR,
  '#ffffff',
  '#c9b8e8',
  '#f4c4cf',
  '#f8cfa8',
  '#f6e3a1',
  '#c5dfb5',
  '#b5e3d8',
  '#8fa3b8',
  '#3a3f4b',
  '#1f2126'
] as const

function channel(hex: string): number {
  const c = Number.parseInt(hex, 16) / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

/** Dark enough that a dark mascot would sink into it, so the mascot gets a light rim. */
export function isDarkBotAvatarColor(color: string): boolean {
  const r = channel(color.slice(1, 3))
  const g = channel(color.slice(3, 5))
  const b = channel(color.slice(5, 7))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.18
}

/** Stable tile color for a bot without a stored color, drawn from Orca's swatches. */
export function defaultAvatarColorFor(id: string): string {
  let hash = 0
  const seed = id === '' ? 'bot' : id
  for (let index = 0; seed.length > index; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0
  }
  return BOT_AVATAR_COLORS[hash % BOT_AVATAR_COLORS.length] ?? DEFAULT_BOT_AVATAR_COLOR
}