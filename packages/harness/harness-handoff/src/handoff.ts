/**
 * Cross-engine handoff planning.
 *
 * The plan is a pure function: the same conversation and budget always produce
 * the same briefing. Budget trimming takes the newest messages first, because a
 * receiving loop needs the current request more than it needs the beginning,
 * then restores chronological order so the briefing reads like a conversation.
 *
 * @module @tarness/dsh-harness-handoff/handoff
 */

import type { HandoffInput, HandoffMessage, HandoffPlan } from './types.ts'

/** Token budget used when the caller names none. */
export const DEFAULT_HANDOFF_BUDGET = 2000

/** One token per four characters, the usual English-and-code approximation. */
function estimate(text: string): number {
  return Math.ceil(text.length / 4)
}

/** The fixed part of the briefing: endpoints, objective, and the continuation rule. */
function preface(input: HandoffInput): string {
  return [
    `# Handoff: ${input.from.harness} → ${input.to.harness}`,
    '',
    'You are continuing a conversation that started on another agent loop.',
    `- From: ${input.from.harness} (${input.from.family}), model ${input.from.model}`,
    `- To: ${input.to.harness} (${input.to.family}), model ${input.to.model}`,
    '',
    '## Objective',
    input.objective ?? "Continue the user's task from where it stopped.",
    '',
    '## How to continue',
    'Pick up from the last request. Do not repeat completed work; re-read any file you need instead of trusting this summary.',
    '',
  ].join('\n')
}

/** Messages as a numbered transcript, oldest first. */
function transcript(messages: readonly HandoffMessage[]): string {
  const lines = messages.map((message, index) => `${index + 1}. [${message.role}] ${message.text}`)
  return ['## Conversation so far', ...lines].join('\n')
}

/** What the briefing spends before any message is included. */
function fixedCost(input: HandoffInput, count: (text: string) => number): number {
  return count(preface(input)) + count('## Conversation so far')
}

/**
 * Plan the briefing one engine needs to continue another's conversation.
 * @param input - endpoints, conversation, objective, budget, and token counter.
 * @returns the briefing, what the budget dropped, and its estimated size.
 */
export function planHandoff(input: HandoffInput): HandoffPlan {
  if (input.from.family === input.to.family) {
    return { required: false, text: '', dropped: 0, tokens: 0, truncated: false }
  }

  const count = input.countTokens ?? estimate
  const budget = input.budget ?? DEFAULT_HANDOFF_BUDGET
  const head = preface(input)
  let remaining = budget - fixedCost(input, count)

  const kept: HandoffMessage[] = []
  let dropped = 0
  let truncated = false
  for (let index = input.messages.length - 1; index >= 0; index--) {
    const message = input.messages[index]
    if (message === undefined) continue
    const cost = count(`${kept.length + 1}. [${message.role}] ${message.text}`) + 1
    if (cost <= remaining) {
      kept.unshift(message)
      remaining -= cost
      continue
    }
    if (kept.length === 0 && remaining > 0) {
      const room = Math.max(0, remaining * 4 - 24)
      if (room > 0) {
        kept.unshift({ role: message.role, text: `${message.text.slice(0, room)}…` })
        truncated = true
        remaining = 0
        dropped += index
        break
      }
    }
    dropped += index + 1
    break
  }

  const body = kept.length === 0 ? '' : `\n${transcript(kept)}`
  const text = `${head}${body}`
  return {
    required: true,
    text,
    dropped,
    tokens: count(text),
    truncated,
  }
}
