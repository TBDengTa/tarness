/**
 * Vocabulary for model-to-harness routing.
 *
 * The resolver answers which harness a model belongs to. Routing adds the two
 * facts a running host needs: whether an engine is actually registered for that
 * answer, and which engine to start when it is not. The distinction matters
 * because a user may select a Kimi model before the Kimi engine is installed;
 * the session still opens, on the native loop, with the substitution recorded.
 *
 * @module @tarness/dsh-harness-routes/types
 */

import type {
  HarnessId,
  HarnessRule,
  ModelHarnessEntry,
  ResolveReason,
  ResolveRequest,
} from '@tarness/dsh-harness-resolver'

export type { HarnessId, HarnessRule, ModelHarnessEntry, ResolveReason, ResolveRequest }

/** Static inputs accepted when the routing service is constructed. */
export interface HarnessRouteOptions {
  /** Harness used when no declaration and no rule matches; defaults to `native`. */
  fallback?: HarnessId
  /** Rules consulted before the built-in brand rules. */
  rules?: readonly HarnessRule[]
  /** Explicit model ownership, consulted before every rule. */
  catalog?: readonly ModelHarnessEntry[]
}

/** One routing decision, including whether a live engine can serve it. */
export interface HarnessRouteDecision {
  /** Harness the routing layers selected. */
  harness: HarnessId
  /** Which layer decided it. */
  reason: ResolveReason
  /** Whether `ctx.harnesses` can serve the selected harness right now. */
  available: boolean
  /** Harness the caller should start: `harness` when available, otherwise a registered substitute. */
  effective: HarnessId
  /** The unavailable selection this decision degraded away from. */
  degradedFrom?: HarnessId
}

/** Read-only view of the routing table, for diagnostics and configuration surfaces. */
export interface HarnessRouteSnapshot {
  /** Declared model ownership, in registration order. */
  catalog: readonly ModelHarnessEntry[]
  /** User rules followed by the built-in brand rules. */
  rules: readonly HarnessRule[]
  /** Harness used when nothing matches. */
  fallback: HarnessId
}
