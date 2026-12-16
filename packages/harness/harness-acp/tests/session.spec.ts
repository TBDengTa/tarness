import { describe, expect, it, vi } from 'vitest'
import type { HarnessEvent } from '@tarness/dsh-harness'
import {
  ACP_PROTOCOL_VERSION,
  AcpHarness,
  AcpHarnessSession,
  EventQueue,
  AcpMethods,
} from '../src/index.ts'
import type { AcpAgentConnection, AcpChildProcess, AcpPermissionPrompt, AcpSpawnSpec } from '../src/index.ts'

interface FakeConnection {
  connection: AcpAgentConnection
  requests: { method: string; params: unknown }[]
  notifications: { method: string; params: unknown }[]
  emit: (method: string, params: unknown) => void
  ask: (method: string, params: unknown) => Promise<unknown>
  resolvePrompt: (value: unknown) => void
}

function fakeConnection(): FakeConnection {
  const requests: { method: string; params: unknown }[] = []
  const notifications: { method: string; params: unknown }[] = []
  let notification: ((method: string, params: unknown) => void) | undefined
  let requestHandler: ((method: string, params: unknown) => Promise<unknown>) | undefined
  let resolvePrompt: ((value: unknown) => void) | undefined

  const connection: AcpAgentConnection = {
    request: async (method, params) => {
      requests.push({ method, params })
      if (method === AcpMethods.sessionPrompt) {
        return new Promise<unknown>((resolve) => { resolvePrompt = resolve })
      }
      return {}
    },
    notify: async (method, params) => { notifications.push({ method, params }) },
    onNotification: (handler) => {
      notification = handler
      return () => { notification = undefined }
    },
    onRequest: (handler) => { requestHandler = handler },
  }

  return {
    connection,
    requests,
    notifications,
    emit: (method, params) => { notification?.(method, params) },
    ask: async (method, params) => {
      if (requestHandler === undefined) throw new Error('no request handler registered')
      return requestHandler(method, params)
    },
    resolvePrompt: (value) => { resolvePrompt?.(value) },
  }
}

async function drain(iterator: AsyncIterator<HarnessEvent>, count: number): Promise<HarnessEvent[]> {
  const events: HarnessEvent[] = []
  for (let index = 0; index < count; index += 1) {
    const next = await iterator.next()
    if (next.done === true) break
    events.push(next.value)
  }
  return events
}

describe('EventQueue', () => {
  it('buffers items pushed before consumption', async () => {
    const queue = new EventQueue<number>()
    queue.push(1)
    queue.push(2)
    queue.close()

    const seen: number[] = []
    for await (const item of queue) seen.push(item)

    expect(seen).toEqual([1, 2])
  })

  it('wakes a waiting consumer and terminates on close', async () => {
    const queue = new EventQueue<number>()
    const iterator = queue[Symbol.asyncIterator]()
    const pending = iterator.next()
    queue.push(7)
    expect(await pending).toEqual({ done: false, value: 7 })

    queue.close()
    expect(await iterator.next()).toEqual({ done: true, value: undefined })
  })
})

describe('AcpHarnessSession', () => {
  it('maps message chunks into harness chunks', async () => {
    const fake = fakeConnection()
    const session = new AcpHarnessSession(fake.connection, 's1')
    const iterator = session.events[Symbol.asyncIterator]()

    void session.send({ text: 'hello' })
    await Promise.resolve()
    fake.emit(AcpMethods.sessionUpdate, {
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi' } },
    })

    expect(await drain(iterator, 1)).toEqual([{ type: 'chunk', text: 'Hi' }])
    fake.resolvePrompt({ stopReason: 'end_turn' })
    expect(await drain(iterator, 1)).toEqual([{ type: 'done', reason: 'completed' }])
    await session.dispose()
  })

  it('sends the prompt with the session id and text block', async () => {
    const fake = fakeConnection()
    const session = new AcpHarnessSession(fake.connection, 's1')

    void session.send({ text: 'do it' })
    await Promise.resolve()

    expect(fake.requests[0]).toEqual({
      method: AcpMethods.sessionPrompt,
      params: { sessionId: 's1', prompt: [{ type: 'text', text: 'do it' }] },
    })
    fake.resolvePrompt({ stopReason: 'end_turn' })
    await session.dispose()
  })

  it('maps tool calls and completed tool results', async () => {
    const fake = fakeConnection()
    const session = new AcpHarnessSession(fake.connection, 's1')
    const iterator = session.events[Symbol.asyncIterator]()

    void session.send({ text: 'go' })
    await Promise.resolve()
    fake.emit(AcpMethods.sessionUpdate, {
      update: { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Edit file', rawInput: { path: 'a.ts' } },
    })
    fake.emit(AcpMethods.sessionUpdate, {
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', rawOutput: 'ok' },
    })

    expect(await drain(iterator, 2)).toEqual([
      { type: 'tool-call', callId: 'c1', name: 'Edit file', input: { path: 'a.ts' } },
      { type: 'tool-result', callId: 'c1', output: 'ok', isError: false },
    ])
    fake.resolvePrompt({ stopReason: 'end_turn' })
    await session.dispose()
  })

  it('ignores updates it does not model', async () => {
    const fake = fakeConnection()
    const session = new AcpHarnessSession(fake.connection, 's1')
    const iterator = session.events[Symbol.asyncIterator]()

    void session.send({ text: 'go' })
    await Promise.resolve()
    fake.emit(AcpMethods.sessionUpdate, { update: { sessionUpdate: 'plan' } })
    fake.resolvePrompt({ stopReason: 'end_turn' })

    expect(await drain(iterator, 1)).toEqual([{ type: 'done', reason: 'completed' }])
    await session.dispose()
  })

  it('reports a prompt failure as an error event', async () => {
    const fake = fakeConnection()
    const session = new AcpHarnessSession(fake.connection, 's1')
    const iterator = session.events[Symbol.asyncIterator]()

    const sending = session.send({ text: 'boom' })
    await Promise.resolve()
    fake.resolvePrompt(Promise.reject(new Error('engine crashed')))

    await sending
    expect(await drain(iterator, 1)).toEqual([{ type: 'error', message: 'engine crashed' }])
    await session.dispose()
  })

  it('denies every permission request under the never policy', async () => {
    const fake = fakeConnection()
    const session = new AcpHarnessSession(fake.connection, 's1')
    const iterator = session.events[Symbol.asyncIterator]()

    const answer = await fake.ask(AcpMethods.requestPermission, {
      toolCall: { toolCallId: 'c1', kind: 'edit' },
      options: [{ optionId: 'allow', kind: 'allow_once' }],
    })

    expect(answer).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(await drain(iterator, 1)).toEqual([
      { type: 'permission', requestId: 'c1', tool: 'edit', allow: false },
    ])
    await session.dispose()
  })

  it('selects the first allow option under the auto policy', async () => {
    const fake = fakeConnection()
    const session = new AcpHarnessSession(fake.connection, 's1', { permission: 'auto' })
    const iterator = session.events[Symbol.asyncIterator]()

    const answer = await fake.ask(AcpMethods.requestPermission, {
      toolCall: { toolCallId: 'c1', kind: 'edit' },
      options: [{ optionId: 'deny', kind: 'reject_once' }, { optionId: 'allow', kind: 'allow_once' }],
    })

    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(await drain(iterator, 1)).toEqual([
      { type: 'permission', requestId: 'c1', tool: 'edit', allow: true },
    ])
    await session.dispose()
  })

  it('asks the host under the ask policy and selects the option it approved', async () => {
    const fake = fakeConnection()
    const prompts: AcpPermissionPrompt[] = []
    const session = new AcpHarnessSession(fake.connection, 's1', {
      permission: 'ask',
      ask: (prompt) => {
        prompts.push(prompt)
        return Promise.resolve('allow')
      },
    })
    const iterator = session.events[Symbol.asyncIterator]()

    const answer = await fake.ask(AcpMethods.requestPermission, {
      toolCall: { toolCallId: 'c1', kind: 'edit' },
      options: [
        { optionId: 'deny', kind: 'reject_once', name: 'Reject' },
        { optionId: 'allow', kind: 'allow_once', name: 'Allow once' },
      ],
    })

    expect(prompts).toEqual([{
      sessionId: 's1',
      requestId: 'c1',
      tool: 'edit',
      options: [
        { optionId: 'deny', kind: 'reject_once', name: 'Reject' },
        { optionId: 'allow', kind: 'allow_once', name: 'Allow once' },
      ],
    }])
    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(await drain(iterator, 1)).toEqual([
      { type: 'permission', requestId: 'c1', tool: 'edit', allow: true },
    ])
    await session.dispose()
  })

  it('selects the reject option when the host denies under the ask policy', async () => {
    const fake = fakeConnection()
    const session = new AcpHarnessSession(fake.connection, 's1', {
      permission: 'ask',
      ask: () => Promise.resolve('deny'),
    })
    const iterator = session.events[Symbol.asyncIterator]()

    const answer = await fake.ask(AcpMethods.requestPermission, {
      toolCall: { toolCallId: 'c1', kind: 'edit' },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
    })

    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
    expect(await drain(iterator, 1)).toEqual([
      { type: 'permission', requestId: 'c1', tool: 'edit', allow: false },
    ])
    await session.dispose()
  })

  it('answers cancelled without picking an option when the host cancels the prompt', async () => {
    const fake = fakeConnection()
    const session = new AcpHarnessSession(fake.connection, 's1', {
      permission: 'ask',
      ask: () => Promise.resolve('cancelled'),
    })
    const iterator = session.events[Symbol.asyncIterator]()

    const answer = await fake.ask(AcpMethods.requestPermission, {
      toolCall: { toolCallId: 'c1', kind: 'edit' },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
    })

    expect(answer).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(await drain(iterator, 1)).toEqual([
      { type: 'permission', requestId: 'c1', tool: 'edit', allow: false },
    ])
    await session.dispose()
  })

  it('fails closed under ask when no answerer is wired or the answerer throws', async () => {
    const unwiredFake = fakeConnection()
    const unasked = new AcpHarnessSession(unwiredFake.connection, 's1', { permission: 'ask' })
    const unwired = await unwiredFake.ask(AcpMethods.requestPermission, {
      toolCall: { toolCallId: 'c1', kind: 'edit' },
      options: [{ optionId: 'allow', kind: 'allow_once' }],
    })
    expect(unwired).toEqual({ outcome: { outcome: 'cancelled' } })
    await unasked.dispose()

    const fake = fakeConnection()
    const throwing = new AcpHarnessSession(fake.connection, 's1', {
      permission: 'ask',
      ask: () => Promise.reject(new Error('dialog crashed')),
    })
    const answer = await fake.ask(AcpMethods.requestPermission, {
      toolCall: { toolCallId: 'c1', kind: 'edit' },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
    })
    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
    await throwing.dispose()
  })

  it('sends a cancel notification', async () => {
    const fake = fakeConnection()
    const session = new AcpHarnessSession(fake.connection, 's1')

    await session.cancel('user stopped')

    expect(fake.notifications).toEqual([
      { method: AcpMethods.sessionCancel, params: { sessionId: 's1' } },
    ])
    await session.dispose()
  })

  it('refuses to send after dispose', async () => {
    const fake = fakeConnection()
    const session = new AcpHarnessSession(fake.connection, 's1')
    await session.dispose()

    await expect(session.send({ text: 'late' })).rejects.toThrow(/disposed/u)
  })
})

describe('AcpHarness', () => {
  function child(): AcpChildProcess & { kill: ReturnType<typeof vi.fn> } {
    return { kill: vi.fn() }
  }

  it('runs initialize then session/new before publishing', async () => {
    const spawned = child()
    const fake = fakeConnection()
    fake.connection.request = async (method, params) => {
      fake.requests.push({ method, params })
      if (method === 'session/new') return { sessionId: 'acp-1' }
      return {}
    }
    const spawn = vi.fn(async (_spec: AcpSpawnSpec) => spawned)
    const harness = new AcpHarness('kimi', {
      family: 'moonshot',
      command: 'kimi',
      args: ['acp'],
      spawn,
      connect: async () => fake.connection,
    })

    const session = await harness.start({
      sessionId: 'session-1',
      cwd: '/workspace',
      provider: 'relay',
      model: 'kimi-k2',
    })

    expect(spawn).toHaveBeenCalledWith({
      command: 'kimi',
      args: ['acp'],
      cwd: '/workspace',
      env: {},
    })
    expect(fake.requests.map(entry => entry.method)).toEqual(['initialize', 'session/new'])
    expect(fake.requests[0]?.params).toEqual({
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: {},
    })
    expect(session).toBeInstanceOf(AcpHarnessSession)
    expect(harness.capabilities.streaming).toBe(true)
    expect(harness.family).toBe('moonshot')
    expect(harness.capabilities.mcp).toBe(true)
    await session.dispose()
  })

  it('passes configured stdio MCP servers to session/new', async () => {
    const fake = fakeConnection()
    fake.connection.request = async (method, params) => {
      fake.requests.push({ method, params })
      return method === 'session/new' ? { sessionId: 'acp-1' } : {}
    }
    const harness = new AcpHarness('kimi', {
      family: 'moonshot',
      command: 'kimi',
      args: ['acp'],
      mcpServers: [{
        name: 'tarness-design',
        command: '/opt/tarness/node',
        args: ['/opt/tarness/mcp/stdio.js'],
        env: [{ name: 'TARNESS_MCP_SKILLS_DIR', value: '/opt/tarness/skills' }],
      }],
      spawn: async () => child(),
      connect: async () => fake.connection,
    })

    const session = await harness.start({
      sessionId: 's',
      cwd: '/w',
      provider: 'relay',
      model: 'kimi-k2',
    })

    const created = fake.requests.find(entry => entry.method === 'session/new')
    expect(created?.params).toEqual({
      cwd: '/w',
      mcpServers: [{
        name: 'tarness-design',
        command: '/opt/tarness/node',
        args: ['/opt/tarness/mcp/stdio.js'],
        env: [{ name: 'TARNESS_MCP_SKILLS_DIR', value: '/opt/tarness/skills' }],
      }],
    })
    await session.dispose()
  })

  it('merges configured environment with the per-session environment', async () => {
    const fake = fakeConnection()
    fake.connection.request = async (method, params) => {
      fake.requests.push({ method, params })
      return method === 'session/new' ? { sessionId: 'acp-1' } : {}
    }
    const spawn = vi.fn(async (_spec: AcpSpawnSpec) => child())
    const harness = new AcpHarness('kimi', {
      family: 'moonshot',
      command: 'kimi',
      env: { KIMI_BASE_URL: 'https://relay.example.com/v1' },
      spawn,
      connect: async () => fake.connection,
    })

    const session = await harness.start({
      sessionId: 's',
      cwd: '/w',
      provider: 'relay',
      model: 'kimi-k2',
      env: { TOKEN: 'x' },
    })

    expect(spawn.mock.calls[0]?.[0].env).toEqual({
      KIMI_BASE_URL: 'https://relay.example.com/v1',
      TOKEN: 'x',
    })
    await session.dispose()
  })

  it('reaps the child when session/new fails', async () => {
    const spawned = child()
    const fake = fakeConnection()
    fake.connection.request = async (method) => {
      if (method === 'session/new') throw new Error('engine refused')
      return {}
    }
    const harness = new AcpHarness('kimi', {
      family: 'moonshot',
      command: 'kimi',
      spawn: async () => spawned,
      connect: async () => fake.connection,
    })

    await expect(harness.start({ sessionId: 's', cwd: '/w', provider: 'p', model: 'm' }))
      .rejects.toThrow(/engine refused/u)
    expect(spawned.kill).toHaveBeenCalledOnce()
  })

  it('reaps the child when the engine returns no session id', async () => {
    const spawned = child()
    const fake = fakeConnection()
    fake.connection.request = async () => ({})
    const harness = new AcpHarness('kimi', {
      family: 'moonshot',
      command: 'kimi',
      spawn: async () => spawned,
      connect: async () => fake.connection,
    })

    await expect(harness.start({ sessionId: 's', cwd: '/w', provider: 'p', model: 'm' }))
      .rejects.toThrow(/no session id/u)
    expect(spawned.kill).toHaveBeenCalledOnce()
  })

  it('honours a request-level permission policy over the provider default', async () => {
    const fake = fakeConnection()
    fake.connection.request = async (method, params) => {
      fake.requests.push({ method, params })
      return method === 'session/new' ? { sessionId: 'acp-1' } : {}
    }
    const harness = new AcpHarness('kimi', {
      family: 'moonshot',
      command: 'kimi',
      permission: 'never',
      spawn: async () => child(),
      connect: async () => fake.connection,
    })

    const session = await harness.start({
      sessionId: 's',
      cwd: '/w',
      provider: 'p',
      model: 'm',
      permission: 'auto',
    })
    const answer = await fake.ask(AcpMethods.requestPermission, {
      toolCall: { toolCallId: 'c1', kind: 'edit' },
      options: [{ optionId: 'deny', kind: 'reject_once' }, { optionId: 'allow', kind: 'allow_once' }],
    })

    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(harness.capabilities.permission).toBe('interactive')
    await session.dispose()
  })
})
