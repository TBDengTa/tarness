import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HarnessEvent, HarnessSession } from '@tarness/dsh-harness'
import { isolatedEngineHome } from '@tarness/dsh-harness-config'
import { CodexHarness } from '../src/index.ts'
import type { CodexHarnessOptions, CodexPermissionPrompt, CodexPermissionVerdict } from '../src/index.ts'

const serverPath = fileURLToPath(new URL('./fixtures/fake-codex-app-server.mjs', import.meta.url))

interface LogEntry {
  readonly kind: string
  readonly [key: string]: unknown
}

const tempDirs: string[] = []
const openSessions: HarnessSession[] = []

afterEach(async () => {
  while (openSessions.length > 0) await openSessions.pop()!.dispose()
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tarness-codex-'))
  tempDirs.push(dir)
  return dir
}

function readLog(path: string): LogEntry[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .map(line => JSON.parse(line) as LogEntry)
}

function codexHarness(logPath: string, overrides: CodexHarnessOptions = {}): CodexHarness {
  return new CodexHarness('codex', {
    command: process.execPath,
    args: [serverPath],
    permission: 'never',
    env: { FAKE_CODEX_LOG: logPath },
    ...overrides,
  })
}

async function startSession(
  harness: CodexHarness,
  cwd: string,
  overrides: { text?: string; permission?: 'never' | 'auto' | 'ask'; systemPrompt?: string; env?: Record<string, string> } = {},
): Promise<HarnessSession> {
  const session = await harness.start({
    sessionId: 's-e2e',
    cwd,
    provider: 'relay',
    model: 'gpt-5-codex',
    ...overrides.permission === undefined ? {} : { permission: overrides.permission },
    ...overrides.systemPrompt === undefined ? {} : { systemPrompt: overrides.systemPrompt },
    ...overrides.env === undefined ? {} : { env: overrides.env },
  })
  openSessions.push(session)
  return session
}

async function collectTurn(session: HarnessSession): Promise<HarnessEvent[]> {
  const collected: HarnessEvent[] = []
  for await (const event of session.events) {
    collected.push(event)
    if (event.type === 'done' || event.type === 'error') break
  }
  return collected
}

describe('harness-codex over a real app-server child process', () => {
  it('runs a persistent thread across turns and records the handshake', async () => {
    const cwd = tempDir()
    const logPath = join(cwd, 'codex.log')
    const harness = codexHarness(logPath)

    const session = await startSession(harness, cwd)
    const first = collectTurn(session)
    await session.send({ text: 'hello' })
    expect(await first).toEqual([
      { type: 'chunk', text: 'echo:hello@thread-1/turn-1' },
      { type: 'done', reason: 'completed' },
    ])

    const second = collectTurn(session)
    await session.send({ text: 'again' })
    expect(await second).toEqual([
      { type: 'chunk', text: 'echo:again@thread-1/turn-2' },
      { type: 'done', reason: 'completed' },
    ])

    const log = readLog(logPath)
    expect(log[0]).toEqual({ kind: 'start', codexHome: null, requestFlag: null })
    expect(log.some(entry => entry.kind === 'recv' && entry.method === 'initialized')).toBe(true)

    const threads = log.filter(entry => entry.kind === 'thread/start')
    expect(threads).toHaveLength(1)
    expect(threads[0]?.params).toEqual({
      cwd,
      ephemeral: false,
      model: 'gpt-5-codex',
      approvalPolicy: 'never',
    })

    const turns = log.filter(entry => entry.kind === 'turn')
    expect(turns).toHaveLength(2)
    expect(turns[0]).toMatchObject({ threadId: 'thread-1', texts: ['hello'] })
    expect(turns[1]).toMatchObject({ threadId: 'thread-1', texts: ['again'] })

    await session.dispose()
    const iterator = session.events[Symbol.asyncIterator]()
    expect(await iterator.next()).toEqual({ done: true, value: undefined })
  })

  it('maps engine command and file items to normalized tool events', async () => {
    const cwd = tempDir()
    const session = await startSession(codexHarness(join(cwd, 'codex.log')), cwd)

    const events = collectTurn(session)
    await session.send({ text: 'tools' })

    expect(await events).toEqual([
      { type: 'tool-call', callId: 'cmd-1', name: 'command_execution', input: { command: 'ls' } },
      {
        type: 'tool-result',
        callId: 'cmd-1',
        output: { output: 'file.txt\n', exitCode: 0 },
        isError: false,
      },
      { type: 'tool-call', callId: 'file-1', name: 'file_change', input: { patch: '*** Begin Patch' } },
      { type: 'tool-result', callId: 'file-1', output: 'completed', isError: false },
      { type: 'chunk', text: 'tools done' },
      { type: 'done', reason: 'completed' },
    ])
  })

  it('routes approval prompts through the host under the ask policy', async () => {
    const cwd = tempDir()
    const prompts: CodexPermissionPrompt[] = []
    const answerer = vi.fn(async (prompt: CodexPermissionPrompt): Promise<CodexPermissionVerdict> => {
      prompts.push(prompt)
      return 'allow'
    })
    const session = await startSession(
      codexHarness(join(cwd, 'codex.log'), { permission: 'ask', ask: answerer }),
      cwd,
    )

    const events = collectTurn(session)
    await session.send({ text: 'approval' })

    expect(await events).toEqual([
      { type: 'permission', requestId: 'cmd-ask', tool: 'command_execution', allow: true },
      { type: 'chunk', text: 'decision:accept' },
      { type: 'done', reason: 'completed' },
    ])
    expect(prompts).toEqual([{
      sessionId: 'thread-1',
      requestId: 'cmd-ask',
      tool: 'command_execution',
      options: [
        { optionId: 'accept', kind: 'allow_once', name: 'accept' },
        { optionId: 'acceptForSession', kind: 'allow_always', name: 'acceptForSession' },
        { optionId: 'decline', kind: 'reject_once', name: 'decline' },
        { optionId: 'cancel', kind: 'reject_always', name: 'cancel' },
      ],
    }])
  })

  it('denies approvals when the host answers deny or cancel', async () => {
    const cwd = tempDir()
    const denied = await startSession(
      codexHarness(join(cwd, 'deny.log'), { permission: 'ask', ask: async () => 'deny' }),
      cwd,
    )
    const denyEvents = collectTurn(denied)
    await denied.send({ text: 'approval' })
    expect(await denyEvents).toEqual([
      { type: 'permission', requestId: 'cmd-ask', tool: 'command_execution', allow: false },
      { type: 'chunk', text: 'decision:decline' },
      { type: 'done', reason: 'completed' },
    ])

    const cancelled = await startSession(
      codexHarness(join(cwd, 'cancel.log'), { permission: 'ask', ask: async () => 'cancelled' }),
      cwd,
    )
    const cancelEvents = collectTurn(cancelled)
    await cancelled.send({ text: 'approval' })
    expect(await cancelEvents).toEqual([
      { type: 'permission', requestId: 'cmd-ask', tool: 'command_execution', allow: false },
      { type: 'chunk', text: 'decision:cancel' },
      { type: 'done', reason: 'completed' },
    ])
  })

  it('declines approvals under never and accepts them under auto', async () => {
    const cwd = tempDir()
    const never = await startSession(codexHarness(join(cwd, 'never.log')), cwd)
    const neverEvents = collectTurn(never)
    await never.send({ text: 'approval' })
    expect(await neverEvents).toEqual([
      { type: 'permission', requestId: 'cmd-ask', tool: 'command_execution', allow: false },
      { type: 'chunk', text: 'decision:cancel' },
      { type: 'done', reason: 'completed' },
    ])

    const noDecisions = collectTurn(never)
    await never.send({ text: 'approval-nodecisions' })
    expect(await noDecisions).toEqual([
      { type: 'permission', requestId: 'file-ask', tool: 'file_change', allow: false },
      { type: 'chunk', text: 'decision:decline' },
      { type: 'done', reason: 'completed' },
    ])

    const auto = await startSession(
      codexHarness(join(cwd, 'auto.log'), { permission: 'auto' }),
      cwd,
    )
    const autoEvents = collectTurn(auto)
    await auto.send({ text: 'approval' })
    expect(await autoEvents).toEqual([
      { type: 'permission', requestId: 'cmd-ask', tool: 'command_execution', allow: true },
      { type: 'chunk', text: 'decision:accept' },
      { type: 'done', reason: 'completed' },
    ])
  })

  it('answers auxiliary server requests without granting anything', async () => {
    const cwd = tempDir()
    const session = await startSession(codexHarness(join(cwd, 'codex.log')), cwd)

    const events = collectTurn(session)
    await session.send({ text: 'aux-requests' })

    expect(await events).toEqual([
      { type: 'permission', requestId: '9002', tool: 'permissions', allow: false },
      {
        type: 'chunk',
        text: `answers:${JSON.stringify([
          { answers: {} },
          { action: 'decline', content: null, _meta: null },
          { permissions: {}, scope: 'turn' },
        ])}`,
      },
      { type: 'done', reason: 'completed' },
    ])
  })

  it('surfaces failed and max-token turns without leaking engine text', async () => {
    const cwd = tempDir()
    const session = await startSession(codexHarness(join(cwd, 'codex.log')), cwd)

    const failed = collectTurn(session)
    await session.send({ text: 'fail' })
    expect(await failed).toEqual([
      { type: 'error', message: 'Codex turn ended with status failed (service)' },
    ])

    const limit = collectTurn(session)
    await session.send({ text: 'max' })
    expect(await limit).toEqual([{ type: 'done', reason: 'max-tokens' }])

    const recovered = collectTurn(session)
    await session.send({ text: 'still-alive' })
    expect(await recovered).toEqual([
      { type: 'chunk', text: 'echo:still-alive@thread-1/turn-3' },
      { type: 'done', reason: 'completed' },
    ])
  })

  it('buffers notifications that race ahead of the turn/start response', async () => {
    const cwd = tempDir()
    const session = await startSession(codexHarness(join(cwd, 'codex.log')), cwd)

    const events = collectTurn(session)
    await session.send({ text: 'early:hi' })

    expect(await events).toEqual([
      { type: 'chunk', text: 'early answer: hi' },
      { type: 'done', reason: 'completed' },
    ])
  })

  it('cancels a running turn through turn/interrupt and keeps the thread', async () => {
    const cwd = tempDir()
    const session = await startSession(codexHarness(join(cwd, 'codex.log')), cwd)

    await session.send({ text: 'slow' })
    const cancelled = collectTurn(session)
    await session.cancel('host aborted')
    expect(await cancelled).toEqual([{ type: 'done', reason: 'aborted' }])

    const next = collectTurn(session)
    await session.send({ text: 'after-cancel' })
    expect(await next).toEqual([
      { type: 'chunk', text: 'echo:after-cancel@thread-1/turn-2' },
      { type: 'done', reason: 'completed' },
    ])
  })

  it('isolates CODEX_HOME, renders config.toml, and layers request env', async () => {
    const cwd = tempDir()
    const logPath = join(cwd, 'codex.log')
    const engineHomeRoot = join(cwd, 'engines')
    const harness = codexHarness(logPath, {
      profile: {
        engine: 'codex',
        providerId: 'relay',
        displayName: 'Relay Gateway',
        protocol: 'openai',
        baseUrl: 'https://relay.example.com/v1/',
        apiKeyEnv: 'RELAY_API_KEY',
        model: 'gpt-5-codex',
        wireApi: 'responses',
      },
      engineHomeRoot,
      profileId: 'relay',
    })

    const session = await startSession(harness, cwd, { env: { TARNESS_REQUEST_FLAG: 'yes' } })
    const turn = collectTurn(session)
    await session.send({ text: 'home' })
    await turn

    const expectedHome = isolatedEngineHome(engineHomeRoot, 'codex', 'relay')
    const configPath = join(expectedHome, 'config.toml')
    expect(existsSync(configPath)).toBe(true)
    const toml = readFileSync(configPath, 'utf8')
    expect(toml).toContain('model = "gpt-5-codex"')
    expect(toml).toContain('model_provider = "relay"')
    expect(toml).toContain('[model_providers.relay]')
    expect(toml).toContain('name = "Relay Gateway"')
    expect(toml).toContain('base_url = "https://relay.example.com/v1"')
    expect(toml).toContain('env_key = "RELAY_API_KEY"')
    expect(toml).toContain('wire_api = "responses"')

    const started = readLog(logPath).find(entry => entry.kind === 'start')
    expect(started).toEqual({ kind: 'start', codexHome: expectedHome, requestFlag: 'yes' })
  })
})

