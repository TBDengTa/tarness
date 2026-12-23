import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import { nativeSessionFiles, readNativeTranscript } from '../src/native-transcript.js'

test('opens concatenated v4 history frames in the recorded workspace', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tarness-native-history-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const id = 'session-history'
  const cwd = join(root, 'workspace')
  const dir = join(root, 'sessions', 'project', id)
  await mkdir(dir, { recursive: true })
  const frame = (records: unknown[]) => zstdCompressSync(records.map(record => JSON.stringify(record)).join('\n') + '\n')
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), Buffer.concat([
    frame([{ type: 'session', version: 4, id, cwd, createdAt: 1760000000000 }]),
    // The accumulated decompressed log exceeds the single-frame limit.
    ...Array.from({ length: 5 }, () => frame([{ type: 'test/padding', data: 'x'.repeat(14 * 1024 * 1024) }])),
    frame([{ type: 'user/message', data: { id: 'user-1', content: [{ type: 'text', text: 'hello' }] } }]),
    frame([{ type: 'assistant/message', data: {
      message: { id: 'reply-1', content: [{ type: 'text', text: 'hi' }] },
      usage: { inputTokens: 10, cacheReadTokens: 20, outputTokens: 6 },
    } }]),
  ]))
  assert.deepEqual(await nativeSessionFiles(join(root, 'sessions'), join(root, 'unrelated')), [])
  const [file] = await nativeSessionFiles(join(root, 'sessions'), cwd, id)
  assert.ok(file)
  const { items } = await readNativeTranscript(file)
  assert.deepEqual(items.map(item => item.itemId), ['user-1', 'reply-1'])
  const reply = items[1]
  assert.equal(reply?.kind, 'message')
  assert.deepEqual(reply.usage, { input: 10, output: 6, total: 36, cacheRead: 20 })
})

test('replays turn timing and cache usage into telemetry', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tarness-native-telemetry-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const id = 'session-telemetry'
  const cwd = join(root, 'workspace')
  const dir = join(root, 'sessions', 'project', id)
  await mkdir(dir, { recursive: true })
  const frame = (records: unknown[]) => zstdCompressSync(records.map(record => JSON.stringify(record)).join('\n') + '\n')
  const base = 1_760_000_000_000
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), Buffer.concat([
    frame([{ type: 'session', version: 4, id, cwd, createdAt: base - 10_000 }]),
    frame([
      { type: 'turn/start', data: { turn: 1 }, time: base + 10_000 },
      { type: 'user/message', data: { id: 'user-1', content: [{ type: 'text', text: 'hi' }] }, time: base + 10_000 },
      { type: 'step/start', data: { turn: 1, step: 1 }, time: base + 10_100 },
      { type: 'assistant/message', time: base + 13_600, data: {
        message: { id: 'reply-1', content: [{ type: 'text', text: 'hello' }] },
        usage: { inputTokens: 10, cacheReadTokens: 20, outputTokens: 20 },
        stream: [{ type: 'text-chunks', time0: base + 12_600, index: 0, dt: [400], texts: ['he', 'llo'] }],
      } },
      { type: 'tool/call', data: { callId: 'call-1', name: 'shell' }, time: base + 13_700 },
      { type: 'tool/result', data: { message: { toolCallId: 'call-1', content: [{ type: 'text', text: 'ok' }] } }, time: base + 14_200 },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } }, time: base + 14_500 },
    ]),
  ]))
  const [file] = await nativeSessionFiles(join(root, 'sessions'), cwd, id)
  assert.ok(file)
  const { telemetry } = await readNativeTranscript(file)
  assert.ok(telemetry)
  assert.deepEqual(telemetry.generationSpeed?.turns, [{
    id: 'turn-1', startedAt: base + 10_000, completedAt: base + 14_500, outputTokens: 20,
    inputTokens: 10, totalTokens: 50, generationMs: 1_000, ttftMs: 2_500, requestCount: 1, toolCallCount: 1,
  }])
  const latest = telemetry.generationSpeed?.latestTurn
  assert.equal(latest?.phase, 'idle')
  assert.equal(latest?.requests.length, 1)
  assert.equal(latest?.requests[0]?.ttftMs, 2_500)
  assert.equal(latest?.requests[0]?.generationMs, 1_000)
  assert.equal(latest?.tools[0]?.tool, 'shell')
  assert.equal(latest?.tools[0]?.completedAt, base + 14_200)
  assert.deepEqual(telemetry.lastCompletedTurn, {
    input: 10, output: 20, reasoning: 0, cacheRead: 20, cacheWrite: 0, total: 50, cost: 0,
    completedAt: new Date(base + 13_600).toISOString(), durationMs: 3_500, tps: 20 / 3.5,
  })
})

test('streams a single record larger than 64 MiB and tolerates a truncated tail', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tarness-native-large-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const id = 'session-large'
  const cwd = join(root, 'workspace')
  const dir = join(root, 'sessions', 'project', id)
  await mkdir(dir, { recursive: true })
  const frame = (records: unknown[]) => zstdCompressSync(records.map(record => JSON.stringify(record)).join('\n') + '\n')
  const tail = frame([{ type: 'user/message', data: { id: 'user-2', content: [{ type: 'text', text: 'after' }] } }])
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), Buffer.concat([
    frame([{ type: 'session', version: 4, id, cwd, createdAt: 1760000000000 }]),
    // A single frame decompressing to >64 MiB used to throw ERR_BUFFER_TOO_LARGE.
    frame([{ type: 'test/padding', data: 'x'.repeat(66 * 1024 * 1024) }]),
    frame([{ type: 'user/message', data: { id: 'user-1', content: [{ type: 'text', text: 'before' }] } }]),
    tail.subarray(0, tail.length - 4),
  ]))
  const [file] = await nativeSessionFiles(join(root, 'sessions'), cwd, id)
  assert.ok(file)
  const { items } = await readNativeTranscript(file)
  assert.deepEqual(items.map(item => item.itemId), ['user-1'])
})
