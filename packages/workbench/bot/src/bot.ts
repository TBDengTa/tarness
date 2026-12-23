/**
 * Bots are the inbound half of the worktree loop.
 *
 * Every other surface in the workbench starts with a person typing. A bot
 * starts with an event — somebody mentions it in Slack, an issue is labelled,
 * a check fails, a webhook fires — and has to answer three questions before any
 * agent runs: is this event for me, where should the work happen, and what
 * should the agent be told.
 *
 * The definition lives on disk as markdown a person can read and edit: a
 * front-matter block with the wiring, then a soul section with the bot's
 * standing instructions, then a memory section the bot appends to. Keeping it
 * as text is the whole point — nothing about a bot should require a database to
 * understand.
 */

/** Events a bot can subscribe to. */
export type TriggerKind =
  | 'slack.mention'
  | 'github.issue'
  | 'github.pull_request'
  | 'github.check_failed'
  | 'linear.issue'
  | 'webhook'
  | 'schedule'

/**
 * Event kinds the dispatcher accepts. `manual` is not a subscription trigger:
 * it is a person asking a bot to do a task right now (the Orca Bots "ask it in
 * chat" path), so it bypasses both the trigger list and the label filter.
 */
export type BotEventKind = TriggerKind | 'manual'

export const TRIGGER_KINDS: readonly TriggerKind[] = [
  'slack.mention',
  'github.issue',
  'github.pull_request',
  'github.check_failed',
  'linear.issue',
  'webhook',
  'schedule',
]

export interface BotDefinition {
  /** Stable id, lowercase kebab-case; also the folder name on disk. */
  readonly id: string
  /** Human name used in messages and logs. */
  readonly name: string
  /** One line describing what the bot is for. */
  readonly purpose: string
  /** Orca mascot id (e.g. `B1`) or a Tarness avatar id (e.g. `tarness:orange`) used as the bot's picture. */
  readonly mascot?: string
  /** Workspace (project) the bot is bound to, like Orca's bot `projectId`; absent = the active project at run time. */
  readonly projectId?: string
  /** Model selector (`provider/model`) the bot's sessions start with; absent = the chat default. */
  readonly model?: string
  /** Thinking level for the bot's sessions (`off` … `max` / `auto`); absent = the model's default. */
  readonly thinking?: string
  readonly triggers: readonly TriggerKind[]
  /** Labels a GitHub or Linear issue must carry before the bot picks it up. */
  readonly labels: readonly string[]
  /** Agent the bot drives, e.g. `claude-code` or `codex`. */
  readonly agent: string
  /** Base branch new worktrees are cut from. */
  readonly baseBranch: string
  /** Directory (relative to the repository's parent) that holds bot worktrees. */
  readonly worktreeRoot: string
  /** Standing instructions: the bot's character. Markdown body of `## Soul`. */
  readonly soul: string
  /** Accumulated notes. Markdown body of `## Memory`. Appended, never rewritten. */
  readonly memory: string
}

/** An inbound event, already normalised by whatever connector received it. */
export interface BotEvent {
  readonly kind: BotEventKind
  /** Event identity, used to make worktree and branch names reproducible. */
  readonly id: string
  /** Who or what caused it; shown to the agent so it can address a reply. */
  readonly author: string
  readonly title: string
  readonly body?: string
  readonly url?: string
  /** Labels attached to the issue or pull request, when the source has them. */
  readonly labels?: readonly string[]
  /** Repository the event belongs to, as `owner/name`. */
  readonly repository?: string
}

export interface BotRunPlan {
  readonly botId: string
  readonly event: BotEvent
  /** Branch the agent works on; one event, one branch. */
  readonly branch: string
  /** Relative path of the worktree that will hold the work. */
  readonly worktreePath: string
  /** Prompt assembled from the soul, the memory and the event. */
  readonly prompt: string
}

/** Raised for a bot file that cannot be read back into a definition. */
export class BotFailure extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BotFailure'
  }
}

const SOUL_HEADING = '## Soul'
const MEMORY_HEADING = '## Memory'

/** Slugify anything into a branch-safe, path-safe fragment. */
export function slug(value: string, max = 48): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '')
  return cleaned === '' ? 'task' : cleaned
}

function parseList(value: string): string[] {
  return value
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map(item => item.trim().replace(/^["']|["']$/g, ''))
    .filter(item => item !== '')
}

/**
 * Read a bot definition from its markdown file.
 * @param text - file contents, front matter first.
 * @throws BotFailure when a required key is missing or a trigger is unknown.
 */
export function parseBotFile(text: string): BotDefinition {
  const lines = text.split('\n')
  if (lines[0]?.trim() !== '---') throw new BotFailure('bot file must start with a --- front matter block')
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
  if (end < 0) throw new BotFailure('bot file front matter is not closed')

  const fields = new Map<string, string>()
  for (const line of lines.slice(1, end)) {
    const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line)
    if (match === null) continue
    const key = match[1]
    const value = match[2]
    if (key !== undefined && value !== undefined) fields.set(key, value.trim())
  }

  const require = (key: string): string => {
    const value = fields.get(key)
    if (value === undefined || value === '') throw new BotFailure(`bot front matter is missing "${key}"`)
    return value
  }

  const triggers = parseList(require('triggers')) as TriggerKind[]
  for (const trigger of triggers) {
    if (!TRIGGER_KINDS.includes(trigger)) throw new BotFailure(`unknown trigger "${trigger}"`)
  }

  const body = lines.slice(end + 1).join('\n')
  const soulAt = body.indexOf(SOUL_HEADING)
  const memoryAt = body.indexOf(MEMORY_HEADING)
  const soulEnd = memoryAt < 0 ? body.length : memoryAt
  const soul = soulAt < 0 ? body.trim() : body.slice(soulAt + SOUL_HEADING.length, soulEnd).trim()
  const memory = memoryAt < 0 ? '' : body.slice(memoryAt + MEMORY_HEADING.length).trim()
  const mascot = fields.get('mascot') ?? ''
  const projectId = fields.get('projectId') ?? ''
  const model = fields.get('model') ?? ''
  const thinking = fields.get('thinking') ?? ''

  return {
    id: slug(require('id')),
    name: require('name'),
    purpose: require('purpose'),
    ...(mascot === '' ? {} : { mascot }),
    ...(projectId === '' ? {} : { projectId }),
    ...(model === '' ? {} : { model }),
    ...(thinking === '' ? {} : { thinking }),
    triggers,
    labels: fields.has('labels') ? parseList(require('labels')) : [],
    agent: fields.get('agent') ?? 'claude',
    baseBranch: fields.get('baseBranch') ?? 'main',
    worktreeRoot: fields.get('worktreeRoot') ?? '.worktrees',
    soul,
    memory,
  }
}

/** Render a definition back to markdown, round-tripping through the parser. */
export function renderBotFile(bot: BotDefinition): string {
  const lines: string[] = [
    '---',
    `id: ${bot.id}`,
    `name: ${bot.name}`,
    `purpose: ${bot.purpose}`,
    ...(bot.mascot === undefined || bot.mascot === '' ? [] : [`mascot: ${bot.mascot}`]),
    ...(bot.projectId === undefined || bot.projectId === '' ? [] : [`projectId: ${bot.projectId}`]),
    ...(bot.model === undefined || bot.model === '' ? [] : [`model: ${bot.model}`]),
    ...(bot.thinking === undefined || bot.thinking === '' ? [] : [`thinking: ${bot.thinking}`]),
    `triggers: [${bot.triggers.join(', ')}]`,
    `labels: [${bot.labels.join(', ')}]`,
    `agent: ${bot.agent}`,
    `baseBranch: ${bot.baseBranch}`,
    `worktreeRoot: ${bot.worktreeRoot}`,
    '---',
    '',
    SOUL_HEADING,
    '',
    bot.soul.trim(),
    '',
    MEMORY_HEADING,
    '',
    bot.memory.trim(),
    '',
  ]
  return lines.join('\n')
}

/** Append one observation to a bot's memory, newest last. */
export function remember(bot: BotDefinition, note: string, at: string): BotDefinition {
  const trimmed = note.trim()
  if (trimmed === '') throw new BotFailure('a memory note needs text')
  const entry = `- ${at.slice(0, 10)} ${trimmed}`
  return { ...bot, memory: bot.memory === '' ? entry : `${bot.memory}\n${entry}` }
}

/**
 * Decide whether an event is for this bot.
 *
 * A manual ask always goes through: a person picked the bot and typed the task,
 * which is stronger consent than any trigger subscription. Otherwise trigger
 * kind must match. When the bot declares labels, the event must carry at least
 * one of them; an event without labels never matches a labelled bot, because
 * "no labels" is not consent.
 */
export function matches(bot: BotDefinition, event: BotEvent): boolean {
  if (event.kind === 'manual') return true
  if (!bot.triggers.includes(event.kind)) return false
  if (bot.labels.length === 0) return true
  const labels = event.labels ?? []
  return labels.some(label => bot.labels.includes(label))
}

/** Branch and worktree names derived from the event, collision-free by id. */
export function namesFor(bot: BotDefinition, event: BotEvent): { branch: string; worktreePath: string } {
  const botId = slug(bot.id, 24)
  const branch = `bot/${botId}/${slug(event.id, 40)}`
  // One directory per bot keeps a fleet of them browsable in a file manager.
  const source = event.kind.split('.')[0] ?? 'event'
  const worktreePath = `${bot.worktreeRoot.replace(/\/+$/, '')}/${botId}/${slug(`${source}-${event.id}`, 56)}`
  return { branch, worktreePath }
}

/**
 * Build the run plan for one event.
 * @throws BotFailure when the event does not match this bot.
 */
export function planRun(bot: BotDefinition, event: BotEvent): BotRunPlan {
  if (!matches(bot, event)) throw new BotFailure(`${event.kind} is not for ${bot.id}`)
  const { branch, worktreePath } = namesFor(bot, event)

  const lines: string[] = []
  lines.push(`You are ${bot.name}, a bot that ${bot.purpose.replace(/\.$/, '')}.`)
  if (bot.soul !== '') lines.push('', bot.soul)
  if (bot.memory !== '') lines.push('', 'What you remember:', '', bot.memory)
  lines.push('', `## Incoming ${event.kind === 'manual' ? 'request' : event.kind}`, '')
  lines.push(`Title: ${event.title}`)
  lines.push(`From: ${event.author}`)
  if (event.repository !== undefined) lines.push(`Repository: ${event.repository}`)
  if (event.url !== undefined) lines.push(`Link: ${event.url}`)
  if (event.body !== undefined && event.body.trim() !== '') lines.push('', event.body.trim())
  lines.push('', `Work on branch \`${branch}\` in \`${worktreePath}\`.`)
  lines.push('When you are done, summarise what changed and list anything a human must decide.')

  return { botId: bot.id, event, branch, worktreePath, prompt: lines.join('\n').trim() }
}