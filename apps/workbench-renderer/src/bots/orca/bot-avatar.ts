// Vendored from stablyai/orca `src/shared/bot-avatar.ts` @ 0ba654822641f3374a4b437ef0a21597f7dd91c2 (MIT).
// Local changes: Orca's uploaded-PNG helpers (which pull in its file-preview modules) are omitted; the
// mascot catalogue, picker list and `mascot:<id>` helpers are kept as upstream, plus a deterministic
// default picker for bots created outside Orca's New bot dialog.
export type BotPictureRevision = { revision: number; epoch?: string }

/** The mascots Orca ships, as `mascot:<id>` avatars; ids are never renamed, since bots store them. */
export const BOT_MASCOT_IDS = [
  'A1',
  'B1',
  'D1',
  'E1',
  'F1',
  'G1',
  'H1',
  'H2',
  'I1',
  'J1',
  'K2',
  'L2',
  'M1',
  'N1',
  'O1',
  'P3',
  'Q1',
  'R3',
  'S2',
  'T1'
] as const

export type BotMascotId = (typeof BOT_MASCOT_IDS)[number]

// Retired from the picker; a bot that already has one keeps it.
const RETIRED_BOT_MASCOT_IDS: readonly BotMascotId[] = ['S2']

/** The mascots a new picture is picked from, in carousel order. */
export const PICKABLE_BOT_MASCOT_IDS = BOT_MASCOT_IDS.filter(
  (id) => !RETIRED_BOT_MASCOT_IDS.includes(id)
)

const MASCOT_PREFIX = 'mascot:'

export function isBotMascotId(value: string): value is BotMascotId {
  return BOT_MASCOT_IDS.some((id) => id === value)
}

export function mascotAvatar(id: BotMascotId): string {
  return `${MASCOT_PREFIX}${id}`
}

/** The mascot inside a stored `mascot:<id>` picture, or null for anything else. */
export function parseMascotAvatar(value: string | null | undefined): BotMascotId | null {
  if (!value?.startsWith(MASCOT_PREFIX)) {
    return null
  }
  const id = value.slice(MASCOT_PREFIX.length)
  return isBotMascotId(id) ? id : null
}

/** Any mascot but the current one, so a shuffle always changes the picture. */
export function randomMascotAvatar(
  current: string | null,
  random = Math.random
): string {
  const shown = parseMascotAvatar(current)
  const pool = PICKABLE_BOT_MASCOT_IDS.filter((id) => !(shown !== null && shown === id))
  return mascotAvatar(
    pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))] ?? 'A1'
  )
}

/** Stable mascot for a bot that has not picked one yet: the same id always gets the same face. */
export function defaultMascotFor(id: string): BotMascotId {
  let hash = 0
  const seed = id === '' ? 'bot' : id
  for (let index = 0; seed.length > index; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0
  }
  return PICKABLE_BOT_MASCOT_IDS[hash % PICKABLE_BOT_MASCOT_IDS.length] ?? 'A1'
}