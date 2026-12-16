import { describe, expect, it } from 'vitest'
import type { Session } from '@tarness/dsh-session'
import { appendToolActivity } from '../src/tool-events.ts'

function recordingSession(): { session: Session; calls: unknown[][] } {
  const calls: unknown[][] = []
  const session = {
    append: (...args: unknown[]) => {
      calls.push(args)
    },
  } as unknown as Session
  return { session, calls }
}

const call = {
  sessionId: 's1',
  harness: 'kimi' as const,
  phase: 'call' as const,
  callId: 'c1',
  name: 'bash',
  arguments: '{"command":"ls"}',
}

const result = {
  sessionId: 's1',
  harness: 'kimi' as const,
  phase: 'result' as const,
  callId: 'c1',
  output: 'a.txt',
}

describe('appendToolActivity', () => {
  it('appends engine tool calls as session tool/call events', () => {
    const { session, calls } = recordingSession()

    expect(appendToolActivity(session, call, { turn: 2, step: 3 })).toBe(true)

    expect(calls).toEqual([[
      'tool/call',
      { turn: 2, step: 3, callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' },
    ]])
  })

  it('fills defaults when the engine reports no name or arguments', () => {
    const { session, calls } = recordingSession()

    expect(appendToolActivity(session, {
      sessionId: 's1', harness: 'kimi', phase: 'call', callId: 'c1',
    }, { turn: 1, step: 1 })).toBe(true)

    expect(calls).toEqual([[
      'tool/call',
      { turn: 1, step: 1, callId: 'c1', name: 'tool', arguments: '{}' },
    ]])
  })

  it('appends engine tool results as surface tool/result events', () => {
    const { session, calls } = recordingSession()

    expect(appendToolActivity(session, result, { turn: 2, step: 3 })).toBe(true)

    expect(calls).toHaveLength(1)
    const [type, data, options] = calls[0] as [string, Record<string, unknown>, unknown]
    expect(type).toBe('tool/result')
    expect(options).toEqual({ surfaceOp: 'append' })
    expect(data.turn).toBe(2)
    expect(data.step).toBe(3)
    expect(data.message).toMatchObject({
      role: 'tool',
      toolCallId: 'c1',
      source: { kind: 'tool', callId: 'c1' },
      content: [{ type: 'text', text: 'a.txt' }],
      isError: false,
    })
  })

  it('marks failed results and tolerates missing output', () => {
    const { session, calls } = recordingSession()

    expect(appendToolActivity(session, {
      sessionId: 's1', harness: 'kimi', phase: 'result', callId: 'c1', isError: true,
    }, { turn: 1, step: 2 })).toBe(true)

    const data = calls[0]?.[1] as { message: { isError: boolean; content: unknown[] } }
    expect(data.message.isError).toBe(true)
    expect(data.message.content).toEqual([{ type: 'text', text: '' }])
  })

  it('ignores engine calls without an assigned id', () => {
    const { session, calls } = recordingSession()

    expect(appendToolActivity(session, { ...call, callId: '' }, { turn: 1, step: 1 })).toBe(false)
    expect(calls).toEqual([])
  })
})
