import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { annotate, lineSpan, parseUnifiedDiff } from '../src/index.js'

const PATCH = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -1,3 +1,3 @@',
  ' const a = 1',
  '-const b = 2',
  '+const b = 3',
  ' const c = 4',
  '',
].join('\n')

describe('lineSpan', () => {
  it('points at the added line including its marker', () => {
    const span = lineSpan(PATCH, 'src/app.ts', 'new', 2)
    assert.ok(span)
    assert.equal(PATCH.slice(span.start, span.end), '+const b = 3')
  })

  it('points at a deleted line from the pre-image side', () => {
    const span = lineSpan(PATCH, 'src/app.ts', 'old', 2)
    assert.ok(span)
    assert.equal(PATCH.slice(span.start, span.end), '-const b = 2')
  })

  it('maps the context line to its post-image address', () => {
    const span = lineSpan(PATCH, 'src/app.ts', 'new', 3)
    assert.ok(span)
    assert.equal(PATCH.slice(span.start, span.end), ' const c = 4')
  })

  it('returns undefined for an address outside the patch', () => {
    assert.equal(lineSpan(PATCH, 'src/app.ts', 'new', 9), undefined)
    assert.equal(lineSpan(PATCH, 'src/other.ts', 'new', 2), undefined)
  })

  it('stays aligned with annotate for every accepted address', () => {
    const report = parseUnifiedDiff(PATCH)
    for (const side of ['old', 'new'] as const) {
      for (const line of [1, 2, 3]) {
        let accepted = true
        try {
          annotate(report, [], {
            path: 'src/app.ts', side, line, body: 'x', createdAt: '2026-12-14T00:00:00.000Z',
          })
        } catch {
          accepted = false
        }
        const span = lineSpan(PATCH, 'src/app.ts', side, line)
        assert.equal(span !== undefined, accepted, `${side}:${line}`)
      }
    }
  })
})
