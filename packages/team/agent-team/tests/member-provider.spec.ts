import { describe, expect, it } from 'vitest'
import type { HarnessRouteDecision, HarnessRoutes, ResolveRequest } from '@tarness/dsh-harness-routes'
import {
  NATIVE_MEMBER_PROVIDER,
  resolveTeamMemberProvider,
} from '../src/member-provider.ts'

function routesWith(decide: (request: ResolveRequest) => Partial<HarnessRouteDecision>): Pick<HarnessRoutes, 'resolve'> {
  return {
    resolve: (request: ResolveRequest): HarnessRouteDecision => ({
      harness: 'native',
      reason: 'fallback',
      available: false,
      effective: 'native',
      ...decide(request),
    }),
  }
}

describe('resolveTeamMemberProvider', () => {
  it('keeps a hand-written provider unchanged', () => {
    const resolution = resolveTeamMemberProvider(
      { model: 'kimi-k2', provider: 'kimi-sub' },
      { routes: routesWith(() => ({ harness: 'kimi' })), hasProvider: name => name === 'kimi-sub' },
    )
    expect(resolution).toEqual({
      provider: 'kimi-sub',
      source: 'explicit',
      available: true,
    })
  })

  it('maps a model-only member to the same-name subagent provider through harness routes', () => {
    const resolution = resolveTeamMemberProvider(
      { model: 'kimi-k2' },
      {
        routes: routesWith(request => ({ harness: request.model === 'kimi-k2' ? 'kimi' : 'native' })),
        hasProvider: name => name === 'kimi',
      },
    )
    expect(resolution).toEqual({
      provider: 'kimi',
      source: 'route',
      harness: 'kimi',
      available: true,
    })
  })

  it('passes the optional LLM provider route and session override to routing', () => {
    const seen: ResolveRequest[] = []
    const routes = routesWith((request) => {
      seen.push(request)
      return { harness: 'codex', reason: 'override' }
    })
    const resolution = resolveTeamMemberProvider(
      { model: 'gpt-5-codex', llmProvider: 'relay', harness: 'codex' },
      { routes, hasProvider: () => true },
    )
    expect(seen).toEqual([{ provider: 'relay', model: 'gpt-5-codex', sessionHarness: 'codex' }])
    expect(resolution.provider).toBe('codex')
  })

  it('reports a routed provider that is not registered', () => {
    const resolution = resolveTeamMemberProvider(
      { model: 'kimi-k2' },
      { routes: routesWith(() => ({ harness: 'kimi' })), hasProvider: () => false },
    )
    expect(resolution.provider).toBe('kimi')
    expect(resolution.source).toBe('route')
    expect(resolution.available).toBe(false)
  })

  it('falls back to the native subagent provider for native-routed models', () => {
    const resolution = resolveTeamMemberProvider(
      { model: 'deepseek-reasoner' },
      { routes: routesWith(() => ({ harness: 'native' })), hasProvider: name => name === NATIVE_MEMBER_PROVIDER },
    )
    expect(resolution).toEqual({
      provider: NATIVE_MEMBER_PROVIDER,
      source: 'fallback',
      harness: 'native',
      available: true,
    })
  })

  it('falls back when no routing table is mounted', () => {
    const resolution = resolveTeamMemberProvider(
      { model: 'kimi-k2' },
      { hasProvider: () => false },
    )
    expect(resolution).toEqual({
      provider: NATIVE_MEMBER_PROVIDER,
      source: 'fallback',
      available: false,
    })
  })
})
