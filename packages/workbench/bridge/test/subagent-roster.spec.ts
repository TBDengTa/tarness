/**
 * The agent roster is the only thing the panel can show about subagents, and it
 * has to be true: a row appears because the kernel said so, and it disappears
 * from "running" only when the kernel says the child ended.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { RequestId, RuntimeEpoch, SessionId, StudioEventEnvelope, StudioReceipt, StudioRequest } from '@tarness/studio-protocol'
import { BridgeSessionHub, type BridgeSink } from '../src/session-hub.js'
import type { KernelPort, KernelPromptRequest, KernelSubagentEvent } from '../src/kernel-port.js'

const SESSION = 'session-1' as SessionId
const FIXED_TIME = '2026-01-01T00:00:00.000Z'

interface Harness {
  readonly hub: BridgeSessionHub
  readonly emit: (event: KernelSubagentEvent) => void
  readonly unsubscribed: () => boolean
}

async function started(kernel?: Partial<KernelPort>): Promise<Harness> {
  let sink: ((event: KernelSubagentEvent) => void) | undefined
  let unsubscribed = false
  const base: KernelPort = {
    identity: { runtimeVersion: 'test', upstreamVersion: 'test', upstreamCommit: 'test' },
    async ensureSession(sessionId) {
      return { sessionId: sessionId ?? SESSION }
    },
    async prompt(_request: KernelPromptRequest) {
      return { turnEnded: 'completed' as const, finalText: '' }
    },
    observeSubagents(emit) {
      sink = emit
      return () => {
        unsubscribed = true
      }
    },
    ...kernel,
  }
  const hub = new BridgeSessionHub({ kernel: base, instanceId: 'runtime-test', sessionId: SESSION, now: () => new Date(FIXED_TIME) })
  await hub.start()
  return {
    hub,
    emit: event => sink?.(event),
    unsubscribed: () => unsubscribed,
  }
}

describe('subagent roster', () => {
  it('adds a running row on start and keeps the parent link', async () => {
    const harness = await started()
    harness.emit({ kind: 'started', parentSessionId: 'parent-1', childSessionId: 'child-1' })
    const [row] = harness.hub.snapshot().agents
    assert.equal(row?.agentId, 'child-1')
    assert.equal(row?.status, 'running')
    assert.equal(row?.hasLiveSession, true)
    assert.equal(row?.hasTranscript, false)
    assert.deepEqual(row?.activeJobIds, [])
    assert.equal(row?.parentAgentId, 'parent-1')
  })

  it('releases the row with the child summary when the run ends well', async () => {
    const harness = await started()
    harness.emit({ kind: 'started', parentSessionId: 'parent-1', childSessionId: 'child-1' })
    harness.emit({
      kind: 'finished',
      provider: 'local',
      agentId: 'child-1',
      parentSessionId: 'parent-1',
      childSessionId: 'child-1',
      status: 'ok',
      stopReason: 'completed',
      summary: 'edited three files',
    })
    const agents = harness.hub.snapshot().agents
    assert.equal(agents.length, 1, 'a finish must update the row, not add another')
    assert.equal(agents[0]?.status, 'released')
    assert.equal(agents[0]?.hasLiveSession, false)
    assert.equal(agents[0]?.summary, 'edited three files')
    assert.equal(agents[0]?.kind, 'local')
  })

  it('marks a failed run as failed instead of released', async () => {
    const harness = await started()
    harness.emit({ kind: 'started', parentSessionId: 'p', childSessionId: 'child-err' })
    harness.emit({
      kind: 'finished',
      provider: 'local',
      agentId: 'child-err',
      parentSessionId: 'p',
      childSessionId: 'child-err',
      status: 'error',
      stopReason: 'max-steps',
    })
    assert.equal(harness.hub.snapshot().agents[0]?.status, 'failed')
  })

  it('keeps several children apart and lists the most recent activity last', async () => {
    const harness = await started()
    harness.emit({ kind: 'started', parentSessionId: 'p', childSessionId: 'child-a' })
    harness.emit({ kind: 'started', parentSessionId: 'p', childSessionId: 'child-b' })
    assert.deepEqual(harness.hub.snapshot().agents.map(row => row.agentId), ['child-a', 'child-b'])
  })

  it('pushes state.changed to an attached connection but not to a detached one', async () => {
    const harness = await started()
    const events: StudioEventEnvelope[] = []
    const sink: BridgeSink = { event: envelope => events.push(envelope), receipt: () => {}, snapshot: () => {} }
    harness.hub.attachSink(sink)
    harness.emit({ kind: 'started', parentSessionId: 'p', childSessionId: 'child-1' })
    assert.equal(events.length, 1)
    assert.equal((events[0]?.event as { kind?: string }).kind, 'state.changed')
    harness.hub.detachSink()
    harness.emit({ kind: 'started', parentSessionId: 'p', childSessionId: 'child-2' })
    assert.equal(events.length, 1, 'a detached socket must not be written to')
  })

  it('unsubscribes when the hub is disposed', async () => {
    const harness = await started()
    assert.equal(harness.unsubscribed(), false)
    await harness.hub.dispose()
    assert.equal(harness.unsubscribed(), true)
  })

  it('stays empty and usable when the kernel does not report subagents', async () => {
    const hub = new BridgeSessionHub({
      kernel: {
        identity: { runtimeVersion: 'test', upstreamVersion: 'test', upstreamCommit: 'test' },
        async ensureSession(sessionId) {
          return { sessionId: sessionId ?? SESSION }
        },
        async prompt() {
          return { turnEnded: 'completed' as const, finalText: '' }
        },
      },
      instanceId: 'runtime-test',
      sessionId: SESSION,
      now: () => new Date(FIXED_TIME),
    })
    await hub.start()
    assert.deepEqual(hub.snapshot().agents, [])
    const receipts: StudioReceipt[] = []
    await hub.execute(
      { type: 'studio.request', requestId: 'r1' as RequestId, runtimeEpoch: 1 as RuntimeEpoch, operation: { kind: 'runtime.snapshot' } } as StudioRequest,
      { event: () => {}, receipt: receipt => receipts.push(receipt), snapshot: () => {} },
    )
    assert.equal(receipts.length, 0, 'a snapshot is not a receipt')
  })
})