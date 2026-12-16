/**
 * Vocabulary for dispatching one model selection.
 *
 * A dispatch answers what the caller should run next, not which engine is
 * "best": either the native loop keeps the turn, or an engine session is
 * already open and waiting for input. Keeping both outcomes in one type stops
 * callers from branching on routing details they do not own.
 *
 * @module @tarness/dsh-harness-dispatch/types
 */

import type { HarnessId, HarnessPermissionMode, HarnessSession } from '@tarness/dsh-harness'
import type { ProbeCapabilities } from '@tarness/dsh-harness-probe'
import type { ResolveReason } from '@tarness/dsh-harness-resolver'
import type { HarnessRejection } from '@tarness/dsh-harness-routes'

/** Endpoint probe that informed one selection, when one ran. */
export interface DispatchProbeSummary {
  /** Measured endpoint capabilities. */
  readonly capabilities: ProbeCapabilities
  /** Harnesses the probe recommends, most capable first. */
  readonly recommended: readonly HarnessId[]
  /** Human-readable probe diagnostics; safe to log. */
  readonly diagnostics: readonly string[]
  /** True when the endpoint answered nothing and selection skipped capability filtering. */
  readonly unreachable: boolean
}

/** Everything dispatch needs to open the right loop. */
export interface DispatchRequest {
  /** Session identity owned by the caller. */
  sessionId: string
  /** Working directory the engine may read and write. */
  cwd: string
  /** Provider route name of the selected model. */
  provider: string
  /** Model identifier as the provider exposes it. */
  model: string
  /** Session-level engine override recorded by a user action. */
  harness?: HarnessId
  /** Gateway or official endpoint for the selected model. */
  baseUrl?: string
  /** Credential injected per session; never persisted. */
  apiKey?: string
  /** Explicit child environment layered over a scrubbed parent environment. */
  env?: Readonly<Record<string, string>>
  /** Permission policy for the engine session. */
  permission?: HarnessPermissionMode
}

/** The loop that owns the turn. */
export type DispatchResult =
  | {
    /** The native loop owns it; no engine process was started. */
    kind: 'native'
    /** Which routing layer decided. */
    reason: ResolveReason
    /** Selection that was unavailable and degraded into the native loop. */
    degradedFrom?: HarnessId
    /** Engines passed over by capability-aware selection, in the order tried. */
    rejected?: readonly HarnessRejection[]
    /** Probe that informed the selection, when the endpoint was measured. */
    probe?: DispatchProbeSummary
  }
  | {
    /** An engine owns it and its session is open. */
    kind: 'harness'
    /** Engine that owns the conversation. */
    harness: HarnessId
    /** Which routing layer decided. */
    reason: ResolveReason
    /** Live session, owned by the caller. */
    session: HarnessSession
    /** Selection that was unavailable and degraded into `harness`. */
    degradedFrom?: HarnessId
    /** Engines passed over by capability-aware selection, in the order tried. */
    rejected?: readonly HarnessRejection[]
    /** Probe that informed the selection, when the endpoint was measured. */
    probe?: DispatchProbeSummary
  }
