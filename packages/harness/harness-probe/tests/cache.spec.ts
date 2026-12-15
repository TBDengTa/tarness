import { describe, expect, it, vi } from 'vitest'
import {
  ProbeCache,
  credentialFingerprint,
  probeCacheId,
  probeCacheKey,
  probeCached,
} from '../src/index.ts'
import type { EndpointProbeResult } from '../src/index.ts'

function measured(model: string): EndpointProbeResult {
  return {
    capabilities: { models: true, chat: true, stream: true, tools: false, responses: false },
    recommended: ['native'],
    diagnostics: [`probed ${model}`],
  }
}

function response(status: number, contentType = 'application/json'): Response {
  return new Response(status >= 200 && status < 300 ? '{}' : 'error', {
    status,
    headers: { 'content-type': contentType },
  })
}

function url(input: string | URL | Request): string {
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

describe('credentialFingerprint', () => {
  it('separates different secrets without containing either', () => {
    const first = credentialFingerprint('sk-first-secret')
    const second = credentialFingerprint('sk-second-secret')

    expect(first).not.toBe(second)
    expect(first).not.toContain('first')
    expect(second).not.toContain('second')
    expect(first.endsWith(':15')).toBe(true)
  })

  it('is stable for the same secret and empty for an absent one', () => {
    expect(credentialFingerprint('sk-test')).toBe(credentialFingerprint('sk-test'))
    expect(credentialFingerprint('')).toBe('811c9dc5:0')
  })
})

describe('probeCacheKey', () => {
  it('ignores a trailing slash and keeps the model', () => {
    const withSlash = probeCacheKey({ baseUrl: 'https://relay.example.com/v1/', apiKey: 'k', model: 'm' })
    const withoutSlash = probeCacheKey({ baseUrl: 'https://relay.example.com/v1', apiKey: 'k', model: 'm' })

    expect(withSlash).toEqual(withoutSlash)
    expect(withSlash.model).toBe('m')
  })

  it('cannot collide a base URL against a model id', () => {
    const first = probeCacheId(probeCacheKey({ baseUrl: 'https://a/v1', model: 'x', apiKey: 'k' }))
    const second = probeCacheId(probeCacheKey({ baseUrl: 'https://a', model: 'v1\u0000x', apiKey: 'k' }))

    expect(first).not.toBe(second)
  })
})

describe('ProbeCache', () => {
  it('remembers a result per endpoint', () => {
    const cache = new ProbeCache()
    const target = { baseUrl: 'https://relay/v1', apiKey: 'k', model: 'm' }

    cache.set(target, measured('m'))

    expect(cache.get(target)?.diagnostics).toEqual(['probed m'])
    expect(cache.size).toBe(1)
  })

  it('keeps endpoints with a different model or credential apart', () => {
    const cache = new ProbeCache()
    cache.set({ baseUrl: 'https://relay/v1', apiKey: 'k', model: 'gpt-5' }, measured('gpt-5'))

    expect(cache.get({ baseUrl: 'https://relay/v1', apiKey: 'k', model: 'kimi-k2' })).toBeUndefined()
    expect(cache.get({ baseUrl: 'https://relay/v1', apiKey: 'other', model: 'gpt-5' })).toBeUndefined()
  })

  it('expires a result after its lifetime', () => {
    let now = 1_000
    const cache = new ProbeCache({ ttlMs: 500, now: () => now })
    const target = { baseUrl: 'https://relay/v1', model: 'm' }

    cache.set(target, measured('m'))
    now = 1_499
    expect(cache.get(target)).toBeDefined()
    now = 1_500
    expect(cache.get(target)).toBeUndefined()
    expect(cache.size).toBe(0)
  })

  it('evicts the oldest entry when full', () => {
    const cache = new ProbeCache({ maxEntries: 2 })
    cache.set({ baseUrl: 'https://a/v1', model: 'm' }, measured('a'))
    cache.set({ baseUrl: 'https://b/v1', model: 'm' }, measured('b'))
    cache.set({ baseUrl: 'https://c/v1', model: 'm' }, measured('c'))

    expect(cache.size).toBe(2)
    expect(cache.get({ baseUrl: 'https://a/v1', model: 'm' })).toBeUndefined()
    expect(cache.get({ baseUrl: 'https://c/v1', model: 'm' })).toBeDefined()
  })

  it('forgets one endpoint or all of them', () => {
    const cache = new ProbeCache()
    const target = { baseUrl: 'https://relay/v1', model: 'm' }
    cache.set(target, measured('m'))

    expect(cache.delete(target)).toBe(true)
    expect(cache.delete(target)).toBe(false)

    cache.set(target, measured('m'))
    cache.clear()
    expect(cache.size).toBe(0)
  })
})

describe('probeCached', () => {
  it('probes once and answers the second call from the cache', async () => {
    const cache = new ProbeCache()
    const target = { baseUrl: 'https://relay/v1', apiKey: 'k', model: 'gpt-5' }
    const doFetch = vi.fn(async (input: string | URL | Request) => {
      const address = url(input)
      if (address.endsWith('/models')) return response(200)
      if (address.endsWith('/chat/completions')) return response(200)
      return response(404)
    })

    const first = await probeCached(cache, target, { fetch: doFetch })
    const callsAfterFirst = doFetch.mock.calls.length
    const second = await probeCached(cache, target, { fetch: doFetch })

    expect(second).toBe(first)
    expect(doFetch.mock.calls.length).toBe(callsAfterFirst)
  })

  it('shares one probe between concurrent callers', async () => {
    const cache = new ProbeCache()
    const target = { baseUrl: 'https://relay/v1', model: 'gpt-5' }
    const doFetch = vi.fn(async () => response(200))

    const [first, second] = await Promise.all([
      probeCached(cache, target, { fetch: doFetch }),
      probeCached(cache, target, { fetch: doFetch }),
    ])

    expect(second).toBe(first)
    expect(doFetch.mock.calls.length).toBe(3)
  })

  it('does not remember an endpoint that answered nothing', async () => {
    const cache = new ProbeCache()
    const target = { baseUrl: 'https://relay/v1', model: 'gpt-5' }
    const down = vi.fn(async () => {
      throw new Error('network down')
    })

    const measuredNothing = await probeCached(cache, target, { fetch: down })
    expect(measuredNothing.recommended).toEqual([])
    expect(cache.size).toBe(0)

    const ok = vi.fn(async () => response(200))
    await probeCached(cache, target, { fetch: ok })
    expect(cache.size).toBe(1)
  })

  it('remembers a capability-free answer when asked to', async () => {
    const cache = new ProbeCache()
    const target = { baseUrl: 'https://relay/v1', model: 'gpt-5' }
    const down = vi.fn(async () => {
      throw new Error('network down')
    })

    await probeCached(cache, target, { fetch: down }, { cacheUnreachable: true })

    expect(cache.size).toBe(1)
    expect(cache.get(target)?.recommended).toEqual([])
  })
})
