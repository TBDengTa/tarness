import { describe, expect, it } from 'vitest'
import type { HarnessDispatchStatus } from '@tarness/dsh-harness-dispatch'
import type { HarnessSwitchRecord } from '@tarness/dsh-harness-session-registry'
import type { SessionId } from '@tarness/dsh-session'
import { harnessStatusOf } from '../src/list.ts'

const sessionId = 's-1' as SessionId
const probe = {
  capabilities: { models: true, chat: true, stream: true, tools: true, responses: false },
  recommended: ['kimi' as const, 'native' as const],
  diagnostics: ['GET /models 200'],
  unreachable: false,
}

function dispatch(overrides: Partial<HarnessDispatchStatus> = {}): HarnessDispatchStatus {
  return { at: 1, harness: 'kimi', requested: 'kimi', reason: 'rule', ...overrides }
}

describe('harnessStatusOf', () => {
  it('returns undefined when no engine layer reported anything', () => {
    expect(harnessStatusOf(sessionId, undefined, undefined, undefined)).toBeUndefined()
    expect(harnessStatusOf(sessionId, 'kimi', dispatch(), [])).toBeUndefined()
  })

  it('folds probe, degradation, and the latest switch into one block', () => {
    const history: HarnessSwitchRecord[] = [
      { sessionId, at: 1, kind: 'bind', harness: 'kimi', model: 'kimi-k2' },
      { sessionId, at: 2, kind: 'switch', harness: 'codex', previousHarness: 'kimi', model: 'gpt-5-codex' },
      { sessionId, at: 3, kind: 'model', harness: 'codex', previousModel: 'gpt-5', model: 'gpt-5-codex' },
    ]
    const status = harnessStatusOf(
      sessionId,
      'codex',
      dispatch({ harness: 'codex', requested: 'kimi', degradedFrom: 'kimi', rejected: [{ harness: 'kimi', reason: 'missing' }], probe }),
      history,
    )

    expect(status).toEqual({
      harness: 'codex',
      previousHarness: 'kimi',
      degradedFrom: 'kimi',
      probe: { recommended: ['kimi', 'native'], unreachable: false, diagnostics: ['GET /models 200'] },
    })
  })

  it('ignores probe data recorded for a different engine than the bound one', () => {
    const status = harnessStatusOf(
      sessionId,
      'kimi',
      dispatch({ harness: 'codex', probe, degradedFrom: 'kimi' }),
      [],
    )
    expect(status).toBeUndefined()
  })

  it('ignores switch history belonging to another session or harness', () => {
    const history: HarnessSwitchRecord[] = [
      { sessionId: 's-other', at: 1, kind: 'switch', harness: 'kimi', previousHarness: 'native' },
      { sessionId, at: 2, kind: 'switch', harness: 'codex', previousHarness: 'claude' },
    ]
    expect(harnessStatusOf(sessionId, 'kimi', undefined, history)).toBeUndefined()
  })

  it('keeps a native degradation even when no engine is bound', () => {
    const status = harnessStatusOf(
      sessionId,
      undefined,
      dispatch({ harness: 'native', requested: 'kimi', degradedFrom: 'kimi', rejected: [{ harness: 'kimi', reason: 'missing' }] }),
      [],
    )
    expect(status).toEqual({ harness: 'native', degradedFrom: 'kimi' })
  })
})
