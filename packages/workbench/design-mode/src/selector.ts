/**
 * Turning the capture's element path into a CSS selector.
 *
 * The renderer could just send `document.querySelector`'s answer, but that is a
 * string nobody validated and it drifts the moment the page re-renders. Building
 * it here from the path means the selector is reproducible, escaped, and — most
 * usefully — the *only* thing in the package that needs to know CSS identifier
 * syntax.
 *
 * Two rules keep the output short enough to read in a prompt:
 *
 * - An `id` ends the discussion. It is unique by definition, so the chain before
 *   it is dropped and classes on it are not repeated.
 * - `:nth-of-type()` appears only when the element actually has same-tag
 *   siblings. `div:nth-of-type(1)` in a one-child chain is pure noise, and a
 *   prompt full of it teaches the agent to ignore the selector line.
 *
 * @module @tarness/design-mode/selector
 */

import { DesignFailure, type ElementStep } from './types.js'

/** Matches a tag name that needs no escaping. */
const SAFE_TAG = /^[a-z][a-z0-9-]*$/iu
/** Matches a character that is legal unescaped inside a CSS identifier. */
const SAFE_IDENT_CHAR = /[A-Za-z0-9_-]/u

/**
 * Escape one CSS identifier (an `id` or a class name).
 *
 * Not a reimplementation of `CSS.escape` — that function's exact output for
 * astral characters is not something a test here should pin. What matters is
 * that the result parses back to the same identifier: printable ASCII passes
 * through, a leading digit becomes a hex escape (CSS forbids an identifier from
 * starting with one), and everything else gets a backslash.
 *
 * @param value - the raw attribute value.
 * @returns a string safe to place after `#` or `.`.
 * @throws {@link DesignFailure} `invalid` for an empty identifier.
 */
export function escapeIdent(value: string): string {
  if (value === '') throw new DesignFailure('invalid', 'a CSS identifier cannot be empty')
  let out = ''
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!
    if (index === 0 && char >= '0' && char <= '9') {
      // `\3X ` — hex escape plus a space so the next character is not eaten.
      out += `\\3${char} `
      continue
    }
    if (SAFE_IDENT_CHAR.test(char)) {
      out += char
      continue
    }
    out += `\\${char}`
  }
  return out
}

/**
 * One step as a compound selector.
 * @param step - the path element.
 * @returns `tag`, `tag#id`, or `tag.a.b:nth-of-type(n)`.
 */
function compound(step: ElementStep): string {
  const tag = step.tag.trim()
  if (!SAFE_TAG.test(tag)) {
    throw new DesignFailure('invalid', `"${step.tag}" is not a usable tag name`)
  }
  const lowered = tag.toLowerCase()
  const id = step.id?.trim()
  if (id !== undefined && id !== '') return `${lowered}#${escapeIdent(id)}`

  const classes = (step.classes ?? []).map(name => name.trim()).filter(name => name !== '')
  const classPart = classes.map(name => `.${escapeIdent(name)}`).join('')
  const needsIndex =
    step.index !== undefined &&
    step.index > 1 &&
    (step.siblingCount === undefined || step.siblingCount > 1)
  return needsIndex ? `${lowered}${classPart}:nth-of-type(${Math.trunc(step.index!)})` : `${lowered}${classPart}`
}

/**
 * The selector for a captured element.
 *
 * @param steps - root-first path; the last entry is the picked element.
 * @returns a selector, anchored at whatever the first step is.
 * @throws {@link DesignFailure} `empty` when the path has no steps.
 */
export function cssSelector(steps: readonly ElementStep[]): string {
  if (steps.length === 0) {
    throw new DesignFailure('empty', 'a capture needs at least one element step')
  }
  let start = 0
  for (let index = 0; index < steps.length; index += 1) {
    const id = steps[index]!.id?.trim()
    if (id !== undefined && id !== '') start = index
  }
  const chain: string[] = []
  for (let index = start; index < steps.length; index += 1) {
    chain.push(compound(steps[index]!))
  }
  return chain.join(' > ')
}

/**
 * How deep a path is, for a size note in the prompt.
 * @param steps - the capture path.
 * @returns the number of steps.
 */
export function pathDepth(steps: readonly ElementStep[]): number {
  return steps.length
}