import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  annotate,
  DiffFailure,
  dismiss,
  draftCommitMessage,
  draftPullRequest,
  findLine,
  inferScope,
  parseUnifiedDiff,
  renderPrompt,
  ReviewFailure,
} from '../src/index.js'

const PATCH = [
  'diff --git a/src/adder.ts b/src/adder.ts',
  'index 1111111..2222222 100644',
  '--- a/src/adder.ts',
  '+++ b/src/adder.ts',
  '@@ -1,3 +1,4 @@',
  ' export function add(a: number, b: number) {',
  '-  return a - b',
  '+  // totals only',
  '+  return a + b',
  ' }',
  'diff --git a/docs/new.md b/docs/new.md',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/docs/new.md',
  '@@ -0,0 +1,2 @@',
  '+# Notes',
  '+Done.',
].join('\n')

describe('parseUnifiedDiff', () => {
  it('addresses a hunk fragment whose file headers were sliced off', () => {
    // The file pane strips everything before the first `@@` to drop header
    // noise, so the parser is handed a fragment with no file at all. Those
    // lines still need addresses, otherwise the fragment renders as nothing.
    const fragment = [
      '@@ -1,3 +1,4 @@',
      ' export function add(a: number, b: number) {',
      '-  return a - b',
      '+  // totals only',
      '+  return a + b',
      ' }',
    ].join('\n')
    const report = parseUnifiedDiff(fragment)
    assert.equal(report.files.length, 1)
    assert.equal(report.files[0]?.path, '')
    assert.equal(report.added, 2)
    assert.equal(report.removed, 1)
    assert.equal(findLine(report, '', 'new', 2)?.text, '  // totals only')
    assert.equal(findLine(report, '', 'old', 2)?.text, '  return a - b')
  })

  it('accepts the trailing newline git always writes', () => {
    // Every sample above ends without a newline, which is why this was missed:
    // `split('\n')` on a terminated patch yields one extra empty element, and
    // counting it as a context line made real output overrun its own header.
    const report = parseUnifiedDiff(`${PATCH}\n`)
    assert.equal(report.files.length, 2)
    assert.equal(report.added, 4)
    assert.equal(report.removed, 1)
    assert.equal(findLine(report, 'src/adder.ts', 'new', 3)?.text, '  return a + b')
  })

  it('addresses both sides of every hunk', () => {
    const report = parseUnifiedDiff(PATCH)
    assert.equal(report.files.length, 2)
    const adder = report.files[0]
    assert.equal(adder?.path, 'src/adder.ts')
    assert.equal(adder?.added, 2)
    assert.equal(adder?.removed, 1)
    // The deleted line only exists before the change.
    assert.equal(findLine(report, 'src/adder.ts', 'old', 2)?.text, '  return a - b')
    assert.equal(findLine(report, 'src/adder.ts', 'old', 2)?.newLine, null)
    // The first added line lands on line 2 of the new file.
    assert.equal(findLine(report, 'src/adder.ts', 'new', 2)?.text, '  // totals only')
    assert.equal(findLine(report, 'src/adder.ts', 'new', 3)?.text, '  return a + b')
  })

  it('recognises added files and keeps the post-image path', () => {
    const report = parseUnifiedDiff(PATCH)
    const created = report.files[1]
    assert.equal(created?.status, 'added')
    assert.equal(created?.path, 'docs/new.md')
    assert.equal(findLine(report, 'docs/new.md', 'new', 1)?.text, '# Notes')
  })

  it('marks binary patches instead of inventing lines', () => {
    const report = parseUnifiedDiff([
      'diff --git a/logo.png b/logo.png',
      'index 1111111..2222222 100644',
      'Binary files a/logo.png and b/logo.png differ',
    ].join('\n'))
    assert.equal(report.files[0]?.status, 'binary')
    assert.equal(report.files[0]?.hunks.length, 0)
  })

  it('follows rename headers', () => {
    const report = parseUnifiedDiff([
      'diff --git a/old.ts b/new.ts',
      'similarity index 100%',
      'rename from old.ts',
      'rename to new.ts',
    ].join('\n'))
    assert.equal(report.files[0]?.status, 'renamed')
    assert.equal(report.files[0]?.path, 'new.ts')
    assert.equal(report.files[0]?.from, 'old.ts')
  })

  it('rejects a hunk whose body overruns its header', () => {
    assert.throws(
      () => parseUnifiedDiff([
        'diff --git a/x.ts b/x.ts',
        '--- a/x.ts',
        '+++ b/x.ts',
        '@@ -1,1 +1,1 @@',
        ' context',
        ' another',
      ].join('\n')),
      DiffFailure,
    )
  })
})

describe('annotate', () => {
  const report = parseUnifiedDiff(PATCH)

  it('pins an annotation to a real added line', () => {
    const list = annotate(report, [], {
      path: 'src/adder.ts', side: 'new', line: 3, body: 'guard against NaN', createdAt: '2026-12-14T00:00:00Z',
    })
    assert.equal(list.length, 1)
    assert.equal(list[0]?.id, 'a1')
    assert.equal(list[0]?.line, 3)
  })

  it('refuses a line the diff does not contain', () => {
    assert.throws(
      () => annotate(report, [], {
        path: 'src/adder.ts', side: 'new', line: 900, body: 'nope', createdAt: '2026-12-14T00:00:00Z',
      }),
      ReviewFailure,
    )
  })

  it('refuses the before side of a context line', () => {
    assert.throws(
      () => annotate(report, [], {
        path: 'src/adder.ts', side: 'old', line: 1, body: 'nope', createdAt: '2026-12-14T00:00:00Z',
      }),
      ReviewFailure,
    )
  })

  it('refuses an empty body', () => {
    assert.throws(
      () => annotate(report, [], {
        path: 'src/adder.ts', side: 'new', line: 3, body: '   ', createdAt: '2026-12-14T00:00:00Z',
      }),
      ReviewFailure,
    )
  })

  it('drops by id and ignores unknown ids', () => {
    const list = annotate(report, [], {
      path: 'src/adder.ts', side: 'new', line: 2, body: 'why comment', createdAt: '2026-12-14T00:00:00Z',
    })
    assert.equal(dismiss(list, 'a1').length, 0)
    assert.equal(dismiss(list, 'zz').length, 1)
  })
})

describe('renderPrompt', () => {
  const report = parseUnifiedDiff(PATCH)
  const list = annotate(report, [], {
    path: 'src/adder.ts', side: 'new', line: 3, body: 'guard against NaN', createdAt: '2026-12-14T00:00:00Z',
  })

  it('carries the address, the note and the line itself', () => {
    const prompt = renderPrompt(report, list, { task: 'add numbers' })
    assert.match(prompt, /Task: add numbers/)
    assert.match(prompt, /src\/adder\.ts:3 \(current side\): guard against NaN/)
    assert.match(prompt, /\+  return a \+ b/)
  })

  it('appends constraints verbatim', () => {
    const prompt = renderPrompt(report, list, { instructions: 'no new deps' })
    assert.match(prompt, /## Constraints\nno new deps/)
  })

  it('refuses to render nothing', () => {
    assert.throws(() => renderPrompt(report, []), ReviewFailure)
  })
})

describe('drafts', () => {
  const report = parseUnifiedDiff(PATCH)

  it('infers the scope from the deepest touched area', () => {
    // Two files, no recognisable area: the docs hit is the only claim left.
    assert.equal(inferScope(report.files), 'docs')
    assert.equal(inferScope(parseUnifiedDiff([
      'diff --git a/notes.txt b/notes.txt',
      '--- a/notes.txt',
      '+++ b/notes.txt',
      '@@ -1 +1 @@',
      '-a',
      '+b',
    ].join('\n')).files), undefined)
    const scoped = parseUnifiedDiff([
      'diff --git a/packages/ssh/ssh/src/a.ts b/packages/ssh/ssh/src/a.ts',
      '--- a/packages/ssh/ssh/src/a.ts',
      '+++ b/packages/ssh/ssh/src/a.ts',
      '@@ -1 +1 @@',
      '-a',
      '+b',
    ].join('\n'))
    assert.equal(inferScope(scoped.files), 'ssh')
  })

  it('drafts a conventional commit with the file list', () => {
    const draft = draftCommitMessage(report)
    assert.match(draft.subject, /^fix\(docs\): update 2 files$/)
    assert.match(draft.body, /src\/adder\.ts \(\+2\/-1\)/)
  })

  it('accepts a subject override and lists review notes', () => {
    const list = annotate(report, [], {
      path: 'src/adder.ts', side: 'new', line: 3, body: 'guard against NaN', createdAt: '2026-12-14T00:00:00Z',
    })
    const draft = draftCommitMessage(report, list, 'fix(adder): reject NaN')
    assert.equal(draft.subject, 'fix(adder): reject NaN')
    assert.match(draft.body, /Review notes addressed:/)
    assert.match(draft.body, /src\/adder\.ts:3 guard against NaN/)
  })

  it('drafts a pull request with a file table', () => {
    const pr = draftPullRequest(report, [], { task: 'Fix addition', baseBranch: 'tarness/main' })
    assert.equal(pr.title, 'Fix addition')
    assert.match(pr.body, /\| `src\/adder\.ts` \| modified \| 2 \| 1 \|/)
    assert.match(pr.body, /Base: `tarness\/main`/)
  })

  it('refuses an empty diff', () => {
    const empty = parseUnifiedDiff('')
    assert.throws(() => draftCommitMessage(empty), ReviewFailure)
    assert.throws(() => draftPullRequest(empty), ReviewFailure)
  })
})