/**
 * `session.model.set`: a switch either lands in the kernel or is refused.
 *
 * The panel that sends this shows the route that will serve the next turn, so a
 * receipt saying "completed" has to mean the kernel selected it — not that the
 * bridge accepted the string and moved on.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { RequestId, RuntimeEpoch, SessionId, StudioEventEnvelope, StudioReceipt, StudioRequest } from '@tarness/studio-protocol'
import { BridgeSessionHub, type BridgeSink } from '../src/session-hub.js'
import type { KernelModelRoute, KernelPort, KernelPromptRequest } from '../src/kernel-port.js'

const SESSION = 'session-1' as SessionId
const FIXED_TIME = '2026-01-01T00:00:00.000Z'

interface Recorder {
  readonly call: (request: StudioRequest) => Promise<{ receipts: StudioReceipt[]; events: StudioEventEnvelope[] }>
}

function recorder(kernel: KernelPort): Recorder {
  const hub = new BridgeSessionHub({ kernel, instanceId: 'runtime-test', sessionId: SESSION, now: () => new Date(FIXED_TIME) })
  return {
    async call(request) {
      const receipts: StudioReceipt[] = []
      const events: StudioEventEnvelope[] = []
      const sink: BridgeSink = {
        event: envelope => events.push(envelope),
        receipt: receipt => receipts.push(receipt),
        snapshot: () => {},
      }
      await hub.start()
      await hub.execute(request, sink)
      return { receipts, events }
    },
  }
}

/** Kernel that only reports the route it was asked for. */
function switchableKernel(seen: KernelModelRoute[]): KernelPort {
  return {
    identity: { runtimeVersion: 'test', upstreamVersion: 'test', upstreamCommit: 'test' },
    async ensureSession(sessionId) {
      return { sessionId: sessionId ?? SESSION }
    },
    async prompt(_request: KernelPromptRequest) {
      return { turnEnded: 'completed' as const, finalText: '' }
    },
    async setModel(_sessionId, route) {
      seen.push(route)
      return route
    },
  }
}

function request(selector: string, thinking?: 'high' | 'auto'): StudioRequest {
  return {
    type: 'studio.request',
    frameId: 'frame-1' as never,
    runtimeEpoch: 1 as RuntimeEpoch,
    requestId: 'request-1' as RequestId,
    operation: { kind: 'session.model.set', selector, ...thinking === undefined ? {} : { thinking } },
  } as StudioRequest
}

describe('session.model.set', () => {
  it('selects the route in the kernel and reports what it selected', async () => {
    const seen: KernelModelRoute[] = []
    const { receipts, events } = await recorder(switchableKernel(seen)).call(request('deepseek/deepseek-chat'))
    assert.deepEqual(seen, [{ provider: 'deepseek', model: 'deepseek-chat' }])
    const receipt = receipts[0]
    assert.equal(receipt?.status, 'completed')
    assert.deepEqual(receipt?.result, { selector: 'deepseek/deepseek-chat', provider: 'deepseek', model: 'deepseek-chat', thinking: 'auto' })
    // A route change invalidates what panels already hold.
    assert.equal((events.at(-1)?.event as { kind?: string } | undefined)?.kind, 'state.changed')
  })

  it('keeps the provider separator at the first slash so slashed model ids survive', async () => {
    const seen: KernelModelRoute[] = []
    await recorder(switchableKernel(seen)).call(request('openrouter/qwen/qwen3-235b'))
    assert.deepEqual(seen, [{ provider: 'openrouter', model: 'qwen/qwen3-235b' }])
  })

  it('forwards a pinned thinking level and drops the auto sentinel', async () => {
    const pinned: KernelModelRoute[] = []
    await recorder(switchableKernel(pinned)).call(request('deepseek/deepseek-reasoner', 'high'))
    assert.deepEqual(pinned, [{ provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }])
    const auto: KernelModelRoute[] = []
    await recorder(switchableKernel(auto)).call(request('deepseek/deepseek-reasoner', 'auto'))
    assert.deepEqual(auto, [{ provider: 'deepseek', model: 'deepseek-reasoner' }])
  })

  it('refuses a selector without a provider instead of guessing one', async () => {
    const seen: KernelModelRoute[] = []
    const { receipts } = await recorder(switchableKernel(seen)).call(request('deepseek-chat'))
    assert.deepEqual(seen, [])
    assert.equal(receipts[0]?.status, 'rejected')
    assert.equal(receipts[0]?.error?.code, 'INVALID_ARGUMENT')
  })

  it('says the capability is unavailable when the kernel cannot switch', async () => {
    const kernel: KernelPort = {
      identity: { runtimeVersion: 'test', upstreamVersion: 'test', upstreamCommit: 'test' },
      async ensureSession(sessionId) {
        return { sessionId: sessionId ?? SESSION }
      },
      async prompt() {
        return { turnEnded: 'completed' as const, finalText: '' }
      },
    }
    const { receipts } = await recorder(kernel).call(request('deepseek/deepseek-chat'))
    assert.equal(receipts[0]?.status, 'rejected')
    assert.equal(receipts[0]?.error?.code, 'CAPABILITY_UNAVAILABLE')
  })

  it('surfaces a kernel refusal as a blocked command, not a completed switch', async () => {
    const kernel: KernelPort = {
      ...switchableKernel([]),
      async setModel() {
        throw new Error('provider "ghost" has no adapter in this runtime')
      },
    }
    const { receipts } = await recorder(kernel).call(request('ghost/model-x'))
    assert.equal(receipts[0]?.status, 'rejected')
    assert.equal(receipts[0]?.error?.code, 'COMMAND_BLOCKED')
    assert.match(receipts[0]?.error?.message ?? '', /no adapter/u)
  })
})