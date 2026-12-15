import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { NdjsonConnection } from '../src/index.ts'

interface Harness {
  connection: NdjsonConnection
  /** Client-to-agent bytes, i.e. what the connection writes. */
  toAgent: PassThrough
  /** Agent-to-client bytes, i.e. what the connection reads. */
  fromAgent: PassThrough
}

function fixture(): Harness {
  const fromAgent = new PassThrough()
  const toAgent = new PassThrough()
  const connection = new NdjsonConnection(fromAgent, toAgent)
  return { connection, toAgent, fromAgent }
}

function nextMessage(stream: PassThrough): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    stream.once('data', (chunk: Buffer) => {
      resolve(JSON.parse(chunk.toString('utf8').trim()) as Record<string, unknown>)
    })
  })
}

function push(stream: PassThrough, message: unknown): void {
  stream.write(`${JSON.stringify(message)}\n`)
}

describe('NdjsonConnection', () => {
  it('writes a request and resolves it by id', async () => {
    const { connection, toAgent, fromAgent } = fixture()

    const sent = nextMessage(toAgent)
    const pending = connection.request('initialize', { protocolVersion: 1 })
    expect(await sent).toEqual({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })

    push(fromAgent, { jsonrpc: '2.0', id: 1, result: { ok: true } })
    await expect(pending).resolves.toEqual({ ok: true })
    connection.close()
  })

  it('reassembles a message split across chunks', async () => {
    const { connection, toAgent, fromAgent } = fixture()

    const sent = nextMessage(toAgent)
    const pending = connection.request('session/new', { cwd: '/' })
    await sent

    const wire = `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { sessionId: 's-1' } })}\n`
    fromAgent.write(wire.slice(0, 10))
    fromAgent.write(wire.slice(10))

    await expect(pending).resolves.toEqual({ sessionId: 's-1' })
    connection.close()
  })

  it('rejects a request answered with an error object', async () => {
    const { connection, toAgent, fromAgent } = fixture()

    const sent = nextMessage(toAgent)
    const pending = connection.request('session/prompt', {})
    await sent

    push(fromAgent, { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'engine refused' } })
    await expect(pending).rejects.toThrow(/engine refused/u)
    connection.close()
  })

  it('correlates concurrent requests out of order', async () => {
    const { connection, toAgent, fromAgent } = fixture()

    const first = nextMessage(toAgent)
    const one = connection.request('a', {})
    await first
    const second = nextMessage(toAgent)
    const two = connection.request('b', {})
    await second

    push(fromAgent, { jsonrpc: '2.0', id: 2, result: 'second' })
    push(fromAgent, { jsonrpc: '2.0', id: 1, result: 'first' })

    await expect(one).resolves.toBe('first')
    await expect(two).resolves.toBe('second')
    connection.close()
  })

  it('dispatches notifications', async () => {
    const { connection, fromAgent } = fixture()
    const seen: { method: string; params: unknown }[] = []
    connection.onNotification((method, params) => { seen.push({ method, params }) })

    push(fromAgent, { jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'plan' } } })
    await new Promise((resolve) => { setTimeout(resolve, 5) })

    expect(seen).toEqual([{ method: 'session/update', params: { update: { sessionUpdate: 'plan' } } }])
    connection.close()
  })

  it('answers agent-originated requests through the handler', async () => {
    const { connection, toAgent, fromAgent } = fixture()
    connection.onRequest(async method => ({ outcome: { outcome: method === 'x' ? 'y' : 'z' } }))

    const answered = nextMessage(toAgent)
    push(fromAgent, { jsonrpc: '2.0', id: 9, method: 'x', params: {} })

    expect(await answered).toEqual({
      jsonrpc: '2.0',
      id: 9,
      result: { outcome: { outcome: 'y' } },
    })
    connection.close()
  })

  it('reports a handler failure back to the agent', async () => {
    const { connection, toAgent, fromAgent } = fixture()
    connection.onRequest(async () => { throw new Error('denied by policy') })

    const answered = nextMessage(toAgent)
    push(fromAgent, { jsonrpc: '2.0', id: 4, method: 'y', params: {} })

    expect(await answered).toEqual({
      jsonrpc: '2.0',
      id: 4,
      error: { code: -32603, message: 'denied by policy' },
    })
    connection.close()
  })

  it('rejects pending requests when the input ends', async () => {
    const { connection, toAgent, fromAgent } = fixture()

    const sent = nextMessage(toAgent)
    const pending = connection.request('slow', {})
    await sent

    fromAgent.end()

    await expect(pending).rejects.toThrow(/ended/u)
    await expect(connection.request('late', {})).rejects.toThrow(/closed/u)
  })

  it('ignores malformed lines without breaking the stream', async () => {
    const { connection, toAgent, fromAgent } = fixture()

    const sent = nextMessage(toAgent)
    const pending = connection.request('ok', {})
    await sent

    fromAgent.write('not json\n')
    push(fromAgent, { jsonrpc: '2.0', id: 1, result: 'fine' })

    await expect(pending).resolves.toBe('fine')
    connection.close()
  })
})
