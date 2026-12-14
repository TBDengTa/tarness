import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import {
  addWorktree,
  commit,
  listBranches,
  listWorktrees,
  readDiff,
  readLog,
  readStatus,
  removeWorktree,
  stagePaths,
  unstagePaths,
} from '../src/index.js'
import { runGit } from '../src/git.js'

let root = ''

async function git(args: readonly string[]): Promise<string> {
  const { stdout } = await runGit(args, { cwd: root })
  return stdout
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'tarness-git-'))
  await git(['init', '-q', '-b', 'main'])
  await git(['config', 'user.name', 'Tarness Test'])
  await git(['config', 'user.email', 'test@tarness.local'])
  await git(['config', 'commit.gpgsign', 'false'])
  await writeFile(join(root, 'a.txt'), 'one\n')
  await git(['add', '--', 'a.txt'])
  await git(['-c', 'user.name=Tarness Test', 'commit', '-q', '--no-verify', '-m', 'init'])
})

after(async () => {
  if (root !== '') await rm(root, { recursive: true, force: true })
})

describe('status', () => {
  it('reports modifications, untracked files and the branch counters', async () => {
    await writeFile(join(root, 'a.txt'), 'one\ntwo\n')
    await writeFile(join(root, 'b.txt'), 'fresh\n')
    const status = await readStatus(root)
    assert.equal(status.branch, 'main')
    assert.equal(status.upstream, null)
    assert.equal(status.ahead, 0)
    assert.equal(status.behind, 0)

    const modified = status.entries.find(entry => entry.path === 'a.txt')
    assert.equal(modified?.worktree, 'modified')
    assert.equal(modified?.staged, false)
    assert.equal(modified?.unstaged, true)

    const untracked = status.entries.find(entry => entry.path === 'b.txt')
    assert.equal(untracked?.worktree, 'untracked')
  })
})

describe('stage, commit and diff', () => {
  it('round-trips a staged change through diff and log', async () => {
    await stagePaths(root, ['a.txt'])
    const staged = await readDiff(root, 'a.txt', true)
    assert.equal(staged.staged, true)
    assert.equal(staged.added, 1)
    assert.equal(staged.truncated, false)
    assert.match(staged.text, /\+two/)

    const unstaged = await readDiff(root, 'a.txt', false)
    assert.equal(unstaged.staged, false)
    assert.equal(unstaged.text, '')

    const sha = await commit(root, { message: 'add two' })
    assert.match(sha, /^[0-9a-f]{40}$/)

    const log = await readLog(root, 10)
    assert.equal(log.length, 2)
    assert.equal(log[0]?.sha, sha)
    assert.equal(log[0]?.subject, 'add two')
  })

  it('unstages without touching the worktree', async () => {
    await writeFile(join(root, 'a.txt'), 'one\ntwo\nthree\n')
    await stagePaths(root, ['a.txt'])
    await unstagePaths(root, ['a.txt'])
    const status = await readStatus(root)
    const entry = status.entries.find(candidate => candidate.path === 'a.txt')
    assert.equal(entry?.staged, false)
    assert.equal(entry?.unstaged, true)
    const diff = await readDiff(root, 'a.txt', true)
    assert.equal(diff.text, '')
  })

  it('refuses paths outside the worktree', async () => {
    await assert.rejects(stagePaths(root, ['../escape.txt']), /outside the worktree/)
    await assert.rejects(stagePaths(root, ['--evil']), /refusing to touch path/)
  })
})

describe('branches and worktrees', () => {
  it('lists the checked-out branch and adds then removes a worktree', async () => {
    const branches = await listBranches(root)
    assert.equal(branches.length, 1)
    assert.equal(branches[0]?.name, 'main')
    assert.equal(branches[0]?.current, true)

    const worktreePath = join(root, '..', `${root.split(/[\\/]/).pop()}-wt`)
    await mkdir(worktreePath, { recursive: true })
    const added = await addWorktree(root, { path: worktreePath, branch: 'wt-branch', createBranch: true })
    assert.equal(added.branch, 'wt-branch')

    const all = await listWorktrees(root)
    assert.equal(all.length, 2)
    assert.equal(all.some(worktree => worktree.branch === 'wt-branch'), true)

    await removeWorktree(root, worktreePath, true)
    const remaining = await listWorktrees(root)
    assert.equal(remaining.length, 1)
  })
})
