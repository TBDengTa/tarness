import { describe, expect, it } from 'vitest'
import { probeEndpoint, recommendHarnesses } from '../src/index.ts'
import type { ProbeCapabilities } from '../src/index.ts'

function response(status: number, contentType = 'application/json'): Response {
  return new Response(status >= 200 && status < 300 ? '{}' : 'error', {
    status,
    headers: { 'content-type': contentType },
  })
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

describe('probeEndpoint', () => {
  it('marks a full gateway as five-capability and offers codex first', async () => {
    const calls: string[] = []
    const doFetch = async (input: string | URL | Request): Promise<Response> => {
      const url = requestUrl(input)
      calls.push(url)
      if (url.endsWith('/models')) return response(200)
      if (url.endsWith('/chat/completions')) return response(200, 'text/event-stream')
      if (url.endsWith('/responses')) return response(200)
      return response(404)
    }

    const result = await probeEndpoint(
      { baseUrl: 'https://relay.example.com/v1/', apiKey: 'sk-test', model: 'gpt-5-codex' },
      { fetch: doFetch },
    )

    expect(result.capabilities).toEqual({
      models: true,
      chat: true,
      stream: true,
      tools: true,
      responses: true,
    })
    expect(result.recommended[0]).toBe('codex')
    expect(result.diagnostics).toEqual([])
    expect(calls).toEqual([
      'https://relay.example.com/v1/models',
      'https://relay.example.com/v1/chat/completions',
      'https://relay.example.com/v1/responses',
    ])
  })

  it('drops codex when the gateway has no Responses API', async () => {
    const doFetch = async (input: string | URL | Request): Promise<Response> => {
      const url = requestUrl(input)
      if (url.endsWith('/models')) return response(200)
      if (url.endsWith('/chat/completions')) return response(200, 'text/event-stream')
      return response(404)
    }

    const result = await probeEndpoint(
      { baseUrl: 'https://relay.example.com/v1', model: 'kimi-k2' },
      { fetch: doFetch },
    )

    expect(result.capabilities.responses).toBe(false)
    expect(result.recommended).not.toContain('codex')
    expect(result.recommended).toContain('opencode')
    expect(result.diagnostics).toContain('/responses: 404 (absent)')
  })

  it('records an unknown status as unsupported', async () => {
    const doFetch = async (input: string | URL | Request): Promise<Response> => {
      const url = requestUrl(input)
      if (url.endsWith('/models')) return response(200)
      if (url.endsWith('/chat/completions')) return response(400)
      return response(404)
    }

    const result = await probeEndpoint(
      { baseUrl: 'https://relay.example.com', model: 'x' },
      { fetch: doFetch },
    )

    expect(result.capabilities.chat).toBe(false)
    expect(result.recommended).toEqual([])
    expect(result.diagnostics).toContain('/chat/completions: 400 (unknown)')
  })

  it('skips chat probes when no model is configured', async () => {
    const doFetch = async (): Promise<Response> => response(200)
    const result = await probeEndpoint({ baseUrl: 'https://relay.example.com' }, { fetch: doFetch })

    expect(result.capabilities.models).toBe(true)
    expect(result.capabilities.chat).toBe(false)
    expect(result.diagnostics).toContain('/chat/completions: skipped, no probe model configured')
  })

  it('reports a transport failure without throwing', async () => {
    const doFetch = async (): Promise<Response> => { throw new Error('ECONNREFUSED') }
    const result = await probeEndpoint({ baseUrl: 'https://down.example.com' }, { fetch: doFetch })

    expect(result.capabilities.models).toBe(false)
    expect(result.diagnostics).toContain('/models: request failed')
  })
})

describe('recommendHarnesses', () => {
  const base: ProbeCapabilities = {
    models: true,
    chat: true,
    stream: true,
    tools: true,
    responses: false,
  }

  it('never offers an engine for a chat-less endpoint', () => {
    expect(recommendHarnesses({ ...base, chat: false })).toEqual([])
  })

  it('keeps native last', () => {
    const recommended = recommendHarnesses(base)
    expect(recommended.at(-1)).toBe('native')
  })

  it('offers codex only with both tools and responses', () => {
    expect(recommendHarnesses({ ...base, responses: true })[0]).toBe('codex')
    expect(recommendHarnesses(base)).not.toContain('codex')
  })
})
