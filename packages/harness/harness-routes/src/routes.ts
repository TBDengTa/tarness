/**
 * Routing service exposed as `ctx.harnessRoutes`.
 *
 * The service keeps three layers in one place: declarations added at runtime,
 * rules supplied by configuration, and the built-in brand rules. `resolve`
 * answers with both the selected harness and the one a caller can actually
 * start, so a missing engine degrades the session instead of failing it.
 *
 * @module @tarness/dsh-harness-routes/routes
 */

import { Service } from '@tarness/cordis'
import type { Context } from '@tarness/cordis'
import { DEFAULT_HARNESS, resolveHarness } from '@tarness/dsh-harness-resolver'
import type {} from '@tarness/dsh-harness'
import { DEFAULT_ROUTE_RULES } from './defaults.ts'
import type {
  HarnessId,
  HarnessRejection,
  HarnessRouteDecision,
  HarnessRouteOptions,
  HarnessRouteSnapshot,
  HarnessRule,
  HarnessSelection,
  HarnessSelectionOptions,
  ModelHarnessEntry,
  ResolveRequest,
} from './types.ts'

/** One declaration slot; the slot identity is what a disposer removes. */
interface Declaration {
  entry: ModelHarnessEntry
}

/** One rule slot, kept separate so a disposer removes exactly its own addition. */
interface RuleSlot {
  rule: HarnessRule
}

function ruleKey(rule: HarnessRule): string {
  return `${rule.provider ?? '*'}\u0000${rule.modelPrefix ?? '*'}\u0000${rule.harness}`
}

/**
 * Every spelling a rule must match.
 *
 * Model ids arrive in the case their gateway publishes, and vendors disagree:
 * `MiniMax-M2` from the official endpoint, `minimax-m2` from a relay. The
 * resolver compares prefixes exactly, so a rule carrying uppercase letters is
 * paired with its lowercase twin here instead of guessing inside the matcher.
 * @param rule - the configured rule.
 * @returns the rule plus a lowercase variant when they differ.
 */
function spellings(rule: HarnessRule): readonly HarnessRule[] {
  const prefix = rule.modelPrefix
  if (prefix === undefined) return [rule]
  const lower = prefix.toLowerCase()
  if (lower === prefix) return [rule]
  return [rule, { ...rule, modelPrefix: lower }]
}

/** Model-to-harness routing with availability-aware degradation. */
export class HarnessRoutes extends Service {
  private readonly declarations: Declaration[] = []
  private readonly userRules: RuleSlot[] = []
  private fallback: HarnessId

  /**
   * @param ctx - host context.
   * @param options - initial declarations, extra rules, and fallback harness.
   */
  constructor(ctx: Context, options: HarnessRouteOptions = {}) {
    super(ctx, 'harnessRoutes')
    this.fallback = options.fallback ?? DEFAULT_HARNESS
    for (const entry of options.catalog ?? []) this.declarations.push({ entry })
    for (const rule of options.rules ?? []) this.userRules.push({ rule })
  }

  /**
   * Declare that one model belongs to a harness.
   * @param entry - provider route, model id, harness, and optional aliases.
   * @returns an idempotent disposer that removes this exact declaration.
   */
  register(entry: ModelHarnessEntry): () => void {
    const declaration: Declaration = { entry }
    this.declarations.push(declaration)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      const index = this.declarations.indexOf(declaration)
      if (index >= 0) this.declarations.splice(index, 1)
    }
  }

  /**
   * Add a rule consulted before the built-in brand rules.
   * @param rule - provider name, model prefix, or both, plus its harness.
   * @returns an idempotent disposer that removes this exact rule.
   */
  addRule(rule: HarnessRule): () => void {
    const slot: RuleSlot = { rule }
    this.userRules.push(slot)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      const index = this.userRules.indexOf(slot)
      if (index >= 0) this.userRules.splice(index, 1)
    }
  }

  /**
   * Replace the harness used when nothing matches.
   * @param harness - fallback harness id.
   */
  setFallback(harness: HarnessId): void {
    this.fallback = harness
  }

  /**
   * Route one model selection.
   * @param request - provider route, model id, and any session override.
   * @returns the selected harness, the deciding layer, and the harness to start.
   */
  resolve(request: ResolveRequest): HarnessRouteDecision {
    const resolution = resolveHarness(request, {
      catalog: this.declarations.map(declaration => declaration.entry),
      rules: this.rules(),
      fallback: this.fallback,
    })
    if (this.ctx.harnesses.get(resolution.harness) !== undefined) {
      return { ...resolution, available: true, effective: resolution.harness }
    }
    const substitute = this.substitute()
    if (substitute === undefined) {
      return { ...resolution, available: false, effective: resolution.harness }
    }
    return { ...resolution, available: false, effective: substitute, degradedFrom: resolution.harness }
  }

  /**
   * Route one model selection and pick an engine that can actually serve it.
   *
   * `resolve()` answers where the model belongs and whether that engine is
   * installed. This answers the next question: of the engines that exist, which
   * one may drive this endpoint. Capability is supplied by the caller because it
   * comes from `harness-probe`, which performs network I/O; routing stays free of
   * I/O and simply consults the predicate.
   * @param request - provider route, model id, and any session override.
   * @param options - capability predicate and preferred engine order.
   * @returns the chosen engine, whether it is a degradation, and every rejection.
   */
  async select(request: ResolveRequest, options: HarnessSelectionOptions = {}): Promise<HarnessSelection> {
    const decision = this.resolve(request)
    const rejected: HarnessRejection[] = []

    for (const harness of this.selectionOrder(decision, options)) {
      if (this.ctx.harnesses.get(harness) === undefined) {
        rejected.push({ harness, reason: 'missing' })
        continue
      }
      if (options.canServe !== undefined && !(await options.canServe(harness))) {
        rejected.push({ harness, reason: 'incapable' })
        continue
      }
      return { decision, harness, degraded: harness !== decision.harness, rejected }
    }

    return { decision, degraded: true, rejected }
  }

  /**
   * Candidates in the order `select()` tries them.
   *
   * The routed answer and the static substitute come first, then the caller's
   * preference list (probe order), and only when a capability predicate exists
   * does every other registered engine follow - without one there is no evidence
   * that an unrelated engine can drive this model, so it is not offered.
   */
  private selectionOrder(decision: HarnessRouteDecision, options: HarnessSelectionOptions): readonly HarnessId[] {
    const ordered: HarnessId[] = []
    const seen = new Set<HarnessId>()
    const push = (harness: HarnessId): void => {
      if (seen.has(harness)) return
      seen.add(harness)
      ordered.push(harness)
    }

    push(decision.harness)
    push(decision.effective)
    for (const harness of options.prefer ?? []) push(harness)
    if (options.canServe !== undefined) {
      for (const provider of this.ctx.harnesses.list()) push(provider.id)
    }
    return ordered
  }

  /**
   * Every harness this routing table can produce.
   * @returns distinct ids in declaration, rule, then fallback order.
   */
  candidates(): readonly HarnessId[] {
    const ids = new Set<HarnessId>()
    for (const declaration of this.declarations) ids.add(declaration.entry.harness)
    for (const rule of this.rules()) ids.add(rule.harness)
    ids.add(this.fallback)
    return [...ids]
  }

  /** Read-only view of the routing table. */
  describe(): HarnessRouteSnapshot {
    return {
      catalog: this.declarations.map(declaration => declaration.entry),
      rules: this.rules(),
      fallback: this.fallback,
    }
  }

  /** User rules first, then the built-in rules, with duplicates dropped. */
  private rules(): readonly HarnessRule[] {
    const ordered: HarnessRule[] = []
    const seen = new Set<string>()
    const push = (rule: HarnessRule): void => {
      for (const expanded of spellings(rule)) {
        const key = ruleKey(expanded)
        if (seen.has(key)) continue
        seen.add(key)
        ordered.push(expanded)
      }
    }
    for (const slot of this.userRules) push(slot.rule)
    for (const rule of DEFAULT_ROUTE_RULES) push(rule)
    return ordered
  }

  /** A registered harness a session can fall back to, preferring the native loop. */
  private substitute(): HarnessId | undefined {
    for (const id of [DEFAULT_HARNESS, this.fallback]) {
      if (this.ctx.harnesses.get(id) !== undefined) return id
    }
    return undefined
  }
}
