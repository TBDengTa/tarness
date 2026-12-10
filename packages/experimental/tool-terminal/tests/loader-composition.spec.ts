import { executeToolFixture } from '@tarness/dsh-tool-testkit'
import * as NativeToolRegistry from '@tarness/dsh-tool-registry-native'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createUnpublishedSession, MemorySessionDataService, unsupportedModel, provideWorkingDirectoryFixture, unsupportedInbox } from '@tarness/dsh-agent-loop-testkit'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@tarness/cordis'
import Loader from '@tarness/cordis-plugin-loader'
import Include from '@tarness/cordis-plugin-include'
import { brandString } from '@tarness/dsh-brand'
import type { ToolCallId } from '@tarness/dsh-llm'
import { type SessionId } from '@tarness/dsh-session'
import AgentRegistry from '@tarness/dsh-agent'
import type { Agent } from '@tarness/dsh-agent'
import SystemPrompt from '@tarness/dsh-system-prompt'
import ToolRuntime from '@tarness/dsh-tools'
import TerminalSessionService from '@tarness/dsh-terminal'
import SandboxProvider from '@tarness/dsh-sandbox'
import type { ConfinedArgv, SandboxPolicy } from '@tarness/dsh-sandbox'
import SandboxPolicyService from '@tarness/dsh-sandbox-policy'
import PersistedSessionDataService from '@tarness/dsh-session-data-persisted'
import SessionProjectionRegistry from '@tarness/dsh-session-projection'
import LocalSubprocessRuntime from '@tarness/dsh-subprocess-local'
import * as TerminalLocal from '@tarness/dsh-terminal-bash'
import * as ToolPty from '@tarness/dsh-tool-terminal'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

class PassthroughSandbox extends SandboxProvider {
  async confine(argv: readonly string[], _policy: SandboxPolicy): Promise<ConfinedArgv> {
    return { argv: [...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] }
  }
}

async function agent(ctx: Context, fixtureCtx: Context): Promise<Agent> {
  const scope = ctx.plugin(() => {})
  const id = brandString<SessionId>('pty-loader-agent')
  const session = await createUnpublishedSession(fixtureCtx, { id })
  const value: Agent = {
    id, options: {}, session, model: unsupportedModel(),
    inbox: unsupportedInbox(),
    status: 'idle',
    ctx: scope.ctx,
    send: () => {},
    followup: () => {}, steer: () => {}, inject: () => {}, cancel() {},
    runMaintenance: job => job(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await ctx.agents.register(value)
  return value
}

function resultText(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

const suite = process.platform === 'linux' || process.platform === 'darwin' ? describe : describe.skip

suite('terminal real Loader composition through cordis.yml', () => {
  it('boots cordis.yml and preserves shell state across real tool calls', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-pty-loader-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@tarness/dsh-agent'",
      "- name: '@tarness/dsh-system-prompt'",
      "- name: '@tarness/dsh-tools'",
      "- name: '@tarness/dsh-tool-registry-native'",
      "- name: '@tarness/dsh-terminal'",
      "- name: '@tarness/dsh-test-sandbox'",
      "- name: '@tarness/dsh-session-data-persisted'",
      "- name: '@tarness/dsh-session-projection'",
      "- name: '@tarness/dsh-sandbox-policy'",
      '  config:',
      '    mode: danger-full-access',
      `    workspaceRoot: ${JSON.stringify(root)}`,
      "- name: '@tarness/dsh-subprocess-local'",
      "- name: '@tarness/dsh-terminal-bash'",
      '  config:',
      '    pollIntervalMs: 10',
      '    exactProbeAfterMs: 20',
      '    idleSilenceMs: 250',
      '    handoffGraceMs: 250',
      '    timeoutMs: 2000',
      '    disposeGraceMs: 500',
      "- name: '@tarness/dsh-tool-terminal'",
      '',
    ].join('\n'))

    context = new Context()

    provideWorkingDirectoryFixture(context)
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@tarness/dsh-agent', AgentRegistry],
      ['@tarness/dsh-system-prompt', SystemPrompt],
      ['@tarness/dsh-tools', ToolRuntime],
      ['@tarness/dsh-tool-registry-native', NativeToolRegistry],
      ['@tarness/dsh-terminal', TerminalSessionService],
      ['@tarness/dsh-test-sandbox', PassthroughSandbox],
      ['@tarness/dsh-session-data-persisted', PersistedSessionDataService],
      ['@tarness/dsh-session-projection', SessionProjectionRegistry],
      ['@tarness/dsh-sandbox-policy', SandboxPolicyService],
      ['@tarness/dsh-subprocess-local', LocalSubprocessRuntime],
      ['@tarness/dsh-terminal-bash', TerminalLocal],
      ['@tarness/dsh-tool-terminal', ToolPty],
    ])
    context.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof context.loader.internal>
    await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await context.loader.await()

    const fixtureCtx = context.isolate('sessionData')
    await fixtureCtx.plugin(MemorySessionDataService)
    const owner = await agent(context, fixtureCtx)
    const signal = new AbortController().signal
    const spawn = await executeToolFixture(context, {
      signal, callId: brandString<ToolCallId>('spawn'), name: 'terminal_open', arguments: { type: 'shell', name: 'main', cwd: root }, agent: owner,
    })
    expect(resultText(spawn)).toContain('started terminal session pty-1 (main)')

    await executeToolFixture(context, {
      signal, callId: brandString<ToolCallId>('state'), name: 'terminal_send', arguments: { sessionId: 'pty-1', text: 'export KEEP=loader; cd /' }, agent: owner,
    })
    const read = await executeToolFixture(context, {
      signal, callId: brandString<ToolCallId>('read'), name: 'terminal_send', arguments: { sessionId: 'pty-1', text: 'printf "cwd=%s keep=%s\\n" "$PWD" "$KEEP"' }, agent: owner,
    })
    expect(resultText(read)).toContain('cwd=/ keep=loader')
    expect(context.terminals.list(owner)).toHaveLength(1)
  }, 15_000)
})
