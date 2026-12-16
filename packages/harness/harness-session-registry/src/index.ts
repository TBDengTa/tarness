/**
 * Session-scoped engine bindings.
 *
 * A model selection only means something inside one conversation: the user
 * picks Kimi in this chat, and a new chat may still be native. This service
 * owns that scope — one binding per session id, reused while the model is
 * unchanged, rebuilt when the engine changes, and disposed when the session
 * ends.
 *
 * @module @tarness/dsh-harness-session-registry
 */

import { Service } from '@tarness/cordis'
import type { Context } from '@tarness/cordis'
import { HarnessError } from '@tarness/dsh-harness'
import type { HarnessId, HarnessSession, HarnessStartRequest } from '@tarness/dsh-harness'
import { planHarnessSwitch } from '@tarness/dsh-harness-resolver'
import type { HarnessSwitchPlan } from '@tarness/dsh-harness-resolver'

/** One request to bind a session to the engine that serves its model. */
export interface HarnessBindInput extends HarnessStartRequest {
  /** Harness the router selected for this model. */
  readonly harness: HarnessId
}

/** One live engine conversation owned by this service. */
export interface HarnessBinding {
  /** Caller-owned session identity the binding belongs to. */
  readonly sessionId: string
  /** Engine currently serving the session. */
  readonly harness: HarnessId
  /** Model the engine was last told to use. */
  readonly model: string
  /** Live engine conversation. */
  readonly session: HarnessSession
  /** The request that created this binding, minus later model updates. */
  readonly request: HarnessBindInput
  /** Wall-clock time of the first bind, for status surfaces. */
  readonly boundAt: number
}

/** Outcome of one `bind` call. */
export interface HarnessBindResult {
  /** Binding that now serves the session. */
  readonly binding: HarnessBinding
  /** Transition the call required; `none` on the first bind and on reuse. */
  readonly plan: HarnessSwitchPlan
  /** True when an existing session served the call without restarting. */
  readonly reused: boolean
}

/** One recorded change to a session's engine binding, kept for traceability. */
export interface HarnessSwitchRecord {
  /** Caller-owned session identity. */
  readonly sessionId: string
  /** Wall-clock time of the transition, in epoch milliseconds. */
  readonly at: number
  /** What changed: first bind, cross-engine switch, in-place model change, or release. */
  readonly kind: 'bind' | 'switch' | 'model' | 'release'
  /** Engine serving the session after the change; for `release`, the engine that was released. */
  readonly harness: HarnessId
  /** Engine that served before a `switch`. */
  readonly previousHarness?: HarnessId
  /** Model in effect after the change; absent for `release`. */
  readonly model?: string
  /** Model in effect before a `model` change. */
  readonly previousModel?: string
}

/** Most recent transitions kept per session; older entries drop off from the front. */
const HISTORY_LIMIT = 50

/** Session-scoped engine bindings, exposed as `ctx.harnessSessions`. */
export class HarnessSessionRegistry extends Service {
  private readonly bindings = new Map<string, HarnessBinding>()
  private readonly inFlight = new Map<string, Promise<HarnessBindResult>>()
  /** Per-session transitions, oldest first; retained across release so closed conversations stay traceable. */
  private readonly histories = new Map<string, HarnessSwitchRecord[]>()

  constructor(ctx: Context) {
    super(ctx, 'harnessSessions')
  }

  /**
   * Bind one session to the engine that serves its model.
   *
   * The call is idempotent for an unchanged model, rewrites nothing when the
   * engine accepts a model override, and restarts the engine when the model or
   * the harness changes. Concurrent calls for one session are serialized so a
   * double click never spawns two engine processes.
   *
   * @param input - session identity, target engine, and engine start fields.
   * @returns the live binding plus the transition it required.
   */
  async bind(input: HarnessBindInput): Promise<HarnessBindResult> {
    const running = this.inFlight.get(input.sessionId)
    if (running !== undefined) {
      await running.catch(() => undefined)
      const settled = this.bindings.get(input.sessionId)
      if (settled !== undefined && settled.harness === input.harness && settled.model === input.model) {
        return { binding: settled, plan: this.plan(undefined, input.harness), reused: true }
      }
    }

    const task = this.establish(input)
    this.inFlight.set(input.sessionId, task)
    try {
      return await task
    } finally {
      if (this.inFlight.get(input.sessionId) === task) this.inFlight.delete(input.sessionId)
    }
  }

  /**
   * Current binding of one session.
   * @param sessionId - caller-owned session identity.
   * @returns the binding, or undefined when the session runs natively.
   */
  get(sessionId: string): HarnessBinding | undefined {
    return this.bindings.get(sessionId)
  }

  /**
   * Every live binding, in bind order.
   * @returns a snapshot for status surfaces such as a workbench badge.
   */
  list(): readonly HarnessBinding[] {
    return [...this.bindings.values()]
  }

  /**
   * Recorded engine transitions of one session, oldest first: first bind,
   * cross-engine switches, in-place model changes, and releases.
   * @param sessionId - caller-owned session identity.
   * @returns a detached copy; empty when the session never bound.
   */
  history(sessionId: string): readonly HarnessSwitchRecord[] {
    return [...(this.histories.get(sessionId) ?? [])]
  }

  /** Append one transition, keeping the newest {@link HISTORY_LIMIT} per session. */
  private record(entry: HarnessSwitchRecord): void {
    const list = this.histories.get(entry.sessionId) ?? []
    list.push(entry)
    if (list.length > HISTORY_LIMIT) list.splice(0, list.length - HISTORY_LIMIT)
    this.histories.set(entry.sessionId, list)
  }

  /**
   * Release one session's engine.
   *
   * Safe to call twice and safe to call for a session that never bound. A
   * failing `dispose` is the engine's own problem: the binding is gone either
   * way, so the session cannot keep using a half-dead process.
   *
   * @param sessionId - caller-owned session identity.
   */
  async release(sessionId: string): Promise<void> {
    const binding = this.bindings.get(sessionId)
    if (binding === undefined) return
    this.bindings.delete(sessionId)
    try {
      await binding.session.dispose()
    } finally {
      this.record({ sessionId, at: Date.now(), kind: 'release', harness: binding.harness })
      this.ctx.emit('harness/released', sessionId, binding.harness)
    }
  }

  /**
   * Release every binding. Called when the owning plugin unloads.
   */
  async releaseAll(): Promise<void> {
    for (const sessionId of [...this.bindings.keys()]) await this.release(sessionId)
  }

  private plan(current: HarnessId | undefined, next: HarnessId): HarnessSwitchPlan {
    const familyOf = (id: HarnessId) => this.ctx.harnesses.get(id)?.family
    if (current === undefined) return planHarnessSwitch({ next, familyOf })
    return planHarnessSwitch({ current, next, familyOf })
  }

  private async establish(input: HarnessBindInput): Promise<HarnessBindResult> {
    const provider = this.ctx.harnesses.get(input.harness)
    if (provider === undefined) {
      throw new HarnessError(`harness "${input.harness}" is not registered`, 'unknown-harness')
    }

    const existing = this.bindings.get(input.sessionId)
    const plan = this.plan(existing?.harness, input.harness)

    if (existing !== undefined) {
      const sameEngine = existing.harness === input.harness
      if (sameEngine && existing.model === input.model) {
        return { binding: existing, plan, reused: true }
      }
      if (sameEngine && provider.capabilities.modelOverride) {
        const binding: HarnessBinding = { ...existing, model: input.model, request: input }
        this.bindings.set(input.sessionId, binding)
        this.record({
          sessionId: input.sessionId,
          at: Date.now(),
          kind: 'model',
          harness: existing.harness,
          model: input.model,
          previousModel: existing.model,
        })
        this.ctx.emit('harness/rebound', input.sessionId, existing.harness, existing.model, input.model)
        return { binding, plan, reused: true }
      }
      await this.release(input.sessionId)
    }

    const session = await provider.start(input)
    const binding: HarnessBinding = {
      sessionId: input.sessionId,
      harness: input.harness,
      model: input.model,
      session,
      request: input,
      boundAt: Date.now(),
    }
    this.bindings.set(input.sessionId, binding)
    if (existing === undefined) {
      this.record({
        sessionId: input.sessionId,
        at: binding.boundAt,
        kind: 'bind',
        harness: input.harness,
        model: input.model,
      })
    } else {
      // A restart for another engine: this is the cross-engine switch a
      // later reader (workbench, diagnostics) needs to explain what happened.
      this.record({
        sessionId: input.sessionId,
        at: binding.boundAt,
        kind: 'switch',
        harness: input.harness,
        previousHarness: existing.harness,
        model: input.model,
      })
    }
    this.ctx.emit('harness/bound', input.sessionId, input.harness, input.model)
    return { binding, plan, reused: false }
  }
}

declare module '@tarness/cordis' {
  interface Context {
    harnessSessions: HarnessSessionRegistry
  }

  interface Events {
    /**
     * A session acquired an engine.
     * @param sessionId - the bound session.
     * @param harness - engine now serving it.
     * @param model - model the engine was told to use.
     * @mode emit
     */
    'harness/bound'(sessionId: string, harness: string, model: string): void
    /**
     * A bound session kept its engine but changed model in place.
     * @param sessionId - the bound session.
     * @param harness - engine that accepted the override.
     * @param previousModel - model the engine used before the call.
     * @param model - model the engine now uses.
     * @mode emit
     */
    'harness/rebound'(sessionId: string, harness: string, previousModel: string, model: string): void
    /**
     * A session gave its engine back.
     * @param sessionId - the released session.
     * @param harness - engine that was serving it.
     * @mode emit
     */
    'harness/released'(sessionId: string, harness: string): void
  }
}

export default HarnessSessionRegistry
