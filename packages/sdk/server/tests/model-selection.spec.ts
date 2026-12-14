import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { Context } from '@tarness/cordis'
import AgentRegistry from '@tarness/dsh-agent'
import SessionProjectionRegistry from '@tarness/dsh-session-projection'
import AgentLoop from '@tarness/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@tarness/dsh-agent-loop-testkit'
import { brandString } from '@tarness/dsh-brand'
import type { SessionId } from '@tarness/dsh-session'
import type { JsonRpcTransportPeer } from '@tarness/dsh-sdk-protocol'
import { HarnessSdkJsonRpcServer } from '../src/index.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

/**
 * `session/model/set` is the only way a client changes the route mid-session, and
 * the kernel records it durably. These cases pin the four things a caller depends
 * on: the route lands, the previous route is replaced, an unknown provider is
 * refused rather than silently ignored, and the durable event is what carries it.
 *
 * The fixture deliberately mounts no persistence: the selection is asserted on
 * the live session's log, which is the same append a persisted session records.
 */

class FakeTransport implements JsonRpcTransportPeer {
  notifications: { method: string; params?: Record<string, unknown> }[] = []

  async request(method: string, params: object): Promise<unknown> {
    throw new Error(`the SDK server should not call host JSON-RPC method ${method} with ${JSON.stringify(params)}`)
  }

  notify(method: string, params?: object): void {
    this.notifications.push(params === undefined ? { method } : { method, params: params as Record<string, unknown> })
  }
}

const disposers: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose()
})

async function harness() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sdk-model-'))
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await new Promise(resolve => setTimeout(resolve, 50))
  ctx.llm.registerAdapter(['mock', 'mock-alt'], new MockAdapter([textResponse('ok')]))
  const server = new HarnessSdkJsonRpcServer(ctx, new FakeTransport())
  await server.initialize({ cwd: root, provider: 'mock', model: 'mock' })
  disposers.push(async () => {
    await server.shutdown()
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  return { ctx, server, root }
}

it('selects a new route and reports it back', async () => {
  const { ctx, server } = await harness()
  const selected = await server.handleRequest('session/model/set', { sessionId: 'route-1', provider: 'mock-alt', model: 'alt-model' })
  expect(selected).toEqual({ provider: 'mock-alt', model: 'alt-model' })
  const agent = ctx.agents.get(brandString<SessionId>('route-1'))!
  expect(agent.model.current()).toMatchObject({ provider: 'mock-alt', model: 'alt-model' })
  // The choice is a durable session event, so a resume replays it.
  expect(agent.session.snapshotEvents().some(event => event.type === 'model/selection')).toBe(true)
})

it('replaces the previous route instead of stacking selections', async () => {
  const { ctx, server } = await harness()
  await server.handleRequest('session/model/set', { sessionId: 'route-2', provider: 'mock-alt', model: 'alt-model' })
  const second = await server.handleRequest('session/model/set', { sessionId: 'route-2', provider: 'mock', model: 'mock', reasoningEffort: 'high' })
  expect(second).toEqual({ provider: 'mock', model: 'mock', reasoningEffort: 'high' })
  const agent = ctx.agents.get(brandString<SessionId>('route-2'))!
  const selections = agent.session.snapshotEvents().filter(event => event.type === 'model/selection')
  expect(selections).toHaveLength(2)
  expect(agent.model.current()).toMatchObject({ provider: 'mock', model: 'mock', reasoningEffort: 'high' })
})

it('refuses a provider with no adapter instead of accepting a dead route', async () => {
  const { server } = await harness()
  await expect(server.handleRequest('session/model/set', { sessionId: 'route-3', provider: 'ghost', model: 'x' }))
    .rejects.toThrow(/no adapter/u)
})

it('rejects malformed parameters and unknown fields', async () => {
  const { server } = await harness()
  await expect(server.handleRequest('session/model/set', { provider: 'mock', model: 'mock' })).rejects.toThrow(/sessionId/u)
  await expect(server.handleRequest('session/model/set', { sessionId: 'route-4', model: 'mock' })).rejects.toThrow(/provider/u)
  await expect(server.handleRequest('session/model/set', { sessionId: 'route-4', provider: 'mock' })).rejects.toThrow(/model/u)
  await expect(server.handleRequest('session/model/set', { sessionId: 'route-4', provider: 'mock', model: 'mock', temperature: 1 }))
    .rejects.toThrow(/unknown session\/model\/set parameter/u)
})