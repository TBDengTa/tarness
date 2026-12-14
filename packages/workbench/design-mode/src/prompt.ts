/**
 * The block a design capture becomes in a prompt.
 *
 * Same boundary as `@tarness/linear`'s prompt builder, and the same reason: a
 * captured page is text the user did not write, so it goes in fenced and
 * labelled instead of being spliced in bare. On top of that, this block is
 * *large* — HTML plus CSS — so it is also the one most likely to crowd out the
 * conversation it was pasted into. Both parts therefore carry their own budget
 * and say what they dropped.
 *
 * The CSS is trimmed by whole declarations rather than characters: half a
 * `background:` value is worse than no background, because it reads as a
 * complete instruction that happens to be invalid.
 *
 * @module @tarness/design-mode/prompt
 */

import { sanitizeHtml, DEFAULT_MAX_HTML_CHARS } from './html.js'
import { cssSelector } from './selector.js'
import { baselineOverrides, describeBox, describeElement, pruneStyle, styleToCss } from './style.js'
import type { ElementCapture } from './types.js'

/** How much CSS a prompt keeps by default. */
export const DEFAULT_MAX_CSS_CHARS = 2_000

/** How much of the capture to include. */
export interface PromptOptions {
  /** Character budget for the HTML block. */
  readonly maxHtmlChars?: number
  /** Character budget for the CSS block. */
  readonly maxCssChars?: number
  /** Include the visible-text line. Default `true`. */
  readonly includeText?: boolean
  /** Page-root computed style, so inherited defaults are not restated. */
  readonly baseline?: Readonly<Record<string, string>>
}

/**
 * A fence longer than any backtick run in the text.
 * @param text - content that will sit inside the fence.
 * @returns at least three backticks.
 */
export function fenceFor(text: string): string {
  const runs = text.match(/`+/gu) ?? []
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0)
  return '`'.repeat(Math.max(3, longest + 1))
}

/**
 * Fit declarations into a character budget, by dropping whole ones.
 * @param entries - pruned declarations.
 * @param budget - characters available for the block body.
 * @returns the kept declarations and how many were dropped.
 */
function fitDeclarations(
  entries: readonly { property: string; value: string }[],
  budget: number,
): { kept: { property: string; value: string }[]; dropped: number } {
  const kept: { property: string; value: string }[] = []
  let used = 0
  for (const entry of entries) {
    const cost = entry.property.length + entry.value.length + 4
    if (kept.length > 0 && used + cost > budget) {
      return { kept, dropped: entries.length - kept.length }
    }
    kept.push(entry)
    used += cost
  }
  return { kept, dropped: 0 }
}

/**
 * Render a validated capture as prompt text.
 *
 * @param capture - a capture that passed `parseCapture`.
 * @param options - budgets and baseline.
 * @returns markdown; always non-empty.
 */
export function elementToPromptContext(capture: ElementCapture, options: PromptOptions = {}): string {
  const maxHtml = Math.max(0, options.maxHtmlChars ?? DEFAULT_MAX_HTML_CHARS)
  const maxCss = Math.max(0, options.maxCssChars ?? DEFAULT_MAX_CSS_CHARS)
  const includeText = options.includeText ?? true

  const selector = cssSelector(capture.steps)
  const name = describeElement(capture.steps, capture.text)
  const lines: string[] = [`Design element — ${name}`]

  lines.push(`Selector: ${selector}`)
  lines.push(
    `Box: ${describeBox(capture.rect)} at (${Math.round(capture.rect.x)}, ${Math.round(capture.rect.y)})`,
  )
  if (capture.pageTitle !== undefined && capture.pageTitle.trim() !== '') {
    lines.push(`Page: ${capture.pageTitle.trim()}`)
  }
  if (includeText && capture.text !== undefined) {
    const flat = capture.text.replace(/\s+/gu, ' ').trim()
    if (flat !== '') lines.push(`Text: ${flat.length > 400 ? `${flat.slice(0, 397)}…` : flat}`)
  }

  const overrides = options.baseline === undefined ? {} : baselineOverrides(options.baseline)
  const pruned = pruneStyle(capture.style, overrides)
  const { kept, dropped } = fitDeclarations(pruned, maxCss)
  const css = styleToCss(selector, kept)
  const cssFence = fenceFor(css)
  lines.push('CSS:', `${cssFence}css`, css, cssFence)
  if (dropped > 0) lines.push(`/* ${dropped} more declarations omitted */`)

  const cleaned = sanitizeHtml(capture.html, { maxChars: maxHtml })
  if (cleaned.html !== '') {
    const htmlFence = fenceFor(cleaned.html)
    lines.push('HTML:', `${htmlFence}html`, cleaned.html, htmlFence)
    if (cleaned.omitted > 0) {
      lines.push(`<!-- ${cleaned.omitted} more characters omitted -->`)
    }
  }

  const notes: string[] = []
  if (cleaned.removedBlocks > 0) notes.push(`${cleaned.removedBlocks} script-like element(s) removed`)
  if (cleaned.removedHandlers > 0) notes.push(`${cleaned.removedHandlers} inline handler(s) removed`)
  if (cleaned.removedDataImages > 0) notes.push(`${cleaned.removedDataImages} inline data image(s) removed`)

  if (capture.screenshot !== undefined) {
    const scale = capture.devicePixelRatio
    const suffix = scale === undefined ? '' : `, ${scale}× scale`
    lines.push(`Screenshot: ${capture.screenshot.name} (${capture.screenshot.width} × ${capture.screenshot.height}${suffix})`)
  }
  if (notes.length > 0) lines.push(`Notes: ${notes.join('; ')}`)

  return lines.join('\n')
}