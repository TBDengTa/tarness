/**
 * A single-consumer asynchronous queue.
 *
 * ACP delivers updates through callbacks while the caller consumes an async
 * iterable, so the two have to meet somewhere. The queue is that meeting point:
 * producers push without awaiting, the consumer pulls, and closing terminates
 * the iteration after the already-buffered items drain.
 *
 * @module @tarness/dsh-harness-acp/queue
 */

/** Buffered async iterable with explicit close. */
export class EventQueue<T> implements AsyncIterable<T> {
  private readonly buffer: T[] = []
  private readonly waiting: ((result: IteratorResult<T>) => void)[] = []
  private closed = false

  /** Append one item and wake a waiting consumer, if any. */
  push(item: T): void {
    if (this.closed) return
    const waiter = this.waiting.shift()
    if (waiter !== undefined) waiter({ done: false, value: item })
    else this.buffer.push(item)
  }

  /** Terminate iteration after the buffered items drain. Idempotent. */
  close(): void {
    if (this.closed) return
    this.closed = true
    while (this.waiting.length > 0) {
      const waiter = this.waiting.shift()
      waiter?.({ done: true, value: undefined })
    }
  }

  /** True once the queue was closed. */
  get isClosed(): boolean {
    return this.closed
  }

  /** Consume items in arrival order until the queue closes. */
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        const item = this.buffer.shift()
        if (item !== undefined) return Promise.resolve({ done: false, value: item })
        if (this.closed) return Promise.resolve({ done: true, value: undefined })
        return new Promise<IteratorResult<T>>((resolve) => {
          this.waiting.push(resolve)
        })
      },
    }
  }
}
