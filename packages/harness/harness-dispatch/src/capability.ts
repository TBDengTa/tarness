/**
 * Which harness can drive a measured endpoint.
 *
 * The probe measures wire capabilities, not engines: it knows whether an
 * endpoint streams tool-calling chat completions and whether it serves the
 * Responses API. This module maps those facts onto the harness ids dispatch
 * knows, so a relay that refuses tools is never handed to an engine that
 * depends on them.
 *
 * @module @tarness/dsh-harness-dispatch/capability
 */

import type { HarnessId } from '@tarness/dsh-harness'
import type { ProbeCapabilities } from '@tarness/dsh-harness-probe'

/**
 * Whether one engine can serve a model through a measured endpoint.
 *
 * `native` is always able to serve: the native loop reaches the endpoint
 * through the configured LLM adapter, whose own request path is the authority
 * on what works, and keeping it always-true makes it the floor of every
 * selection. `codex` needs the Responses API (its app-server speaks that
 * protocol); every other engine reads Chat Completions with tool calls.
 *
 * @param harness - candidate engine id.
 * @param capabilities - what the probe measured.
 * @returns true when the engine may drive this endpoint.
 */
export function harnessCanServeEndpoint(harness: HarnessId, capabilities: ProbeCapabilities): boolean {
  if (harness === 'native') return true
  if (harness === 'codex') return capabilities.responses && capabilities.tools
  return capabilities.chat && capabilities.tools
}

/**
 * Whether a probe could not measure anything at all.
 *
 * `probeEndpoint` reports an unreachable endpoint as every capability false
 * rather than throwing. That verdict says the measurement failed, not that the
 * gateway can drive nothing, so dispatch skips capability filtering instead of
 * rejecting every engine.
 *
 * @param capabilities - what the probe returned.
 * @returns true when no capability was measured.
 */
export function probeUnreachable(capabilities: ProbeCapabilities): boolean {
  return !capabilities.models && !capabilities.chat && !capabilities.stream
    && !capabilities.tools && !capabilities.responses
}
