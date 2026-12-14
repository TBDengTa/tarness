/**
 * Kernel -> bridge mapping for subagent lifecycle.
 *
 * The kernel speaks its own notification shapes; the bridge keeps a report of
 * only what the panel renders. Anything that is not a lifecycle notification
 * must be ignored, and a summary must be bounded before it reaches a row.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { SessionId } from '@tarness/studio-protocol'
import { SdkKernelPort } from '../src/sdk-kernel-port.js'
import type { HarnessLike, HarnessNotificationLike, KernelSubagentEvent } from '../src/index.js'

const SESSION = 'session-1' as SessionId

function harnessReporting(notifications: unknown[]): { harness: HarnessLike; closed: () => boolean } {
  const queue = [...notifications]
  let closed = false
  const harness: HarnessLike = {
    async start() {},
    client: {
      subscribeSessionTree() {
        return { async next() { throw new Error('unused') }, close() {} }
      },
      async prompt() { return 'msg-1' },
      subscribe() {
        return {
          async next(): Promise<HarnessNotificationLike> {
            const notification = queue.shift()
            if (notification === undefined) throw new Error('stream exhausted')
            return notification as HarnessNotificationLike
          },
          close() {
            closed = true
          },
        }
      },
    },
    session(sessionId) {
      return { id: sessionId ?? SESSION }
    },
    async close() {},
  }
  return { harness, closed: () => closed }
}

/** Let the pump drain its queue. */
function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 40))
}

describe('subagent lifecycle mapping', () => {
  it('reports a start and a finish with the provider name kept verbatim', async () => {
    const { harness } = harnessReporting([
      { method: 'subagent.started', params: { parentSessionId: 'parent', childSessionId: 'child' } },
      { method: 'session.event', params: { sessionId: 'child', event: {} } },
      {
        method: 'subagent.finished',
        params: {
          provider: 'local-task',
          agentId: 'child',
          parentSessionId: 'parent',
          childSessionId: 'child',
          status: 'ok',
          stopReason: 'completed',
          lastAssistantMessage: [{ type: 'reasoning', text: 'ignore me' }, { type: 'text', text: '  done  ' }],
        },
      },
    ])
    const port = new SdkKernelPort({ harness })
    const seen: KernelSubagentEvent[] = []
    port.observeSubagents(event => seen.push(event))
    await settle()
    assert.deepEqual(seen, [
      { kind: 'started', parentSessionId: 'parent', childSessionId: 'child' },
      {
        kind: 'finished',
        provider: 'local-task',
        agentId: 'child',
        parentSessionId: 'parent',
        childSessionId: 'child',
        status: 'ok',
        stopReason: 'completed',
        summary: 'done',
      },
    ])
  })

  it('maps any non-ok status to error and bounds the summary', async () => {
    const long = 'x'.repeat(400)
    const { harness } = harnessReporting([
      {
        method: 'subagent.finished',
        params: {
          provider: 'local',
          agentId: 'child',
          parentSessionId: 'parent',
          childSessionId: 'child',
          status: 'error',
          stopReason: 'max-steps',
          lastAssistantMessage: [{ type: 'text', text: long }],
        },
      },
    ])
    const port = new SdkKernelPort({ harness })
    const seen: KernelSubagentEvent[] = []
    port.observeSubagents(event => seen.push(event))
    await settle()
    const finished = seen[0]
    assert.equal(finished?.kind, 'finished')
    if (finished?.kind !== 'finished') return
    assert.equal(finished.status, 'error')
    assert.equal(finished.summary?.length, 200)
    assert.ok(finished.summary?.endsWith('…'))
  })

  it('stops reading after unsubscribe and closes the subscription', async () => {
    const { harness, closed } = harnessReporting([])
    const port = new SdkKernelPort({ harness })
    const unsubscribe = port.observeSubagents(() => {})
    unsubscribe()
    unsubscribe()
    assert.equal(closed(), true)
  })

  it('says so when the kernel build cannot report lifecycle', () => {
    const harness: HarnessLike = {
      async start() {},
      client: {
        subscribeSessionTree() { return { async next() { throw new Error('unused') }, close() {} } },
        async prompt() { return 'msg-1' },
      },
      session(sessionId) { return { id: sessionId ?? SESSION } },
    }
    const port = new SdkKernelPort({ harness })
    assert.throws(() => port.observeSubagents(() => {}), /does not report subagent lifecycle/u)
  })
})