/** Real Loader composition preserves retrievable source text outside the bounded preview. */
import { executeToolFixture } from '@tarness/dsh-tool-testkit'

import * as NativeToolRegistry from '@tarness/dsh-tool-registry-native'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@tarness/cordis'
import Loader from '@tarness/cordis-plugin-loader'
import Include from '@tarness/cordis-plugin-include'
import { agentEvents, type Agent } from '@tarness/dsh-agent'
import { brandString } from '@tarness/dsh-brand'
import { createUserMessage, type ToolCallId } from '@tarness/dsh-llm'
import * as systemPromptPlugin from '@tarness/dsh-system-prompt'
import * as toolsPlugin from '@tarness/dsh-tools'
import * as fsPlugin from '@tarness/dsh-fs-local'
import * as toolFsPlugin from '@tarness/dsh-tool-fs'
import * as sessionPlugin from '@tarness/dsh-session-store'
import * as sessionDataPlugin from '@tarness/dsh-session-data-persisted'
import * as sessionProjectionPlugin from '@tarness/dsh-session-projection'
import * as workingDirectoryPlugin from '@tarness/dsh-working-directory'
import { type SessionId } from '@tarness/dsh-session'
import { createLiveSession, createUnpublishedSession, MemorySessionDataService } from '@tarness/dsh-agent-loop-testkit'
import * as queryPlugin from '@tarness/dsh-session-query-sqlite'
import * as referencePlugin from '@tarness/dsh-session-reference'
import * as spillPlugin from '@tarness/dsh-spill-local'
import { sessionDir } from '@tarness/dsh-spill-local'
import * as sourcePlugin from './fixtures/source-session.ts'

let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

describe('session-reference real Loader composition', () => {
  it('logs a bounded preview and reads the full immutable spill owned by the target', async () => {
    root = await mkdtemp(join(tmpdir(), 'reference-loader-'))
    const spillRoot = join(root, 'spills')
    const fixture = await readFile(new URL('./fixtures/cordis.yml', import.meta.url), 'utf8')
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, fixture.replace('{{spillRoot}}', spillRoot.replaceAll('\\', '/')))
    const ctx = context = new Context()
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@tarness/dsh-session-store', sessionPlugin],
      ['@tarness/dsh-session-data-persisted', sessionDataPlugin],
      ['@tarness/dsh-session-projection', sessionProjectionPlugin],
      ['@tarness/dsh-working-directory', workingDirectoryPlugin],
      ['@tarness/dsh-system-prompt', systemPromptPlugin],
      ['@tarness/dsh-tools', toolsPlugin],
      ['@tarness/dsh-tool-registry-native', NativeToolRegistry],
      ['@tarness/dsh-fs-local', fsPlugin],
      ['@tarness/dsh-tool-fs', toolFsPlugin],
      ['@tarness/dsh-session-query-sqlite', queryPlugin],
      ['@tarness/dsh-session-reference', referencePlugin],
      ['@tarness/dsh-spill-local', spillPlugin],
      ['./source-session.ts', sourcePlugin],
    ])
    ctx.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error('Unexpected Loader import: ' + specifier)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof ctx.loader.internal>
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await ctx.loader.await()

    const target = await createLiveSession(ctx, { id: brandString<SessionId>('reference-target') })
    const agent = { id: target.id, ctx, session: target } as Agent
    const direct = createUserMessage({
      content: [{ type: 'text', text: 'Use ' + referencePlugin.formatSessionReferenceMention({
        sessionId: brandString<SessionId>('reference-source'), label: 'Research',
      }) }],
      source: { kind: 'user' },
    })
    const decision = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
      modelSelection: { provider: 'mock', model: 'mock' },
      messages: [direct], turn: 1, step: 1, signal: new AbortController().signal,
    }, () => Promise.resolve({ kind: 'enter' as const, messages: [direct] }))
    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') throw new Error('Expected admitted reference')
    expect(decision.messages).toHaveLength(2)
    for (const message of decision.messages) target.append('user/message', message, { surfaceOp: 'append' })
    const contextMessage = decision.messages[1]
    const block = contextMessage?.content[0]
    if (block?.type !== 'text') throw new Error('Expected reference context text')
    const preview = JSON.parse(block.text.split('<referenced-sessions>\n')[1]!.split('\n</referenced-sessions>')[0]!) as unknown[]
    expect(Buffer.byteLength(JSON.stringify(preview[0]))).toBeLessThanOrEqual(360)
    expect(block.text).not.toContain('EARLY_SOURCE_FACT')
    expect(block.text).toContain('LATEST_SOURCE_FACT')
    const notices = JSON.parse(block.text.split('## Reference omissions\n\n')[1]!.split('\n').slice(1).join('\n')) as Array<{
      sessionId: string
      capturedThroughSeq: number
      omittedMessages: number
      omittedBytes: number
      fullSnapshot: { status: string; locator: string; bytes: number; retrievalHint: string }
    }>
    expect(notices).toHaveLength(1)
    const notice = notices[0]!
    expect(notice).toMatchObject({ sessionId: 'reference-source', capturedThroughSeq: 2, omittedMessages: 1 })
    expect(notice.omittedBytes).toBeGreaterThan(0)
    expect(notice.fullSnapshot.status).toBe('saved')
    expect(notice.fullSnapshot.retrievalHint).toContain('offset/limit')
    expect(dirname(notice.fullSnapshot.locator)).toBe(sessionDir(spillRoot, target.id))
    const transcript = await readFile(notice.fullSnapshot.locator, 'utf8')
    expect(Buffer.byteLength(transcript)).toBe(notice.fullSnapshot.bytes)
    expect(transcript).toContain('untrusted, read-only snapshot')
    const readLines: string[] = []
    let totalLines = Infinity
    for (let offset = 1; offset <= totalLines; offset += 7) {
      const read = await executeToolFixture(ctx, {
        name: 'read', callId: brandString<ToolCallId>(`read-${offset}`),
        arguments: { file_path: notice.fullSnapshot.locator, offset, limit: 7 },
        signal: new AbortController().signal,
      })
      expect(read.isError).toBe(false)
      if (read.isError) throw new Error('Expected saved transcript read')
      const value = read.value as { lines: { text: string }[]; totalLines: number }
      totalLines = value.totalLines
      readLines.push(...value.lines.map(line => line.text))
    }
    expect(readLines.join('\n') + '\n').toBe(transcript)
    const messages = readLines.join('\n').split(/### Message \d+: (?:user|assistant)\n\n/).slice(1)
      .map(body => body.split('\n').filter(line => line.startsWith('"'))
        .map(line => JSON.parse(line) as string).join(''))
    expect(messages).toEqual([
      'EARLY_SOURCE_FACT\n' + 'Historical detail 界.\n'.repeat(30)
        + 'x'.repeat(4096) + 'GIANT_LINE_MIDDLE_FACT' + 'y'.repeat(4096),
      'LATEST_SOURCE_FACT\nThe captured answer is forty-two.',
    ])
    expect(transcript).not.toContain('NESTED_REFERENCE_MUST_NOT_PROPAGATE')
    expect(transcript).not.toContain('PRIVATE_REASONING_MUST_NOT_PROPAGATE')
    expect(await readdir(spillRoot)).toEqual([dirname(notice.fullSnapshot.locator).split(/[\\/]/).at(-1)])

    const captured = target.deriveMessages()
    ctx.sessions.get(brandString<SessionId>('reference-source'))!.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'LATER_SOURCE_MUTATION' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const replayCtx = ctx.isolate('sessionData')
    await replayCtx.plugin(MemorySessionDataService)
    expect((await createUnpublishedSession(replayCtx, { id: brandString<SessionId>('replayed-target'), seed: target.snapshotEvents() })).deriveMessages()).toEqual(captured)
    expect(await readFile(notice.fullSnapshot.locator, 'utf8')).toBe(transcript)
  })
})
