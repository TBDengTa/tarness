import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

import { runGit, type GitRunOptions } from './git.js'

export type ChangeState = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'untracked' | 'conflicted' | 'unknown'

export interface StatusEntry {
  /** Path relative to the worktree root, `/`-separated on every platform. */
  readonly path: string
  /** Previous path for renames and copies. */
  readonly from?: string
  /** State of the index side of the entry. */
  readonly index: ChangeState
  /** State of the worktree side of the entry. */
  readonly worktree: ChangeState
  readonly staged: boolean
  readonly unstaged: boolean
}

export interface StatusReport {
  readonly root: string
  readonly branch: string | null
  readonly upstream: string | null
  readonly ahead: number
  readonly behind: number
  readonly entries: readonly StatusEntry[]
}

export interface FileDiff {
  readonly path: string
  readonly staged: boolean
  readonly text: string
  readonly added: number
  readonly removed: number
  readonly truncated: boolean
}

export interface LogEntry {
  readonly sha: string
  readonly author: string
  readonly date: string
  readonly subject: string
  readonly refs: readonly string[]
}

export interface BranchInfo {
  readonly name: string
  readonly sha: string
  readonly upstream: string | null
  readonly current: boolean
}

export interface WorktreeInfo {
  readonly path: string
  readonly head: string | null
  readonly branch: string | null
  readonly bare: boolean
  readonly detached: boolean
  readonly locked: string | null
  readonly prunable: string | null
}

const DIFF_TEXT_LIMIT = 512 * 1024

const STATE_BY_CODE: Readonly<Record<string, ChangeState>> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  U: 'conflicted',
  '?': 'untracked',
  '!': 'unknown',
}

function stateFor(code: string): ChangeState {
  return STATE_BY_CODE[code] ?? 'unknown'
}

function splitNul(text: string): string[] {
  const parts = text.split('\0')
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop()
  return parts
}

/** Reads the full working-tree state, including the branch tracking counters. */
export async function readStatus(cwd: string): Promise<StatusReport> {
  const { stdout: rootOut } = await runGit(['rev-parse', '--show-toplevel'], { cwd })
  const root = rootOut.trim()

  const [branchOut, statusOut] = await Promise.all([
    runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd }).catch(() => ({ stdout: '', stderr: '' })),
    runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd }),
  ])

  const branch = branchOut.stdout.trim() || null
  let upstream: string | null = null
  let ahead = 0
  let behind = 0

  if (branch !== null) {
    const counts = await runGit(['rev-list', '--left-right', '--count', `${branch}...@{upstream}`], { cwd }).catch(() => null)
    if (counts !== null) {
      upstream = await runGit(['rev-parse', '--abbrev-ref', `${branch}@{upstream}`], { cwd })
        .then(result => result.stdout.trim())
        .catch(() => null)
      const [left, right] = counts.stdout.trim().split(/\s+/)
      ahead = Number(left ?? 0) || 0
      behind = Number(right ?? 0) || 0
    }
  }

  const entries: StatusEntry[] = []
  const fields = splitNul(statusOut.stdout)
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index] ?? ''
    if (field.length < 4) continue
    const indexCode = field[0] ?? ' '
    const worktreeCode = field[1] ?? ' '
    const path = field.slice(3).replace(/\\/g, '/')
    let from: string | undefined
    if (indexCode === 'R' || indexCode === 'C' || worktreeCode === 'R' || worktreeCode === 'C') {
      from = (fields[index + 1] ?? '').replace(/\\/g, '/')
      index += 1
    }
    entries.push({
      path,
      ...(from === undefined ? {} : { from }),
      index: stateFor(indexCode),
      worktree: stateFor(worktreeCode),
      staged: indexCode !== ' ' && indexCode !== '?',
      unstaged: worktreeCode !== ' ' && worktreeCode !== '?',
    })
  }

  return { root, branch, upstream, ahead, behind, entries }
}

/** Unified diff for one path, plus the porcelain-ish insertion counters. */
export async function readDiff(cwd: string, path: string, staged = false): Promise<FileDiff> {
  const spec = staged ? ['--cached'] : []
  const [diffOut, numstatOut] = await Promise.all([
    runGit(['diff', '--no-color', '--no-ext-diff', ...spec, '--', path], { cwd }),
    runGit(['diff', '--numstat', ...spec, '--', path], { cwd }).catch(() => ({ stdout: '', stderr: '' })),
  ])

  let added = 0
  let removed = 0
  for (const line of numstatOut.stdout.split('\n')) {
    const [left, right] = line.split('\t')
    added += Number(left) || 0
    removed += Number(right) || 0
  }

  const text = diffOut.stdout
  const truncated = text.length > DIFF_TEXT_LIMIT
  return { path, staged, text: truncated ? text.slice(0, DIFF_TEXT_LIMIT) : text, added, removed, truncated }
}

/** Recent commits, newest first. `refs` are the decorations git prints with `%D`. */
export async function readLog(cwd: string, limit = 50): Promise<readonly LogEntry[]> {
  const format = '%H%x00%an%x00%ad%x00%s%x00%D'
  const { stdout } = await runGit(
    ['log', `--format=${format}`, '--date=iso-strict', `-n${String(Math.max(1, limit))}`],
    { cwd },
  )
  const entries: LogEntry[] = []
  for (const record of stdout.split('\n')) {
    if (record.trim() === '') continue
    const [sha, author, date, subject, refs] = record.split('\0')
    entries.push({
      sha: sha ?? '',
      author: author ?? '',
      date: date ?? '',
      subject: subject ?? '',
      refs: (refs ?? '').split(',').map(ref => ref.trim()).filter(ref => ref !== ''),
    })
  }
  return entries
}

/** Local branches with their upstream, marking the checked-out one. */
export async function listBranches(cwd: string): Promise<readonly BranchInfo[]> {
  const format = '%(refname:short)%09%(objectname)%09%(upstream:short)%09%(HEAD)'
  const { stdout } = await runGit(['for-each-ref', `--format=${format}`, 'refs/heads'], { cwd })
  const branches: BranchInfo[] = []
  for (const record of stdout.split('\n')) {
    if (record.trim() === '') continue
    const [name, sha, upstream, head] = record.split('\t')
    branches.push({
      name: name ?? '',
      sha: sha ?? '',
      upstream: (upstream ?? '') === '' ? null : (upstream ?? null),
      current: (head ?? '').trim() === '*',
    })
  }
  return branches
}

/** Parses `git worktree list --porcelain`, the only stable machine format it has. */
export async function listWorktrees(cwd: string): Promise<readonly WorktreeInfo[]> {
  const { stdout } = await runGit(['worktree', 'list', '--porcelain'], { cwd })
  const worktrees: WorktreeInfo[] = []
  let current: { path: string, head: string | null, branch: string | null, bare: boolean, detached: boolean, locked: string | null, prunable: string | null } | null = null

  const flush = (): void => {
    if (current === null) return
    worktrees.push(current)
    current = null
  }

  for (const line of stdout.split('\n')) {
    if (line.trim() === '') {
      flush()
      continue
    }
    const [key, ...rest] = line.split(' ')
    const value = rest.join(' ')
    if (key === 'worktree') {
      flush()
      current = { path: value.replace(/\\/g, '/'), head: null, branch: null, bare: false, detached: false, locked: null, prunable: null }
      continue
    }
    if (current === null) continue
    if (key === 'HEAD') current.head = value
    else if (key === 'branch') current.branch = value.replace('refs/heads/', '')
    else if (key === 'bare') current.bare = true
    else if (key === 'detached') current.detached = true
    else if (key === 'locked') current.locked = value || 'locked'
    else if (key === 'prunable') current.prunable = value || 'prunable'
  }
  flush()
  return worktrees
}

async function assertKnownPath(cwd: string, path: string): Promise<void> {
  if (path.trim() === '' || path.startsWith('-')) throw new Error(`refusing to touch path ${JSON.stringify(path)}`)
  const { stdout } = await runGit(['ls-files', '--', path], { cwd }).catch(() => ({ stdout: '', stderr: '' }))
  if (stdout.trim() === '') {
    // Untracked files are legitimate stage targets; confirm the path exists on disk instead.
    const absolute = resolve(cwd, path)
    const rel = relative(cwd, absolute)
    if (rel.startsWith('..') || isAbsolute(rel) || !existsSync(absolute)) {
      throw new Error(`refusing to touch path outside the worktree: ${path}`)
    }
  }
}

/** Stages one or more paths. */
export async function stagePaths(cwd: string, paths: readonly string[]): Promise<void> {
  for (const path of paths) await assertKnownPath(cwd, path)
  await runGit(['add', '--', ...paths], { cwd })
}

/** Unstages paths, restoring the index side only. */
export async function unstagePaths(cwd: string, paths: readonly string[]): Promise<void> {
  for (const path of paths) await assertKnownPath(cwd, path)
  await runGit(['restore', '--staged', '--', ...paths], { cwd })
}

/** Discards worktree changes for tracked paths. */
export async function discardPaths(cwd: string, paths: readonly string[]): Promise<void> {
  for (const path of paths) await assertKnownPath(cwd, path)
  await runGit(['restore', '--worktree', '--', ...paths], { cwd })
}

export interface CommitOptions {
  readonly message: string
  /** Stage everything first; otherwise the existing index is committed as-is. */
  readonly all?: boolean
  /** Allow a commit with no staged changes. */
  readonly allowEmpty?: boolean
}

/** Creates a commit and returns its sha. */
export async function commit(cwd: string, options: CommitOptions): Promise<string> {
  const message = options.message.trim()
  if (message === '') throw new Error('commit message must not be empty')
  const argv = ['commit', '--no-verify', '-m', message]
  if (options.all === true) argv.push('-a')
  if (options.allowEmpty === true) argv.push('--allow-empty')
  await runGit(argv, { cwd })
  const { stdout } = await runGit(['rev-parse', 'HEAD'], { cwd })
  return stdout.trim()
}

export interface WorktreeAddOptions {
  readonly path: string
  readonly branch?: string
  readonly createBranch?: boolean
}

/** Adds a worktree; existing worktree paths are never reused. */
export async function addWorktree(cwd: string, options: WorktreeAddOptions): Promise<WorktreeInfo> {
  const argv = ['worktree', 'add']
  if (options.createBranch === true && options.branch !== undefined) argv.push('-b', options.branch)
  else if (options.branch !== undefined) argv.push(options.branch)
  argv.push(options.path)
  await runGit(argv, { cwd })
  const worktrees = await listWorktrees(cwd)
  const added = worktrees.find(worktree => worktree.path === options.path.replace(/\\/g, '/'))
  if (added === undefined) throw new Error(`worktree ${options.path} did not appear after add`)
  return added
}

/** Removes a worktree; refuses when it has local modifications unless forced. */
export async function removeWorktree(cwd: string, path: string, force = false): Promise<void> {
  const argv = ['worktree', 'remove']
  if (force) argv.push('--force')
  argv.push(path)
  await runGit(argv, { cwd })
}

export type { GitRunOptions }
