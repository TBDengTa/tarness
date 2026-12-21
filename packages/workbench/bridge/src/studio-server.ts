/**
 * Frame server for the studio protocol.
 *
 * The server owns the socket, the frame codec, the hello handshake and the
 * write ordering; `BridgeSessionHub` owns what the frames mean. Keeping those
 * apart is what makes the loop testable without a kernel and reusable over a
 * different transport later.
 *
 * @module @tarness/bridge
 */

import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Duplex } from 'node:stream'
import {
  DEFAULT_MAX_CONTROL_FRAME_BYTES,
  FrameCodecError,
  FrameDecoder,
  STUDIO_PROTOCOL_VERSION,
  encodeFrame,
  parseStudioHelloRequest,
} from '@tarness/studio-protocol'
import type {
  RequestId,
  RuntimeEpoch,
  RuntimeInstanceId,
  SessionId,
  StateVersion,
  StudioEventEnvelope,
  StudioHelloRequest,
  StudioHelloResponse,
  StudioReceipt,
  StudioRequest,
  StudioSnapshotResponse,
} from '@tarness/studio-protocol'
import { buildCapabilityManifest, buildCommandManifest } from './capabilities.js'
import type { KernelIdentity } from './kernel-port.js'
import type { BridgeSessionHub, BridgeSink } from './session-hub.js'

/** Options for attaching a bridge to an already-open duplex stream. */
export interface StudioBridgeServerOptions {
  readonly hub: BridgeSessionHub
  /** Identity published in the hello response. */
  readonly identity: KernelIdentity
  /** Opaque runtime instance identity; the handshake proof is bound to it. */
  readonly instanceId: string
  /** Shared secret from the host launcher; never logged. */
  readonly token: string
  /** Runtime epoch advertised by the bridge; defaults to 1. */
  readonly runtimeEpoch?: RuntimeEpoch
  readonly maxFrameBytes?: number
  readonly now?: () => Date
}

/** Handle the desktop keeps to shut a bridge down. */
export interface StudioBridgeHandle {
  readonly sessionId: SessionId
  /** Stop accepting frames and release the kernel port. */
  close(): Promise<void>
}

/**
 * HMAC-SHA256 proof that the bridge holds the same token the host launched it
 * with, bound to the challenge and this instance's identity.
 */
export function createChallengeProof(token: string, challenge: string, instanceId: string): string {
  return createHmac('sha256', token).update(`${challenge}\0${instanceId}`).digest('base64url')
}

/** Constant-time check used by the host-side client and by our own tests. */
export function verifyChallengeProof(
  token: string,
  challenge: string,
  instanceId: string,
  proof: string,
): boolean {
  const expected = Buffer.from(createChallengeProof(token, challenge, instanceId))
  const actual = Buffer.from(proof)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

export class StudioBridgeServer implements StudioBridgeHandle {
  readonly #hub: BridgeSessionHub
  readonly #io: Duplex
  readonly #options: StudioBridgeServerOptions
  readonly #decoder: FrameDecoder
  #epoch: RuntimeEpoch = 1 as RuntimeEpoch
  #queue: Promise<void> = Promise.resolve()
  #closed = false
  #helloSettled = false

  constructor(io: Duplex, options: StudioBridgeServerOptions) {
    this.#io = io
    this.#hub = options.hub
    this.#options = options
    this.#epoch = options.runtimeEpoch ?? (1 as RuntimeEpoch)
    this.#decoder = new FrameDecoder(options.maxFrameBytes ?? DEFAULT_MAX_CONTROL_FRAME_BYTES)
    io.on('data', (chunk: Buffer) => {
      this.#onData(chunk)
    })
    io.on('error', () => {
      void this.close()
    })
    io.on('close', () => {
      this.#closed = true
      void this.#hub.dispose()
    })
  }

  get sessionId(): SessionId {
    return this.#hub.sessionId
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    this.#hub.detachSink()
    this.#io.end()
    await this.#hub.dispose()
  }

  #onData(chunk: Buffer): void {
    if (this.#closed) return
    let frames
    try {
      frames = this.#decoder.push(chunk)
    } catch (error) {
      if (error instanceof FrameCodecError) {
        void this.close()
        return
      }
      throw error
    }
    for (const frame of frames) {
      // Prompts dispatch immediately: a second prompt that arrives mid-turn must
      // be refused as BUSY_STREAMING, not silently queued behind the first. Every
      // other frame stays ordered behind the last one, so a snapshot or a
      // transcript read never overtakes the work it describes.
      if (isPromptRequest(frame.body)) {
        void this.#run(frame.body, frame.header.frameId)
        continue
      }
      this.#queue = this.#queue.then(() => this.#run(frame.body, frame.header.frameId))
    }
  }

  async #run(body: unknown, frameId: string): Promise<void> {
    if (this.#closed) return
    try {
      await this.#dispatch(body, frameId)
    } catch {
      this.#writeReceipt({
        type: 'studio.receipt',
        requestId: (body as { requestId?: RequestId }).requestId ?? ('unknown' as RequestId),
        runtimeEpoch: this.#epoch,
        stateVersion: this.#hub.snapshot().stateVersion,
        status: 'failed',
        error: { code: 'INTERNAL_ERROR', message: 'Bridge failed to dispatch the frame', retryable: false },
      })
    }
  }

  async #dispatch(body: unknown, frameId: string): Promise<void> {
    const value = body as { type?: unknown }
    if (value.type === 'studio.hello') {
      await this.#handleHello(body as StudioHelloRequest)
      return
    }
    if (value.type === 'studio.request') {
      await this.#handleRequest(body as StudioRequest)
      return
    }
    // `studio.locale` and other best-effort frames carry no receipt; the client
    // retries nothing when they are dropped.
    void frameId
  }

  async #handleHello(hello: StudioHelloRequest): Promise<void> {
    let request: StudioHelloRequest
    try {
      request = parseStudioHelloRequest(hello)
    } catch {
      await this.close()
      return
    }
    if (!request.supportedProtocolVersions.includes(STUDIO_PROTOCOL_VERSION)) {
      await this.close()
      return
    }
    try {
      await this.#hub.start()
    } catch (error) {
      // Never send kernel stderr or configuration values across the handshake.
      const missing = error instanceof Error && error.message.includes('no adapter registered for provider')
      this.#writeReceipt({
        type: 'studio.receipt',
        requestId: request.requestId,
        runtimeEpoch: this.#epoch,
        stateVersion: 0 as StateVersion,
        status: 'failed',
        error: {
          code: missing ? 'CAPABILITY_UNAVAILABLE' : 'INTERNAL_ERROR',
          message: missing ? 'Provider adapter unavailable' : 'Kernel session startup failed',
          retryable: false,
        },
      })
      return
    }
    const identity = this.#options.identity
    const response: StudioHelloResponse = {
      type: 'studio.hello.result',
      requestId: request.requestId,
      selectedProtocolVersion: STUDIO_PROTOCOL_VERSION,
      runtimeVersion: identity.runtimeVersion,
      upstreamVersion: identity.upstreamVersion,
      upstreamCommit: identity.upstreamCommit,
      runtimeInstanceId: this.#options.instanceId as RuntimeInstanceId,
      runtimeEpoch: this.#epoch,
      capabilityManifest: buildCapabilityManifest(),
      commandManifestHash: buildCommandManifest(identity.upstreamCommit).hash,
      stateVersion: this.#hub.snapshot().stateVersion as StateVersion,
      challengeProof: createChallengeProof(this.#options.token, request.challenge, this.#options.instanceId),
    }
    this.#writeFrame(`hello.result:${request.requestId}`, response)
    this.#helloSettled = true
    // Roster and other state changes also happen between requests; the hub
    // needs a sink to push them to this connection.
    this.#hub.attachSink({
      event: envelope => this.#writeEnvelope(envelope),
      receipt: receipt => this.#writeReceipt(receipt),
      snapshot: snapshot => this.#writeSnapshot(snapshot),
    })
  }

  async #handleRequest(request: StudioRequest): Promise<void> {
    if (!this.#helloSettled) {
      this.#writeReceipt({
        type: 'studio.receipt',
        requestId: request.requestId,
        runtimeEpoch: this.#epoch,
        stateVersion: this.#hub.snapshot().stateVersion,
        status: 'rejected',
        error: { code: 'UNAUTHENTICATED', message: 'Handshake has not completed', retryable: false },
      })
      return
    }
    if (request.runtimeEpoch !== this.#epoch) {
      this.#writeReceipt({
        type: 'studio.receipt',
        requestId: request.requestId,
        runtimeEpoch: this.#epoch,
        stateVersion: this.#hub.snapshot().stateVersion,
        status: 'rejected',
        error: { code: 'RUNTIME_EPOCH_STALE', message: 'Request targets a stale runtime epoch', retryable: false },
      })
      return
    }
    const sink: BridgeSink = {
      event: envelope => this.#writeEnvelope(envelope),
      receipt: receipt => this.#writeReceipt(receipt),
      snapshot: snapshot => this.#writeSnapshot(snapshot),
    }
    await this.#hub.execute(request, sink)
  }

  #writeEnvelope(envelope: StudioEventEnvelope): void {
    this.#writeFrame(`event:${envelope.eventSeq}`, envelope)
  }

  #writeReceipt(receipt: StudioReceipt): void {
    this.#writeFrame(`receipt:${receipt.requestId}:${receipt.status}`, receipt)
  }

  #writeSnapshot(snapshot: StudioSnapshotResponse): void {
    this.#writeFrame(`snapshot:${snapshot.requestId}`, snapshot)
  }

  #writeFrame(frameId: string, body: unknown): void {
    if (this.#closed) return
    try {
      this.#io.write(encodeFrame(frameId, this.#epoch, body, this.#options.maxFrameBytes))
    } catch {
      // A frame that exceeds the control budget is a bridge bug, not a client
      // error; dropping it keeps the socket usable for the next frame.
    }
  }
}

/** Whether the frame is a prompt that must be answered while the turn is live. */
function isPromptRequest(body: unknown): boolean {
  const frame = body as { type?: unknown; operation?: { kind?: unknown } }
  return frame.type === 'studio.request' && (frame.operation?.kind === 'core.prompt' || frame.operation?.kind === 'core.abort')
}

/** Attach a bridge to an open duplex stream (a socket, a pipe, a pair in tests). */
export function attachStudioBridge(io: Duplex, options: StudioBridgeServerOptions): StudioBridgeServer {
  return new StudioBridgeServer(io, options)
}
