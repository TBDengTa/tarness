/**
 * Resolve which subagent provider serves one Team member.
 *
 * Team members used to be created straight against a subagent provider name.
 * A member that only declares a model can instead let the harness routes decide
 * which engine owns that model, then use the subagent provider registered under
 * the same name (`kimi`, `codex`, ...). A provider written by hand always wins,
 * so existing Team configurations keep working unchanged.
 *
 * @module @tarness/dsh-agent-team/member-provider
 */

import type { HarnessId } from '@tarness/dsh-harness'
import type { HarnessRoutes } from '@tarness/dsh-harness-routes'

/** Subagent provider used for members routed to the native loop. */
export const NATIVE_MEMBER_PROVIDER = 'spawn'

/** Engine declaration a Team member writes; only `model` is required. */
export interface TeamMemberEngineInput {
  /** Model id declared by the member (for example `kimi-k2`). */
  readonly model: string
  /** Explicit subagent provider; kept as written for backwards compatibility. */
  readonly provider?: string
  /** Optional LLM provider route name used by catalog rules. */
  readonly llmProvider?: string
  /** Optional session-level engine override. */
  readonly harness?: HarnessId
}

/** Resolved subagent provider for one Team member. */
export interface TeamMemberProviderResolution {
  /** Subagent provider name to start the member on. */
  readonly provider: string
  /** `explicit` when hand-written, `route` when derived from harness routing, `fallback` otherwise. */
  readonly source: 'explicit' | 'route' | 'fallback'
  /** Harness routing answered for the model, when the route produced the provider. */
  readonly harness?: HarnessId
  /** Whether a subagent provider with this name is registered right now. */
  readonly available: boolean
}

/** Lookups needed to resolve a member; all optional so callers degrade cleanly. */
export interface TeamMemberProviderDeps {
  /** Harness routing table; absent hosts keep the fallback provider. */
  readonly routes?: Pick<HarnessRoutes, 'resolve'>
  /** Whether a subagent provider is registered under a name. */
  readonly hasProvider?: (name: string) => boolean
  /** Fallback provider when no route names an engine; defaults to `spawn`. */
  readonly fallback?: string
}

/**
 * Resolve the subagent provider for one member declaration.
 * @param member - member engine declaration (model plus optional manual provider).
 * @param deps - routing table, provider lookup, and fallback name.
 * @returns the provider to start, plus where the choice came from.
 */
export function resolveTeamMemberProvider(
  member: TeamMemberEngineInput,
  deps: TeamMemberProviderDeps = {},
): TeamMemberProviderResolution {
  const hasProvider = deps.hasProvider ?? (() => true)
  const explicit = member.provider?.trim()
  if (explicit !== undefined && explicit.length > 0) {
    return { provider: explicit, source: 'explicit', available: hasProvider(explicit) }
  }
  const fallback = deps.fallback ?? NATIVE_MEMBER_PROVIDER
  const decision = deps.routes?.resolve({
    provider: member.llmProvider ?? '',
    model: member.model,
    ...(member.harness === undefined ? {} : { sessionHarness: member.harness }),
  })
  if (decision === undefined || decision.harness === 'native') {
    return {
      provider: fallback,
      source: 'fallback',
      ...(decision === undefined ? {} : { harness: decision.harness }),
      available: hasProvider(fallback),
    }
  }
  return {
    provider: decision.harness,
    source: 'route',
    harness: decision.harness,
    available: hasProvider(decision.harness),
  }
}
