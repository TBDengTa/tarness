/**
 * Endpoint capability probing for harness selection.
 *
 * A model may be reachable while the gateway serves only a subset of the
 * provider protocol. This package measures the subset first: model listing,
 * chat completions, streaming, tool calls, and the Responses API. The result
 * decides which engines are eligible, so a relay gateway is never routed into
 * an engine that fails on its first tool call.
 *
 * @module @tarness/dsh-harness-probe
 */

export { probeEndpoint, recommendHarnesses } from './probe.ts'
export {
  DEFAULT_PROBE_CACHE_SIZE,
  DEFAULT_PROBE_TTL_MS,
  ProbeCache,
  credentialFingerprint,
  isCapabilityFree,
  probeCacheId,
  probeCacheKey,
  probeCached,
} from './cache.ts'
export type { ProbeCacheKey, ProbeCacheOptions, ProbeCachedOptions } from './cache.ts'
export type {
  EndpointProbeResult,
  HarnessId,
  ProbeCapabilities,
  ProbeDeps,
  ProbeTarget,
} from './types.ts'
