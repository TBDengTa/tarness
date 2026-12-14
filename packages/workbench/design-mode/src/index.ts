/**
 * Design mode's logic half: a capture from the renderer in, prompt text out.
 *
 * The renderer owns the DOM, the picking overlay, and the screenshot; none of
 * that can be tested without a running page. What can be tested — and what is
 * actually risky, because it decides what text reaches the model — is here:
 * validating the capture, building a selector, pruning the computed style, and
 * sanitising the markup.
 *
 * @module @tarness/design-mode
 */

export {
  MAX_CLASSES,
  MAX_HTML_CHARS,
  MAX_STEPS,
  MAX_STYLE_ENTRIES,
  MAX_TEXT_CHARS,
  parseCapture,
} from './capture.js'

export { DEFAULT_MAX_HTML_CHARS, sanitizeHtml, type SanitizeOptions, type SanitizedHtml } from './html.js'

export {
  DEFAULT_MAX_CSS_CHARS,
  elementToPromptContext,
  fenceFor,
  type PromptOptions,
} from './prompt.js'

export { cssSelector, escapeIdent, pathDepth } from './selector.js'

export {
  STYLE_PROPERTIES,
  baselineOverrides,
  describeBox,
  describeElement,
  pruneStyle,
  styleToCss,
  type StyleEntry,
} from './style.js'

export {
  DesignFailure,
  type CaptureScreenshot,
  type DesignFailureKind,
  type ElementCapture,
  type ElementRect,
  type ElementStep,
} from './types.js'