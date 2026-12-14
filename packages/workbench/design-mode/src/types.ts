/**
 * What a design-mode capture is, and the one error type this package throws.
 *
 * Design mode exists so a instruction like "make this card breathe" can arrive
 * with the card attached. The capture is produced by the renderer (which has a
 * DOM) and consumed here (which does not), so the shape is the contract between
 * them: a path of element steps, the box, the computed style, the outer HTML,
 * and optionally a screenshot reference.
 *
 * The type is what the *validated* capture looks like. Anything crossing the
 * IPC boundary is untrusted until {@link parseCapture} has accepted it, because
 * a renderer bug, a stale preload script, or a different app build can put
 * anything at all on that channel.
 *
 * @module @tarness/design-mode/types
 */

/** Why a capture or a selector could not be used. */
export type DesignFailureKind =
  /** The value does not have the required shape. */
  | 'invalid'
  /** A required collection was empty — no steps, no style, nothing to describe. */
  | 'empty'
  /** A field exceeded its cap and cannot be truncated without lying about it. */
  | 'too-large'

/** The only error this package throws. */
export class DesignFailure extends Error {
  /** Which class of failure happened, for callers that branch. */
  readonly kind: DesignFailureKind

  constructor(kind: DesignFailureKind, message: string) {
    super(message)
    this.name = 'DesignFailure'
    this.kind = kind
  }
}

/**
 * One element on the path from the document root to the picked element.
 *
 * `index` and `siblingCount` come from the renderer, which is the only side
 * that can see siblings. They are optional because the root and single-child
 * chains do not need them: a selector only becomes ambiguous when an element
 * has same-tag siblings, and only then is `:nth-of-type()` worth the noise.
 */
export interface ElementStep {
  /** Lower-case tag name, e.g. `div`. */
  readonly tag: string
  /** `id` attribute, when present. Makes the rest of the chain redundant. */
  readonly id?: string
  /** Class list, used only when there is no id. */
  readonly classes?: readonly string[]
  /** 1-based position among same-tag siblings. */
  readonly index?: number
  /** How many same-tag siblings exist. `1` means the index is not needed. */
  readonly siblingCount?: number
}

/** Where the element sits and how big it is, in CSS pixels. */
export interface ElementRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** A screenshot the capture refers to, already written somewhere the agent can open. */
export interface CaptureScreenshot {
  /** File name, not a path: the bridge decides where captures live. */
  readonly name: string
  readonly width: number
  readonly height: number
}

/** A validated capture: everything design mode is allowed to know about an element. */
export interface ElementCapture {
  /** Root-first path to the element. Never empty. */
  readonly steps: readonly ElementStep[]
  /** Bounding box in CSS pixels, viewport-relative. */
  readonly rect: ElementRect
  /** `getComputedStyle` output, flattened. Pruned later — see `pruneStyle`. */
  readonly style: Readonly<Record<string, string>>
  /** `outerHTML` at capture time. Sanitised later — see `sanitizeHtml`. */
  readonly html: string
  /** Visible text, already trimmed by the renderer. */
  readonly text?: string
  /** Page-level screenshot this capture points at. */
  readonly screenshot?: CaptureScreenshot
  /** Page title, so a prompt can say which screen this came from. */
  readonly pageTitle?: string
  /** `devicePixelRatio` at capture time; screenshots are in device pixels. */
  readonly devicePixelRatio?: number
}