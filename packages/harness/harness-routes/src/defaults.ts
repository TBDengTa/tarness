/**
 * Built-in routing rules.
 *
 * These rules are the whole point of the feature: a user who adds a relay route
 * named `moonshot` and picks a model called `kimi-k2` is asking for the Kimi
 * engine, and should not have to say so a second time in a harness selector.
 *
 * Model prefixes are consulted before provider names because the model is what
 * the user actually chose. A relay route that mixes vendors under one name —
 * `relay` serving both `kimi-k2` and `gpt-5-codex` — routes each model to its
 * own engine, while a route named after one vendor still catches the models
 * whose ids carry no brand (`moonshot` + `mystery-large`).
 *
 * Nothing here selects an engine for a generic OpenAI-compatible model. The
 * native loop speaks that protocol well, and only ids belonging to a product
 * line with its own agent loop (`gpt-5-codex`, `claude-*`, `kimi-*`) are routed
 * away from it.
 *
 * @module @tarness/dsh-harness-routes/defaults
 */

import type { HarnessRule } from './types.ts'

/** Model-name prefixes that name their engine on their own. */
export const MODEL_PREFIX_RULES: readonly HarnessRule[] = [
  { modelPrefix: 'kimi', harness: 'kimi' },
  { modelPrefix: 'moonshot', harness: 'kimi' },
  { modelPrefix: 'MiniMax', harness: 'minimax' },
  { modelPrefix: 'gpt-5-codex', harness: 'codex' },
  { modelPrefix: 'codex', harness: 'codex' },
  { modelPrefix: 'claude', harness: 'claude' },
  { modelPrefix: 'opencode', harness: 'opencode' },
]

/** Provider routes named after the engine they exist for. */
export const PROVIDER_ROUTE_RULES: readonly HarnessRule[] = [
  { provider: 'kimi', harness: 'kimi' },
  { provider: 'moonshot', harness: 'kimi' },
  { provider: 'minimax', harness: 'minimax' },
  { provider: 'codex', harness: 'codex' },
  { provider: 'claude', harness: 'claude' },
  { provider: 'anthropic', harness: 'claude' },
  { provider: 'opencode', harness: 'opencode' },
]

/** Every built-in rule, in evaluation order. */
export const DEFAULT_ROUTE_RULES: readonly HarnessRule[] = [
  ...MODEL_PREFIX_RULES,
  ...PROVIDER_ROUTE_RULES,
]
