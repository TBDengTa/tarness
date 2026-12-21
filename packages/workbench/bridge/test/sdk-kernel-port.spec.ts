/**
 * Kernel-side mapping tests: harness session events in, studio conversation
 * events out, driven through the real `SdkKernelPort`.
 *
 * These pin the shapes the workbench renders — streaming deltas, tool cards,
 * turn completion — without needing a model or a kernel process.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ConversationRuntimeEvent, SessionId } from '@tarness/studio-protocol'
import { SdkKernelPort } from '../src/sdk-kernel-port.js'
import type { HarnessLike, HarnessNotificationLike } from '../src/sdk-kernel-port.js'

const SESSION = 'session-1' as SessionId

/** A harness whose event subscription replays a fixed list, then ends the turn. */
function fakeHarness(events: unknown[]): { harness: HarnessLike; prompts: string[] } {
  const prompts: string[] = []
  const queue = [...events]
  const harness: HarnessLike = {
    async start() {},
    client: {
      subscribeSessionTree() {
        return {
          async next(): Promise<HarnessNotificationLike> {
            const event = queue.shift()
            if (event === undefined) throw new Error('subscription exhausted')
            if (event && typeof event === 'object' && 'method' in event) return event as HarnessNotificationLike
            return { method: 'session.event', params: { sessionId: SESSION, event } }
          },
          close() {},
        }
      },
      async prompt(_sessionId, blocks) {
        prompts.push(blocks.map(block => block.text).join(''))
        return 'msg-1'
      },
    },
    session(sessionId) {
      return { id: sessionId ?? SESSION }
    },
    async close() {},
  }
  return { harness, prompts }
}

const TURN_EVENTS = [
  { type: 'turn/start', seq: 1, time: 1_700_000_000_000, data: { turn: 1 } },
  {
    type: 'user/message',
    seq: 2,
    time: 1_700_000_000_000,
    data: { message: { id: 'user-1', content: [{ type: 'text', text: 'ping' }], source: 'user' } },
  },
  {
    type: 'tool/call',
    seq: 3,
    time: 1_700_000_000_000,
    data: { callId: 'tool-1', name: 'shell', arguments: '{"command":"uname -a"}' },
  },
  {
    type: 'tool/result',
    seq: 4,
    time: 1_700_000_000_000,
    data: { message: { id: 'tool-msg-1', toolCallId: 'tool-1', content: [{ type: 'text', text: 'Linux' }], source: 'tool', isError: false } },
  },
  {
    type: 'assistant/message',
    seq: 5,
    time: 1_700_000_000_000,
    data: {
      turn: 1,
      step: 1,
      message: {
        id: 'assistant-1',
        content: [
          { type: 'reasoning', text: 'thinking' },
          { type: 'text', text: 'pong' },
          { type: 'tool-call', id: 'tool-1', name: 'shell', arguments: '{"command":"uname -a"}' },
        ],
        source: 'assistant',
      },
      stream: [
        { type: 'reasoning-chunks', time0: 0, index: 0, dt: 10, texts: ['thinking'] },
        { type: 'text-chunks', time0: 0, index: 0, dt: 10, texts: ['po', 'ng'] },
      ],
    },
  },
  { type: 'turn/end', seq: 6, time: 1_700_000_000_000, data: { reason: 'completed' } },
]

describe('kernel session event mapping', () => {
  it('settles the direct SDK user message and forwards live text once, before the durable reply', async () => {
    const delta = { sessionId: SESSION, attemptId: 'attempt', time: 1700000000000, index: 0, type: 'text-delta', text: 'pong' }
    const { harness } = fakeHarness([
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { id: 'prompt', source: { kind: 'user' }, content: [{ type: 'text', text: 'ping' }] } },
      { method: 'session.event', params: { sessionId: 'child', event: { type: 'turn/end' } } },
      { method: 'session.assistantDelta', params: { ...delta, type: 'reasoning-delta', text: 'thinking' } },
      { method: 'session.assistantDelta', params: delta },
      TURN_EVENTS.find(event => event.type === 'assistant/message'),
      { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    ])
    const events: ConversationRuntimeEvent[] = []
    const port = new SdkKernelPort({ harness })
    const result = await port.prompt({ sessionId: SESSION, text: 'ping' }, event => events.push(event))
    assert.equal(result.finalText, 'pong')
    const completed = events.filter(event => event.kind === 'conversation.message.completed')
    assert.deepEqual(completed.map(event => event.item.role), ['user', 'assistant'])
    assert.equal(completed[1]?.item.parentId, 'prompt')
    assert.equal(completed[1]?.messageId, completed[1]?.item.itemId)
    const deltas = events.filter(event => event.kind === 'conversation.message.delta')
    assert.deepEqual(deltas.map(event => event.delta), ['thinking', 'pong'])
    assert.equal(deltas[0]?.messageId, completed[1]?.messageId)
  })

  it('does not report a structured kernel error as success', async () => {
    const { harness } = fakeHarness([{ type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'offline' } } } }])
    const result = await new SdkKernelPort({ harness }).prompt({ sessionId: SESSION, text: 'ping' }, () => {})
    assert.equal(result.turnEnded, 'failed')
    assert.equal(result.error, 'offline')
  })

  it('turns one kernel turn into a full studio conversation with tool cards', async () => {
    const { harness, prompts } = fakeHarness(TURN_EVENTS)
    const port = new SdkKernelPort({ harness, now: () => new Date(1_700_000_000_000) })
    const events: ConversationRuntimeEvent[] = []
    const result = await port.prompt({ sessionId: SESSION, text: 'ping' }, event => events.push(event))

    assert.deepEqual(prompts, ['ping'])
    assert.equal(result.turnEnded, 'completed')
    assert.equal(result.finalText, 'pong')

    const kinds = events.map(event => event.kind)
    assert.deepEqual(kinds, [
      'conversation.message.started',
      'conversation.message.completed',
      'conversation.tool.started',
      'conversation.tool.completed',
      'conversation.message.started',
      'conversation.message.delta',
      'conversation.message.delta',
      'conversation.message.delta',
      'conversation.message.completed',
      'conversation.turn.completed',
    ])

    const userItem = events[1]
    assert.equal(userItem?.kind, 'conversation.message.completed')
    if (userItem?.kind === 'conversation.message.completed') {
      assert.equal(userItem.item.role, 'user')
      assert.deepEqual(userItem.item.content, [{ type: 'text', text: 'ping' }])
      assert.equal(userItem.item.parentId, null)
    }

    const toolStart = events[2]
    assert.equal(toolStart?.kind, 'conversation.tool.started')
    if (toolStart?.kind === 'conversation.tool.started') {
      assert.equal(toolStart.toolName, 'shell')
      assert.deepEqual(toolStart.arguments, { command: 'uname -a' })
      assert.equal(toolStart.turnId, 'turn-1')
    }

    const deltas = events.filter((event): event is Extract<ConversationRuntimeEvent, { kind: 'conversation.message.delta' }> => event.kind === 'conversation.message.delta')
    assert.deepEqual(deltas.map(delta => delta.blockType), ['thinking', 'text', 'text'])
    assert.deepEqual(deltas.map(delta => delta.delta), ['thinking', 'po', 'ng'])

    const assistantItem = events[8]
    assert.equal(assistantItem?.kind, 'conversation.message.completed')
    if (assistantItem?.kind === 'conversation.message.completed') {
      assert.equal(assistantItem.item.itemId, 'assistant-1')
      assert.equal(assistantItem.item.parentId, 'user-1')
      assert.deepEqual(assistantItem.item.content.map(block => block.type), ['thinking', 'text', 'toolCall'])
    }

    const toolResult = events[3]
    assert.equal(toolResult?.kind, 'conversation.tool.completed')
    if (toolResult?.kind === 'conversation.tool.completed') {
      assert.equal(toolResult.result.output, 'Linux')
      assert.equal(toolResult.result.isError, false)
    }
  })

  it('reports an aborted turn when the kernel aborts', async () => {
    const { harness } = fakeHarness([
      { type: 'turn/start', seq: 1, time: 1_700_000_000_000, data: { turn: 2 } },
      { type: 'turn/end', seq: 2, time: 1_700_000_000_000, data: { reason: 'aborted' } },
    ])
    const port = new SdkKernelPort({ harness, now: () => new Date(1_700_000_000_000) })
    const events: ConversationRuntimeEvent[] = []
    const result = await port.prompt({ sessionId: SESSION, text: 'stop' }, event => events.push(event))
    assert.equal(result.turnEnded, 'aborted')
    assert.equal(events.at(-1)?.kind, 'conversation.turn.aborted')
  })

  it('keeps non-JSON tool arguments as the raw string instead of dropping them', async () => {
    const { harness } = fakeHarness([
      { type: 'turn/start', seq: 1, time: 1_700_000_000_000, data: { turn: 3 } },
      { type: 'tool/call', seq: 2, time: 1_700_000_000_000, data: { callId: 'tool-2', name: 'shell', arguments: 'echo hi' } },
      { type: 'turn/end', seq: 3, time: 1_700_000_000_000, data: { reason: 'completed' } },
    ])
    const port = new SdkKernelPort({ harness })
    const events: ConversationRuntimeEvent[] = []
    await port.prompt({ sessionId: SESSION, text: 'go' }, event => events.push(event))
    const call = events.find(event => event.kind === 'conversation.tool.started')
    assert.equal(call?.kind, 'conversation.tool.started')
    if (call?.kind === 'conversation.tool.started') assert.equal(call.arguments, 'echo hi')
  })

  it('adopts the kernel session id when the bridge has none', async () => {
    const { harness } = fakeHarness([])
    const port = new SdkKernelPort({ harness })
    const handle = await port.ensureSession()
    assert.equal(handle.sessionId, SESSION)
  })
})
