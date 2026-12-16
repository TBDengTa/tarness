/**
 * Dispatch service exposed as `ctx.harnessDispatch`.
 *
 * This is the single place where a routing decision becomes a process. Callers
 * hand it the selection the user made; it either reports that the native loop
 * keeps the turn, or starts the engine session and hands back the live session.
 * Startup failures propagate, because a caller that asked for an engine needs
 * to know it did not get one.
 *
 * Availability is checked before starting: when routing reports that the
 * selected engine is not installed, dispatch stays on the native loop and
 * records what was missing, instead of asking the registry for an engine that
 * cannot exist.
 *
 * @module @tarness/dsh-harness-dispatch/dispatch
 */

import { Service } from '@tarness/cordis'
import type { Context } from '@tarness/cordis'
import { DEFAULT_HARNESS } from '@tarness/dsh-harness-resolver'
import type {} from '@tarness/dsh-harness'
import type { HarnessRoutes } from '@tarness/dsh-harness-routes'
import type { DispatchRequest, DispatchResult } from './types.ts'

/** Turns one model selection into the loop that owns the next turn. */
export class HarnessDispatch extends Service {
  constructor(ctx: Context) {
    super(ctx, 'harnessDispatch')
  }

  /**
   * Open the loop that serves one selection.
   * @param request - session identity, working directory, and the selected model.
   * @returns the native outcome, or an open engine session.
   * @throws When the selected engine is installed but fails to start.
   */
  async open(request: DispatchRequest): Promise<DispatchResult> {
    const decision = this.routes().resolve({
      provider: request.provider,
      model: request.model,
      ...request.harness === undefined ? {} : { sessionHarness: request.harness },
    })
    const degraded = decision.degradedFrom === undefined ? {} : { degradedFrom: decision.degradedFrom }

    if (!decision.available) {
      return {
        kind: 'native',
        reason: decision.reason,
        ...decision.harness === DEFAULT_HARNESS ? {} : { degradedFrom: decision.harness },
      }
    }
    if (decision.effective === DEFAULT_HARNESS) {
      return { kind: 'native', reason: decision.reason, ...degraded }
    }

    const session = await this.ctx.harnesses.start(decision.effective, {
      sessionId: request.sessionId,
      cwd: request.cwd,
      provider: request.provider,
      model: request.model,
      ...request.baseUrl === undefined ? {} : { baseUrl: request.baseUrl },
      ...request.apiKey === undefined ? {} : { apiKey: request.apiKey },
      ...request.env === undefined ? {} : { env: request.env },
      ...request.permission === undefined ? {} : { permission: request.permission },
    })
    return { kind: 'harness', harness: decision.effective, reason: decision.reason, session, ...degraded }
  }

  /** The routing service, required here because dispatch has nothing to decide without it. */
  private routes(): HarnessRoutes {
    const routes = this.ctx.harnessRoutes
    if (routes === undefined) throw new Error('dispatch requires the harness-routes plugin')
    return routes
  }
}
