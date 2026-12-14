/**
 * Accepting a capture from the renderer.
 *
 * Every field here arrives over IPC from code this package cannot audit, and a
 * capture is spliced into a prompt, so the validation is not ceremony: a step
 * with a `tag` of `div > script` would inject a selector, a rect of `NaN` would
 * print as `NaN × NaN`, and a `style` with ten thousand keys would be a slow
 * way to say nothing. Each field is therefore checked, capped, and copied —
 * nothing is passed through by reference.
 *
 * @module @tarness/design-mode/capture
 */

import { DesignFailure, type CaptureScreenshot, type ElementCapture, type ElementRect, type ElementStep } from './types.js'

/** A path longer than this is not a design element, it is a scrape. */
export const MAX_STEPS = 64
/** `getComputedStyle` has ~340 properties; more than this means something is wrong. */
export const MAX_STYLE_ENTRIES = 500
/** `outerHTML` cap at the boundary; the prompt applies its own, smaller cap. */
export const MAX_HTML_CHARS = 500_000
/** Visible text cap — it is a label, not a document. */
export const MAX_TEXT_CHARS = 2_000
/** Classes per step. */
export const MAX_CLASSES = 24

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new DesignFailure('invalid', `${what} must be an object`)
  }
  return value as Record<string, unknown>
}

function asString(value: unknown, what: string, max: number, allowEmpty = false): string {
  if (typeof value !== 'string') throw new DesignFailure('invalid', `${what} must be a string`)
  const trimmed = value.trim()
  if (!allowEmpty && trimmed === '') throw new DesignFailure('invalid', `${what} cannot be empty`)
  if (value.length > max) throw new DesignFailure('too-large', `${what} exceeds ${max} characters`)
  return value
}

function asFiniteNumber(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new DesignFailure('invalid', `${what} must be a finite number`)
  }
  return value
}

function asDimension(value: unknown, what: string): number {
  const number = asFiniteNumber(value, what)
  if (number < 0) throw new DesignFailure('invalid', `${what} cannot be negative`)
  return number
}

function asStep(value: unknown, index: number): ElementStep {
  const record = asRecord(value, `steps[${index}]`)
  const tag = asString(record.tag, `steps[${index}].tag`, 64)
  const id = record.id === undefined ? undefined : asString(record.id, `steps[${index}].id`, 256, true)

  let classes: string[] | undefined
  if (record.classes !== undefined) {
    if (!Array.isArray(record.classes)) {
      throw new DesignFailure('invalid', `steps[${index}].classes must be an array`)
    }
    if (record.classes.length > MAX_CLASSES) {
      throw new DesignFailure('too-large', `steps[${index}] has more than ${MAX_CLASSES} classes`)
    }
    classes = record.classes.map((entry, at) => asString(entry, `steps[${index}].classes[${at}]`, 128, true))
  }

  const step: { tag: string; id?: string; classes?: string[]; index?: number; siblingCount?: number } = { tag }
  if (id !== undefined && id !== '') step.id = id
  if (classes !== undefined) step.classes = classes
  if (record.index !== undefined) {
    step.index = Math.trunc(asDimension(record.index, `steps[${index}].index`))
  }
  if (record.siblingCount !== undefined) {
    step.siblingCount = Math.trunc(asDimension(record.siblingCount, `steps[${index}].siblingCount`))
  }
  return step
}

function asRect(value: unknown): ElementRect {
  const record = asRecord(value, 'rect')
  return {
    x: asFiniteNumber(record.x, 'rect.x'),
    y: asFiniteNumber(record.y, 'rect.y'),
    width: asDimension(record.width, 'rect.width'),
    height: asDimension(record.height, 'rect.height'),
  }
}

function asStyle(value: unknown): Record<string, string> {
  const record = asRecord(value, 'style')
  const entries = Object.entries(record)
  if (entries.length > MAX_STYLE_ENTRIES) {
    throw new DesignFailure('too-large', `style has more than ${MAX_STYLE_ENTRIES} properties`)
  }
  const style: Record<string, string> = {}
  for (const [property, raw] of entries) {
    if (typeof raw !== 'string') {
      throw new DesignFailure('invalid', `style["${property}"] must be a string`)
    }
    if (raw.length > 4_000) {
      throw new DesignFailure('too-large', `style["${property}"] exceeds 4000 characters`)
    }
    style[property] = raw
  }
  return style
}

function asScreenshot(value: unknown): CaptureScreenshot {
  const record = asRecord(value, 'screenshot')
  return {
    name: asString(record.name, 'screenshot.name', 256),
    width: asDimension(record.width, 'screenshot.width'),
    height: asDimension(record.height, 'screenshot.height'),
  }
}

/**
 * Validate a capture from the wire.
 *
 * Required: a non-empty `steps`, a `rect`, a `style` object, and `html`. The
 * rest are optional and copied only when present, so a caller never has to tell
 * "absent" from "empty string" at the far end.
 *
 * @param value - whatever the bridge received.
 * @returns a deeply copied, typed capture.
 * @throws {@link DesignFailure} `invalid`/`empty`/`too-large`.
 */
export function parseCapture(value: unknown): ElementCapture {
  const record = asRecord(value, 'capture')

  if (!Array.isArray(record.steps)) throw new DesignFailure('invalid', 'capture.steps must be an array')
  if (record.steps.length === 0) throw new DesignFailure('empty', 'capture.steps cannot be empty')
  if (record.steps.length > MAX_STEPS) {
    throw new DesignFailure('too-large', `capture.steps has more than ${MAX_STEPS} entries`)
  }

  const text = record.text === undefined ? undefined : asString(record.text, 'capture.text', MAX_TEXT_CHARS, true)
  const pageTitle =
    record.pageTitle === undefined ? undefined : asString(record.pageTitle, 'capture.pageTitle', 300, true)
  const html = asString(record.html, 'capture.html', MAX_HTML_CHARS, true)

  let devicePixelRatio: number | undefined
  if (record.devicePixelRatio !== undefined) {
    devicePixelRatio = asFiniteNumber(record.devicePixelRatio, 'capture.devicePixelRatio')
    if (devicePixelRatio <= 0) throw new DesignFailure('invalid', 'capture.devicePixelRatio must be positive')
  }

  return {
    steps: record.steps.map(asStep),
    rect: asRect(record.rect),
    style: asStyle(record.style),
    html,
    ...(text === undefined ? {} : { text }),
    ...(pageTitle === undefined ? {} : { pageTitle }),
    ...(record.screenshot === undefined ? {} : { screenshot: asScreenshot(record.screenshot) }),
    ...(devicePixelRatio === undefined ? {} : { devicePixelRatio }),
  }
}