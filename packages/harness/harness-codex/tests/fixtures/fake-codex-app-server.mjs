/**
 * Minimal Codex app-server used by the harness-codex end-to-end test.
 *
 * It speaks just enough of the JSON-RPC protocol to exercise a real child
 * process: `initialize`, `initialized`, `thread/start`, `turn/start`,
 * `turn/interrupt`, and approval requests. Every received frame is appended to
 * the JSONL file named by `FAKE_CODEX_LOG`, so the test can assert what the
 * driver actually sent. Unknown requests receive a JSON-RPC error so a
 * mismatch fails the test instead of hanging it.
 */

import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const logPath = process.env.FAKE_CODEX_LOG
const record = (entry) => {
  if (logPath === undefined || logPath === '') return
  try {
    appendFileSync(logPath, `${JSON.stringify(entry)}\n`)
  } catch {
    // Logging is test observation only.
  }
}
record({
  kind: 'start',
  codexHome: process.env.CODEX_HOME ?? null,
  requestFlag: process.env.TARNESS_REQUEST_FLAG ?? null,
})

const write = (message) => {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}
const notify = (method, params) => {
  write({ jsonrpc: '2.0', method, params })
}

let threadSeq = 0
let turnSeq = 0
let nextServerRequestId = 9000
let active = null
const pendingServerRequests = new Map()

function finishTurn(threadId, turnId, status, error = null) {
  if (active !== null) active = null
  notify('turn/completed', { threadId, turn: { id: turnId, status, error } })
}

function askServer(requestId, method, params, onAnswer) {
  pendingServerRequests.set(requestId, onAnswer)
  write({ jsonrpc: '2.0', id: requestId, method, params })
}

function startTurn(message) {
  const params = message.params
  const threadId = params.threadId
  const texts = (params.input ?? []).map(block => block.text)
  const userText = texts.length > 0 ? texts[texts.length - 1] : ''
  const turnId = `turn-${++turnSeq}`
  active = { threadId, turnId }
  record({ kind: 'turn', threadId, turnId, texts })

  if (userText.startsWith('early:')) {
    // Notifications race ahead of the turn/start response on purpose.
    notify('turn/started', { threadId, turn: { id: turnId } })
    notify('item/completed', {
      threadId,
      turnId,
      item: { type: 'agentMessage', text: `early answer: ${userText.slice(6)}`, phase: 'final_answer' },
    })
    active = null
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } })
    write({ jsonrpc: '2.0', id: message.id, result: { turn: { id: turnId } } })
    return
  }

  write({ jsonrpc: '2.0', id: message.id, result: { turn: { id: turnId } } })
  notify('turn/started', { threadId, turn: { id: turnId } })

  if (userText === 'tools') {
    notify('item/completed', {
      threadId,
      turnId,
      item: {
        type: 'commandExecution',
        id: 'cmd-1',
        command: 'ls',
        status: 'completed',
        aggregatedOutput: 'file.txt\n',
        exitCode: 0,
      },
    })
    notify('item/completed', {
      threadId,
      turnId,
      item: { type: 'fileChange', id: 'file-1', status: 'completed', patch: '*** Begin Patch' },
    })
    notify('item/completed', { threadId, turnId, item: { type: 'reasoning', text: 'hidden reasoning' } })
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', text: 'commentary', phase: 'commentary' } })
    notify('item/completed', {
      threadId,
      turnId,
      item: { type: 'agentMessage', text: 'tools done', phase: 'final_answer' },
    })
    finishTurn(threadId, turnId, 'completed')
    return
  }
  if (userText === 'fail') {
    finishTurn(threadId, turnId, 'failed', { message: 'boom secret', codexErrorInfo: 'internalServerError' })
    return
  }
  if (userText === 'max') {
    finishTurn(threadId, turnId, 'failed', { message: 'too long', codexErrorInfo: 'contextWindowExceeded' })
    return
  }
  if (userText === 'slow') return
  if (userText === 'approval' || userText === 'approval-nodecisions') {
    const requestId = nextServerRequestId++
    const method = userText === 'approval'
      ? 'item/commandExecution/requestApproval'
      : 'item/fileChange/requestApproval'
    const params = userText === 'approval'
      ? { threadId, turnId, itemId: 'cmd-ask', command: 'rm -rf /tmp/x', availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'] }
      : { threadId, turnId, itemId: 'file-ask' }
    askServer(requestId, method, params, (response) => {
      const decision = response?.result?.decision ?? `error:${response?.error?.message ?? 'no-decision'}`
      notify('item/completed', {
        threadId,
        turnId,
        item: { type: 'agentMessage', text: `decision:${decision}`, phase: 'final_answer' },
      })
      finishTurn(threadId, turnId, 'completed')
    })
    return
  }
  if (userText === 'aux-requests') {
    const answers = []
    let remaining = 3
    const finish = () => {
      remaining -= 1
      if (remaining > 0) return
      notify('item/completed', {
        threadId,
        turnId,
        item: { type: 'agentMessage', text: `answers:${JSON.stringify(answers)}`, phase: 'final_answer' },
      })
      finishTurn(threadId, turnId, 'completed')
    }
    askServer(nextServerRequestId++, 'item/tool/requestUserInput', { threadId, turnId }, (response) => {
      answers.push(response.result)
      finish()
    })
    askServer(nextServerRequestId++, 'mcpServer/elicitation/request', { threadId, turnId }, (response) => {
      answers.push(response.result)
      finish()
    })
    askServer(nextServerRequestId++, 'item/permissions/requestApproval', { threadId, turnId }, (response) => {
      answers.push(response.result)
      finish()
    })
    return
  }

  notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', text: 'draft', phase: 'partial_answer' } })
  notify('item/completed', {
    threadId,
    turnId,
    item: { type: 'agentMessage', text: `echo:${userText}@${threadId}/${turnId}`, phase: 'final_answer' },
  })
  finishTurn(threadId, turnId, 'completed')
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim() === '') return
  const message = JSON.parse(line)
  record({ kind: 'recv', method: message.method ?? null, id: message.id ?? null })

  if (message.method === undefined && message.id !== undefined) {
    const answer = pendingServerRequests.get(message.id)
    if (answer !== undefined) {
      pendingServerRequests.delete(message.id)
      answer(message)
    }
    return
  }

  switch (message.method) {
    case 'initialize':
      write({ jsonrpc: '2.0', id: message.id, result: { userAgent: 'codex-cli fake' } })
      return
    case 'initialized':
      return
    case 'thread/start': {
      threadSeq += 1
      const threadId = `thread-${threadSeq}`
      record({ kind: 'thread/start', params: message.params, threadId })
      write({ jsonrpc: '2.0', id: message.id, result: { thread: { id: threadId, ephemeral: false } } })
      return
    }
    case 'turn/start':
      startTurn(message)
      return
    case 'turn/interrupt': {
      write({ jsonrpc: '2.0', id: message.id, result: {} })
      if (active !== null && active.threadId === message.params.threadId && active.turnId === message.params.turnId) {
        finishTurn(active.threadId, active.turnId, 'interrupted')
      }
      return
    }
    default:
      if (message.id !== undefined) {
        write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `unsupported: ${message.method}` } })
      }
  }
})
