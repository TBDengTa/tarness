/**
 * Model-to-harness resolution and switch planning.
 *
 * The resolver is the single decision point that maps a user's model choice to
 * the agent loop that should serve it. Sessions call it on every step; a change
 * in the answer becomes a switch plan rather than an immediate rebind, so a
 * running turn is never cut in half.
 *
 * @module @tarness/dsh-harness-resolver
 */

export { DEFAULT_HARNESS, resolveHarness } from './resolver.ts'
export { planHarnessSwitch } from './switch.ts'
export type {
  HarnessSwitchBoundary,
  HarnessSwitchInput,
  HarnessSwitchMode,
  HarnessSwitchPlan,
} from './switch.ts'
export type {
  HarnessDescriptor,
  HarnessId,
  HarnessResolution,
  HarnessRule,
  ModelHarnessEntry,
  ResolveReason,
  ResolveRequest,
  ResolverOptions,
} from './types.ts'
