/**
 * The coordinator is argv construction plus interpretation, so a fake runner can
 * stand in for the network: what is worth pinning is which exit codes mean what,
 * that success with stderr output is still success (git prints progress there),
 * and that a worktree created relatively is matched against the absolute path
 * git reports.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  RemoteWorktreeFailure,
  RemoteWorktrees,
  failureDetail,
  findWorktree,
  parseWorktreeList,
  resolveRemotePath,
  type RemoteCommandResult,
  type RemoteTarget,
} from '../src/index.js'

const target: RemoteTarget = { host: 'box.example', user: 'dev', port: 2222, repoPath: '/srv/app' }

interface Call {
  readonly argv: readonly string[]
}

/** A runner that answers from a script, in order, and records every argv. */
function scriptedRunner(...replies: RemoteCommandResult[]): {
  calls: Call[]
  run: (argv: readonly string[]) => Promise<RemoteCommandResult>
} {
  const calls: Call[] = []
  let index = 0
  const run = async (argv: readonly string[]): Promise<RemoteCommandResult> => {
    calls.push({ argv })
    const reply = replies[index]
    index += 1
    if (reply === undefined) throw new Error(`unexpected command: ${argv.join(' ')}`)
    return reply
  }
  return { calls, run }
}

const ok = (stdout = '', stderr = ''): RemoteCommandResult => ({ code: 0, stdout, stderr })

const PORCELAIN = [
  'worktree /srv/app',
  'HEAD 1111111111111111111111111111111111111111',
  'branch refs/heads/main',
  '',
  'worktree /srv/app-wt-feature',
  'HEAD 2222222222222222222222222222222222222222',
  'branch refs/heads/feat/remote',
  '',
].join('\n')

function isFailure(kind: RemoteWorktreeFailure['kind']) {
  return (error: unknown): boolean => error instanceof RemoteWorktreeFailure && error.kind === kind
}

describe('resolveRemotePath', () => {
  it('keeps absolute paths and resolves relative ones against the repository', () => {
    assert.equal(resolveRemotePath(target, '/srv/other'), '/srv/other')
    assert.equal(resolveRemotePath(target, '../app-wt/x'), '/srv/app/../app-wt/x')
    assert.equal(resolveRemotePath(target, './wt/feature'), '/srv/app/wt/feature')
    assert.equal(resolveRemotePath(target, 'wt/feature/'), '/srv/app/wt/feature')
  })

  it('refuses an empty path', () => {
    assert.throws(() => resolveRemotePath(target, '  '), /cannot be empty/u)
  })
})

describe('failureDetail', () => {
  it('takes the last non-empty line, because git puts the reason there', () => {
    const stderr = "Preparing worktree (new branch 'feat/x')\nHEAD is now at 123\nfatal: a branch named 'feat/x' already exists\n"
    assert.equal(failureDetail(stderr), "fatal: a branch named 'feat/x' already exists")
  })

  it('returns an empty string when there is nothing to say, and caps a long line', () => {
    assert.equal(failureDetail('   \n\n'), '')
    assert.equal(failureDetail(`fatal: ${'x'.repeat(600)}`).length, 401)
  })
})

describe('findWorktree', () => {
  const entries = parseWorktreeList(PORCELAIN)

  it('matches exactly first', () => {
    assert.equal(findWorktree(entries, '/srv/app-wt-feature')?.branch, 'feat/remote')
  })

  it('falls back to a segment-boundary suffix match, for a symlinked repo path', () => {
    assert.equal(findWorktree(entries, '/data/app-wt-feature')?.path, '/srv/app-wt-feature')
    assert.equal(findWorktree(entries, '/data/app-wt-featur'), undefined)
    assert.equal(findWorktree(entries, '/srv/app-old'), undefined)
  })
})

describe('RemoteWorktrees.list', () => {
  it('parses the listing', async () => {
    const { calls, run } = scriptedRunner(ok(PORCELAIN))
    const worktrees = await new RemoteWorktrees(target, run).list()
    assert.equal(worktrees.length, 2)
    assert.equal(worktrees[1]?.branch, 'feat/remote')
    assert.deepEqual(calls[0]?.argv.slice(-6), ['git', '-C', '/srv/app', 'worktree', 'list', '--porcelain'])
  })

  it('reports a connection failure as connection, keeping ssh’s own words', async () => {
    const { run } = scriptedRunner({ code: 255, stdout: '', stderr: 'ssh: connect to host box.example port 2222: refused\n', connectionFailed: true })
    await assert.rejects(
      () => new RemoteWorktrees(target, run).list(),
      (error: unknown) =>
        error instanceof RemoteWorktreeFailure &&
        error.kind === 'connection' &&
        error.message.includes('refused'),
    )
  })

  it('reports a deadline as timeout', async () => {
    const { run } = scriptedRunner({ code: null, stdout: '', stderr: '', timedOut: true })
    await assert.rejects(() => new RemoteWorktrees(target, run).list(), isFailure('timeout'))
  })

  it('reports a non-zero exit as command, with the last stderr line', async () => {
    const { run } = scriptedRunner({
      code: 128,
      stdout: '',
      stderr: 'warning: something\nfatal: not a git repository\n',
    })
    await assert.rejects(
      () => new RemoteWorktrees(target, run).list(),
      (error: unknown) =>
        error instanceof RemoteWorktreeFailure &&
        error.kind === 'command' &&
        error.code === 128 &&
        error.message.includes('fatal: not a git repository'),
    )
  })

  it('falls back to the exit code when stderr is empty', async () => {
    const { run } = scriptedRunner({ code: 3, stdout: '', stderr: '' })
    await assert.rejects(
      () => new RemoteWorktrees(target, run).list(),
      (error: unknown) => error instanceof RemoteWorktreeFailure && error.message.includes('git exited 3'),
    )
  })

  it('treats a process that never started as connection', async () => {
    const { run } = scriptedRunner({ code: null, stdout: '', stderr: '' })
    await assert.rejects(() => new RemoteWorktrees(target, run).list(), isFailure('connection'))
  })
})

describe('RemoteWorktrees.add', () => {
  it('creates, then lists, and returns the entry git reports', async () => {
    const { calls, run } = scriptedRunner(
      ok('', "Preparing worktree (new branch 'feat/remote')\n"),
      ok(PORCELAIN),
    )
    const created = await new RemoteWorktrees(target, run).add({ path: '/srv/app-wt-feature', branch: 'feat/remote' })
    assert.equal(created.path, '/srv/app-wt-feature')
    assert.equal(calls.length, 2)
    const addArgv = calls[0]!.argv
    assert.ok(addArgv.includes('worktree') && addArgv.includes('add'))
  })

  it('passes -b and the base when a start point is given', async () => {
    const { calls, run } = scriptedRunner(ok(), ok(PORCELAIN))
    await new RemoteWorktrees(target, run).add({ path: '/srv/app-wt-feature', branch: 'feat/remote', base: 'origin/main' })
    const addArgv = calls[0]!.argv
    assert.ok(addArgv.includes('-b'))
    assert.ok(addArgv.indexOf('origin/main') > addArgv.indexOf('-b'))
  })

  it('does not fail on progress written to stderr when the exit code is zero', async () => {
    const { run } = scriptedRunner(ok('', 'Preparing worktree\nHEAD is now at abc\n'), ok(PORCELAIN))
    const created = await new RemoteWorktrees(target, run).add({ path: '/srv/app-wt-feature', branch: 'feat/remote' })
    assert.equal(created.branch, 'feat/remote')
  })

  it('surfaces git’s refusal as a command failure', async () => {
    const { run } = scriptedRunner({
      code: 128,
      stdout: '',
      stderr: "fatal: a branch named 'feat/remote' already exists\n",
    })
    await assert.rejects(
      () => new RemoteWorktrees(target, run).add({ path: 'wt', branch: 'feat/remote' }),
      (error: unknown) => error instanceof RemoteWorktreeFailure && error.message.includes('already exists'),
    )
  })

  it('refuses to call a zero exit a success when the listing disagrees', async () => {
    const { run } = scriptedRunner(ok(), ok(PORCELAIN))
    await assert.rejects(
      () => new RemoteWorktrees(target, run).add({ path: 'somewhere-else', branch: 'feat/remote' }),
      isFailure('notfound'),
    )
  })
})

describe('RemoteWorktrees.remove', () => {
  it('removes by absolute path, with no --force by default', async () => {
    const { calls, run } = scriptedRunner(ok())
    await new RemoteWorktrees(target, run).remove('wt/feature')
    const argv = calls[0]!.argv
    assert.ok(argv.includes('remove'))
    assert.ok(argv.includes('/srv/app/wt/feature'))
    assert.equal(argv.includes('--force'), false)
  })

  it('passes --force when the caller asks for it', async () => {
    const { calls, run } = scriptedRunner(ok())
    await new RemoteWorktrees(target, run).remove('/srv/app-wt-feature', { force: true })
    assert.ok(calls[0]!.argv.includes('--force'))
  })

  it('surfaces a refusal', async () => {
    const { run } = scriptedRunner({ code: 128, stdout: '', stderr: 'fatal: contains modified files\n' })
    await assert.rejects(
      () => new RemoteWorktrees(target, run).remove('wt/feature'),
      (error: unknown) => error instanceof RemoteWorktreeFailure && error.message.includes('modified files'),
    )
  })
})