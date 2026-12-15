/**
 * Endpoint capability probing.
 *
 * The probe is deliberately conservative: only a 2xx answer proves support,
 * 404/405 prove absence, and every other status is recorded as unknown and
 * treated as unsupported. Reporting a capability the gateway does not have
 * would route a model into an engine that fails on the first tool call.
 *
 * @module @tarness/dsh-harness-probe/probe
 */

import type { EndpointProbeResult, HarnessId, ProbeCapabilities, ProbeDeps, ProbeTarget } from './types.ts'

const DEFAULT_TIMEOUT_MS = 8_000

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/u, '')}${path}`
}

function authHeaders(target: ProbeTarget): Record<string, string> {
  return target.apiKey === undefined ? {} : { authorization: `Bearer ${target.apiKey}` }
}

type ProbeAnswer = 'supported' | 'absent' | 'unknown'

function classify(status: number): ProbeAnswer {
  if (status >= 200 && status < 300) return 'supported'
  if (status === 404 || status === 405) return 'absent'
  return 'unknown'
}

async function request(
  target: ProbeTarget,
  doFetch: typeof fetch,
  path: string,
  init: RequestInit,
): Promise<Response | undefined> {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, target.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  try {
    return await doFetch(joinUrl(target.baseUrl, path), { ...init, signal: controller.signal })
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

const TOOL_SCHEMA = [
  {
    type: 'function',
    function: {
      name: 'probe',
      description: 'Capability probe',
      parameters: { type: 'object', properties: {} },
    },
  },
]

/**
 * Measure what an endpoint actually serves.
 * @param target - gateway URL, credential, and probe model.
 * @param deps - optional fetch implementation.
 * @returns measured capabilities, recommended harnesses, and diagnostics.
 */
export async function probeEndpoint(
  target: ProbeTarget,
  deps: ProbeDeps = {},
): Promise<EndpointProbeResult> {
  const doFetch = deps.fetch ?? globalThis.fetch
  const diagnostics: string[] = []
  const capabilities: ProbeCapabilities = {
    models: false,
    chat: false,
    stream: false,
    tools: false,
    responses: false,
  }

  const modelsResponse = await request(target, doFetch, '/models', {
    method: 'GET',
    headers: authHeaders(target),
  })
  if (modelsResponse !== undefined) {
    const answer = classify(modelsResponse.status)
    capabilities.models = answer === 'supported'
    if (answer !== 'supported') diagnostics.push(`/models: ${String(modelsResponse.status)} (${answer})`)
  } else {
    diagnostics.push('/models: request failed')
  }

  if (target.model === undefined) {
    diagnostics.push('/chat/completions: skipped, no probe model configured')
  } else {
    const chatResponse = await request(target, doFetch, '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders(target) },
      body: JSON.stringify({
        model: target.model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 16,
        stream: true,
        tools: TOOL_SCHEMA,
      }),
    })
    if (chatResponse === undefined) {
      diagnostics.push('/chat/completions: request failed')
    } else {
      const answer = classify(chatResponse.status)
      capabilities.chat = answer === 'supported'
      if (answer !== 'supported') {
        diagnostics.push(`/chat/completions: ${String(chatResponse.status)} (${answer})`)
      } else {
        const contentType = chatResponse.headers.get('content-type') ?? ''
        capabilities.stream = contentType.includes('event-stream')
        capabilities.tools = true
        if (!capabilities.stream) diagnostics.push('/chat/completions: JSON response, no event stream')
      }
    }
  }

  const responsesResponse = await request(target, doFetch, '/responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders(target) },
    body: JSON.stringify({
      model: target.model ?? 'probe',
      input: 'ping',
      max_output_tokens: 16,
    }),
  })
  if (responsesResponse === undefined) {
    diagnostics.push('/responses: request failed')
  } else {
    const answer = classify(responsesResponse.status)
    capabilities.responses = answer === 'supported'
    if (answer !== 'supported') diagnostics.push(`/responses: ${String(responsesResponse.status)} (${answer})`)
  }

  return { capabilities, recommended: recommendHarnesses(capabilities), diagnostics }
}

/**
 * Rank the harnesses that can drive a measured endpoint.
 * @param capabilities - measured endpoint capabilities.
 * @returns harness identifiers, most capable first.
 */
export function recommendHarnesses(capabilities: ProbeCapabilities): readonly HarnessId[] {
  if (!capabilities.chat) return []

  const recommended: HarnessId[] = []
  if (capabilities.tools && capabilities.responses) recommended.push('codex')
  if (capabilities.tools) {
    recommended.push('kimi', 'minimax')
    recommended.push('opencode')
  }
  recommended.push('native')
  return recommended
}
