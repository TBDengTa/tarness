/**
 * Pruning `getComputedStyle` down to the declarations a person would write.
 *
 * A computed style is the *resolved* value of every property, which is why it is
 * useless raw: ~340 properties, most of them defaults, and the interesting ones
 * buried alphabetically. Paste that into a prompt and the agent spends its
 * attention on `accent-color: auto`.
 *
 * So this keeps an ordered allowlist (paint order, not alphabetical — a human
 * reads `display` before `background-color`), drops values that are just the
 * initial value restated, and refuses values long enough to be data URIs. The
 * result is the block you would hand a colleague.
 *
 * @module @tarness/design-mode/style
 */

import type { ElementStep } from './types.js'

/**
 * Properties kept, in the order they are written out.
 *
 * Chosen so the five questions a "restyle this" request actually asks are all
 * answerable: how is it laid out (`display`, `position`, flex/grid, size,
 * spacing), what does it look like (`background`, `border`, `radius`, `shadow`),
 * how does the text read (`font`, `line-height`, `letter-spacing`, `align`,
 * `color`), how does it move (`transform`, `transition`, `opacity`), and how
 * does it clip (`overflow`).
 */
export const STYLE_PROPERTIES: readonly string[] = [
  'display',
  'position',
  'overflow',
  'z-index',
  'width',
  'height',
  'min-width',
  'max-width',
  'min-height',
  'margin',
  'padding',
  'box-sizing',
  'flex-direction',
  'justify-content',
  'align-items',
  'gap',
  'grid-template-columns',
  'background-color',
  'background-image',
  'border',
  'border-radius',
  'box-shadow',
  'color',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-transform',
  'text-decoration',
  'opacity',
  'transform',
  'transition',
]

/**
 * Values that mean "nothing was set", per property.
 *
 * A flat `auto`/`normal` list would be wrong: `margin: auto` is a layout
 * instruction (centring), while `margin: 0px` is not. The sets are per property
 * for that reason.
 */
const INITIAL_VALUES: Readonly<Record<string, readonly string[]>> = {
  'background-color': ['rgba(0, 0, 0, 0)', 'transparent'],
  'background-image': ['none'],
  border: ['0px none rgb(0, 0, 0)', 'none'],
  'box-shadow': ['none'],
  'font-style': ['normal'],
  'font-weight': ['400', 'normal'],
  'letter-spacing': ['normal'],
  'line-height': ['normal'],
  opacity: ['1'],
  'text-decoration': ['none solid rgb(0, 0, 0)', 'none'],
  'text-transform': ['none'],
  transform: ['none'],
  transition: ['all 0s ease 0s', 'none'],
}

/** A long value is almost certainly a data URI or a giant font stack; it cannot help a prompt. */
const MAX_VALUE_CHARS = 200

/** One surviving declaration. */
export interface StyleEntry {
  readonly property: string
  readonly value: string
}

/**
 * Keep the declarations worth showing.
 *
 * @param style - flattened `getComputedStyle`, property → value.
 * @param overrides - extra initial values to treat as noise (e.g. the page's
 *   own `font-family`), merged per property.
 * @returns surviving entries in {@link STYLE_PROPERTIES} order.
 */
export function pruneStyle(
  style: Readonly<Record<string, string>>,
  overrides: Readonly<Record<string, readonly string[]>> = {},
): StyleEntry[] {
  const entries: StyleEntry[] = []
  for (const property of STYLE_PROPERTIES) {
    const raw = style[property]
    if (raw === undefined) continue
    const value = raw.trim().replace(/\s{2,}/gu, ' ')
    if (value === '') continue
    if (value.length > MAX_VALUE_CHARS) continue
    const noise = new Set([...(INITIAL_VALUES[property] ?? []), ...(overrides[property] ?? [])])
    if (noise.has(value)) continue
    entries.push({ property, value })
  }
  return entries
}

/**
 * A declaration block. Empty input still produces a block: `selector {}` reads
 * as "nothing was set", which is a fact worth stating rather than a blank line.
 *
 * @param selector - the selector the block applies to.
 * @param entries - pruned declarations.
 * @param indent - indentation for nested output; default two spaces.
 * @returns CSS source.
 */
export function styleToCss(
  selector: string,
  entries: readonly StyleEntry[],
  indent = '  ',
): string {
  if (entries.length === 0) return `${selector} {}`
  const body = entries.map(entry => `${indent}${entry.property}: ${entry.value};`).join('\n')
  return `${selector} {\n${body}\n}`
}

/**
 * The documented defaults of an `<a>`/`<p>` are noise in a capture taken from a
 * page whose body font is the same value: a prompt that says `font-family: Inter`
 * is telling the agent something true and useless. Callers pass this to
 * {@link pruneStyle} as `overrides` when they know the page's baseline.
 *
 * @param baseline - the same property map, captured from the page root.
 * @returns overrides for {@link pruneStyle}.
 */
export function baselineOverrides(
  baseline: Readonly<Record<string, string>>,
): Readonly<Record<string, readonly string[]>> {
  const overrides: Record<string, readonly string[]> = {}
  for (const property of ['font-family', 'font-size', 'line-height', 'color', 'letter-spacing']) {
    const value = baseline[property]?.trim()
    if (value !== undefined && value !== '') overrides[property] = [value]
  }
  return overrides
}

/**
 * Shortest useful description of the path's own geometry, for the prompt header.
 * @param rect - the captured box.
 * @returns e.g. `320 × 148`.
 */
export function describeBox(rect: { width: number; height: number }): string {
  return `${Math.round(rect.width)} × ${Math.round(rect.height)}`
}

/**
 * A readable name for the capture, used in the prompt title.
 *
 * Preference order is deliberate: visible text is what the user pointed at, an
 * id or class is what a developer calls it, the tag is the fallback.
 *
 * @param steps - capture path.
 * @param text - optional visible text.
 * @returns one short line.
 */
export function describeElement(steps: readonly ElementStep[], text?: string): string {
  const last = steps[steps.length - 1]
  if (last === undefined) return 'element'
  const trimmed = text?.trim().replace(/\s+/gu, ' ')
  if (trimmed !== undefined && trimmed !== '') {
    const short = trimmed.length > 60 ? `${trimmed.slice(0, 57)}…` : trimmed
    return `"${short}"`
  }
  const id = last.id?.trim()
  if (id !== undefined && id !== '') return `#${id}`
  const classes = (last.classes ?? []).filter(name => name.trim() !== '')
  if (classes.length > 0) return `.${classes[0]!.trim()}`
  return last.tag.toLowerCase()
}