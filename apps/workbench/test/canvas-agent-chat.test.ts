import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CanvasAgentChatAdapter,
  canvasAgentChatStateSignature,
  normalizeCanvasAgentChatState,
  normalizeCanvasAgentCommandResult,
} from '../src/canvas-agent-chat.js'
import type { CanvasAgentChatState, CanvasAgentCommandResult } from '../src/canvas-service-shared.js'

function createAdapter(timeoutMs = 200) {
  const requests: Array<{ id: string; command: Record<string, unknown> }> = []
  const adapter = new CanvasAgentChatAdapter({
    sendCommand: (request) => {
      requests.push(request as unknown as { id: string; command: Record<string, unknown> })
      return true
    },
  }, { requestTimeoutMs: timeoutMs, now: () => 1_700_000_000_000 })
  const states: CanvasAgentChatState[] = []
  adapter.subscribe(state => states.push(state))
  return { adapter, requests, states }
}

async function waitForPending(adapter: CanvasAgentChatAdapter, requests: Array<{ id: string; command: Record<string, unknown> }>, expected: number) {
  for (let attempt = 0; attempt < 40 && requests.length < expected; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(requests.length, expected)
}

test('normalizes malformed snapshots and command results defensively', () => {
  assert.equal(normalizeCanvasAgentChatState(null), undefined)
  assert.equal(normalizeCanvasAgentChatState({ available: 'yes', ready: true, running: false }), undefined)
  const state = normalizeCanvasAgentChatState({
    available: true,
    ready: true,
    running: true,
    projectId: '  project-1  ',
    model: '  GPT-4o  ',
    thinking: '正在思考…',
    alert: ' 存储失败 ',
    messages: [
      { id: 'a', role: 'user', text: '  画一个圆  ' },
      { role: 'assistant', text: '好的' },
      { id: 'c', role: 'tool', text: '读取画布', label: '读取画布', status: 'running' },
      { id: 'd', role: 'error', text: '模型调用失败' },
      { id: 'e', role: 'unknown', text: '跳过' },
      { id: 'f', role: 'assistant', text: '   ' },
    ],
    models: [
      { value: 'openai/gpt-4o\u0000默认渠道', label: 'GPT-4o', description: '默认渠道', selected: true },
      { value: 'openai/gpt-4o\u0000默认渠道', label: '重复项' },
      { label: '无 value 模型' },
      { label: '' },
    ],
    updatedAt: 'bad',
  }, () => 123)
  assert.ok(state)
  assert.equal(state.updatedAt, 123)
  assert.equal(state.projectId, 'project-1')
  assert.equal(state.model, 'GPT-4o')
  assert.equal(state.alert, '存储失败')
  assert.deepEqual(state.messages.map(message => message.role), ['user', 'assistant', 'tool', 'error'])
  assert.equal(state.messages[2]?.status, 'running')
  assert.equal(state.models.length, 2)
  assert.equal(state.models[0]?.selected, true)

  const failure = normalizeCanvasAgentCommandResult({ ok: false, error: ' 模型不可用 ' })
  assert.deepEqual(failure, { ok: false, error: '模型不可用' })
  const bad = normalizeCanvasAgentCommandResult('oops')
  assert.equal(bad.ok, false)
  const success = normalizeCanvasAgentCommandResult({
    ok: true,
    models: [{ value: 'v', label: '模型' }],
    model: ' 模型 ',
    state: { available: true, ready: true, running: false, messages: [], models: [] },
  }, () => 456)
  assert.equal(success.ok, true)
  if (success.ok) assert.equal(success.state?.updatedAt, 456)
})

test('accepts streaming page snapshots and deduplicates unchanged state', async () => {
  const { adapter, states } = createAdapter()
  const base = {
    available: true,
    ready: true,
    running: true,
    messages: [
      { id: 'msg-0', role: 'user', text: '画一只猫' },
      { id: 'msg-1', role: 'assistant', text: '正在' },
    ],
    models: [],
  }
  adapter.handlePageSnapshot({ ...base, updatedAt: 1 })
  adapter.handlePageSnapshot({ ...base, updatedAt: 2 })
  assert.equal(states.length, 1)
  adapter.handlePageSnapshot({
    ...base,
    messages: [
      { id: 'msg-0', role: 'user', text: '画一只猫' },
      { id: 'msg-1', role: 'assistant', text: '正在生成画面' },
      { id: 'msg-2', role: 'tool', text: '读取画布', label: '读取画布', status: 'done' },
    ],
    updatedAt: 3,
  })
  assert.equal(states.length, 2)
  assert.equal(states[1]?.messages[1]?.text, '正在生成画面')
  assert.equal(states[1]?.messages[2]?.status, 'done')
  assert.equal(canvasAgentChatStateSignature(states[0]) === canvasAgentChatStateSignature(states[1]), false)
})

test('send/stop/new-conversation commands correlate results and stream state updates', async () => {
  const { adapter, requests, states } = createAdapter()
  const sending = adapter.sendMessage('  画一个圆  ')
  await waitForPending(adapter, requests, 1)
  assert.deepEqual(requests[0]?.command, { kind: 'send', text: '画一个圆' })
  const result: CanvasAgentCommandResult = {
    ok: true,
    state: {
      available: true,
      ready: false,
      running: true,
      messages: [{ id: 'msg-0', role: 'user', text: '画一个圆' }],
      models: [],
      updatedAt: 1,
    },
  }
  assert.equal(adapter.handleCommandResult({ id: 'unknown', result }), false)
  assert.equal(adapter.handleCommandResult({ id: requests[0]!.id, result }), true)
  const resolved = await sending
  assert.equal(resolved.ok, true)
  assert.equal(states.length, 1)
  assert.equal(states[0]?.running, true)

  const busy = await adapter.sendMessage('再画一个')
  assert.equal(busy.ok, false)
  if (!busy.ok) assert.match(busy.error, /正在回复/)

  const stop = adapter.stopMessage()
  await waitForPending(adapter, requests, 2)
  assert.deepEqual(requests[1]?.command, { kind: 'stop' })
  adapter.handleCommandResult({
    id: requests[1]!.id,
    result: {
      ok: true,
      state: {
        available: true,
        ready: true,
        running: false,
        messages: [{ id: 'msg-0', role: 'user', text: '画一个圆' }, { id: 'msg-1', role: 'assistant', text: '完成' }],
        models: [],
      },
    },
  })
  const stopped = await stop
  assert.equal(stopped.ok, true)
  assert.equal(adapter.getState()?.running, false)

  const reset = adapter.newConversation()
  await waitForPending(adapter, requests, 3)
  assert.deepEqual(requests[2]?.command, { kind: 'new-conversation' })
  adapter.handleCommandResult({
    id: requests[2]!.id,
    result: { ok: true, state: { available: true, ready: true, running: false, messages: [], models: [] } },
  })
  assert.equal((await reset).ok, true)
  assert.equal(adapter.getState()?.messages.length, 0)
})

test('model listing and selection update cached state, including tool errors', async () => {
  const { adapter, requests, states } = createAdapter()
  adapter.handlePageSnapshot({
    available: true,
    ready: true,
    running: false,
    messages: [],
    models: [],
    model: 'GPT-4o',
  })
  const listing = adapter.listModels()
  await waitForPending(adapter, requests, 1)
  assert.deepEqual(requests[0]?.command, { kind: 'list-models' })
  adapter.handleCommandResult({
    id: requests[0]!.id,
    result: {
      ok: true,
      model: 'GPT-4o',
      models: [
        { value: 'a\u0000默认', label: 'GPT-4o', description: '默认', selected: true },
        { value: 'b\u0000备用', label: 'Claude Sonnet', description: '备用' },
      ],
    },
  })
  assert.equal((await listing).ok, true)
  assert.equal(adapter.getState()?.models.length, 2)
  assert.equal(adapter.getState()?.models[0]?.selected, true)
  assert.equal(states.length, 2)

  const selecting = adapter.selectModel('b\u0000备用')
  await waitForPending(adapter, requests, 2)
  assert.deepEqual(requests[1]?.command, { kind: 'select-model', model: 'b\u0000备用' })
  adapter.handleCommandResult({
    id: requests[1]!.id,
    result: { ok: true, model: 'Claude Sonnet', models: [{ value: 'b\u0000备用', label: 'Claude Sonnet', description: '备用', selected: true }] },
  })
  assert.equal((await selecting).ok, true)
  assert.equal(adapter.getState()?.model, 'Claude Sonnet')

  const failed = adapter.sendMessage('测试错误')
  await waitForPending(adapter, requests, 3)
  adapter.handleCommandResult({ id: requests[2]!.id, result: { ok: false, error: '当前调用方式尚未支持画布操作' } })
  const failedResult = await failed
  assert.equal(failedResult.ok, false)
  if (!failedResult.ok) assert.match(failedResult.error, /尚未支持/)
})

test('rejects invalid input, unavailable transport, timeouts, and interrupts safely', async () => {
  const noTransport = new CanvasAgentChatAdapter({ sendCommand: () => false }, { requestTimeoutMs: 20 })
  assert.equal((await noTransport.sendMessage('   ')).ok, false)
  const unavailable = await noTransport.listModels()
  assert.equal(unavailable.ok, false)
  if (!unavailable.ok) assert.match(unavailable.error, /尚未就绪/)

  const { adapter, requests } = createAdapter(30)
  const timedOut = await adapter.stopMessage()
  assert.equal(timedOut.ok, false)
  if (!timedOut.ok) assert.match(timedOut.error, /超时/)

  const pending = adapter.listModels()
  await waitForPending(adapter, requests, 2)
  adapter.interrupt('画布已重新载入，请稍后重试。')
  const interrupted = await pending
  assert.equal(interrupted.ok, false)
  if (!interrupted.ok) assert.equal(interrupted.error, '画布已重新载入，请稍后重试。')
  assert.equal(adapter.getState(), undefined)

  assert.equal((await adapter.selectModel('')).ok, false)
})