/**
 * Dispatch service exposed as `ctx.harnessDispatch`.
 *
 * This is the single place where a routing decision becomes a process. Callers
 * hand it the selection the user made; it either reports that the native loop
 * keeps the turn, or starts the engine session and hands back the live session.
 * Startup failures propagate, because a caller that asked for an engine needs
 * to know it did not get one.
 *
 * Selection is capability-aware when the caller supplies an endpoint: the
 * gateway is probed (through this service's {@link ProbeCache}, so one slow
 * answer is remembered for a few minutes) and the measured capabilities become
 * the `canServe` predicate and preferred order of `ctx.harnessRoutes.select()`.
 * An endpoint that answers nothing never blocks the session: selection falls
 * back to registration only, and every rejection the selection recorded rides
 * along on the result.
 *
 * @module @tarness/dsh-harness-dispatch/dispatch
 */

import { Service } from '@tarness/cordis'
import type { Context } from '@tarness/cordis'
import { DEFAULT_HARNESS } from '@tarness/dsh-harness-resolver'
import type {} from '@tarness/dsh-harness'
import { ProbeCache, probeCached } from '@tarness/dsh-harness-probe'
import type { EndpointProbeResult, ProbeDeps } from '@tarness/dsh-harness-probe'
import type { HarnessRoutes } from '@tarness/dsh-harness-routes'
import type { HarnessSelectionOptions } from '@tarness/dsh-harness-routes'
import type { DispatchProbeSummary, DispatchRequest, DispatchResult, HarnessDispatchStatus } from './types.ts'
import { harnessCanServeEndpoint, probeUnreachable } from './capability.ts'
import { pickDispatchDirectory, readSessionDirectoryFacts } from './cwd.ts'

/** Probe deadline per request; an unreachable gateway should fail fast, not stall a session. */
const PROBE_TIMEOUT_MS = 3_000

/** Construction options for {@link HarnessDispatch}. */
export interface HarnessDispatchOptions {
  /** Probe memory shared with callers or tests; dispatch owns a fresh one when omitted. */
  probeCache?: ProbeCache
  /** Fetch injection forwarded to the probe; tests pass a fake. */
  probeDeps?: ProbeDeps
}

/** Turns one model selection into the loop that owns the next turn. */
export class HarnessDispatch extends Service {
  /** Probe results this service remembers, exposed for diagnostics and tests. */
  readonly probeCache: ProbeCache
  private readonly probeDeps: ProbeDeps
  private readonly statuses = new Map<string, HarnessDispatchStatus>()

  constructor(ctx: Context, options: HarnessDispatchOptions = {}) {
    super(ctx, 'harnessDispatch')
    this.probeCache = options.probeCache ?? new ProbeCache()
    this.probeDeps = options.probeDeps ?? {}
  }

  /**
   * Latest dispatch outcome for one session.
   * @param sessionId - caller-owned session identity.
   * @returns the recorded status, or undefined before the first dispatch.
   */
  status(sessionId: string): HarnessDispatchStatus | undefined {
    return this.statuses.get(sessionId)
  }

  /**
   * Measure one endpoint through the shared cache.
   * @param request - selected provider, model, and endpoint facts.
   * @returns the probe result, or undefined when the request names no endpoint.
   */
  async probe(request: Pick<DispatchRequest, 'baseUrl' | 'apiKey' | 'model'>): Promise<EndpointProbeResult | undefined> {
    if (request.baseUrl === undefined) return undefined
    return probeCached(this.probeCache, {
      baseUrl: request.baseUrl,
      ...request.apiKey === undefined ? {} : { apiKey: request.apiKey },
      model: request.model,
      timeoutMs: PROBE_TIMEOUT_MS,
    }, this.probeDeps)
  }

  /**
   * Open the loop that serves one selection.
   * @param request - session identity, working directory, and the selected model.
   * @returns the native outcome, or an open engine session.
   * @throws When the selected engine is installed but fails to start.
   */
  async open(request: DispatchRequest): Promise<DispatchResult> {
    const routes = this.routes()
    const resolution = {
      provider: request.provider,
      model: request.model,
      ...request.harness === undefined ? {} : { sessionHarness: request.harness },
    }
    // The probe only matters when the routing layers name an engine other than
    // the native loop: native always serves, so measuring the gateway for a
    // model that stays on it would spend round trips on nothing.
    const routed = routes.resolve(resolution)
    const probe = routed.harness === DEFAULT_HARNESS ? undefined : await this.probe(request)
    const unreachable = probe !== undefined && probeUnreachable(probe.capabilities)
    const options: HarnessSelectionOptions = probe === undefined || unreachable
      ? {}
      : {
        canServe: harness => harnessCanServeEndpoint(harness, probe.capabilities),
        prefer: probe.recommended,
      }
    const selection = await routes.select(resolution, options)
    const decision = selection.decision
    const chosen = selection.harness
    const effective = chosen ?? DEFAULT_HARNESS
    const summary: DispatchProbeSummary | undefined = probe === undefined
      ? undefined
      : {
        capabilities: { ...probe.capabilities },
        recommended: [...probe.recommended],
        diagnostics: [...probe.diagnostics],
        unreachable,
      }
    // What was turned down only explains something when the turn did not end
    // up on the engine routing named: a plain native outcome with nothing
    // registered is not a degradation.
    const degraded = effective === decision.harness ? {} : { degradedFrom: decision.harness }
    const extra = {
      ...summary === undefined ? {} : { probe: summary },
      ...effective !== decision.harness && selection.rejected.length > 0
        ? { rejected: [...selection.rejected] }
        : {},
    }

    const status: HarnessDispatchStatus = {
      at: Date.now(),
      harness: effective,
      requested: decision.harness,
      reason: decision.reason,
      ...degraded,
      ...extra,
    }
    this.statuses.set(request.sessionId, status)

    if (chosen === undefined || chosen === DEFAULT_HARNESS) {
      return {
        kind: 'native',
        reason: decision.reason,
        ...degraded,
        ...extra,
      }
    }

    const directory = request.cwd === undefined
      ? pickDispatchDirectory(readSessionDirectoryFacts(this.ctx, request.sessionId), process.cwd())
      : undefined
    const cwd = request.cwd ?? directory?.cwd ?? process.cwd()
    const session = await this.ctx.harnesses.start(chosen, {
      sessionId: request.sessionId,
      cwd,
      provider: request.provider,
      model: request.model,
      ...request.baseUrl === undefined ? {} : { baseUrl: request.baseUrl },
      ...request.apiKey === undefined ? {} : { apiKey: request.apiKey },
      ...request.env === undefined ? {} : { env: request.env },
      ...request.permission === undefined ? {} : { permission: request.permission },
    })
    const environment = request.environment ?? directory?.environment
    return {
      kind: 'harness',
      harness: chosen,
      reason: decision.reason,
      session,
      ...degraded,
      ...extra,
      ...(environment === undefined ? {} : { environment }),
    }
  }

  /** The routing service, required here because dispatch has nothing to decide without it. */
  private routes(): HarnessRoutes {
    const routes = this.ctx.get('harnessRoutes')
    if (routes === undefined) throw new Error('dispatch requires the harness-routes plugin')
    return routes
  }
}
