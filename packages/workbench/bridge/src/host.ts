/**
 * A hosted bridge: one listening endpoint, one live workbench client, one
 * kernel session.
 *
 * The desktop already knows how to speak the studio protocol over a socket
 * (`StudioBridgeClient`); this is the other end of that socket, so a process can
 * serve the workbench without the desktop having to embed it yet. On Windows the
 * path is a named pipe, on macOS and Linux a unix socket.
 *
 * @module @tarness/bridge
 */

import { randomUUID } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { unlink } from 'node:fs/promises'
import type { KernelIdentity, KernelPort, KernelTurnTelemetry } from './kernel-port.js'
import type { RuntimeEpoch, SessionId } from '@tarness/studio-protocol'
import { BridgeSessionHub, type BridgeRuntimeSettingsProvider } from './session-hub.js'
import { attachStudioBridge, type StudioBridgeServer } from './studio-server.js'

/** What a host needs to accept workbench connections. */
export interface ServeStudioBridgeOptions {
  /** Socket path, or `\\.\pipe\<name>` on Windows. */
  readonly path: string
  /** Shared secret handed to the workbench launcher; never logged. */
  readonly token: string
  /** Kernel the bridge drives. */
  readonly kernel: KernelPort
  /** Opaque runtime identity; minted when omitted. */
  readonly instanceId?: string
  /** Session adopted on the first connection; omitted lets the kernel mint one. */
  readonly sessionId?: SessionId
  readonly history?: readonly import('@tarness/studio-protocol').ConversationItem[]
  /** Turn timing and last-response usage replayed from a resumed session log. */
  readonly telemetry?: KernelTurnTelemetry
  /** Runtime epoch advertised on the bridge; defaults to 1. */
  readonly runtimeEpoch?: RuntimeEpoch
  readonly now?: () => Date
  /** Called after a client requested graceful shutdown. */
  readonly onShutdown?: () => void
  /** Optional Runtime settings surface exposed on the snapshot and via runtime.settings.*. */
  readonly runtimeSettings?: BridgeRuntimeSettingsProvider
}

/** A listening bridge. */
export interface BridgeHost {
  readonly path: string
  readonly instanceId: string
  /** The client currently connected, when there is one. */
  current(): StudioBridgeServer | undefined
  close(): Promise<void>
}

export async function serveStudioBridge(options: ServeStudioBridgeOptions): Promise<BridgeHost> {
  const instanceId = options.instanceId ?? randomUUID()
  const identity: KernelIdentity = options.kernel.identity
  let client: StudioBridgeServer | undefined

  // One workbench owns a runtime: a new connection replaces the old one, and the
  // old socket is closed so no two windows can drive the same kernel session.
  const server: Server = createServer((socket: Socket) => {
    void client?.close()
    const hub = new BridgeSessionHub({
      kernel: options.kernel,
      instanceId,
      ...(options.history === undefined ? {} : { history: options.history }),
      ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
      ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
      ...(options.runtimeEpoch === undefined ? {} : { runtimeEpoch: options.runtimeEpoch }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.onShutdown === undefined ? {} : { onShutdown: options.onShutdown }),
      ...(options.runtimeSettings === undefined ? {} : { runtimeSettings: options.runtimeSettings }),
    })
    const created = attachStudioBridge(socket, {
      hub,
      identity,
      instanceId,
      ...(options.history === undefined ? {} : { history: options.history }),
      token: options.token,
      ...(options.runtimeEpoch === undefined ? {} : { runtimeEpoch: options.runtimeEpoch }),
      ...(options.now === undefined ? {} : { now: options.now }),
    })
    client = created
    socket.on('close', () => {
      // The server released the hub itself on `close`; forget the stale handle.
      if (client === created) client = undefined
    })
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(options.path)
  })

  return {
    path: options.path,
    instanceId,
    current: () => client,
    async close() {
      await client?.close()
      await new Promise<void>(resolve => server.close(() => resolve()))
      if (process.platform !== 'win32') {
        await unlink(options.path).catch(() => undefined)
      }
    },
  }
}
