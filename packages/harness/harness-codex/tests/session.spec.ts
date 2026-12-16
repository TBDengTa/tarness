import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { HarnessEvent, HarnessSession, HarnessStartRequest } from '@tarness/dsh-harness'
import { CodexHarness } from '../src/index.ts'
import type { CodexHarnessOptions, CodexPermissionPrompt, CodexPermissionVerdict } from '../src/index.ts'
import { ProtocolPeer } from './protocol-peer.ts'

interface MemoryChild {
  readonly stdin: PassThrough
  readonly stdout: PassThrough
  readonly kill: () => void
  readonly kills: () => number
}

function memoryChild(): MemoryChild {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  let killed = 0
  return {
    stdin,
    stdout,
    kill: () => { killed += 1 },
    kills: () => killed,
  }
}

interface MemoryStart {
  harness: CodexHarness
  session: HarnessSession
  peer: ProtocolPeer
  child: MemoryChild
  initializeParams: Record<string, unknown>
  threadStart: Record<string, unknown>
}

async function startMemory(
  options: CodexHarnessOptions = {},
  request: Partial<HarnessStartRequest> = {},
): Promise<MemoryStart> {
  const child = memoryChild()
  const peer = new ProtocolPeer(child.stdin, child.stdout)
  const harness = new CodexHarness('codex', {
    ...options,
    spawn: () => Promise.resolve({ stdin: child.stdin, stdout: child.stdout, kill: child.kill }),
  })
  const starting = harness.start({
    sessionId: 's-1',
    cwd: process.cwd(),
    provider: 'relay',
    model: 'gpt-5-codex',
    ...request,
  })
  const initializeFrame = await peer.nextMethod('initialize')
  peer.respond(initializeFrame, { userAgent: 'codex-cli fake' })
  await peer.nextMethod('initialized')
  const threadStartFrame = await peer.nextMethod('thread/start')
  peer.respond(threadStartFrame, { thread: { id: 'thread-1', ephemeral: false } })
  const session = await starting
  return {
    harness,
    session,
    peer,
    child,
    initializeParams: initializeFrame.params as Record<string, unknown>,
    threadStart: threadStartFrame.params as Record<string, unknown>,
  }
}

async function beginTurn(session: HarnessSession, peer: ProtocolPeer, text = 'hi'): Promise<Record<string, unknown>> {
  const sending = session.send({ text })
  const turnStart = await peer.nextMethod('turn/start')
  peer.respond(turnStart, { turn: { id: 'turn-1' } })
  await sending
  return turnStart.params as Record<string, unknown>
}

async function collectTurn(session: HarnessSession): Promise<HarnessEvent[]> {
  const collected: HarnessEvent[] = []
  for await (const event of session.events) {
    collected.push(event)
    if (event.type === 'done' || event.type === 'error') break
  }
  return collected
}

describe('CodexHarness provider', () => {
  it('declares its capabilities and family', () => {
    const harness = new CodexHarness('codex')

    expect(harness.family).toBe('codex')
    expect(harness.capabilities).toEqual({
      streaming: true,
      toolEvents: true,
      permission: 'interactive',
      resume: false,
      usage: false,
      modelOverride: false,
      mcp: false,
    })
  })

  it('runs initialize, initialized, and thread/start with the request permission policy', async () => {
    const { peer, session, initializeParams, threadStart } = await startMemory({}, { permission: 'ask', systemPrompt: 'be brief' })

    expect(initializeParams).toEqual({
      clientInfo: { name: 'tarness', title: 'Tarness', version: '0.0.1' },
      capabilities: { experimentalApi: false, requestAttestation: false },
    })
    expect(peer.methods).toEqual(['initialize', 'initialized', 'thread/start'])
    expect(threadStart).toEqual({
      cwd: process.cwd(),
      ephemeral: false,
      model: 'gpt-5-codex',
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
    })
    await session.dispose()
  })

  it('uses the thread-start policy that matches the default never permission', async () => {
    const { session, threadStart } = await startMemory()

    expect(threadStart).toEqual({
      cwd: process.cwd(),
      ephemeral: false,
      model: 'gpt-5-codex',
      approvalPolicy: 'never',
    })
    await session.dispose()
  })

  it('kills the child and rejects when initialize fails', async () => {
    const child = memoryChild()
    const peer = new ProtocolPeer(child.stdin, child.stdout)
    const harness = new CodexHarness('codex', {
      spawn: () => Promise.resolve({ stdin: child.stdin, stdout: child.stdout, kill: child.kill }),
    })

    const starting = harness.start({
      sessionId: 's-1',
      cwd: process.cwd(),
      provider: 'relay',
      model: 'gpt-5-codex',
    })
    const initialize = await peer.nextMethod('initialize')
    peer.send({ id: initialize.id, error: { code: -1, message: 'initialize refused' } })

    await expect(starting).rejects.toThrow('initialize refused')
    expect(child.kills()).toBe(1)
  })

  it('kills the child and rejects when thread/start returns an invalid thread', async () => {
    const child = memoryChild()
    const peer = new ProtocolPeer(child.stdin, child.stdout)
    const harness = new CodexHarness('codex', {
      spawn: () => Promise.resolve({ stdin: child.stdin, stdout: child.stdout, kill: child.kill }),
    })

    const starting = harness.start({
      sessionId: 's-1',
      cwd: process.cwd(),
      provider: 'relay',
      model: 'gpt-5-codex',
    })
    const initialize = await peer.nextMethod('initialize')
    peer.respond(initialize, {})
    const threadStart = await peer.nextMethod('thread/start')
    peer.respond(threadStart, { thread: { id: '' } })

    await expect(starting).rejects.toThrow('invalid thread/start thread id')
    expect(child.kills()).toBe(1)
  })

  it('requires engineHomeRoot when a profile is configured', async () => {
    const harness = new CodexHarness('codex', {
      profile: {
        engine: 'codex',
        providerId: 'relay',
        protocol: 'openai',
        baseUrl: 'https://relay.example.com/v1',
        apiKeyEnv: 'RELAY_API_KEY',
        model: 'gpt-5-codex',
      },
    })

    await expect(harness.start({
      sessionId: 's-1',
      cwd: process.cwd(),
      provider: 'relay',
      model: 'gpt-5-codex',
    })).rejects.toThrow('engineHomeRoot is required')
  })
})

describe('CodexHarnessSession', () => {
  it('delivers instructions only as a leading block of the first turn', async () => {
    const { session, peer } = await startMemory({}, { systemPrompt: 'be brief' })

    const first = await beginTurn(session, peer, 'first')
    expect(first).toEqual({
      threadId: 'thread-1',
      input: [
        { type: 'text', text: 'be brief', text_elements: [] },
        { type: 'text', text: 'first', text_elements: [] },
      ],
    })
    peer.send({
      method: 'turn/completed',
      params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', error: null } },
    })
    expect(await collectTurn(session)).toEqual([{ type: 'done', reason: 'completed' }])

    const second = await beginTurn(session, peer, 'second')
    expect(second).toEqual({
      threadId: 'thread-1',
      input: [{ type: 'text', text: 'second', text_elements: [] }],
    })
    await session.dispose()
  })

  it('rejects a concurrent turn while one is running', async () => {
    const { session, peer } = await startMemory()
    await beginTurn(session, peer)

    await expect(session.send({ text: 'again' })).rejects.toThrow('Codex turn is already running')
    await session.dispose()
  })

  it('ignores items from other turns, other threads, and unknown item kinds', async () => {
    const { session, peer } = await startMemory()
    await beginTurn(session, peer)

    const events = collectTurn(session)
    peer.send(
      { method: 'item/completed', params: { threadId: 'thread-2', turnId: 'turn-1', item: { type: 'agentMessage', text: 'other thread', phase: 'final_answer' } } },
      { method: 'item/completed', params: { threadId: 'thread-1', turnId: 'turn-2', item: { type: 'agentMessage', text: 'other turn', phase: 'final_answer' } } },
      { method: 'item/completed', params: { threadId: 'thread-1', turnId: 'turn-1', item: { type: 'mystery', text: 'unknown' } } },
      { method: 'item/completed', params: { threadId: 'thread-1', turnId: 'turn-1', item: { type: 'agentMessage', text: 'odd phase', phase: 'commentary' } } },
      { method: 'item/completed', params: { threadId: 'thread-1', turnId: 'turn-1', item: { type: 'agentMessage', text: 'unphased answer', phase: null } } },
      { method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', error: null } } },
    )

    expect(await events).toEqual([
      { type: 'chunk', text: 'unphased answer' },
      { type: 'done', reason: 'completed' },
    ])
    await session.dispose()
  })

  it('fails closed under ask without an answerer and maps cancelled verdicts', async () => {
    const withoutAsker = await startMemory({ permission: 'ask' })
    await beginTurn(withoutAsker.session, withoutAsker.peer)
    withoutAsker.peer.send({
      id: 7001,
      method: 'item/commandExecution/requestApproval',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'cmd-1',
        availableDecisions: ['accept', 'decline', 'cancel'],
      },
    })
    expect(await withoutAsker.peer.nextResponse(7001)).toEqual({ jsonrpc: '2.0', id: 7001, result: { decision: 'decline' } })
    await withoutAsker.session.dispose()

    const verdicts: CodexPermissionVerdict[] = ['cancelled']
    const prompts: CodexPermissionPrompt[] = []
    const withAsker = await startMemory({
      permission: 'ask',
      ask: async (prompt) => {
        prompts.push(prompt)
        return verdicts.shift() ?? 'deny'
      },
    })
    await beginTurn(withAsker.session, withAsker.peer)
    withAsker.peer.send({
      id: 7002,
      method: 'item/fileChange/requestApproval',
      params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'file-1', availableDecisions: ['accept', 'decline', 'cancel'] },
    })
    expect(await withAsker.peer.nextResponse(7002)).toEqual({ jsonrpc: '2.0', id: 7002, result: { decision: 'cancel' } })
    expect(prompts[0]?.tool).toBe('file_change')
    await withAsker.session.dispose()
  })

  it('rejects server requests for another thread without breaking the session', async () => {
    const { session, peer } = await startMemory()
    await beginTurn(session, peer)

    peer.send({
      id: 7003,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thread-9', turnId: 'turn-1', availableDecisions: ['accept', 'decline'] },
    })
    const response = await peer.nextResponse(7003)
    expect(response.error).toMatchObject({ message: 'Codex app-server request referenced another thread' })

    const events = collectTurn(session)
    peer.send({
      method: 'item/completed',
      params: { threadId: 'thread-1', turnId: 'turn-1', item: { type: 'agentMessage', text: 'still fine', phase: 'final_answer' } },
    })
    peer.send({
      method: 'turn/completed',
      params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', error: null } },
    })
    expect(await events).toEqual([
      { type: 'chunk', text: 'still fine' },
      { type: 'done', reason: 'completed' },
    ])
    await session.dispose()
  })

  it('sends turn/interrupt only while a turn is active', async () => {
    const { session, peer } = await startMemory()

    await session.cancel('nothing running')
    expect(peer.methods).not.toContain('turn/interrupt')

    await beginTurn(session, peer)
    const cancelling = session.cancel('host aborted')
    const interrupt = await peer.nextMethod('turn/interrupt')
    expect(interrupt.params).toEqual({ threadId: 'thread-1', turnId: 'turn-1' })
    peer.respond(interrupt, {})
    await cancelling
    peer.send({
      method: 'turn/completed',
      params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'interrupted', error: null } },
    })
    expect(await collectTurn(session)).toEqual([{ type: 'done', reason: 'aborted' }])
    await session.dispose()
  })

  it('reports a mid-turn connection close as an error and ends iteration', async () => {
    const { session, peer, child } = await startMemory()
    await beginTurn(session, peer)

    const events = collectTurn(session)
    child.stdout.end()

    expect(await events).toEqual([
      { type: 'error', message: 'Codex app-server connection closed: Codex app-server connection ended' },
    ])
    const iterator = session.events[Symbol.asyncIterator]()
    expect(await iterator.next()).toEqual({ done: true, value: undefined })
  })

  it('dispose is idempotent and kills the child once', async () => {
    const { session, child } = await startMemory()

    await session.dispose()
    await session.dispose()

    expect(child.kills()).toBe(1)
  })
})
