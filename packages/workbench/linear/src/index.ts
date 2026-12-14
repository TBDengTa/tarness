/**
 * Linear issue access for the Tarness workbench.
 *
 * Two entry points cover the whole feature: {@link LinearClient} reads issues,
 * and {@link issueToPromptContext} turns one into a prompt block. The split is
 * deliberate — the client concerns itself with the network and knows nothing
 * about prompts, and the prompt builder is pure, so the part that decides what
 * text reaches the model is testable without a key or a mock server.
 *
 * @module @tarness/linear
 */

export {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_ENDPOINT,
  LinearClient,
  MAX_ISSUES_PER_PAGE,
  type IssueQuery,
  type LinearClientOptions,
  type LinearFetch,
} from './client.js'

export {
  DEFAULT_MAX_DESCRIPTION_CHARS,
  fenceFor,
  issueToPromptContext,
  sanitizeText,
  truncateText,
  type PromptContextOptions,
  type Truncation,
} from './prompt.js'

export {
  LinearFailure,
  MAX_LABELS,
  normalizeIssue,
  oneLine,
  priorityLabel,
  type LinearFailureKind,
  type LinearIssue,
  type LinearStateType,
  type LinearViewer,
  type RawLinearIssue,
} from './types.js'