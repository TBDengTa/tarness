/**
 * Real-socket test: the bridge listening on a unix socket, driven by a client
 * that only knows the wire protocol.
 */

import assert from 'node:assert/strict'
import { connect } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, it } from 'node:test'
import {
  FrameDecoder,
  STUDIO_PROTOCOL_VERSION,
  encodeFrame,
  parseStudioHelloResponse,
  parseStudioSnapshotResponse,
} from '@tarness/studio-protocol'
import type { RuntimeEpoch, SessionId } from '@tarness/studio-protocol'
import { serveStudioBridge } from '../src/host.js'
import type { KernelPort } from '../src/kernel-port.js'

const TOKEN = 'host-token'
const SESSION = 'session-host' as SessionId

function kernel(): KernelPort {
  return {
    identity: { runtimeVersion: '0.2.3-alpha.4', upstreamVersion: '0.2.3-alpha.4', upstreamCommit: 'deadbeef' },
    async ensureSession(sessionId) {
      return { sessionId: sessionId ?? SESSION }
    },
    async prompt() {
      return { turnEnded: 'completed', finalText: '' }
    },
    async close() {},
  }
}

describe('bridge host', () => {
  it('serves the handshake and a snapshot over a real socket', async () => {
    const path = process.platform === "win32"
      ? `\\\\.\\pipe\\tarness-bridge-${process.pid}-${Date.now()}`
      : join(tmpdir(), `tarness-bridge-${process.pid}-${Date.now()}.sock`)
    const host = await serveStudioBridge({ path, token: TOKEN, kernel: kernel(), instanceId: 'runtime-host' })
    try {
      const frames: unknown[] = []
      const decoder = new FrameDecoder()
      const socket = connect(path)
      socket.on('data', (chunk: Buffer) => {
        for (const frame of decoder.push(chunk)) frames.push(frame.body)
      })
      const waitFor = async (count: number): Promise<void> => {
        const deadline = Date.now() + 5_000
        while (frames.length < count) {
          if (Date.now() > deadline) throw new Error('timed out waiting for frames')
          await new Promise(resolve => setTimeout(resolve, 5))
        }
      }
      await new Promise<void>(resolve => socket.once('connect', () => resolve()))
      socket.write(
        encodeFrame('hello:h', 0 as RuntimeEpoch, {
          type: 'studio.hello',
          requestId: 'h',
          supportedProtocolVersions: [STUDIO_PROTOCOL_VERSION],
          requiredProfile: 'full-parity-v1',
          challenge: 'c',
        }),
      )
      await waitFor(1)
      const hello = parseStudioHelloResponse(frames[0])
      assert.equal(hello.runtimeInstanceId, 'runtime-host')
      assert.equal(hello.runtimeVersion, '0.2.3-alpha.4')

      socket.write(encodeFrame('request:s', 1 as RuntimeEpoch, { type: 'studio.request', requestId: 's', runtimeEpoch: 1 as RuntimeEpoch, operation: { kind: 'runtime.snapshot' } }))
      await waitFor(2)
      const snapshot = parseStudioSnapshotResponse(frames[1])
      assert.equal(snapshot.snapshot.sessionId, SESSION)
      assert.equal(snapshot.snapshot.runtimeId, 'runtime-host')
      socket.destroy()
    } finally {
      await host.close()
    }
  })
})
