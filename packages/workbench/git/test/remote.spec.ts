import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  destination,
  parseWorktreeList,
  RemoteFailure,
  shellQuote,
  sshArgv,
  worktreeAddArgv,
  worktreeListArgv,
  worktreeRemoveArgv,
} from '../src/remote.js'

const target = { host: 'build.example', user: 'agent', port: 2222, repoPath: '/srv/tarness' }

describe('shellQuote', () => {
  it('leaves plain words alone', () => {
    assert.equal(shellQuote('/srv/tarness'), '/srv/tarness')
    assert.equal(shellQuote('feat/worktree'), 'feat/worktree')
  })

  it('quotes whitespace and metacharacters', () => {
    assert.equal(shellQuote('a b'), "'a b'")
    assert.equal(shellQuote('feat/x; rm -rf ~'), "'feat/x; rm -rf ~'")
  })

  it('escapes an embedded single quote', () => {
    assert.equal(shellQuote("it's"), "'it'\\''s'")
  })

  it('rejects newlines and NUL', () => {
    assert.throws(() => shellQuote('a\nb'), RemoteFailure)
    assert.throws(() => shellQuote('a\0b'), RemoteFailure)
  })
})

describe('sshArgv', () => {
  it('builds a batch-mode invocation with the port and options', () => {
    const argv = sshArgv({ ...target, options: ['ConnectTimeout=10'] }, ['status', '--porcelain'])
    assert.deepEqual(argv, [
      'ssh', '-p', '2222', '-o', 'ConnectTimeout=10', '-o', 'BatchMode=yes',
      'agent@build.example', '--', 'git', '-C', '/srv/tarness', 'status', '--porcelain',
    ])
  })

  it('omits the user and the port when unset', () => {
    const argv = sshArgv({ host: 'box', repoPath: '/repo' }, ['rev-parse', '--show-toplevel'])
    assert.equal(argv[0], 'ssh')
    assert.ok(!argv.includes('-p'))
    assert.equal(argv[argv.indexOf('--') - 1], 'box')
    assert.deepEqual(argv.slice(argv.indexOf('--') + 1), ['git', '-C', '/repo', 'rev-parse', '--show-toplevel'])
  })

  it('refuses a relative repository path', () => {
    assert.throws(() => sshArgv({ host: 'box', repoPath: 'repo' }, ['status']), RemoteFailure)
  })

  it('refuses an empty host', () => {
    assert.throws(() => destination({ host: '  ', repoPath: '/repo' }), RemoteFailure)
  })

  it('quotes a hostile branch name instead of passing it through', () => {
    const argv = worktreeAddArgv({ ...target, port: undefined, user: undefined }, {
      path: '/srv/wt/one', branch: 'feat/x; rm -rf ~',
    })
    assert.equal(argv.at(-2), '/srv/wt/one')
    assert.equal(argv.at(-1), "'feat/x; rm -rf ~'")
  })
})

describe('worktree commands', () => {
  it('adds a worktree onto a new branch from a base', () => {
    const argv = worktreeAddArgv(target, { path: '/srv/wt/one', branch: 'bot/a', base: 'main' })
    assert.deepEqual(argv.slice(argv.indexOf('git')), [
      'git', '-C', '/srv/tarness', 'worktree', 'add', '-b', 'bot/a', '/srv/wt/one', 'main',
    ])
  })

  it('checks out an existing branch when no base is given', () => {
    const argv = worktreeAddArgv(target, { path: '/srv/wt/two', branch: 'hotfix' })
    assert.deepEqual(argv.slice(argv.indexOf('worktree')), ['worktree', 'add', '/srv/wt/two', 'hotfix'])
  })

  it('lists with porcelain output', () => {
    const argv = worktreeListArgv(target)
    assert.deepEqual(argv.slice(argv.indexOf('worktree')), ['worktree', 'list', '--porcelain'])
  })

  it('removes only with force when asked', () => {
    assert.equal(worktreeRemoveArgv(target, '/srv/wt/one').includes('--force'), false)
    assert.equal(worktreeRemoveArgv(target, '/srv/wt/one', { force: true }).includes('--force'), true)
  })
})

describe('parseWorktreeList', () => {
  it('reads records, branch shorthand and flags', () => {
    const text = [
      'worktree /srv/tarness',
      'HEAD 1234567890abcdef',
      'branch refs/heads/main',
      '',
      'worktree /srv/wt/one',
      'HEAD fedcba0987654321',
      'detached',
      '',
      'worktree /srv/wt/gone',
      'HEAD 0000000000000000',
      'prunable gitdir file points to non-existent location',
      '',
    ].join('\n')
    const list = parseWorktreeList(text)
    assert.equal(list.length, 3)
    assert.equal(list[0]?.branch, 'main')
    assert.equal(list[1]?.detached, true)
    assert.equal(list[1]?.branch, null)
    assert.equal(list[2]?.prunable, true)
  })

  it('returns nothing for empty output', () => {
    assert.deepEqual(parseWorktreeList(''), [])
  })
})