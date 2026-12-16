/**
 * Unified-diff reader used by the review surface.
 *
 * The workbench renders git output as-is; a reviewer, however, has to be able
 * to point at one line and say "this one". That needs every line to carry a
 * stable address: which side of the diff it lives on and its line number in
 * that side's file. This module turns `git diff` text into exactly that shape
 * and refuses anything it cannot address, so an annotation can never end up
 * pinned to a line the reviewer was not looking at.
 */

/** Which side of the diff a line belongs to; `old` is the pre-image file. */
export type DiffSide = 'old' | 'new'

/** How a single patch line relates to the two files. */
export type DiffLineKind = 'context' | 'add' | 'del'

/**
 * One addressable line of a patch.
 *
 * `oldLine` / `newLine` are the 1-based line numbers in the pre-image and
 * post-image file. A deleted line has no post-image number and an added line
 * has no pre-image number; that asymmetry is what makes an address unique
 * within a file, so callers must always say which side they mean.
 */
export interface DiffLine {
  readonly kind: DiffLineKind
  readonly oldLine: number | null
  readonly newLine: number | null
  /** Line body without the leading `+`, `-` or space marker. */
  readonly text: string
}

export interface DiffHunk {
  /** Full `@@ -a,b +c,d @@ context` header, kept verbatim for display. */
  readonly header: string
  readonly oldStart: number
  readonly oldCount: number
  readonly newStart: number
  readonly newCount: number
  readonly lines: readonly DiffLine[]
}

export type DiffFileStatus = 'added' | 'deleted' | 'modified' | 'renamed' | 'binary'

export interface DiffFile {
  /** Post-image path; for a deletion this is the path that disappeared. */
  readonly path: string
  /** Pre-image path when the file was renamed. */
  readonly from?: string
  readonly status: DiffFileStatus
  readonly hunks: readonly DiffHunk[]
  readonly added: number
  readonly removed: number
}

export interface DiffReport {
  readonly files: readonly DiffFile[]
  readonly added: number
  readonly removed: number
}

/** Raised when patch text cannot be addressed line by line. */
export class DiffFailure extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DiffFailure'
  }
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/

/** Strip the `a/` or `b/` prefix git puts in front of every patch path. */
function stripPrefix(path: string): string {
  return path.replace(/^[ab]\//, '')
}

/** Read the `name` out of a `diff --git a/x b/y` line, honouring quoted paths. */
function pathsFromGitHeader(line: string): { from: string; to: string } | null {
  const rest = line.slice('diff --git '.length)
  const match = /^(?:"((?:[^"\\]|\\.)*)"|(\S+))\s+(?:"((?:[^"\\]|\\.)*)"|(\S+))$/.exec(rest)
  if (match === null) return null
  const from = match[1] ?? match[2]
  const to = match[3] ?? match[4]
  if (from === undefined || to === undefined) return null
  const unquote = (value: string): string => value.replace(/\\(.)/g, '$1')
  return { from: stripPrefix(unquote(from)), to: stripPrefix(unquote(to)) }
}

interface Draft {
  path: string
  from?: string
  status: DiffFileStatus
  hunks: DiffHunk[]
  added: number
  removed: number
  seenHunk: boolean
}

/**
 * Parse `git diff` output into addressable files.
 *
 * Accepts what `git diff`, `git diff --cached` and `git diff <rev>` emit,
 * including rename headers, binary markers and `\ No newline at end of file`.
 * @param text - patch text; an empty string yields an empty report.
 * @returns the files in patch order with per-line addresses.
 * @throws DiffFailure when a hunk header is malformed or a body line overruns
 *   the counts the header declared.
 */
export function parseUnifiedDiff(text: string): DiffReport {
  const files: DiffFile[] = []
  let current: Draft | null = null
  let oldLine = 0
  let newLine = 0
  let oldLeft = 0
  let newLeft = 0

  const flush = (): void => {
    if (current === null) return
    if (current.hunks.length === 0 && current.status === 'modified' && current.from === undefined) {
      // A mode-only change produces a header with no hunks; keep it visible.
      // A rename is already classified and must not be flattened back to it.
      current.status = 'modified'
    }
    files.push({
      path: current.path,
      ...(current.from === undefined ? {} : { from: current.from }),
      status: current.status,
      hunks: current.hunks,
      added: current.added,
      removed: current.removed,
    })
    current = null
  }

  // `git diff` ends with a newline, and `split` turns that terminator into a
  // final empty string. That string is not a context line: counting it makes
  // every real patch overrun its own hunk header, which silently ruled out the
  // only input this parser is ever handed. A blank line *inside* a hunk is
  // written by git as a single space, so dropping exactly the final empty
  // element cannot swallow a real line.
  const lines = text.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()

  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw

    if (line.startsWith('diff --git ')) {
      flush()
      const paths = pathsFromGitHeader(line)
      if (paths === null) throw new DiffFailure(`unreadable diff header: ${line}`)
      current = { path: paths.to, status: 'modified', hunks: [], added: 0, removed: 0, seenHunk: false }
      continue
    }
    if (current === null) {
      // A hunk fragment with its file headers sliced off is a supported input:
      // the file pane does exactly that to drop header noise before rendering.
      // Start an unnamed file so the lines keep their addresses instead of the
      // whole fragment being dropped on the floor.
      if (!HUNK_HEADER.test(line)) continue
      current = { path: '', status: 'modified', hunks: [], added: 0, removed: 0, seenHunk: false }
    }

    if (line.startsWith('rename from ')) {
      current.from = line.slice('rename from '.length)
      current.status = 'renamed'
      continue
    }
    if (line.startsWith('rename to ')) {
      current.path = line.slice('rename to '.length)
      current.status = 'renamed'
      continue
    }
    if (line.startsWith('new file mode ')) {
      current.status = 'added'
      continue
    }
    if (line.startsWith('deleted file mode ')) {
      current.status = 'deleted'
      continue
    }
    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      current.status = 'binary'
      continue
    }
    if (line.startsWith('--- ')) {
      const from = line.slice(4)
      if (from === '/dev/null') current.status = 'added'
      continue
    }
    if (line.startsWith('+++ ')) {
      const to = line.slice(4)
      if (to === '/dev/null') current.status = 'deleted'
      else if (current.status !== 'renamed') current.path = stripPrefix(to)
      continue
    }

    const header = HUNK_HEADER.exec(line)
    if (header !== null) {
      oldLine = Number(header[1])
      newLine = Number(header[3])
      oldLeft = header[2] === undefined ? 1 : Number(header[2])
      newLeft = header[4] === undefined ? 1 : Number(header[4])
      current.hunks.push({
        header: line,
        oldStart: oldLine,
        oldCount: oldLeft,
        newStart: newLine,
        newCount: newLeft,
        lines: [],
      })
      current.seenHunk = true
      continue
    }

    if (!current.seenHunk) continue
    if (line.startsWith('\\')) continue

    const hunk = current.hunks[current.hunks.length - 1]
    if (hunk === undefined) continue

    const kind: DiffLineKind | null = line.startsWith('+')
      ? 'add'
      : line.startsWith('-')
        ? 'del'
        : line.startsWith(' ') || line === ''
          ? 'context'
          : null
    if (kind === null) continue

    const body = kind === 'context' ? line.slice(1) : line.slice(1)
    const address: DiffLine =
      kind === 'add'
        ? { kind, oldLine: null, newLine, text: body }
        : kind === 'del'
          ? { kind, oldLine: oldLine, newLine: null, text: body }
          : { kind, oldLine: oldLine, newLine: newLine, text: body }

    ;(hunk.lines as DiffLine[]).push(address)
    if (kind === 'add') {
      current.added += 1
      newLine += 1
      newLeft -= 1
    } else if (kind === 'del') {
      current.removed += 1
      oldLine += 1
      oldLeft -= 1
    } else {
      oldLine += 1
      newLine += 1
      oldLeft -= 1
      newLeft -= 1
    }

    if (oldLeft < 0 || newLeft < 0) {
      throw new DiffFailure(`hunk body overruns its header at ${current.path}: ${line}`)
    }
  }

  flush()
  return {
    files,
    added: files.reduce((total, file) => total + file.added, 0),
    removed: files.reduce((total, file) => total + file.removed, 0),
  }
}

/** Find one addressable line, or undefined when the address is not in the patch. */
export function findLine(
  report: DiffReport,
  path: string,
  side: DiffSide,
  line: number,
): DiffLine | undefined {
  const file = report.files.find(candidate => candidate.path === path || candidate.from === path)
  if (file === undefined) return undefined
  for (const hunk of file.hunks) {
    for (const candidate of hunk.lines) {
      const address = side === 'old' ? candidate.oldLine : candidate.newLine
      if (address === line) return candidate
    }
  }
  return undefined
}

/** UTF-16 half-open range of one patch line in the patch text, marker included. */
export interface DiffLineSpan {
  readonly start: number
  readonly end: number
}

/**
 * Locate a line's range in the raw patch so line-addressed notes can also be
 * expressed as offsets in a frozen annotation source snapshot.
 */
export function lineSpan(
  text: string,
  path: string,
  side: DiffSide,
  line: number,
): DiffLineSpan | undefined {
  const lines = text.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  let currentPath = ''
  let currentFrom: string | undefined
  let current: 'none' | 'file' = 'none'
  let seenHunk = false
  let oldLine = 0
  let newLine = 0
  let offset = 0

  for (const raw of lines) {
    const start = offset
    offset += raw.length + 1
    const logical = raw.endsWith('\r') ? raw.slice(0, -1) : raw

    if (logical.startsWith('diff --git ')) {
      const paths = pathsFromGitHeader(logical)
      if (paths === null) throw new DiffFailure(`unreadable diff header: ${logical}`)
      currentPath = paths.to
      currentFrom = paths.from
      current = 'file'
      seenHunk = false
      continue
    }
    if (current === 'none') {
      if (!HUNK_HEADER.test(logical)) continue
      current = 'file'
      currentPath = ''
      currentFrom = undefined
      seenHunk = false
    }
    if (logical.startsWith('rename from ')) {
      currentFrom = logical.slice('rename from '.length)
      continue
    }
    if (logical.startsWith('rename to ')) {
      currentPath = logical.slice('rename to '.length)
      continue
    }
    if (logical.startsWith('+++ ')) {
      const to = logical.slice(4)
      if (to !== '/dev/null') currentPath = stripPrefix(to)
      continue
    }
    if (logical.startsWith('--- ')) continue
    if (logical.startsWith('new file mode ') || logical.startsWith('deleted file mode ')
      || logical.startsWith('Binary files ') || logical === 'GIT binary patch') continue

    const header = HUNK_HEADER.exec(logical)
    if (header !== null) {
      oldLine = Number(header[1])
      newLine = Number(header[3])
      seenHunk = true
      continue
    }
    if (!seenHunk || logical.startsWith('\\')) continue

    const kind: DiffLineKind | null = logical.startsWith('+')
      ? 'add'
      : logical.startsWith('-')
        ? 'del'
        : logical.startsWith(' ') || logical === ''
          ? 'context'
          : null
    if (kind === null) continue

    const address = side === 'old' ? (kind === 'add' ? null : oldLine) : (kind === 'del' ? null : newLine)
    const matches = currentPath === path || currentFrom === path
    if (matches && address === line && !(kind === 'context' && side === 'old')) {
      return { start, end: start + logical.length }
    }

    if (kind === 'add') newLine += 1
    else if (kind === 'del') oldLine += 1
    else {
      oldLine += 1
      newLine += 1
    }
  }
  return undefined
}