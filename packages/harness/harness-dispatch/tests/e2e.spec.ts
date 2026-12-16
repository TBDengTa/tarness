import { spawn } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@tarness/cordis'
import { HarnessRegistry } from '@tarness/dsh-harness'
import type { HarnessEvent } from '@tarness/dsh-harness'
import { AcpHarness, connectProcess } from '@tarness/dsh-harness-acp'
import type { AcpChildProcess, AcpSpawnSpec } from '@tarness/dsh-harness-acp'
import { HarnessRoutes } from '@tarness/dsh-harness-routes'
import { HarnessDispatch } from '../src/index.ts'

const agentPath = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))

const contexts: Context[] = []
afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.fiber.dispose()
})

function realSpawn(spec: AcpSpawnSpec): Promise<AcpChildProcess> {
  const child = spawn(spec.command, [...spec.args], {
    cwd: spec.cwd,
    env: { ...process.env, ...spec.env },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  return Promise.resolve({
    stdin: child.stdin,
    stdout: child.stdout,
    kill: () => { child.kill() },
  })
}

function acpEngine(): AcpHarness {
  return new AcpHarness('kimi', {
    family: 'moonshot',
    command: process.execPath,
    args: [agentPath],
    permission: 'never',
    spawn: realSpawn,
    connect: child => Promise.resolve(connectProcess({
      stdout: child.stdout as Readable,
      stdin: child.stdin as Writable,
    })),
  })
}

async function drain(session: { events: AsyncIterable<HarnessEvent> }): Promise<HarnessEvent[]> {
  const collected: HarnessEvent[] = []
  for await (const event of session.events) {
    collected.push(event)
    if (event.type === 'done' || event.type === 'error') break
  }
  return collected
}

describe('harness dispatch over a real engine process', () => {
  it('spawns the engine named by the model and streams its reply', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const registry = new HarnessRegistry(ctx)
    new HarnessRoutes(ctx)
    const dispatch = new HarnessDispatch(ctx)
    registry.register(acpEngine())

    const result = await dispatch.open({
      sessionId: 's-e2e',
      cwd: process.cwd(),
      provider: 'relay',
      model: 'kimi-k2',
    })

    expect(result.kind).toBe('harness')
    if (result.kind !== 'harness') return

    const events = drain(result.session)
    await result.session.send({ text: 'hi' })
    expect(await events).toEqual([
      { type: 'chunk', text: 'hello ' },
      { type: 'chunk', text: 'world' },
      { type: 'done', reason: 'completed' },
    ])
    await result.session.dispose()
  })

  it('leaves a generic model on the native loop without spawning anything', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const registry = new HarnessRegistry(ctx)
    new HarnessRoutes(ctx)
    const dispatch = new HarnessDispatch(ctx)
    registry.register(acpEngine())

    const result = await dispatch.open({
      sessionId: 's-native',
      cwd: process.cwd(),
      provider: 'relay',
      model: 'gpt-4o',
    })

    expect(result).toEqual({ kind: 'native', reason: 'fallback' })
  })
})
