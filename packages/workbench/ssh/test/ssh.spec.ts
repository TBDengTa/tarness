/**
 * The SSH layer is argv construction plus one child process, so everything
 * worth testing is testable without a remote machine: quoting, the connection
 * options that must never be dropped, the deadline, and the output cap.
 */

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, it } from 'node:test'
import {
  SshFailure,
  connectionOptions,
  destination,
  fetchFile,
  putFile,
  remoteCommandLine,
  runArgv,
  remotePath,
  requireSshEnabled,
  runRemote,
  scpArgv,
  shellQuote,
  sshBaseArgv,
  type RemoteTarget,
} from '../src/index.js'

const target: RemoteTarget = { host: 'box.example', user: 'dev', port: 2222 }

interface FakeChild extends EventEmitter {
  readonly stdout: PassThrough
  readonly stderr: PassThrough
  readonly killed: string[]
  kill(signal: string): boolean
}

/** Spawn stand-in: records argv, lets the test play the child's output. */
function fakeSpawn(): { calls: { file: string; args: string[] }[]; spawn: never; children: FakeChild[] } {
  const calls: { file: string; args: string[] }[] = []
  const children: FakeChild[] = []
  const spawn = ((file: string, args: string[]) => {
    calls.push({ file, args })
    const child = new EventEmitter() as FakeChild
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const killed: string[] = []
    Object.defineProperty(child, 'stdout', { value: stdout })
    Object.defineProperty(child, 'stderr', { value: stderr })
    Object.defineProperty(child, 'killed', { value: killed })
    child.kill = (signal: string) => {
      killed.push(signal)
      // A killed child still closes; the harness decides the exit code.
      return true
    }
    children.push(child)
    return child
  }) as unknown as never
  return { calls, spawn, children }
}

describe('quoting', () => {
  it('leaves ordinary words alone and quotes anything a shell would act on', () => {
    assert.equal(shellQuote('main'), 'main')
    assert.equal(shellQuote('origin/main'), 'origin/main')
    assert.equal(shellQuote('feat/x; rm -rf ~'), `'feat/x; rm -rf ~'`)
    assert.equal(shellQuote('$HOME'), `'$HOME'`)
  })

  it('escapes a single quote so the argument cannot escape its quoting', () => {
    assert.equal(shellQuote(`it's`), `'it'\\''s'`)
  })

  it('refuses arguments that would split a command line', () => {
    assert.throws(() => shellQuote('a\nrm -rf /'), SshFailure)
    assert.throws(() => shellQuote('a\0b'), SshFailure)
  })

  it('builds one command line from words and refuses an empty one', () => {
    assert.equal(remoteCommandLine(['git', 'worktree', 'add', '/srv/wt', 'feat/x']), 'git worktree add /srv/wt feat/x')
    assert.throws(() => remoteCommandLine([]), SshFailure)
  })
})

describe('connection', () => {
  it('formats the destination and refuses a broken one', () => {
    assert.equal(destination(target), 'dev@box.example')
    assert.equal(destination({ host: 'box.example' }), 'box.example')
    assert.throws(() => destination({ host: '  ' }), SshFailure)
    assert.throws(() => destination({ host: 'box example' }), SshFailure)
    assert.throws(() => destination({ host: 'box', user: 'a@b' }), SshFailure)
  })

  it('always keeps BatchMode so a background request cannot hang on a prompt', () => {
    assert.deepEqual(connectionOptions({ host: 'box' }).sort(), ['BatchMode=yes', 'ConnectTimeout=10'])
  })

  it('does not duplicate an option the caller already set', () => {
    const options = connectionOptions({ host: 'box', options: ['batchmode=no'] })
    assert.equal(options.filter(option => option.toLowerCase().startsWith('batchmode')).length, 1)
  })

  it('rejects an option that is not Key=value', () => {
    assert.throws(() => connectionOptions({ host: 'box', options: ['-o ProxyJump=bastion'] }), SshFailure)
  })

  it('orders port first and validates its range', () => {
    const argv = sshBaseArgv(target)
    assert.deepEqual(argv.slice(0, 2), ['ssh', '-p'])
    assert.equal(argv[2], '2222')
    assert.ok(argv.includes('dev@box.example'))
    assert.throws(() => sshBaseArgv({ host: 'box', port: 0 }), SshFailure)
    assert.throws(() => sshBaseArgv({ host: 'box', port: 70_000 }), SshFailure)
  })

  it('only accepts absolute remote paths', () => {
    assert.equal(remotePath('/srv/app.log'), '/srv/app.log')
    assert.throws(() => remotePath('srv/app.log'), SshFailure)
    assert.throws(() => remotePath('/srv/a\nb'), SshFailure)
  })
})

describe('the default-off switch', () => {
  it('refuses to connect until the operator enables SSH', () => {
    assert.throws(() => requireSshEnabled(undefined), SshFailure)
    assert.throws(() => requireSshEnabled({}), SshFailure)
    assert.throws(() => requireSshEnabled({ ssh: {} }), SshFailure)
    assert.throws(() => requireSshEnabled({ ssh: { enabled: false } }), SshFailure)
  })

  it('allows work only for an explicit true', () => {
    assert.doesNotThrow(() => requireSshEnabled({ ssh: { enabled: true } }))
  })
})

describe('runRemote', () => {
  it('passes the quoted command after -- and returns both streams', async () => {
    const harness = fakeSpawn()
    const pending = runRemote(target, 'cat /srv/app.log', { spawn: harness.spawn })
    const child = harness.children[0]!
    child.stdout.write('line one\n')
    child.stderr.write('warning\n')
    child.emit('close', 0)
    const result = await pending
    assert.equal(harness.calls[0]?.file, 'ssh')
    assert.deepEqual(harness.calls[0]?.args.slice(-2), ['--', 'cat /srv/app.log'])
    assert.deepEqual(result, {
      code: 0,
      stdout: 'line one\n',
      stderr: 'warning\n',
      truncated: false,
      timedOut: false,
      connectionFailed: false,
    })
  })

  it('reports a connection failure as such, because ssh reserves 255 for itself', async () => {
    const harness = fakeSpawn()
    const pending = runRemote(target, 'true', { spawn: harness.spawn })
    harness.children[0]!.stderr.write('box.example: Connection refused\n')
    harness.children[0]!.emit('close', 255)
    const result = await pending
    assert.equal(result.code, 255)
    assert.equal(result.connectionFailed, true)
  })

  it('kills the child when the deadline passes instead of waiting forever', async () => {
    const harness = fakeSpawn()
    const pending = runRemote(target, 'sleep 900', { spawn: harness.spawn, timeoutMs: 20 })
    setTimeout(() => harness.children[0]!.emit('close', null), 40)
    const result = await pending
    assert.equal(result.timedOut, true)
    assert.deepEqual(harness.children[0]?.killed, ['SIGKILL'])
  })

  it('caps each stream and says the output was truncated', async () => {
    const harness = fakeSpawn()
    const pending = runRemote(target, 'yes', { spawn: harness.spawn, maxOutputBytes: 8 })
    const child = harness.children[0]!
    child.stdout.write('0123456789')
    child.stdout.write('abcdef')
    child.emit('close', 0)
    const result = await pending
    assert.equal(result.stdout, '01234567')
    assert.equal(result.truncated, true)
  })

  it('refuses an empty command rather than opening a shell', async () => {
    await assert.rejects(() => runRemote(target, '   '), SshFailure)
  })
})

describe('runArgv', () => {
  it('runs a prebuilt argv verbatim, so a caller never re-quotes its words', async () => {
    const harness = fakeSpawn()
    const argv = ['ssh', '-p', '2222', 'dev@box.example', '--', 'git', '-C', '/srv/app', 'worktree', 'list', '--porcelain']
    const pending = runArgv(argv, { spawn: harness.spawn })
    harness.children[0]!.stdout.write('ok')
    harness.children[0]!.emit('close', 0)
    const result = await pending
    assert.equal(harness.calls[0]?.file, 'ssh')
    assert.deepEqual(harness.calls[0]?.args, argv.slice(1))
    assert.equal(result.stdout, 'ok')
  })

  it('refuses an empty argv and a NUL in any word', async () => {
    await assert.rejects(() => runArgv([]), SshFailure)
    await assert.rejects(() => runArgv(['ssh', 'a\0b']), SshFailure)
  })

  it('applies the same deadline and cap as runRemote', async () => {
    const harness = fakeSpawn()
    const pending = runArgv(['ssh', 'x'], { spawn: harness.spawn, timeoutMs: 20, maxOutputBytes: 4 })
    const child = harness.children[0]!
    child.stdout.write('123456')
    setTimeout(() => child.emit('close', 0), 40)
    const result = await pending
    assert.equal(result.stdout, '1234')
    assert.equal(result.truncated, true)
    assert.equal(result.timedOut, true)
  })
})

describe('transfers', () => {
  it('puts the endpoint on the far side for an upload and near side for a download', () => {
    const up = scpArgv('to', '/tmp/app.tar', target, '/srv/app.tar')
    assert.deepEqual(up.slice(-2), ['/tmp/app.tar', 'dev@box.example:/srv/app.tar'])
    const down = scpArgv('from', '/tmp/app.log', target, '/srv/app.log')
    assert.deepEqual(down.slice(-2), ['dev@box.example:/srv/app.log', '/tmp/app.log'])
    assert.ok(up.includes('-P') && up.includes('2222'))
  })

  it('refuses a relative local path or remote path', () => {
    assert.throws(() => scpArgv('to', 'app.tar', target, '/srv/app.tar'), SshFailure)
    assert.throws(() => scpArgv('to', '/tmp/app.tar', target, 'srv/app.tar'), SshFailure)
  })

  it('runs scp for both directions and reports its exit status', async () => {
    const harness = fakeSpawn()
    const up = putFile(target, '/tmp/a', '/srv/a', { spawn: harness.spawn })
    harness.children[0]!.emit('close', 0)
    assert.equal((await up).code, 0)
    const down = fetchFile(target, '/srv/b', '/tmp/b', { spawn: harness.spawn, timeoutMs: 100 })
    harness.children[1]!.emit('close', 1)
    const result = await down
    assert.equal(result.code, 1)
    assert.equal(result.connectionFailed, false)
    assert.deepEqual(harness.calls.map(call => call.file), ['scp', 'scp'])
  })
})