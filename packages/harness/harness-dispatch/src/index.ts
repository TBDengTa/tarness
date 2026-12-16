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
export { pickDispatchDirectory, readSessionDirectoryFacts } from './cwd.ts'
export type { DispatchDirectory, DispatchDirectoryFacts } from './cwd.ts'
export type {
  DispatchProbeSummary, DispatchRequest, DispatchResult, HarnessDispatchStatus,
} from './types.ts'

declare module '@tarness/cordis' {
  interface Context {
    /**
     * Dispatch surface, present only when this package's plugin is mounted.
     *
     * Optional on purpose: a profile that serves every model with the native
     * loop never mounts it, so status readers must treat it as absent.
     */
    harnessDispatch?: import('./dispatch.ts').HarnessDispatch
  }
}
