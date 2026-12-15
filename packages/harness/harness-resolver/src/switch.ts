/**
 * Switch planning between harnesses.
 *
 * Changing the model does not always mean changing the conversation format.
 * Models in one harness family share tools and history, so the switch can land
 * on the next step; crossing families has to wait for the turn boundary and
 * carry a handoff summary, because the two histories are not interchangeable.
 *
 * @module @tarness/dsh-harness-resolver/switch
 */

import type { HarnessId } from './types.ts'

/** How much work a switch requires. */
export type HarnessSwitchMode = 'none' | 'param-only' | 'handoff'

/** When a switch may take effect. */
export type HarnessSwitchBoundary = 'immediate' | 'next-step' | 'turn-end'

/** Planned transition from the bound harness to the desired one. */
export interface HarnessSwitchPlan {
  /** Cost class of the transition. */
  mode: HarnessSwitchMode
  /** Earliest safe boundary for the transition. */
  at: HarnessSwitchBoundary
  /** Harness currently bound to the session, when one exists. */
  from?: HarnessId
  /** Harness that should serve the next request. */
  to: HarnessId
}

/** Inputs of one switch plan. */
export interface HarnessSwitchInput {
  /** Harness currently bound to the session; omitted before the first bind. */
  current?: HarnessId
  /** Harness the latest resolution selected. */
  next: HarnessId
  /** Family lookup; returns undefined for an unregistered harness. */
  familyOf: (harness: HarnessId) => string | undefined
}

/**
 * Plan the transition to a newly resolved harness.
 * @param input - current binding, next harness, and the family lookup.
 * @returns the switch mode, its earliest boundary, and both endpoints.
 */
export function planHarnessSwitch(input: HarnessSwitchInput): HarnessSwitchPlan {
  const { current, next, familyOf } = input

  if (current === undefined) {
    return { mode: 'none', at: 'immediate', to: next }
  }
  if (current === next) {
    return { mode: 'none', at: 'immediate', from: current, to: next }
  }

  const currentFamily = familyOf(current)
  const nextFamily = familyOf(next)
  const sameFamily = currentFamily !== undefined && currentFamily === nextFamily

  if (sameFamily) {
    return { mode: 'param-only', at: 'next-step', from: current, to: next }
  }
  return { mode: 'handoff', at: 'turn-end', from: current, to: next }
}
