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
  assert.deepEqual(reply.usage, { input: 30, output: 6, total: 36 })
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
