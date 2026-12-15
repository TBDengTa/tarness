/**
 * Model-to-harness resolution.
 *
 * Resolution is a pure function of the selected model, the declared catalog,
 * the ordered rules, and an optional session override. It never performs I/O
 * and never mutates the request, so callers can evaluate it on every step and
 * compare the answer to the bound harness.
 *
 * @module @tarness/dsh-harness-resolver/resolver
 */

import type {
  HarnessResolution,
  ModelHarnessEntry,
  ResolveRequest,
  ResolverOptions,
} from './types.ts'

/** Harness used when the catalog, the rules, and the override all miss. */
export const DEFAULT_HARNESS = 'native'

function matchesEntry(entry: ModelHarnessEntry, provider: string, model: string): boolean {
  if (entry.provider !== provider) return false
  if (entry.model === model) return true
  return entry.aliases?.includes(model) === true
}

function matchesRule(rule: { provider?: string; modelPrefix?: string }, provider: string, model: string): boolean {
  if (rule.provider !== undefined && rule.provider !== provider) return false
  if (rule.modelPrefix !== undefined && !model.startsWith(rule.modelPrefix)) return false
  return true
}

/**
 * Resolve the harness that owns one model selection.
 * @param request - the selected provider and model, plus any session override.
 * @param options - declared catalog, ordered rules, and fallback harness.
 * @returns the owning harness and the layer that decided it.
 */
export function resolveHarness(request: ResolveRequest, options: ResolverOptions = {}): HarnessResolution {
  if (request.sessionHarness !== undefined && request.sessionHarness.length > 0) {
    return { harness: request.sessionHarness, reason: 'override' }
  }

  for (const entry of options.catalog ?? []) {
    if (matchesEntry(entry, request.provider, request.model)) {
      return { harness: entry.harness, reason: 'catalog' }
    }
  }

  for (const rule of options.rules ?? []) {
    if (matchesRule(rule, request.provider, request.model)) {
      return { harness: rule.harness, reason: 'rule' }
    }
  }

  return { harness: options.fallback ?? DEFAULT_HARNESS, reason: 'fallback' }
}
