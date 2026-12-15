/**
 * Vocabulary for endpoint capability probing.
 *
 * A relay gateway rarely implements the full provider protocol. Before a
 * harness is selected, the probe measures which endpoints the gateway actually
 * serves, so a model is never routed to an engine that cannot drive it.
 *
 * @module @tarness/dsh-harness-probe/types
 */

/** Stable identifier of one harness registration, e.g. `native`, `kimi`, `codex`. */
export type HarnessId = string

/** Endpoint to measure. */
export interface ProbeTarget {
  /** Base URL of the OpenAI- or Anthropic-compatible gateway. */
  baseUrl: string
  /** Bearer credential; omitted when the endpoint does not require one. */
  apiKey?: string
  /** Model used for the capability requests; required for the tool and stream probes. */
  model?: string
  /** Per-request deadline in milliseconds; defaults to 8000. */
  timeoutMs?: number
}

/** Measured endpoint capabilities. */
export interface ProbeCapabilities {
  /** `GET /models` answers successfully. */
  models: boolean
  /** `POST /chat/completions` answers successfully. */
  chat: boolean
  /** A chat request with `stream: true` answers with an event stream. */
  stream: boolean
  /** A chat request carrying a `tools` array answers successfully. */
  tools: boolean
  /** `POST /responses` is served by the endpoint. */
  responses: boolean
}

/** Outcome of one probe run. */
export interface EndpointProbeResult {
  /** Measured capabilities. */
  capabilities: ProbeCapabilities
  /** Harnesses that can drive this endpoint, most capable first. */
  recommended: readonly HarnessId[]
  /** Human-readable reasons for missing capabilities; safe to log. */
  diagnostics: readonly string[]
}

/** Injection seam for tests and for callers that own their transport. */
export interface ProbeDeps {
  /** Fetch implementation; defaults to the global one. */
  fetch?: typeof fetch
}
