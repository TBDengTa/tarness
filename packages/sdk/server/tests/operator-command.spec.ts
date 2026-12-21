/** Desktop operator commands accept the native permission preset switch without a GUI. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@tarness/cordis'
import AgentLoop from '@tarness/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@tarness/dsh-agent-loop-testkit'
import CommandRuntime from '@tarness/dsh-commands'
import { LlmAdapter, type LlmResolvedModelInfo, type StreamChunk } from '@tarness/dsh-llm'
import PermissionPresetService from '@tarness/dsh-permission-presets'
import SandboxPolicyService from '@tarness/dsh-sandbox-policy'
import type { SessionEvent, SessionId } from '@tarness/dsh-session'
import ShellExecutor from '@tarness/dsh-shell'
import ApprovalService from '@tarness/dsh-user-approval'
import { brandString } from '@tarness/dsh-brand'
import { expect, it, onTestFinished } from 'vitest'
import { HarnessSdkJsonRpcServer } from '../src/server.ts'

class UnusedModel extends LlmAdapter {
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  async *stream(): AsyncIterable<StreamChunk> {
    throw new Error('Operator commands must not call the model')
  }
}

/** Only the shell's declared confinement is needed; no command is executed. */
class UnusedShell extends ShellExecutor {
  static inject = ['sandboxPolicy']

  override get sandboxMode() { return this.ctx.sandboxPolicy.defaultMode }
  override resolve(): never { throw new Error('The permission model does not execute shell commands') }
  override execute(): never { throw new Error('The permission model does not execute shell commands') }
}

async function setup() {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-sdk-operator-command-'))
  const ctx = new Context()
  const events: SessionEvent[] = []
  const sessionId = brandString<SessionId>('operator-session')
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(cwd, { recursive: true, force: true })
  })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: cwd })
  await ctx.plugin(UnusedShell)
  await ctx.plugin(ApprovalService, { policy: 'ask' })
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(PermissionPresetService, {
    presets: {
      'read-only': { sandbox: 'read-only', approval: 'ask' },
      'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
      'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
    },
  })
  ctx.on('session/event', (session, event) => {
    if (session.id === sessionId) events.push(event)
  })
  ctx.llm.registerAdapter(['mock'], new UnusedModel())
  const server = new HarnessSdkJsonRpcServer(ctx, {
    request: async () => { throw new Error('No host requests are expected') },
    notify: () => {},
  })
  onTestFinished(async () => { await server.shutdown() })
  await server.initialize({ cwd, provider: 'mock', model: 'mock' })
  const command = (line: string) => server.handleRequest('session/operator-command', { sessionId, line })
  const agent = () => {
    const current = ctx.agents.get(sessionId)
    if (current === undefined) throw new Error('The operator command did not create its Agent')
    return current
  }
  return { ctx, events, agent, command }
}

it('applies /permission <preset> through the native permission service and logs both knobs', async () => {
  const h = await setup()
  await expect(h.command('/permission read-only')).resolves.toEqual({ ok: true, text: 'preset read-only' })
  expect(h.ctx.permissionPresets.current(h.agent().session)).toBe('read-only')
  expect(h.ctx.sandboxPolicy.resolve({ session: h.agent().session }).mode).toBe('read-only')
  expect(h.events.find(event => event.type === 'approval/policy')?.data).toEqual({ policy: 'ask' })

  await expect(h.command('/permission danger-full-access')).resolves.toEqual({ ok: true, text: 'preset danger-full-access' })
  expect(h.ctx.permissionPresets.current(h.agent().session)).toBe('danger-full-access')
  expect(h.ctx.sandboxPolicy.resolve({ session: h.agent().session }).mode).toBe('danger-full-access')
  expect(h.events.findLast(event => event.type === 'approval/policy')?.data).toEqual({ policy: 'never' })
})

it('reports an unknown preset as a native command failure without falling back to a prompt', async () => {
  const h = await setup()
  await expect(h.command('/permission missing-preset')).resolves.toEqual({
    ok: false,
    text: 'unknown preset "missing-preset" (available: read-only, workspace-write, danger-full-access)',
  })
  // The command settles natively: no model turn, and the session keeps its preset.
  const types = h.events.map(event => event.type)
  expect(types).toContain('command/run')
  expect(types).toContain('command/done')
  expect(types).not.toContain('assistant/message')
  expect(h.ctx.permissionPresets.current(h.agent().session)).toBe('workspace-write')
})

it.each([
  '/permission',
  '/permission read-only extra',
  '/permission read-only\n',
  '/permission read-only\u0000',
  '/permissions read-only',
  '/model',
  '/compact extra',
])('rejects unsupported desktop operator command %j', async (line) => {
  const h = await setup()
  await expect(h.command(line)).rejects.toThrow('Unsupported desktop operator command')
})
