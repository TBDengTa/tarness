/**
 * Vocabulary for cross-engine handoff.
 *
 * A handoff exists because two agent loops do not share a history format. The
 * briefing is the only thing that crosses the boundary: it has to carry enough
 * for the receiving loop to continue, and little enough to fit the budget the
 * caller allows.
 *
 * @module @tarness/dsh-harness-handoff/types
 */

import type { HarnessId } from '@tarness/dsh-harness-resolver'

/** One message of the conversation being handed over. */
export interface HandoffMessage {
  /** Who produced the text. */
  role: 'user' | 'assistant' | 'tool'
  /** Text content; tool messages carry their result summary. */
  text: string
}

/** One side of the transition. */
export interface HandoffEndpoint {
  /** Engine that owns the conversation. */
  harness: HarnessId
  /** Conversation family; equal families never need a briefing. */
  family: string
  /** Model identifier the user selected. */
  model: string
}

/** Inputs of one handoff plan. */
export interface HandoffInput {
  /** Engine the conversation leaves. */
  from: HandoffEndpoint
  /** Engine the conversation continues on. */
  to: HandoffEndpoint
  /** Conversation so far, oldest first. */
  messages: readonly HandoffMessage[]
  /** What the conversation is trying to achieve; omitted means "continue the task". */
  objective?: string
  /** Token budget for the briefing; defaults to 2000. */
  budget?: number
  /** Token counter; defaults to one token per four characters. */
  countTokens?: (text: string) => number
}

/** The briefing one engine needs to continue another's conversation. */
export interface HandoffPlan {
  /** Whether a briefing is needed at all. */
  required: boolean
  /** Briefing text; empty when no briefing is needed. */
  text: string
  /** Messages the budget could not fit. */
  dropped: number
  /** Estimated tokens the briefing occupies. */
  tokens: number
  /** Whether the oldest retained message was cut short to fit. */
  truncated: boolean
}
