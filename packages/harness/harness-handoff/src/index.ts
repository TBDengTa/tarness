/**
 * Cross-engine handoff summaries.
 *
 * Switching model inside one family is a parameter change. Crossing families is
 * a new conversation, and the only thing that travels is this briefing: who
 * handed over to whom, what the conversation is trying to do, and the newest
 * part of what has happened.
 *
 * @module @tarness/dsh-harness-handoff
 */

export { DEFAULT_HANDOFF_BUDGET, planHandoff } from './handoff.ts'
export type {
  HandoffEndpoint,
  HandoffInput,
  HandoffMessage,
  HandoffPlan,
} from './types.ts'
