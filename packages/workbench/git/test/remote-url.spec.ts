/**
 * URL parsing is the whole feature's weakest point: a wrong guess here connects
 * to a machine the user never named, or reports a path that does not exist. So
 * the cases worth pinning are the refusals as much as the acceptances.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseRemoteList, parseSshRemote, resolveRemoteTarget } from '../src/index.js'

describe('parseSshRemote', () => {
  it('reads the scp-like shorthand, dropping .git', () => {
    assert.deepEqual(parseSshRemote('git@box.example:/srv/app.git'), {
      host: 'box.example',
      user: 'git',
      repoPath: '/srv/app',
    })
  })

  it('reads ssh:// with a port', () => {
    assert.deepEqual(parseSshRemote('ssh://dev@box.example:2222/srv/app.git'), {
      host: 'box.example',
      user: 'dev',
      port: 2222,
      repoPath: '/srv/app',
    })
  })

  it('treats a home-relative path as absolute and tolerates a trailing slash', () => {
    assert.equal(parseSshRemote('git@box:/repos/app/')?.repoPath, '/repos/app')
    assert.equal(parseSshRemote('git@box:~/repos/app.git')?.repoPath, '/repos/app')
  })

  it('keeps a path with spaces intact rather than trimming it into something else', () => {
    assert.equal(parseSshRemote('git@box:/srv/my app.git')?.repoPath, '/srv/my app')
  })

  it('refuses https, file and relative paths instead of inventing a host', () => {
    assert.equal(parseSshRemote('https://github.com/acme/app.git'), undefined)
    assert.equal(parseSshRemote('git://github.com/acme/app.git'), undefined)
    assert.equal(parseSshRemote('/srv/app'), undefined)
    assert.equal(parseSshRemote('../app'), undefined)
    assert.equal(parseSshRemote(''), undefined)
  })

  it('refuses an out-of-range port', () => {
    assert.equal(parseSshRemote('ssh://box:0/srv/app'), undefined)
    assert.equal(parseSshRemote('ssh://box:70000/srv/app'), undefined)
  })
})

describe('parseRemoteList', () => {
  const text = [
    'origin\tgit@box.example:/srv/app.git (fetch)',
    'origin\tgit@box.example:/srv/app.git (push)',
    'upstream\thttps://github.com/acme/app.git (fetch)',
    'upstream\thttps://github.com/acme/app.git (push)',
  ].join('\n')

  it('collapses the fetch/push pair into one entry per name', () => {
    assert.deepEqual(parseRemoteList(text), [
      { name: 'origin', url: 'git@box.example:/srv/app.git' },
      { name: 'upstream', url: 'https://github.com/acme/app.git' },
    ])
  })

  it('ignores lines that are not remote lines', () => {
    assert.deepEqual(parseRemoteList('warning: something\n'), [])
  })
})

describe('resolveRemoteTarget', () => {
  it('prefers origin, then the first remote that parses', () => {
    const remotes = [
      { name: 'upstream', url: 'https://github.com/acme/app.git' },
      { name: 'origin', url: 'git@box:/srv/app.git' },
    ]
    assert.equal(resolveRemoteTarget(remotes)?.name, 'origin')
    assert.equal(resolveRemoteTarget(remotes)?.target.repoPath, '/srv/app')
    assert.equal(resolveRemoteTarget([remotes[0]!, { name: 'backup', url: 'ssh://box/srv/mirror' }])?.name, 'backup')
  })

  it('honours a preferred name', () => {
    const remotes = [
      { name: 'origin', url: 'git@box:/srv/app.git' },
      { name: 'prod', url: 'git@prod:/srv/app.git' },
    ]
    assert.equal(resolveRemoteTarget(remotes, 'prod')?.target.host, 'prod')
  })

  it('returns undefined when no remote is ssh, rather than guessing', () => {
    assert.equal(resolveRemoteTarget([{ name: 'origin', url: 'https://github.com/acme/app.git' }]), undefined)
    assert.equal(resolveRemoteTarget([]), undefined)
  })
})
