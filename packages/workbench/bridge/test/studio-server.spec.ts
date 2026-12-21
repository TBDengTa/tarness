/**
 * End-to-end loop test: a real frame codec, a real handshake, a real hub, and a
 * fake kernel behind a duplex pair.
 *
 * Everything the workbench host will do to this bridge — handshake, snapshot,
 * prompt, transcript read, refusal of an operation P2 does not implement — is
 * exercised here against the strict parsers the host itself uses.
 */

import assert from 'node:assert/strict'
import { Duplex } from 'node:stream'
import { describe, it } from 'node:test'
import {
  FrameDecoder,
  STUDIO_PROTOCOL_VERSION,
  encodeFrame,
  parseOperatorStateSnapshot,
  parseStudioEventEnvelope,
  parseStudioHelloResponse,
  parseStudioReceipt,
  parseStudioSnapshotResponse,
} from '@tarness/studio-protocol'
import type {
  CapabilityManifest,
  ConversationRuntimeEvent,
  RequestId,
  RuntimeEpoch,
  SessionId,
  StudioEventEnvelope,
  StudioReceipt,
  StudioRequest,
} from '@tarness/studio-protocol'
import { BridgeSessionHub } from '../src/session-hub.js'
import { attachStudioBridge, verifyChallengeProof } from '../src/studio-server.js'
import type { KernelPort, KernelPromptRequest, KernelPromptResult } from '../src/kernel-port.js'
import type { StudioBridgeServer } from '../src/studio-server.js'

const TOKEN = 'test-token'
const INSTANCE = 'runtime-test-1'
const SESSION = 'session-1' as SessionId
const FIXED_TIME = '2026-01-01T00:00:00.000Z'

/** Two duplexes wired to each other, so the bridge sees a real byte stream. */
function duplexPair(): [Duplex, Duplex] {
  const ab = new Duplex({ read() {} })
  const ba = new Duplex({ read() {} })
  const left = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      ba.push(chunk)
      callback()
    },
  })
  const right = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      ab.push(chunk)
      callback()
    },
  })
  ab.on('data', (chunk: Buffer) => left.push(chunk))
  ba.on('data', (chunk: Buffer) => right.push(chunk))
  return [left, right]
}

/** A kernel port that answers one prompt with a canned two-message turn. */
function fakeKernel(): KernelPort {
  return {
    identity: {
      runtimeVersion: '0.2.3-alpha.4',
      upstreamVersion: '0.2.3-alpha.4',
      upstreamCommit: 'deadbeef',
      provider: 'deepseek',
      model: 'deepseek-chat',
    },
    async ensureSession(sessionId) {
      return { sessionId: sessionId ?? SESSION }
    },
    async prompt(request: KernelPromptRequest, sink): Promise<KernelPromptResult> {
      const turnId = 'turn-1'
      sink({
        kind: 'conversation.message.started',
        sessionId: request.sessionId,
        turnId,
        messageId: 'user-1',
        role: 'user',
        createdAt: FIXED_TIME,
      })
      sink({
        kind: 'conversation.message.completed',
        sessionId: request.sessionId,
        turnId,
        messageId: 'user-1',
        item: { kind: 'message', itemId: 'user-1', parentId: null, createdAt: FIXED_TIME, role: 'user', content: [{ type: 'text', text: request.text }] },
      })
      sink({
        kind: 'conversation.message.started',
        sessionId: request.sessionId,
        turnId,
        messageId: 'assistant-1',
        role: 'assistant',
        createdAt: FIXED_TIME,
      })
      sink({
        kind: 'conversation.message.delta',
        sessionId: request.sessionId,
        turnId,
        messageId: 'assistant-1',
        blockId: 'text-0',
        blockType: 'text',
        delta: 'pong',
      })
      sink({
        kind: 'conversation.message.completed',
        sessionId: request.sessionId,
        turnId,
        messageId: 'assistant-1',
        item: {
          kind: 'message',
          itemId: 'assistant-1',
          parentId: 'user-1',
          createdAt: FIXED_TIME,
          role: 'assistant',
          content: [{ type: 'toolCall', toolCallId: 'tool-1', toolName: 'shell', arguments: { command: 'uname -a' } }, { type: 'text', text: 'pong' }],
        },
      })
      sink({
        kind: 'conversation.tool.started',
        sessionId: request.sessionId,
        turnId,
        messageId: 'assistant-1',
        toolCallId: 'tool-1',
        toolName: 'shell',
        arguments: { command: 'uname -a', apiKey: 'sk-should-be-redacted' },
        startedAt: FIXED_TIME,
      })
      sink({
        kind: 'conversation.tool.completed',
        sessionId: request.sessionId,
        turnId,
        toolCallId: 'tool-1',
        result: { type: 'toolResult', toolCallId: 'tool-1', output: 'Linux tarness', isError: false },
        completedAt: FIXED_TIME,
      })
      sink({ kind: 'conversation.turn.completed', sessionId: request.sessionId, turnId })
      return { turnEnded: 'completed', finalText: 'pong' }
    },
    async close() {},
  }
}

interface Harness {
  readonly frames: unknown[]
  readonly server: StudioBridgeServer
  readonly client: Duplex
  send(body: unknown, frameId: string): void
  waitForFrames(count: number): Promise<void>
}

async function boot(kernel = fakeKernel()): Promise<Harness> {
  const [serverSide, clientSide] = duplexPair()
  const hub = new BridgeSessionHub({ kernel, instanceId: INSTANCE, now: () => new Date(FIXED_TIME) })
  const server = attachStudioBridge(serverSide, {
    hub,
    identity: fakeKernel().identity,
    instanceId: INSTANCE,
    token: TOKEN,
    now: () => new Date(FIXED_TIME),
  })
  const frames: unknown[] = []
  const decoder = new FrameDecoder()
  clientSide.on('data', (chunk: Buffer) => {
    for (const frame of decoder.push(chunk)) frames.push(frame.body)
  })
  const waitForFrames = async (count: number): Promise<void> => {
    const deadline = Date.now() + 5_000
    while (frames.length < count) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${count} frames, saw ${frames.length}`)
      await new Promise(resolve => setTimeout(resolve, 5))
    }
  }
  return {
    frames,
    server,
    client: clientSide,
    send: (body, frameId) => {
      clientSide.write(encodeFrame(frameId, 0 as RuntimeEpoch, body))
    },
    waitForFrames,
  }
}

function asReceipt(value: unknown): StudioReceipt {
  return parseStudioReceipt(value)
}

function asEvent(value: unknown): StudioEventEnvelope {
  return parseStudioEventEnvelope(value) as unknown as StudioEventEnvelope
}

describe('studio bridge loop', () => {
  it('reports an unregistered provider without disclosing kernel diagnostics', async () => {
    const harness = await boot({
      ...fakeKernel(),
      async ensureSession() { throw new Error('no adapter registered for provider "private-name"') },
    })
    try {
      harness.send({
        type: 'studio.hello',
        requestId: 'req-hello',
        supportedProtocolVersions: [STUDIO_PROTOCOL_VERSION],
        requiredProfile: 'full-parity-v1',
        challenge: 'challenge-abc',
      }, 'hello:req-hello')
      await harness.waitForFrames(1)
      const receipt = asReceipt(harness.frames[0])
      assert.equal(receipt.requestId, 'req-hello')
      assert.equal(receipt.error?.code, 'CAPABILITY_UNAVAILABLE')
      assert.doesNotMatch(JSON.stringify(receipt), /private-name/)
    } finally {
      await harness.server.close()
    }
  })

  it('answers the handshake with a verifiable proof and an honest manifest', async () => {
    const harness = await boot()
    const challenge = 'challenge-abc'
    harness.send(
      {
        type: 'studio.hello',
        requestId: 'req-hello',
        supportedProtocolVersions: [STUDIO_PROTOCOL_VERSION],
        requiredProfile: 'full-parity-v1',
        challenge,
      },
      'hello:req-hello',
    )
    await harness.waitForFrames(1)
    const hello = parseStudioHelloResponse(harness.frames[0])
    assert.equal(hello.selectedProtocolVersion, STUDIO_PROTOCOL_VERSION)
    assert.equal(hello.runtimeInstanceId, INSTANCE)
    assert.equal(hello.runtimeVersion, '0.2.3-alpha.4')
    assert.equal(hello.upstreamCommit, 'deadbeef')
    assert.ok(verifyChallengeProof(TOKEN, challenge, INSTANCE, hello.challengeProof), 'proof must verify')
    assert.equal(hello.capabilityManifest.profile, 'limited')

    const byId = new Map(hello.capabilityManifest.capabilities.map(entry => [entry.id, entry.grade]))
    // The capability gate is keyed by operation kind: what P2 serves must be
    // stable, and what it does not serve must be unavailable rather than missing.
    assert.equal(byId.get('core.prompt'), 'stable')
    assert.equal(byId.get('core.followUp'), 'stable')
    assert.equal(byId.get('runtime.snapshot'), 'stable')
    assert.equal(byId.get('core.abort'), 'stable')
    assert.equal(byId.get('core.steer'), 'unavailable')
    await harness.server.close()
  })

  it('re-serves the capability manifest on demand so a panel can refresh without reconnecting', async () => {
    const harness = await boot()
    harness.send(
      { type: 'studio.hello', requestId: 'req-hello', supportedProtocolVersions: [STUDIO_PROTOCOL_VERSION], requiredProfile: 'full-parity-v1', challenge: 'c' },
      'hello:req-hello',
    )
    await harness.waitForFrames(1)
    const hello = parseStudioHelloResponse(harness.frames[0])

    harness.send(
      {
        type: 'studio.request',
        requestId: 'req-caps',
        runtimeEpoch: 1 as RuntimeEpoch,
        operation: { kind: 'runtime.capabilities' },
      },
      'request:req-caps',
    )
    await harness.waitForFrames(2)

    const receipt = asReceipt(harness.frames[1])
    assert.equal(receipt.status, 'completed')
    const manifest = receipt.result as unknown as CapabilityManifest
    // The query must agree with the handshake: a panel that refreshes cannot
    // start showing a different capability set than the one it connected under.
    assert.equal(manifest.hash, hello.capabilityManifest.hash)
    assert.deepEqual(manifest.profile, hello.capabilityManifest.profile)
    assert.ok(
      manifest.capabilities.some(entry => entry.id === 'runtime.capabilities' && entry.grade === 'stable'),
      'the refresh operation must describe itself as available',
    )
    await harness.server.close()
  })

  it('runs a prompt as accepted -> streamed events -> completed, without bumping state on deltas', async () => {
    const harness = await boot()
    harness.send(
      { type: 'studio.hello', requestId: 'req-hello', supportedProtocolVersions: [STUDIO_PROTOCOL_VERSION], requiredProfile: 'full-parity-v1', challenge: 'c' },
      'hello:req-hello',
    )
    await harness.waitForFrames(1)

    harness.send(
      {
        type: 'studio.request',
        requestId: 'req-prompt',
        runtimeEpoch: 1 as RuntimeEpoch,
        operation: { kind: 'core.prompt', text: 'ping' },
      },
      'request:req-prompt',
    )
    await harness.waitForFrames(15)

    const receipts = harness.frames.filter((frame): frame is StudioReceipt => (frame as { type?: string }).type === 'studio.receipt').map(asReceipt)
    assert.equal(receipts.length, 2, 'one accepted receipt and one terminal receipt')
    assert.equal(receipts[0]?.status, 'accepted')
    assert.equal(receipts[1]?.status, 'completed')
    assert.deepEqual((receipts[1]?.result as { finalText?: string } | undefined)?.finalText, 'pong')

    const events = harness.frames.filter((frame): frame is StudioEventEnvelope => (frame as { type?: string }).type === 'studio.event').map(asEvent)
    assert.equal(events.length, 12)
    let lastSeq = 0
    let lastState = 0
    for (const event of events) {
      assert.ok(Number(event.eventSeq) > lastSeq, 'eventSeq must be monotonic')
      assert.ok(Number(event.stateVersion) >= lastState, 'stateVersion must not go backwards')
      lastSeq = Number(event.eventSeq)
      lastState = Number(event.stateVersion)
    }
    const deltaIndex = events.findIndex(event => (event.event as { kind?: string }).kind === 'conversation.message.delta')
    assert.ok(deltaIndex > 0, 'the assistant delta must reach the client')
    const delta = events[deltaIndex] as StudioEventEnvelope
    const before = events[deltaIndex - 1] as StudioEventEnvelope
    assert.equal(Number(delta.eventSeq), Number(before.eventSeq) + 1, 'a delta advances eventSeq')
    assert.equal(Number(delta.stateVersion), Number(before.stateVersion), 'a pure delta must not bump stateVersion')

    // Tool card: the started event must not leak the secret-shaped argument.
    const toolStart = events.find(event => (event.event as { kind?: string }).kind === 'conversation.tool.started')
    assert.ok(toolStart !== undefined)
    const args = (toolStart.event as { arguments?: Record<string, unknown> }).arguments ?? {}
    assert.equal(args['apiKey'], '[redacted]')

    // The two-message transcript is readable and paginates from the head cursor.
    harness.send(
      { type: 'studio.request', requestId: 'req-read', runtimeEpoch: 1 as RuntimeEpoch, operation: { kind: 'session.transcript.read', limit: 10 } },
      'request:req-read',
    )
    await harness.waitForFrames(16)
    const readReceipt = asReceipt(harness.frames[15])
    assert.equal(readReceipt.status, 'completed')
    const page = readReceipt.result as { items: unknown[]; headCursor: string; hasMoreBefore: boolean }
    assert.equal(page.items.length, 2)
    assert.equal(typeof page.headCursor, 'string')
    assert.equal(page.hasMoreBefore, false)
    await harness.server.close()
  })

  it('refuses an operation P2 does not implement instead of faking it', async () => {
    const harness = await boot()
    harness.send(
      { type: 'studio.hello', requestId: 'req-hello', supportedProtocolVersions: [STUDIO_PROTOCOL_VERSION], requiredProfile: 'full-parity-v1', challenge: 'c' },
      'hello:req-hello',
    )
    await harness.waitForFrames(1)
    harness.send(
      { type: 'studio.request', requestId: 'req-abort', runtimeEpoch: 1 as RuntimeEpoch, operation: { kind: 'core.abort' } },
      'request:req-abort',
    )
    await harness.waitForFrames(2)
    const receipts = harness.frames.filter((frame): frame is StudioReceipt => (frame as { type?: string }).type === 'studio.receipt').map(asReceipt)
    const rejected = receipts.find(receipt => receipt.status === 'rejected')
    assert.ok(rejected !== undefined)
    assert.equal(rejected.error?.code, 'CAPABILITY_UNAVAILABLE')
    await harness.server.close()
  })

  it('answers runtime.snapshot with a snapshot frame rather than a receipt', async () => {
    const harness = await boot()
    harness.send(
      { type: 'studio.hello', requestId: 'req-hello', supportedProtocolVersions: [STUDIO_PROTOCOL_VERSION], requiredProfile: 'full-parity-v1', challenge: 'c' },
      'hello:req-hello',
    )
    await harness.waitForFrames(1)
    harness.send(
      { type: 'studio.request', requestId: 'req-snap', runtimeEpoch: 1 as RuntimeEpoch, operation: { kind: 'runtime.snapshot' } },
      'request:req-snap',
    )
    await harness.waitForFrames(2)
    const snapshot = parseStudioSnapshotResponse(harness.frames[1])
    assert.equal(snapshot.snapshot.sessionId, SESSION)
    assert.equal(snapshot.snapshot.isStreaming, false)
    assert.equal(snapshot.snapshot.activeCommandIds.length, 0)
    await harness.server.close()
  })

  it('rejects a prompt while another turn is streaming, and accepts a follow-up', async () => {
    // A kernel that never settles until released, so the hub is observably busy.
    let release: (() => void) | undefined
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const kernel: KernelPort = {
      identity: { runtimeVersion: 'x', upstreamVersion: 'x', upstreamCommit: 'unknown' },
      async ensureSession() {
        return { sessionId: SESSION }
      },
      async prompt(request: KernelPromptRequest, sink) {
        sink({ kind: 'conversation.message.started', sessionId: request.sessionId, turnId: 'turn-1', messageId: 'user-1', role: 'user', createdAt: FIXED_TIME })
        sink({ kind: 'conversation.message.started', sessionId: request.sessionId, turnId: 'turn-1', messageId: 'assistant-1', role: 'assistant', createdAt: FIXED_TIME })
        await gate
        sink({ kind: 'conversation.turn.completed', sessionId: request.sessionId, turnId: 'turn-1' })
        return { turnEnded: 'completed', finalText: '' }
      },
    }
    const [serverSide, clientSide] = duplexPair()
    const hub = new BridgeSessionHub({ kernel, instanceId: INSTANCE, sessionId: SESSION, now: () => new Date(FIXED_TIME) })
    const server = attachStudioBridge(serverSide, { hub, identity: kernel.identity, instanceId: INSTANCE, token: TOKEN })
    const frames: unknown[] = []
    const decoder = new FrameDecoder()
    clientSide.on('data', (chunk: Buffer) => {
      for (const frame of decoder.push(chunk)) frames.push(frame.body)
    })
    const waitFor = async (count: number): Promise<void> => {
      const deadline = Date.now() + 5_000
      while (frames.length < count) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${count} frames`)
        await new Promise(resolve => setTimeout(resolve, 5))
      }
    }

    clientSide.write(encodeFrame('hello:h', 0 as RuntimeEpoch, { type: 'studio.hello', requestId: 'h', supportedProtocolVersions: [STUDIO_PROTOCOL_VERSION], requiredProfile: 'full-parity-v1', challenge: 'c' }))
    await waitFor(1)
    clientSide.write(encodeFrame('request:p1', 1 as RuntimeEpoch, { type: 'studio.request', requestId: 'p1' as RequestId, runtimeEpoch: 1 as RuntimeEpoch, operation: { kind: 'core.prompt', text: 'first' } }))
    await waitFor(6) // accepted + command.started + state.changed + user/assistant starts

    clientSide.write(encodeFrame('request:p2', 1 as RuntimeEpoch, { type: 'studio.request', requestId: 'p2' as RequestId, runtimeEpoch: 1 as RuntimeEpoch, operation: { kind: 'core.prompt', text: 'second' } }))
    // A prompt that arrives mid-turn is answered at once instead of being queued.
    await waitFor(7)
    const busyEarly = frames.map(frame => frame as StudioReceipt).find(frame => frame.type === 'studio.receipt' && frame.status === 'rejected')
    assert.equal(busyEarly?.error?.code, 'BUSY_STREAMING')
    assert.equal(hub.snapshot().isStreaming, true)
    assert.equal(hub.snapshot().pendingMessages, 1)

    release?.()
    await waitFor(11)
    const receipts = frames.filter((frame): frame is StudioReceipt => (frame as { type?: string }).type === 'studio.receipt').map(asReceipt)
    const busy = receipts.find(receipt => receipt.status === 'rejected')
    assert.equal(busy?.error?.code, 'BUSY_STREAMING')
    await server.close()
  })
})
