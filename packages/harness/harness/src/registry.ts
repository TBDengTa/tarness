/**
 * Named-provider registry for agent harnesses.
 *
 * Registration is synchronous and publication is the map insertion plus the
 * `harness/registered` notification; the returned disposer removes exactly the
 * provider it registered, so a stale teardown never unregisters a replacement
 * that reused the same id. Starting a session validates the declared
 * capabilities first, which keeps every refusal at the registry boundary
 * instead of surfacing mid-turn.
 *
 * Only the flags a request can contradict are enforced. `permission` and `resume`
 * are decided by fields the caller sets, so a mismatch is refused before any child
 * process exists. `modelOverride` is not enforced: `model` is mandatory on every
 * request, so refusing a fixed-model engine would make `modelOverride: false` mean
 * "never startable" rather than "answers with its own default". The flag stays a
 * declaration callers read when they pick an engine.
 *
 * @module @tarness/dsh-harness/registry
 */

import { Service } from '@tarness/cordis'
import type { Context } from '@tarness/cordis'
import { HarnessError } from './error.ts'
import type {
  HarnessId,
  HarnessProvider,
  HarnessSession,
  HarnessStartRequest,
} from './types.ts'

/** Registry exposed as `ctx.harnesses`. */
export class HarnessRegistry extends Service {
  private readonly providers = new Map<HarnessId, HarnessProvider>()

  constructor(ctx: Context) {
    super(ctx, 'harnesses')
  }

  /**
   * Publish one provider under its declared id.
   * @param provider - the engine to register.
   * @returns an idempotent disposer that removes this exact registration.
   */
  register(provider: HarnessProvider): () => void {
    if (this.providers.has(provider.id)) {
      throw new HarnessError(`harness "${provider.id}" is already registered`, 'duplicate-harness')
    }
    this.providers.set(provider.id, provider)
    this.ctx.emit('harness/registered', provider)

    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      if (this.providers.get(provider.id) !== provider) return
      this.providers.delete(provider.id)
      this.ctx.emit('harness/removed', provider.id)
    }
  }

  /**
   * Resolve one provider by id.
   * @param id - registration name.
   * @returns the provider, or undefined when nothing is registered under that id.
   */
  get(id: HarnessId): HarnessProvider | undefined {
    return this.providers.get(id)
  }

  /** Every registered provider, in registration order. */
  list(): readonly HarnessProvider[] {
    return [...this.providers.values()]
  }

  /**
   * Group registered ids by conversation family.
   * @returns family name to member ids, in registration order.
   */
  families(): ReadonlyMap<string, readonly HarnessId[]> {
    const grouped = new Map<string, HarnessId[]>()
    for (const provider of this.providers.values()) {
      const members = grouped.get(provider.family)
      if (members === undefined) grouped.set(provider.family, [provider.id])
      else members.push(provider.id)
    }
    return grouped
  }

  /**
   * Start a session on a named provider after validating its declared capabilities.
   * @param id - provider registration name.
   * @param request - session identity, model routing, and credentials.
   * @returns the live session owned by the caller.
   * @throws HarnessError when the id is unknown or the request needs an undeclared capability.
   */
  async start(id: HarnessId, request: HarnessStartRequest): Promise<HarnessSession> {
    const provider = this.providers.get(id)
    if (provider === undefined) {
      throw new HarnessError(`harness "${id}" is not registered`, 'unknown-harness')
    }
    if (request.permission === 'ask' && provider.capabilities.permission === 'none') {
      throw new HarnessError(
        `harness "${id}" cannot raise interactive permission requests`,
        'unsupported-capability',
      )
    }
    if (request.resumeSessionId !== undefined && !provider.capabilities.resume) {
      throw new HarnessError(
        `harness "${id}" cannot resume an existing conversation`,
        'unsupported-capability',
      )
    }
    return provider.start(request)
  }
}
