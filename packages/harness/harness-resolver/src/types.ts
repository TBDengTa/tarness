/**
 * Vocabulary for model-to-harness resolution.
 *
 * A harness is the agent loop that owns a conversation: Tarness native, an
 * external CLI driven over ACP, or a product protocol such as Codex app-server.
 * Users select a model; the resolver decides which loop serves that model and
 * whether changing it keeps or replaces the running conversation.
 *
 * @module @tarness/dsh-harness-resolver/types
 */

/** Stable identifier of one harness registration, e.g. `native`, `kimi`, `codex`. */
export type HarnessId = string

/**
 * One harness family. Models inside a family share a tool vocabulary and a
 * conversation format, so switching between them only changes the model
 * parameter; crossing families needs a handoff summary.
 */
export interface HarnessDescriptor {
  /** Registration name used in sessions and configuration. */
  id: HarnessId
  /** Conversation format boundary; ids in the same family are interchangeable. */
  family: string
  /** Optional label for pickers and diagnostics. */
  displayName?: string
}

/** One model declared to belong to a harness. */
export interface ModelHarnessEntry {
  /** Provider route name, matching the LLM adapter's `provider` value. */
  provider: string
  /** Model identifier as the provider exposes it. */
  model: string
  /** Harness that serves this model. */
  harness: HarnessId
  /**
   * Alternative wire names that route to the same model. Relay gateways often
   * publish a different spelling than the official endpoint.
   */
  aliases?: readonly string[]
}

/** Prefix or provider rule consulted after the catalog misses. */
export interface HarnessRule {
  /** Exact provider route name this rule applies to. */
  provider?: string
  /** Model-name prefix this rule applies to, e.g. `kimi-`. */
  modelPrefix?: string
  /** Harness selected when the rule matches. */
  harness: HarnessId
}

/** Inputs of one resolution. */
export interface ResolveRequest {
  /** Provider route name of the currently selected model. */
  provider: string
  /** Model identifier of the currently selected model. */
  model: string
  /** Session-level override recorded by a user action; highest priority. */
  sessionHarness?: HarnessId
}

/** Why a harness was selected, recorded for diagnostics. */
export type ResolveReason = 'override' | 'catalog' | 'rule' | 'fallback'

/** Result of one resolution. */
export interface HarnessResolution {
  /** Harness that owns the request. */
  harness: HarnessId
  /** Which layer produced the decision. */
  reason: ResolveReason
}

/** Static inputs of the resolver. */
export interface ResolverOptions {
  /** Declared model ownership; consulted before rules. */
  catalog?: readonly ModelHarnessEntry[]
  /** Ordered fallback rules for models the catalog does not declare. */
  rules?: readonly HarnessRule[]
  /** Harness used when nothing matches; defaults to `native`. */
  fallback?: HarnessId
}
