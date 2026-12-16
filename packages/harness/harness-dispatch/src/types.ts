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

/** Latest dispatch outcome remembered for one session, for status surfaces. */
export interface HarnessDispatchStatus {
  /** Wall-clock time of the dispatch, in epoch milliseconds. */
  readonly at: number
  /** Loop that actually serves the session: the engine id or `native`. */
  readonly harness: HarnessId
  /** Loop routing named before availability filtering. */
  readonly requested: HarnessId
  /** Which routing layer decided. */
  readonly reason: ResolveReason
  /** Selection that was unavailable and degraded into `harness`. */
  readonly degradedFrom?: HarnessId
  /** Engines passed over by capability-aware selection, in the order tried. */
  readonly rejected?: readonly HarnessRejection[]
  /** Probe that informed the selection, when the endpoint was measured. */
  readonly probe?: DispatchProbeSummary
}

/** Everything dispatch needs to open the right loop. */
export interface DispatchRequest {
  /** Session identity owned by the caller. */
  sessionId: string
  /**
   * Working directory the engine may read and write. Omit to follow the live
   * session's current working directory, including worktree moves (local or
   * selected non-local environment). Falls back to the host process directory.
   */
  cwd?: string
  /** Selected non-local environment when the session worktree lives on another host. */
  environment?: { readonly id: string; readonly cwd: string }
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
    /** Selected non-local environment the session works in, when one was resolved. */
    environment?: { readonly id: string; readonly cwd: string }
    /** Selection that was unavailable and degraded into `harness`. */
    degradedFrom?: HarnessId
    /** Engines passed over by capability-aware selection, in the order tried. */
    rejected?: readonly HarnessRejection[]
    /** Probe that informed the selection, when the endpoint was measured. */
    probe?: DispatchProbeSummary
  }
