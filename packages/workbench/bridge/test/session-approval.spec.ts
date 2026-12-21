/** Permission-mode sync and kernel approval forwarding through the session hub. */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type {
  ApprovalMode,
  InteractionId,
  RequestId,
  RuntimeEpoch,
  SessionId,
  StudioEventEnvelope,
  StudioOperation,
  StudioReceipt,
  StudioRequest,
} from '@tarness/studio-protocol'
import { BridgeSessionHub, type BridgeRuntimeSettingsProvider, type BridgeSink } from '../src/session-hub.js'
import type { KernelApprovalDecision, KernelApprovalRequest, KernelPort } from '../src/kernel-port.js'

const SESSION = 'session-approval' as SessionId
const FIXED_TIME = '2026-01-01T00:00:00.000Z'

interface Fixture {
  readonly hub: BridgeSessionHub
  readonly log: string[]
  readonly receipts: StudioReceipt[]
  readonly events: StudioEventEnvelope[]
  readonly sink: BridgeSink
  readonly request: (operation: StudioOperation) => StudioRequest
  requestApproval: (request?: Partial<KernelApprovalRequest>) => Promise<KernelApprovalDecision>
  setMode: (mode: ApprovalMode) => void
  mode: () => ApprovalMode
  resolvePrompt: () => void
  startedPrompt: () => Promise<void>
}

function fixture(options: { mode?: ApprovalMode; failApply?: ApprovalMode } = {}): Fixture {
  const log: string[] = []
  const receipts: StudioReceipt[] = []
  const events: StudioEventEnvelope[] = []
  let mode: ApprovalMode = options.mode ?? 'always-ask'
  let approvalHandler: ((request: KernelApprovalRequest) => Promise<KernelApprovalDecision>) | undefined
  let serial = 0
  let releasePrompt: (() => void) | undefined
  const promptGate = new Promise<void>((resolve) => { releasePrompt = resolve })
  let markPromptStarted: (() => void) | undefined
  const promptStarted = new Promise<void>((resolve) => { markPromptStarted = resolve })

  const kernel: KernelPort = {
    identity: {
      runtimeVersion: '0.2.3-alpha.4',
      upstreamVersion: '0.2.3-alpha.4',
      upstreamCommit: 'deadbeef',
      provider: 'deepseek',
      model: 'deepseek-chat',
    },
    async ensureSession(sessionId) { return { sessionId: sessionId ?? SESSION } },
    setApprovalHandler(handler) { approvalHandler = handler },
    async prompt(request, sink) {
      log.push('prompt')
      markPromptStarted?.()
      await promptGate
      sink({ kind: 'conversation.turn.completed', sessionId: request.sessionId, turnId: 'turn-1' })
      return { turnEnded: 'completed', finalText: 'ok' }
    },
    async abort() {},
    async close() {},
  }

  const settings: BridgeRuntimeSettingsProvider = {
    snapshot: () => ({ values: {}, approvalMode: mode }),
    get: () => ({ values: {}, activation: { sources: {}, configured: {}, restartRequired: [] } }),
    set: () => { throw new Error('settings.set is not used here') },
    async applyApprovalMode(next) {
      log.push(`apply:${next}`)
      if (options.failApply === next) throw new Error(`kernel refused ${next}`)
      mode = next
    },
    async invoke(operation) {
      if (operation.kind !== 'permissions.mode.set') throw new Error(`unexpected operation ${operation.kind}`)
      log.push(`persist:${operation.mode}`)
      mode = operation.mode
      return { mode: operation.mode }
    },
  }

  const hub = new BridgeSessionHub({
    kernel,
    instanceId: 'runtime-approval',
    runtimeSettings: settings,
    now: () => new Date(FIXED_TIME),
  })
  const sink: BridgeSink = {
    event: (event) => { events.push(event) },
    receipt: (receipt) => { receipts.push(receipt) },
    snapshot: () => {},
  }
  // The studio server attaches the live sink right after the handshake.
  hub.attachSink(sink)
  return {
    hub,
    log,
    receipts,
    events,
    sink,
    request: operation => ({
      type: 'studio.request',
      requestId: `req-${++serial}` as RequestId,
      runtimeEpoch: 1 as RuntimeEpoch,
      operation,
    }),
    requestApproval: async (request = {}) => {
      if (approvalHandler === undefined) throw new Error('the hub registered no approval handler')
      return await approvalHandler({
        sessionId: SESSION,
        toolName: 'bash',
        callId: 'call-1',
        reason: 'write outside workspace',
        ...request,
      })
    },
    setMode: (next) => { mode = next },
    mode: () => mode,
    resolvePrompt: () => { releasePrompt?.() },
    startedPrompt: () => promptStarted,
  }
}

function lastReceipt(receipts: readonly StudioReceipt[]): StudioReceipt {
  const receipt = receipts.at(-1)
  if (receipt === undefined) throw new Error('no receipt was written')
  return receipt
}

function eventKinds(events: readonly StudioEventEnvelope[]): string[] {
  return events.map(event => (event.event as { kind?: string }).kind ?? 'unknown')
}

describe('approval mode sync', () => {
  it('applies the selected mode to the kernel when the session starts', async () => {
    const h = fixture({ mode: 'write' })
    await h.hub.start()
    assert.deepEqual(h.log, ['apply:write'])
    assert.equal(h.hub.snapshot().approvalMode, 'write')
  })

  it('syncs the kernel before persisting an idle mode change', async () => {
    const h = fixture()
    await h.hub.start()
    await h.hub.execute(h.request({ kind: 'permissions.mode.set', mode: 'yolo', persist: true }), h.sink)
    assert.deepEqual(h.log, ['apply:always-ask', 'apply:yolo', 'persist:yolo'])
    assert.equal(lastReceipt(h.receipts).status, 'completed')
    assert.equal(h.hub.snapshot().approvalMode, 'yolo')
  })

  it('keeps the old mode when the kernel refuses the switch', async () => {
    const h = fixture({ failApply: 'yolo' })
    await h.hub.start()
    await h.hub.execute(h.request({ kind: 'permissions.mode.set', mode: 'yolo', persist: true }), h.sink)
    const receipt = lastReceipt(h.receipts)
    assert.equal(receipt.status, 'rejected')
    assert.equal(receipt.error?.code, 'COMMAND_BLOCKED')
    assert.ok(!h.log.includes('persist:yolo'))
    assert.equal(h.hub.snapshot().approvalMode, 'always-ask')
  })

  it('defers a mode change during a live turn and applies it before the next prompt', async () => {
    const h = fixture()
    await h.hub.start()
    const prompt = h.hub.execute(h.request({ kind: 'core.prompt', text: 'hello' }), h.sink)
    await h.startedPrompt()
    await h.hub.execute(h.request({ kind: 'permissions.mode.set', mode: 'yolo', persist: true }), h.sink)
    assert.ok(!h.log.includes('apply:yolo'))
    assert.ok(h.log.includes('persist:yolo'))
    assert.equal(h.hub.snapshot().approvalMode, 'yolo')
    h.resolvePrompt()
    await prompt
    await h.hub.execute(h.request({ kind: 'core.prompt', text: 'again' }), h.sink)
    assert.deepEqual(h.log, ['apply:always-ask', 'prompt', 'persist:yolo', 'apply:yolo', 'prompt'])
  })
})

describe('kernel approval forwarding', () => {
  it('publishes a pending approval and resolves it with allow-once', async () => {
    const h = fixture()
    await h.hub.start()
    const decision = h.requestApproval()
    await new Promise(resolve => setImmediate(resolve))
    const pending = h.hub.snapshot().pendingInteraction
    assert.ok(pending)
    assert.equal(pending?.owner, 'gui')
    assert.equal(pending?.request.kind, 'approval')
    assert.equal((pending?.request as { details: { toolName: string } }).details.toolName, 'bash')
    assert.ok(eventKinds(h.events).includes('interaction.required'))

    await h.hub.execute(h.request({
      kind: 'interaction.respond',
      interactionId: pending!.request.interactionId,
      commandId: pending!.request.commandId,
      leaseGeneration: pending!.leaseGeneration,
      decision: 'submit',
      value: true,
    }), h.sink)
    assert.equal(await decision, 'allowed-once')
    assert.equal(lastReceipt(h.receipts).status, 'completed')
    assert.equal(h.hub.snapshot().pendingInteraction, undefined)
    const resolved = h.events.find(event => (event.event as { kind?: string }).kind === 'interaction.resolved')
    assert.equal((resolved?.event as { outcome?: string }).outcome, 'submitted')
    assert.equal((resolved?.event as { approved?: boolean }).approved, true)
  })

  it('reports a denied approval back to the kernel', async () => {
    const h = fixture()
    await h.hub.start()
    const decision = h.requestApproval()
    await new Promise(resolve => setImmediate(resolve))
    const pending = h.hub.snapshot().pendingInteraction
    await h.hub.execute(h.request({
      kind: 'interaction.respond',
      interactionId: pending!.request.interactionId,
      commandId: pending!.request.commandId,
      decision: 'cancel',
    }), h.sink)
    assert.equal(await decision, 'rejected')
    const resolved = h.events.find(event => (event.event as { kind?: string }).kind === 'interaction.resolved')
    assert.equal((resolved?.event as { outcome?: string }).outcome, 'cancelled')
  })

  it('refuses an unsupported answer and a stale interaction', async () => {
    const h = fixture()
    await h.hub.start()
    const decision = h.requestApproval()
    await new Promise(resolve => setImmediate(resolve))
    const pending = h.hub.snapshot().pendingInteraction
    await h.hub.execute(h.request({
      kind: 'interaction.respond',
      interactionId: pending!.request.interactionId,
      commandId: pending!.request.commandId,
      decision: 'submit',
      value: 'session',
    }), h.sink)
    const invalid = lastReceipt(h.receipts)
    assert.equal(invalid.status, 'rejected')
    assert.equal(invalid.error?.code, 'INVALID_ARGUMENT')
    assert.ok(h.hub.snapshot().pendingInteraction)

    await h.hub.execute(h.request({
      kind: 'interaction.respond',
      interactionId: 'int-unknown' as InteractionId,
      commandId: pending!.request.commandId,
      decision: 'submit',
      value: true,
    }), h.sink)
    assert.equal(lastReceipt(h.receipts).error?.code, 'INTERACTION_STALE')
    await h.hub.execute(h.request({
      kind: 'interaction.respond',
      interactionId: pending!.request.interactionId,
      commandId: pending!.request.commandId,
      decision: 'cancel',
    }), h.sink)
    assert.equal(await decision, 'rejected')
  })

  it('settles a pending approval as cancelled when the turn is aborted', async () => {
    const h = fixture()
    await h.hub.start()
    const decision = h.requestApproval()
    await new Promise(resolve => setImmediate(resolve))
    await h.hub.execute(h.request({ kind: 'core.abort' }), h.sink)
    assert.equal(await decision, 'cancelled')
    assert.equal(h.hub.snapshot().pendingInteraction, undefined)
    const resolved = h.events.find(event => (event.event as { kind?: string }).kind === 'interaction.resolved')
    assert.equal((resolved?.event as { outcome?: string }).outcome, 'aborted')
  })
})
