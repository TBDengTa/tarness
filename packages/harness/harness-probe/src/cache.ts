/**
 * Caching for endpoint probes, so a selection does not re-measure the gateway.
 *
 * Probing costs four round trips. `select()` may be called on every keystroke in
 * a model picker, and a relay that was measured two seconds ago has not changed
 * its mind. This module gives the probe a memory: one result per endpoint, model
 * and credential, valid for a TTL, with concurrent callers sharing one probe
 * instead of racing.
 *
 * The credential is part of the key because capabilities are a property of the
 * gateway **as seen with that key** - a relay can serve streaming on a paid key
 * and not on a free one. It is never stored: only a 32-bit fingerprint and the
 * key's length go into the cache key, so a snapshot of the cache says nothing
 * about the secret. That hash is for partitioning, not for security; it is not
 * meant to resist an attacker who already has the cache and wants the key back.
 *
 * @module @tarness/dsh-harness-probe/cache
 */

import { probeEndpoint } from './probe.ts'
import type { EndpointProbeResult, ProbeDeps, ProbeTarget } from './types.ts'

/** Default lifetime of a cached probe: long enough to cover one selection, short enough to notice a fix. */
export const DEFAULT_PROBE_TTL_MS = 5 * 60_000

/** Largest number of endpoints remembered before the oldest entry is dropped. */
export const DEFAULT_PROBE_CACHE_SIZE = 32

/** Knobs for {@link ProbeCache}. */
export interface ProbeCacheOptions {
  /** How long one result stays usable. Defaults to {@link DEFAULT_PROBE_TTL_MS}. */
  ttlMs?: number
  /** How many endpoints are remembered. Defaults to {@link DEFAULT_PROBE_CACHE_SIZE}. */
  maxEntries?: number
  /** Clock, injectable so expiry is tested without waiting. */
  now?: () => number
}

/** The three facts that make two probes interchangeable. */
export interface ProbeCacheKey {
  baseUrl: string
  model: string
  credential: string
}

/**
 * A short, stable digest of a credential.
 *
 * Deliberately not cryptographic: the cache only needs to tell two keys apart,
 * and a 32-bit FNV-1a plus the length is enough for a handful of credentials per
 * session. Two different secrets sharing a digest would share a cache entry,
 * which at worst costs one extra probe.
 *
 * @param secret - API key, or `''` when the endpoint takes none.
 * @returns hex digest and length, e.g. `1a2b3c4d:51`.
 */
export function credentialFingerprint(secret: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < secret.length; index += 1) {
    hash ^= secret.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `${hash.toString(16).padStart(8, '0')}:${secret.length}`
}

/**
 * The cache key for one target.
 *
 * `model` participates because the tool and stream probes are model-specific: a
 * gateway that streams for one model may refuse another.
 *
 * @param target - endpoint, credential and model.
 * @returns the three fields, with the credential already reduced to a digest.
 */
export function probeCacheKey(target: ProbeTarget): ProbeCacheKey {
  return {
    baseUrl: target.baseUrl.replace(/\/+$/u, ''),
    model: target.model ?? '',
    credential: credentialFingerprint(target.apiKey ?? ''),
  }
}

/**
 * Serialize a key into a map key.
 *
 * Fields are joined with NUL, which no URL or model id contains, so a base URL
 * ending in `/v1` and a model named `/v1` cannot collide.
 *
 * @param key - from {@link probeCacheKey}.
 * @returns one string.
 */
export function probeCacheId(key: ProbeCacheKey): string {
  return `${key.baseUrl}\u0000${key.model}\u0000${key.credential}`
}

interface ProbeCacheEntry {
  readonly result: EndpointProbeResult
  readonly expiresAt: number
}

/**
 * Probe results remembered per endpoint, bounded and expiring.
 *
 * Insertion order is the eviction order: a full cache drops its oldest entry
 * rather than the least recently used one, because the realistic workload (a
 * model picker cycling through a handful of relays) makes the two the same and
 * recency bookkeeping would be code without a customer.
 */
export class ProbeCache {
  readonly #ttlMs: number
  readonly #maxEntries: number
  readonly #now: () => number
  readonly #entries = new Map<string, ProbeCacheEntry>()

  constructor(options: ProbeCacheOptions = {}) {
    this.#ttlMs = options.ttlMs ?? DEFAULT_PROBE_TTL_MS
    this.#maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_PROBE_CACHE_SIZE)
    this.#now = options.now ?? Date.now
  }

  /** How many endpoints are currently remembered. */
  get size(): number {
    return this.#entries.size
  }

  /**
   * Read one entry, dropping it when it has expired.
   * @param target - endpoint, credential and model.
   * @returns the cached result, or `undefined` when there is none that is still valid.
   */
  get(target: ProbeTarget): EndpointProbeResult | undefined {
    const id = probeCacheId(probeCacheKey(target))
    const entry = this.#entries.get(id)
    if (entry === undefined) return undefined
    if (entry.expiresAt <= this.#now()) {
      this.#entries.delete(id)
      return undefined
    }
    return entry.result
  }

  /**
   * Remember one result, evicting the oldest entry when the cache is full.
   *
   * Re-setting an existing key keeps its original position rather than moving it
   * to the back: the entry it replaces is the same endpoint, so re-inserting
   * would only make eviction order depend on refresh timing.
   *
   * @param target - endpoint, credential and model.
   * @param result - what the probe measured.
   */
  set(target: ProbeTarget, result: EndpointProbeResult): void {
    const id = probeCacheId(probeCacheKey(target))
    if (!this.#entries.has(id) && this.#entries.size >= this.#maxEntries) {
      const oldest = this.#entries.keys().next()
      if (!oldest.done) this.#entries.delete(oldest.value)
    }
    this.#entries.set(id, { result, expiresAt: this.#now() + this.#ttlMs })
  }

  /**
   * Forget one endpoint.
   * @param target - endpoint, credential and model.
   * @returns whether an entry was removed.
   */
  delete(target: ProbeTarget): boolean {
    return this.#entries.delete(probeCacheId(probeCacheKey(target)))
  }

  /** Forget everything; used when settings change under a running session. */
  clear(): void {
    this.#entries.clear()
  }
}

/** Probes already running, per cache, keyed like the cache itself. */
const cacheInFlight = new WeakMap<ProbeCache, Map<string, Promise<EndpointProbeResult>>>()

/** Whether a probe came back with nothing at all. */
export function isCapabilityFree(result: EndpointProbeResult): boolean {
  const capabilities = result.capabilities
  return !capabilities.models && !capabilities.chat && !capabilities.stream && !capabilities.tools
    && !capabilities.responses
}

/** Knobs for {@link probeCached}. */
export interface ProbeCachedOptions {
  /**
   * Cache a probe that found no capability at all. Off by default: an endpoint
   * that answers nothing is far more likely to be down for a moment than to be
   * a gateway that refuses all four requests, and caching that verdict would
   * keep a recovered gateway unusable for the whole TTL. Turn it on when the
   * callers re-probe more often than they can afford.
   */
  cacheUnreachable?: boolean
}

/**
 * Probe one endpoint, reusing a fresh result and sharing an in-flight probe.
 *
 * Two callers that ask at the same moment get one probe and the same object
 * back; the second does not start a second round trip. `probeEndpoint` reports
 * an unreachable endpoint as five `false`s rather than throwing, so that verdict
 * is not cached by default - see {@link ProbeCachedOptions.cacheUnreachable}.
 *
 * @param cache - where results are remembered.
 * @param target - endpoint, credential and model.
 * @param deps - fetch injection, for tests.
 * @param options - whether a capability-free answer is worth remembering.
 * @returns the measured (or remembered) capabilities.
 */
export async function probeCached(
  cache: ProbeCache,
  target: ProbeTarget,
  deps: ProbeDeps = {},
  options: ProbeCachedOptions = {},
): Promise<EndpointProbeResult> {
  const remembered = cache.get(target)
  if (remembered !== undefined) return remembered

  const pending = cacheInFlight.get(cache)
  const key = probeCacheId(probeCacheKey(target))
  const running = pending?.get(key)
  if (running !== undefined) return running

  const promise = probeEndpoint(target, deps).then((result) => {
    if (options.cacheUnreachable === true || !isCapabilityFree(result)) cache.set(target, result)
    return result
  }).finally(() => {
    const map = cacheInFlight.get(cache)
    map?.delete(key)
    if (map !== undefined && map.size === 0) cacheInFlight.delete(cache)
  })

  const map = pending ?? new Map<string, Promise<EndpointProbeResult>>()
  cacheInFlight.set(cache, map)
  map.set(key, promise)
  return promise
}
