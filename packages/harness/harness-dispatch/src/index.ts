/**
 * Dispatch from a model selection to the loop that serves it.
 *
 * Routing decides which engine a model belongs to. Dispatch acts on that
 * decision: it starts the engine session, or reports that the native loop owns
 * the turn. Nothing else in the host needs to know how an engine is launched.
 *
 * @module @tarness/dsh-harness-dispatch
 */

export { HarnessDispatch } from './dispatch.ts'
export type { HarnessDispatchOptions } from './dispatch.ts'
export { harnessCanServeEndpoint, probeUnreachable } from './capability.ts'
export type { DispatchProbeSummary, DispatchRequest, DispatchResult } from './types.ts'
