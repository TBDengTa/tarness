/**
 * Cleaning captured HTML before it goes anywhere near a prompt.
 *
 * The capture is a copy of a live DOM subtree, so it arrives carrying things
 * that are somewhere between useless and hostile:
 *
 * - `<script>` — never part of the design, and a prompt that contains executable
 *   text invites whatever reads it next to treat it as runnable.
 * - `on*=` handlers and `javascript:` URLs — same reason, one layer down.
 * - Comments — build tools leave huge ones behind; they are not the design.
 * - Inline base64 images — a single `src="data:image/png;base64,…"` can be
 *   hundreds of kilobytes, and it would be pasted as text.
 *
 * Removal is by regex over a string, not by parsing: this package has no DOM and
 * deliberately stays that way. That is sound here because the output is prompt
 * text, never re-parsed as markup by this package — and the cases below cover
 * the shapes a browser actually emits.
 *
 * @module @tarness/design-mode/html
 */

/** How much HTML to keep by default: one card, not one page. */
export const DEFAULT_MAX_HTML_CHARS = 4_000

/** What sanitising did, so the prompt can admit to it. */
export interface SanitizedHtml {
  /** The cleaned, truncated markup. */
  readonly html: string
  /** Characters dropped by the length cap. */
  readonly omitted: number
  /** How many script/iframe blocks were removed. */
  readonly removedBlocks: number
  /** How many inline handlers were removed. */
  readonly removedHandlers: number
  /** How many inline data images were dropped. */
  readonly removedDataImages: number
}

export interface SanitizeOptions {
  /** Character cap after cleaning. */
  readonly maxChars?: number
}

/** Elements whose content is not design. Removed with their children. */
const BLOCK_ELEMENTS = ['script', 'iframe', 'noscript', 'object', 'embed'] as const

/**
 * Remove one element and everything inside it, case-insensitively.
 * @param html - input.
 * @param tag - element name.
 * @returns the html without those elements, and how many were found.
 */
function stripBlock(html: string, tag: string): { html: string; count: number } {
  const paired = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'giu')
  const selfClosing = new RegExp(`<${tag}\\b[^>]*\\/>`, 'giu')
  let count = 0
  let out = html.replace(paired, () => {
    count += 1
    return ''
  })
  out = out.replace(selfClosing, () => {
    count += 1
    return ''
  })
  return { html: out, count }
}

/**
 * Clean a captured subtree.
 *
 * @param html - `outerHTML` from the renderer.
 * @param options - length cap.
 * @returns the cleaned markup plus a count of what was taken out.
 */
export function sanitizeHtml(html: string, options: SanitizeOptions = {}): SanitizedHtml {
  const maxChars = Math.max(0, options.maxChars ?? DEFAULT_MAX_HTML_CHARS)

  let working = html.replace(/\r\n?/gu, '\n')
  working = working.replace(/<!--[\s\S]*?-->/gu, '')

  let removedBlocks = 0
  for (const tag of BLOCK_ELEMENTS) {
    const result = stripBlock(working, tag)
    working = result.html
    removedBlocks += result.count
  }

  let removedHandlers = 0
  working = working.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/giu, () => {
    removedHandlers += 1
    return ''
  })

  let removedDataImages = 0
  working = working.replace(
    /(\s)(src|href)\s*=\s*(["']?)data:[^"'\s>]*\3/giu,
    (_match, space: string, attribute: string) => {
      removedDataImages += 1
      return `${space}${attribute}=""`
    },
  )

  working = working
    .replace(/[ \t]+$/gmu, '')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()

  let omitted = 0
  if (working.length > maxChars) {
    omitted = working.length - maxChars
    const truncated = working.slice(0, maxChars)
    // The cut can land inside a tag, inside text, or right after an opening
    // tag. Any of those leaves the block reading as a broken document, so cut
    // back to the end of the last *closing* tag — and only do that when it
    // keeps most of the budget, otherwise one deep element would empty the block.
    const closes = [...truncated.matchAll(/<\/[a-z][^>]*>/giu)]
    const lastClose = closes.at(-1)
    const boundaryEnd =
      lastClose?.index === undefined ? -1 : lastClose.index + (lastClose[0]?.length ?? 0)
    const boundary = boundaryEnd >= maxChars * 0.5 ? truncated.slice(0, boundaryEnd) : truncated
    working = `${boundary.trimEnd()}\n<!-- ${omitted} more characters -->`
  }

  return { html: working, omitted, removedBlocks, removedHandlers, removedDataImages }
}