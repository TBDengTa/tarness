/**
 * Turning an issue into the block a prompt carries.
 *
 * This is the boundary between "the user sent me a ticket" and "the user sent me
 * instructions", and it is the part of the Linear integration worth being
 * careful about. A ticket body is attacker-influenced text: anyone on the
 * workspace can type `</ticket>` or a row of backticks into a description, and
 * if that text is spliced into a prompt bare, it stops being data and starts
 * being structure. So the description goes inside a fence that is longer than
 * any fence already in it, and the header is generated rather than copied.
 *
 * The output is markdown so a log or a transcript stays readable, and every
 * unbounded field is capped so one enormous ticket cannot crowd out the
 * conversation it was pasted into.
 *
 * @module @tarness/linear/prompt
 */

import { priorityLabel, type LinearIssue } from './types.js'

/** How much of an issue to put in a prompt. */
export interface PromptContextOptions {
  /** Characters of description to keep; the rest is replaced by a marker. */
  readonly maxDescriptionChars?: number
  /** Prefix the block with the labels line. Default `true`. */
  readonly includeLabels?: boolean
  /** Include the priority and assignee line. Default `true`. */
  readonly includePriority?: boolean
}

/** Default description budget: generous for a real ticket, small next to a conversation. */
export const DEFAULT_MAX_DESCRIPTION_CHARS = 4_000

/** Result of a truncation, with what was dropped so a caller can say so. */
export interface Truncation {
  readonly text: string
  readonly omitted: number
}

/**
 * Drop what would corrupt a terminal, a log line, or a prompt.
 *
 * Keeps newlines and tabs (the description is markdown), drops every other C0
 * control and DEL, normalises CRLF, strips trailing spaces, and folds runs of
 * blank lines to one — because a ticket pasted from a wiki often arrives with
 * thirty of them.
 *
 * @param value - raw description.
 * @returns text safe to place inside a fence.
 */
export function sanitizeText(value: string): string {
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  const withoutControls = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, '')
  return withoutControls
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+$/u, ''))
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

/**
 * Keep `max` characters, cutting at a word boundary when one is close.
 * @param value - already sanitised text.
 * @param max - character budget.
 * @returns the kept text and how many characters were dropped.
 */
export function truncateText(value: string, max: number): Truncation {
  if (max <= 0) return { text: '', omitted: value.length }
  if (value.length <= max) return { text: value, omitted: 0 }
  const slice = value.slice(0, max)
  const boundary = slice.lastIndexOf('\n')
  const cut = boundary > max * 0.6 ? slice.slice(0, boundary) : slice
  return { text: cut.trimEnd(), omitted: value.length - cut.trimEnd().length }
}

/**
 * A fence longer than any backtick run in the text.
 *
 * A ticket whose body contains ```` ``` ```` would otherwise close the block
 * early and leave the rest of the description — including anything that looks
 * like instructions — outside it.
 *
 * @param text - the text that will sit inside the fence.
 * @returns a run of at least three backticks.
 */
export function fenceFor(text: string): string {
  const runs = text.match(/`+/gu) ?? []
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0)
  return '`'.repeat(Math.max(3, longest + 1))
}

/**
 * The prompt block for one issue.
 *
 * Shape (optional lines in brackets):
 *
 * ```
 * Linear ENG-123 — Title
 * [Team: ENG · State: In Progress · Priority: High · Assignee: Ada]
 * URL: https://linear.app/...
 * [Labels: api, bug]
 *
 * Description:
 * ````
 * ...
 * ````
 * ```
 *
 * The block is deliberately flat: no XML tags, no role markers, nothing the
 * model could mistake for the harness's own framing. It reads as a quoted
 * document because that is what it is.
 *
 * @param issue - a normalised issue.
 * @param options - budgets; see {@link PromptContextOptions}.
 * @returns markdown, always non-empty.
 */
export function issueToPromptContext(issue: LinearIssue, options: PromptContextOptions = {}): string {
  const maxDescription = options.maxDescriptionChars ?? DEFAULT_MAX_DESCRIPTION_CHARS
  const includeLabels = options.includeLabels ?? true
  const includePriority = options.includePriority ?? true

  const lines: string[] = [`Linear ${issue.identifier} — ${issue.title}`]

  if (includePriority) {
    const parts: string[] = []
    if (issue.teamKey !== '') parts.push(`Team: ${issue.teamKey}`)
    parts.push(`State: ${issue.stateName === '' ? issue.stateType : issue.stateName}`)
    parts.push(`Priority: ${priorityLabel(issue.priority)}`)
    if (issue.assignee !== undefined) parts.push(`Assignee: ${issue.assignee}`)
    lines.push(parts.join(' · '))
  }
  if (issue.url !== '') lines.push(`URL: ${issue.url}`)
  if (includeLabels && issue.labels.length > 0) lines.push(`Labels: ${issue.labels.join(', ')}`)

  const description = sanitizeText(issue.description ?? '')
  if (description !== '') {
    const { text, omitted } = truncateText(description, maxDescription)
    const fence = fenceFor(text)
    lines.push('', 'Description:', fence, text, fence)
    if (omitted > 0) {
      lines.push(`[description truncated: ${omitted} more characters]`)
    }
  }

  return lines.join('\n')
}