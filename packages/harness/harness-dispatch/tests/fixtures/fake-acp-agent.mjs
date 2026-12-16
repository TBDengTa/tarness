/**
 * Minimal ACP engine used by the dispatch end-to-end test.
 *
 * It speaks just enough of the protocol to exercise a real child process:
 * `initialize`, `session/new`, and one `session/prompt` answered with two
 * streamed chunks followed by a completion. Anything else is answered with a
 * JSON-RPC error so a mismatch fails the test instead of hanging it.
 */

import { createInterface } from 'node:readline'

const write = (message) => {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim() === '') return
  const message = JSON.parse(line)

  if (message.method === 'initialize') {
    write({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } })
    return
  }
  if (message.method === 'session/new') {
    write({ jsonrpc: '2.0', id: message.id, result: { sessionId: 'fake-session' } })
    return
  }
  if (message.method === 'session/prompt') {
    const sessionId = message.params.sessionId
    for (const text of ['hello ', 'world']) {
      write({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
        },
      })
    }
    write({ jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn' } })
    return
  }
  if (message.method === 'session/cancel') return
  if (message.id !== undefined) {
    write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `unsupported: ${message.method}` } })
  }
})