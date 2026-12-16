import type { PassThrough } from 'node:stream'

type JsonObject = Record<string, unknown>

/** In-memory JSON-RPC peer standing in for the Codex app-server. */
export class ProtocolPeer {
  private buffer = ''
  private readonly frames: JsonObject[] = []
  private readonly wakeups = new Set<() => void>()
  /** Method names received from the client, in arrival order. */
  readonly methods: string[] = []

  constructor(
    input: PassThrough,
    private readonly output: PassThrough,
  ) {
    input.on('data', (chunk: Buffer | string) => {
      this.buffer += chunk.toString()
      for (;;) {
        const newline = this.buffer.indexOf('\n')
        if (newline < 0) break
        const line = this.buffer.slice(0, newline)
        this.buffer = this.buffer.slice(newline + 1)
        if (line.trim().length === 0) continue
        const frame = JSON.parse(line) as JsonObject
        if (typeof frame.method === 'string') this.methods.push(frame.method)
        this.frames.push(frame)
      }
      for (const wake of this.wakeups) wake()
      this.wakeups.clear()
    })
  }

  /** Take the next unconsumed frame matching the predicate, waiting for one if needed. */
  async next(predicate: (frame: JsonObject) => boolean): Promise<JsonObject> {
    for (;;) {
      const index = this.frames.findIndex(predicate)
      if (index >= 0) return this.frames.splice(index, 1)[0]!
      await new Promise<void>((resolve) => { this.wakeups.add(resolve) })
    }
  }

  /** Wait for the next client request or notification with this method. */
  nextMethod(method: string): Promise<JsonObject> {
    return this.next(frame => frame.method === method)
  }

  /** Wait for the client's response to one server-originated request. */
  nextResponse(id: unknown): Promise<JsonObject> {
    return this.next(frame => frame.id === id && frame.method === undefined)
  }

  /** Send one or more frames to the client. */
  send(...frames: readonly JsonObject[]): void {
    this.output.write(`${frames.map(frame => JSON.stringify(frame)).join('\n')}\n`)
  }

  /** Answer one client request frame. */
  respond(requestFrame: JsonObject, result: unknown): void {
    this.send({ id: requestFrame.id, result })
  }
}
