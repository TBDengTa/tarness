/**
 * Minimal JSON-RPC 2.0 client over newline-delimited JSON.
 *
 * The Codex app-server speaks JSON-RPC on stdio. This package needs only the
 * client half — correlated requests, notifications, answers to server-originated
 * requests, and a close signal — so the framing is implemented directly with
 * zero dependencies: one JSON object per line, requests matched by numeric id.
 *
 * @module @tarness/dsh-harness-codex/rpc
 */

import type { Readable, Writable } from 'node:stream'

/** Request/notification surface of one connected Codex app-server. */
export interface CodexConnection {
  /**
   * Send a request and await its correlated result.
   * @param method - JSON-RPC method name.
   * @param params - method parameters.
   * @returns the result payload.
   */
  request(method: string, params?: unknown): Promise<unknown>
  /**
   * Send a notification that expects no answer.
   * @param method - JSON-RPC method name.
   * @param params - method parameters.
   */
  notify(method: string, params?: unknown): void
  /**
   * Observe server-originated notifications.
   * @param handler - receives the method name and its parameters.
   * @returns an unsubscribe function.
   */
  onNotification(handler: (method: string, params: unknown) => void): () => void
  /**
   * Answer server-originated requests, such as approval prompts.
   * @param handler - returns the payload sent back to the server.
   */
  onRequest(handler: (method: string, params: unknown, id: number | string) => Promise<unknown>): void
  /**
   * Observe connection termination.
   * @param handler - receives the reason the connection ended.
   * @returns an unsubscribe function.
   */
  onClose(handler: (reason: Error) => void): () => void
  /**
   * Terminate the connection and reject every in-flight request.
   * @param reason - error surfaced to pending callers.
   */
  close(reason?: Error): void
}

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
export class LineRpc implements CodexConnection {
  private nextId = 1
  private readonly pending = new Map<number, PendingRequest>()
  private notificationHandler: ((method: string, params: unknown) => void) | undefined
  private requestHandler: ((method: string, params: unknown, id: number | string) => Promise<unknown>) | undefined
  private readonly closeHandlers = new Set<(reason: Error) => void>()
  private closed = false
  private closeReason: Error = new Error('Codex app-server connection closed')

  constructor(
    private readonly input: AsyncIterable<Uint8Array | string>,
    private readonly output: { write(chunk: string): unknown },
  ) {
    void this.pump()
  }

  /** @inheritDoc */
  request(method: string, params?: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(this.closeReason)
    return new Promise<unknown>((resolve, reject) => {
      const id = this.nextId
      this.nextId += 1
      this.pending.set(id, { resolve, reject })
      if (params === undefined) this.write({ jsonrpc: '2.0', id, method })
      else this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  /** @inheritDoc */
  notify(method: string, params?: unknown): void {
    if (this.closed) return
    if (params === undefined) this.write({ jsonrpc: '2.0', method })
    else this.write({ jsonrpc: '2.0', method, params })
  }

  /** @inheritDoc */
  onNotification(handler: (method: string, params: unknown) => void): () => void {
    this.notificationHandler = handler
    return () => {
      if (this.notificationHandler === handler) this.notificationHandler = undefined
    }
  }

  /** @inheritDoc */
  onRequest(handler: (method: string, params: unknown, id: number | string) => Promise<unknown>): void {
    this.requestHandler = handler
  }

  /** @inheritDoc */
  onClose(handler: (reason: Error) => void): () => void {
    if (this.closed) {
      handler(this.closeReason)
      return () => {}
    }
    this.closeHandlers.add(handler)
    return () => {
      this.closeHandlers.delete(handler)
    }
  }

  /** @inheritDoc */
  close(reason?: Error): void {
    this.finish(reason ?? this.closeReason)
  }

  private finish(reason: Error): void {
    if (this.closed) return
    this.closed = true
    this.closeReason = reason
    for (const pending of this.pending.values()) pending.reject(reason)
    this.pending.clear()
    for (const handler of [...this.closeHandlers]) handler(reason)
    this.closeHandlers.clear()
  }

  private write(message: JsonRpcMessage): void {
    try {
      this.output.write(`${JSON.stringify(message)}\n`)
    } catch {
      this.finish(new Error('Codex app-server transport write failed'))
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
      // A transport error is indistinguishable from EOF for pending calls below.
    } finally {
      this.finish(new Error('Codex app-server connection ended'))
    }
  }

  private dispatch(line: string): void {
    let message: JsonRpcMessage
    try {
      message = JSON.parse(line) as JsonRpcMessage
    } catch {
      return
    }

    if (message.method !== undefined) {
      if (message.id !== undefined) {
        this.answerServerRequest(message.method, message.params ?? null, message.id)
        return
      }
      this.notificationHandler?.(message.method, message.params ?? null)
      return
    }
    if (typeof message.id !== 'number') return

    const pending = this.pending.get(message.id)
    if (pending === undefined) return
    this.pending.delete(message.id)
    if (message.error !== undefined) {
      pending.reject(new Error(message.error.message ?? 'Codex app-server request failed'))
      return
    }
    pending.resolve(message.result)
  }

  private answerServerRequest(method: string, params: unknown, id: number | string): void {
    const handler = this.requestHandler
    if (handler === undefined) {
      this.write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'no request handler' } })
      return
    }
    void handler(method, params, id)
      .then((result) => { this.write({ jsonrpc: '2.0', id, result }) })
      .catch((error: unknown) => {
        this.write({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: error instanceof Error ? error.message : String(error) },
        })
      })
  }
}

/**
 * Wrap a child process's stdio in a Codex connection.
 * @param handle - the child's stdout and stdin.
 * @returns a live connection; the caller owns process lifetime.
 */
export function connectCodexProcess(handle: { readonly stdout: Readable; readonly stdin: Writable }): LineRpc {
  return new LineRpc(handle.stdout, handle.stdin)
}
