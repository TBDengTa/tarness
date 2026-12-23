// Vendored from stablyai/orca `src/shared/bots/bot-template-view.ts` @ 0ba654822641f3374a4b437ef0a21597f7dd91c2 (MIT).
// Local changes: Orca's bot-folder / surrogate-slice / bot-types imports are replaced by the small local
// helpers below; the skill lines, event splitting, search, grouping and naming helpers are unchanged.
import {
  BOT_CONNECTOR_NAMES,
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATES,
  type BotTemplate,
  type BotTemplateCategory,
  type BotTemplateSchedule,
  type BotTemplateSkill
} from './bot-templates'

const BOT_NAME_MAX_LENGTH = 48

/** UTF-16 slice bounds can split astral characters; cut without leaving a lone high surrogate. */
function sliceAtCodeUnitLimit(value: string, limit: number): string {
  if (limit <= 0) return ''
  if (value.length <= limit) return value
  const end = value.charCodeAt(limit - 1) >= 0xd800 && value.charCodeAt(limit - 1) <= 0xdbff ? limit - 1 : limit
  return value.slice(0, end)
}

/** What each of our skills teaches, as the template pages list it. */
export const BOT_TEMPLATE_SKILL_LINES: Record<BotTemplateSkill, string> = {
  'pr-review-checklist':
    'Read a diff for behaviour changes, missing tests and risky edits; cite each finding.',
  'bug-reproduction': 'Write down the exact steps that show the bug before looking for its cause.',
  'ci-failure-triage':
    'Tell a flaky check from a real failure or broken infrastructure, and find the commit that started it.',
  'release-readiness': 'What blocks a release and how to list it: checks, reviews, open blockers.',
  'release-notes-style':
    'Notes for users: new, fixed, changed; leave out refactors and code names.',
  'dependency-upgrade':
    'Upgrade one group at a time, read the changelog, run the tests, one pull request each.',
  'security-checklist':
    'Secrets, injection, auth checks and unsafe defaults to look for in a change.',
  'issue-triage': 'Label, find duplicates, ask for missing repro details in one comment.',
  'feedback-themes':
    'Group feedback into themes with counts and short quotes; link existing issues.',
  'status-brief': 'Changed, blocked, needs a decision: a brief in under ten lines.',
  'spec-format': 'A one-page spec: problem, decision, scope, open questions.',
  'incident-timeline': 'Keep a timestamped timeline, then draft a blameless write-up.',
  'workspace-hygiene':
    'When a workspace is done or abandoned, and what to check before removing it.'
}

/** A template event's name split into its trigger and what it does ("…: review it and post here"). */
export function botTemplateEventParts(name: string): { trigger: string; action: string | null } {
  const at = name.indexOf(': ')
  if (at === -1) {
    return { trigger: name, action: null }
  }
  const action = name.slice(at + 2)
  return { trigger: name.slice(0, at), action: action[0]?.toUpperCase() + action.slice(1) }
}

export type BotTemplateMatch = {
  showConnectors?: boolean
  schedule?: BotTemplateSchedule
}

/** Include the matching schedule or apps so the list can explain otherwise hidden matches. */
export function botTemplateMatch(
  template: BotTemplate,
  query: string,
  categoryLabel: (category: BotTemplateCategory) => string,
  shownText: (english: string) => string = (english) => english
): BotTemplateMatch | null {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) {
    return {}
  }
  const apps = template.connectors.map((kind) => BOT_CONNECTOR_NAMES[kind].toLowerCase())
  const text = [
    template.name,
    template.line,
    shownText(template.name),
    shownText(template.line),
    categoryLabel(template.category),
    ...apps,
    ...template.skills
  ]
    .join(' ')
    .toLowerCase()
  const showConnectors = words.some((word) => word.length >= 3 && apps.some((app) => app.includes(word)))
  const remaining = words.filter((word) => !text.includes(word))
  if (!remaining.length) {
    return { showConnectors }
  }
  const schedule = template.schedules.find(({ when, what }) => {
    const timing = [when, what, shownText(when), shownText(what)].join(' ').toLowerCase()
    return remaining.every((word) => timing.includes(word))
  })
  return schedule ? { schedule, showConnectors } : null
}

export function botTemplateMatches(...args: Parameters<typeof botTemplateMatch>): boolean {
  return botTemplateMatch(...args) !== null
}

/** The catalog in its category order, each category with the templates the search kept. */
export function botTemplateGroups(
  matches: (template: BotTemplate) => boolean
): { category: BotTemplateCategory; templates: BotTemplate[] }[] {
  return BOT_TEMPLATE_CATEGORIES.map((category) => ({
    category,
    templates: BOT_TEMPLATES.filter((template) => template.category === category && matches(template))
  })).filter((group) => group.templates.length > 0)
}

/** The template's name, or "Name 2", "Name 3"… when a bot already has it. */
export function freeBotName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((entry) => entry.trim().toLowerCase()))
  if (!used.has(name.toLowerCase())) {
    return name
  }
  for (let index = 2; ; index++) {
    // Kept within the name limit, so a long name still makes a bot.
    const candidate = `${sliceAtCodeUnitLimit(name, BOT_NAME_MAX_LENGTH - ` ${index}`.length)} ${index}`
    if (!used.has(candidate.toLowerCase())) {
      return candidate
    }
  }
}