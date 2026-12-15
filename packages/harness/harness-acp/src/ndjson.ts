/**
 * Minimal ACP transport: JSON-RPC 2.0 over newline-delimited JSON.
 *
 * The ACP SDK packages process wiring, typed method tables, and framing. This
 * package needs only four operations, so it implements the framing directly:
 * one JSON object per line, requests correlated by id, notifications and
 * agent-originated requests dispatched to handlers. That keeps the dependency
 * surface at zero and makes the whole transport testable with two memory
 * streams.
 *
 * @module @tarness/dsh-harness-acp/ndjson
 */

import type { Readable, Writable } from 'node:stream'
import type { AcpAgentConnection } from './connection.ts'

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

interface JsonRpcMessage {
  jsonrpc?: string
  id?: number | string
  method?: string
  params?: unknown
  result?: unknown
  error?: { code?: number; message?: string }
}

/** One JSON-RPC connection bound to a pair of byte streams. */
export class NdjsonConnection implements AcpAgentConnection {
  private nextId = 1
  private readonly pending = new Map<number, PendingRequest>()
  private notificationHandler: ((method: string, params: unknown) => void) | undefined
  private requestHandler: ((method: string, params: unknown) => Promise<unknown>) | undefined
  private closed = false

  constructor(
    private readonly input: AsyncIterable<Uint8Array | string>,
    private readonly output: { write(chunk: string): unknown },
  ) {
    void this.pump()
  }

  /**
   * Send a request and await its correlated result.
   * @param method - JSON-RPC method name.
   * @param params - method parameters.
   * @returns the result payload.
   */
  request(method: string, params: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('ACP connection is closed'))
    return new Promise<unknown>((resolve, reject) => {
      const id = this.nextId
      this.nextId += 1
      this.pending.set(id, { resolve, reject })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  /**
   * Send a notification that expects no answer.
   * @param method - JSON-RPC method name.
   * @param params - method parameters.
   */
  notify(method: string, params: unknown): Promise<void> {
    if (this.closed) return Promise.resolve()
    this.write({ jsonrpc: '2.0', method, params })
    return Promise.resolve()
  }

  /** @inheritDoc */
  onNotification(handler: (method: string, params: unknown) => void): () => void {
    this.notificationHandler = handler
    return () => {
      if (this.notificationHandler === handler) this.notificationHandler = undefined
    }
  }

  /** @inheritDoc */
  onRequest(handler: (method: string, params: unknown) => Promise<unknown>): void {
    this.requestHandler = handler
  }

  /**
   * Terminate the connection and reject every in-flight request.
   * @param reason - error surfaced to pending callers.
   */
  close(reason: Error = new Error('ACP connection closed')): void {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pending.values()) pending.reject(reason)
    this.pending.clear()
  }

  private write(message: JsonRpcMessage): void {
    try {
      this.output.write(`${JSON.stringify(message)}\n`)
    } catch {
      this.close(new Error('ACP transport write failed'))
    }
  }

  private async pump(): Promise<void> {
    let buffer = ''
    try {
      for await (const chunk of this.input) {
        buffer += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          if (line.length > 0) this.dispatch(line)
          newline = buffer.indexOf('\n')
        }
      }
    } catch {
      // A transport error is indistinguishable from EOF for the pending calls below.
    } finally {
      this.close(new Error('ACP connection ended'))
    }
  }

  private dispatch(line: string): void {
    let message: JsonRpcMessage
    try {
      message = JSON.parse(line) as JsonRpcMessage
    } catch {
      return
    }

    if (message.method !== undefined && message.id !== undefined) {
      this.answerAgentRequest(message as JsonRpcMessage & { method: string; id: number | string })
      return
    }
    if (message.method !== undefined) {
      this.notificationHandler?.(message.method, message.params ?? null)
      return
    }
    if (typeof message.id !== 'number') return

    const pending = this.pending.get(message.id)
    if (pending === undefined) return
    this.pending.delete(message.id)
    if (message.error !== undefined) {
      pending.reject(new Error(message.error.message ?? 'ACP request failed'))
      return
    }
    pending.resolve(message.result)
  }

  private answerAgentRequest(message: JsonRpcMessage & { method: string; id: number | string }): void {
    const handler = this.requestHandler
    if (handler === undefined) {
      this.write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'no request handler' } })
      return
    }
    void handler(message.method, message.params ?? null)
      .then((result) => { this.write({ jsonrpc: '2.0', id: message.id, result }) })
      .catch((error: unknown) => {
        this.write({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
        })
      })
  }
}

/**
 * Wrap a child process's stdio in an ACP connection.
 * @param handle - the child's stdout and stdin.
 * @returns a live connection; the caller owns process lifetime.
 */
export function connectProcess(handle: { readonly stdout: Readable; readonly stdin: Writable }): NdjsonConnection {
  return new NdjsonConnection(handle.stdout, handle.stdin)
}
