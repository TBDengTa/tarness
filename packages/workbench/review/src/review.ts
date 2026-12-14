import {
  findLine,
  parseUnifiedDiff,
  type DiffFile,
  type DiffReport,
  type DiffSide,
} from './diff.js'

/**
 * Annotations are the review half of the worktree loop.
 *
 * A reviewer reads a diff, points at lines, and writes what is wrong. That text
 * is worth nothing sitting in a database: it has to travel back to the agent
 * that wrote the code, addressed to the same file and line. This module owns
 * the model, the validation that keeps an annotation on a real line, and the
 * two renderings the workbench needs — a prompt for the agent, and drafts for
 * the commit and the pull request.
 */

export interface Annotation {
  readonly id: string
  readonly path: string
  readonly side: DiffSide
  readonly line: number
  /** The reviewer's complaint, in their own words. */
  readonly body: string
  /** ISO-8601 timestamp, supplied by the caller so the model stays pure. */
  readonly createdAt: string
}

export interface AnnotateInput {
  readonly path: string
  readonly side: DiffSide
  readonly line: number
  readonly body: string
  readonly createdAt: string
}

/** Raised when an annotation points outside the patch the reviewer saw. */
export class ReviewFailure extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReviewFailure'
  }
}

function requireBody(body: string): string {
  const trimmed = body.trim()
  if (trimmed === '') throw new ReviewFailure('an annotation needs a body')
  return trimmed
}

/** Attach an annotation, refusing addresses the diff does not contain. */
export function annotate(
  report: DiffReport,
  annotations: readonly Annotation[],
  input: AnnotateInput,
): readonly Annotation[] {
  const body = requireBody(input.body)
  const line = findLine(report, input.path, input.side, input.line)
  if (line === undefined) {
    throw new ReviewFailure(`${input.path}:${input.side}:${input.line} is not in this diff`)
  }
  if (line.kind === 'context' && input.side === 'old') {
    // Context lines exist on both sides; the address is still unambiguous, but
    // pin the annotation to the post-image so a rewrite cannot silently move it.
    throw new ReviewFailure(`${input.path}:${input.line} is a context line; annotate the new side`)
  }
  const next: Annotation[] = [...annotations, {
    id: `a${annotations.length + 1}`,
    path: input.path,
    side: input.side,
    line: input.line,
    body,
    createdAt: input.createdAt,
  }]
  return sortAnnotations(next)
}

/** Drop one annotation by id. Unknown ids are ignored so a stale UI can retry. */
export function dismiss(annotations: readonly Annotation[], id: string): readonly Annotation[] {
  return annotations.filter(annotation => annotation.id !== id)
}

/** Order annotations by file, then position, so the prompt reads like the patch. */
export function sortAnnotations(annotations: readonly Annotation[]): readonly Annotation[] {
  return [...annotations].sort((a, b) =>
    a.path === b.path
      ? a.side === b.side
        ? a.line - b.line
        : a.side === 'new' ? -1 : 1
      : a.path < b.path ? -1 : 1,
  )
}

/** Group annotations under the file they belong to. */
export function groupByFile(annotations: readonly Annotation[]): Map<string, Annotation[]> {
  const grouped = new Map<string, Annotation[]>()
  for (const annotation of sortAnnotations(annotations)) {
    const list = grouped.get(annotation.path)
    if (list === undefined) grouped.set(annotation.path, [annotation])
    else list.push(annotation)
  }
  return grouped
}

export interface PromptOptions {
  /** Task the agent is being sent back to, e.g. the worktree's original goal. */
  readonly task?: string
  /** Extra instructions appended verbatim, e.g. "do not change public types". */
  readonly instructions?: string
}

/**
 * Render the review as a prompt the agent can act on.
 *
 * The shape is deliberately boring: file heading, addressed line, the reviewer's
 * words, then the line's own text as it stands. An agent that has lost its
 * context can still fix this without re-reading the repository.
 */
export function renderPrompt(
  report: DiffReport,
  annotations: readonly Annotation[],
  options: PromptOptions = {},
): string {
  if (annotations.length === 0) throw new ReviewFailure('nothing to send back: no annotations')
  const parts: string[] = []
  parts.push('# Review feedback')
  if (options.task !== undefined && options.task.trim() !== '') {
    parts.push('', `Task: ${options.task.trim()}`)
  }
  parts.push('', 'Fix the points below. Keep the change scoped to what the reviewer asked for.')

  for (const [path, list] of groupByFile(annotations)) {
    parts.push('', `## ${path}`)
    for (const annotation of list) {
      const line = findLine(report, annotation.path, annotation.side, annotation.line)
      const where = `${path}:${annotation.line}`
      parts.push('', `- ${where} (${annotation.side === 'new' ? 'current' : 'before'} side): ${annotation.body}`)
      if (line !== undefined) parts.push(`  ${line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}${line.text}`)
    }
  }

  if (options.instructions !== undefined && options.instructions.trim() !== '') {
    parts.push('', '## Constraints', options.instructions.trim())
  }
  parts.push('')
  return parts.join('\n')
}

export interface CommitDraft {
  readonly subject: string
  readonly body: string
}

const SCOPES: readonly { match: RegExp; scope: string }[] = [
  { match: /^apps\/workbench-renderer\//, scope: 'renderer' },
  { match: /^apps\/workbench\//, scope: 'workbench' },
  { match: /^apps\/cli\//, scope: 'cli' },
  { match: /^apps\/desktop\//, scope: 'desktop' },
  { match: /^packages\/workbench\//, scope: 'workbench' },
  { match: /^packages\/ssh\//, scope: 'ssh' },
  { match: /^packages\/subagent\//, scope: 'subagent' },
  { match: /^scripts\//, scope: 'gates' },
  { match: /^docs\//, scope: 'docs' },
]

/** Pick the scope from the most-touched top-level area of the change. */
export function inferScope(files: readonly DiffFile[]): string | undefined {
  const hits = new Map<string, number>()
  for (const file of files) {
    const scope = SCOPES.find(entry => entry.match.test(file.path))?.scope
    if (scope === undefined) continue
    hits.set(scope, (hits.get(scope) ?? 0) + 1)
  }
  let best: string | undefined
  let bestCount = 0
  for (const [scope, count] of hits) {
    if (count > bestCount) {
      best = scope
      bestCount = count
    }
  }
  return best
}

/** Conventional-commit type from the change's shape. */
export function inferType(files: readonly DiffFile[]): string {
  const onlyDocs = files.every(file => file.path.startsWith('docs/') || file.path.endsWith('.md'))
  if (onlyDocs && files.length > 0) return 'docs'
  const onlyTests = files.every(file => /\.(spec|test)\.[cm]?[jt]sx?$/.test(file.path))
  if (onlyTests && files.length > 0) return 'test'
  if (files.length > 0 && files.every(file => file.status === 'added')) return 'feat'
  if (files.length > 0 && files.every(file => file.status === 'deleted')) return 'chore'
  return 'fix'
}

/**
 * Draft a commit message from the patch.
 *
 * This is a starting point a human edits, not a verdict: it names the scope it
 * is most sure about and lists the files so nothing gets hidden behind a
 * one-liner.
 */
export function draftCommitMessage(
  report: DiffReport,
  annotations: readonly Annotation[] = [],
  subjectOverride?: string,
): CommitDraft {
  if (report.files.length === 0) throw new ReviewFailure('empty diff: nothing to commit')
  const scope = inferScope(report.files)
  const type = inferType(report.files)
  const touched = report.files.length
  const subject = subjectOverride?.trim() ?? `${type}${scope === undefined ? '' : `(${scope})`}: update ${touched} file${touched === 1 ? '' : 's'}`

  const lines: string[] = []
  lines.push(`Changes ${touched} file${touched === 1 ? '' : 's'} (+${report.added}/-${report.removed}).`)
  for (const file of report.files.slice(0, 12)) {
    lines.push(`- ${file.path} (+${file.added}/-${file.removed})`)
  }
  if (report.files.length > 12) lines.push(`- … ${report.files.length - 12} more`)
  if (annotations.length > 0) {
    lines.push('', 'Review notes addressed:')
    for (const annotation of sortAnnotations(annotations)) {
      lines.push(`- ${annotation.path}:${annotation.line} ${annotation.body}`)
    }
  }
  return { subject, body: lines.join('\n') }
}

export interface PullRequestDraft {
  readonly title: string
  readonly body: string
}

/** Draft a pull request description with a reviewable file table. */
export function draftPullRequest(
  report: DiffReport,
  annotations: readonly Annotation[] = [],
  options: { task?: string; baseBranch?: string } = {},
): PullRequestDraft {
  if (report.files.length === 0) throw new ReviewFailure('empty diff: nothing to propose')
  const title = options.task?.trim() ?? `Update ${report.files.length} file${report.files.length === 1 ? '' : 's'}`
  const lines: string[] = ['## What', '']
  lines.push(options.task?.trim() ?? `Updates ${report.files.length} files.`)
  lines.push('', '## Files', '', '| File | Change | + | - |', '| --- | --- | --- | --- |')
  for (const file of report.files) {
    lines.push(`| \`${file.path}\` | ${file.status} | ${file.added} | ${file.removed} |`)
  }
  if (annotations.length > 0) {
    lines.push('', '## Review', '')
    for (const annotation of sortAnnotations(annotations)) {
      lines.push(`- \`${annotation.path}:${annotation.line}\` ${annotation.body}`)
    }
  }
  lines.push('', '## Verification', '', '- [ ] tests pass', '- [ ] gates pass')
  if (options.baseBranch !== undefined) lines.push('', `Base: \`${options.baseBranch}\``)
  return { title, body: lines.join('\n') }
}

/** Parse and annotate in one step, for callers that only hold patch text. */
export function reviewPatch(text: string): DiffReport {
  return parseUnifiedDiff(text)
}