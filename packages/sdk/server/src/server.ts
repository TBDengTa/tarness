/**
 * JSON-RPC methods and notifications for out-of-process harness SDKs.
 * The surrounding context owns plugins, persistence, and configured adapters.
 *
 * @module @tarness/dsh-sdk-jsonrpc-server/server
 */

import type {} from '@tarness/dsh-fs'
import type {} from '@tarness/dsh-token-meter'
import type {} from '@tarness/dsh-shell'
import { isAgentLoopRequest } from '@tarness/dsh-llm'
import { FiberState, type Context, type Fiber } from '@tarness/cordis'
import { AsyncLocalStorage } from 'node:async_hooks'
import { dirname, join, resolve } from 'node:path'
import { QueryActivity } from './query-activity.ts'
import { SdkUserQuestionBridge } from './user-questions.ts'
import { queryCommand } from './query-input.ts'
import { queryCommandImages, queryContent } from './query-content.ts'
import { readFileSync, watchFile, unwatchFile } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { brandString } from '@tarness/dsh-brand'
import type { Agent, AgentHandle } from '@tarness/dsh-agent'
import { admitEncodedImages, type EncodedImageAttachment, type ImageAttachmentRef } from '@tarness/dsh-attachment'
import { createUserMessage, type ReasoningEffortId, type ContentBlock, type LlmRuntime } from '@tarness/dsh-llm'
import type { SessionId, SessionLogOffset } from '@tarness/dsh-session'
import { canonicalClientTimeZone } from '@tarness/dsh-util-time'
import type {} from '@tarness/dsh-working-directory'
import type {} from '@tarness/dsh-user-approval'
import type {} from '@tarness/dsh-permission-presets'

import type {} from '@tarness/dsh-schedule'
import type {} from '@tarness/dsh-mcp-manager'
import type { SubagentRunEndInfo } from '@tarness/dsh-subagent'
import DeepSeekAuth from '@tarness/dsh-deepseek-auth'
import * as LlmDeepSeek from '@tarness/dsh-llm-deepseek-api-key'
import type {
  ApprovalRequestParams,
  CommandExecution,
  InitializeParams,
  InitializeResult,
  JsonRpcTransportPeer,
  SessionEventNotification,
  SessionQueryParams,
  SessionQueryResult,
  SessionPromptParams,
  SessionPromptResult,
  SessionResumeParams,
  SessionWaitParams,
  SessionModelResult,
  SessionModelSetParams,
  SessionSamplingParameterState,
  SessionSamplingSetParams,
  SessionSamplingState,
  SessionThinkingSetParams,
  SessionWorkingDirectoryParams,
  SessionWorkingDirectorySetParams,
  SessionWorkingDirectoryResult,
  SdkEncodedImageBlock,
  SubagentFinishedNotification,
  SubagentStartedNotification,
} from '@tarness/dsh-sdk-protocol'

declare module '@tarness/dsh-llm' {
  interface MessageSourceMap {
    /** SDK prompt with its canonical user time zone, when one was reported or sampled. */
    'sdk-user': { kind: 'user'; clientTimeZone?: string }
  }
}

interface SessionRecord {
  handle: AgentHandle
  /** Latest live failure not superseded by a subsequently committed terminal. */
  failure: { readonly error: unknown; readonly atOffset: SessionLogOffset } | undefined
  /** When the registry dropped this Agent while the server still held its handle, and the first plugin unloading at that time. */
  disposal: { readonly at: Date; readonly origin: string | undefined } | undefined
}

/** A process event observed by the hosting plugin entry. */
export interface RuntimeProcessEvent {
  /** Event name and, for a failure, the first line of its message. */
  readonly description: string
  readonly at: Date
}

/** What the hosting plugin entry observes about the runtime that surrounds the server. */
export interface RuntimeObservation {
  /** Whether disposal of the whole runtime is in progress, which ends every plugin in the process. */
  unloading(): boolean
  /** The last process event recorded before that disposal began; an observation, not an established cause. */
  lastProcessEvent(): RuntimeProcessEvent | undefined
}

function encodedImage(block: SessionPromptParams['contentBlocks'][number]): block is SdkEncodedImageBlock {
  return block.type === 'image' && 'data' in block
}

async function durablePromptContent(ctx: Context, blocks: SessionPromptParams['contentBlocks']): Promise<ContentBlock[]> {
  const images = blocks.filter(encodedImage)
  if (images.length === 0) return blocks as ContentBlock[]
  const attachments = ctx.get('attachments')
  if (attachments === undefined) throw new Error('SDK image prompt requires an attachment store')
  const refs = await admitEncodedImages(attachments, images.map((image): EncodedImageAttachment => ({
    data: image.data,
    mediaType: image.mimeType,
    ...image.name === undefined ? {} : { name: image.name },
  })))
  let next = 0
  return blocks.map(block => encodedImage(block)
    ? { type: 'image', attachment: refs[next++] as ImageAttachmentRef }
    : block)
}

/**
 * Resolve the canonical zone recorded on one SDK prompt.
 * An explicit zone must canonicalize; an omitted zone samples this process at call time.
 * @param requested - caller-reported zone, or undefined to sample the process zone.
 * @returns the canonical zone, or undefined when the sampled process zone is absent or unusable.
 * @throws TypeError naming the rejected explicit value and the accepted formats.
 */
function promptTimeZone(requested: string | undefined): string | undefined {
  if (requested !== undefined) {
    const canonical = canonicalClientTimeZone(requested)
    if (canonical === undefined) {
      throw new TypeError(`timeZone must be UTC or a valid IANA Area/Location name: ${JSON.stringify(requested)}`)
    }
    return canonical
  }
  // ICU reports an unknown TZ as undefined, Etc/Unknown, or an offset such as +00:00 for TZ=GMT.
  const sampled = new Intl.DateTimeFormat().resolvedOptions().timeZone as string | undefined
  return sampled === undefined ? undefined : canonicalClientTimeZone(sampled)
}

/** Deployment-specific status mapping for SDK turn and subagent outcomes. */
export interface HarnessSdkJsonRpcServerOptions {
  /** Report max-token termination as an accepted result instead of an infrastructure error. */
  maxTokensAsSuccess?: boolean
  /** Runtime state that a liveness failure reports; without it the failure makes no statement about the runtime. */
  runtime?: RuntimeObservation
  /** Longest `initialize` wait, in milliseconds, for startup work that finishes after Loader settlement; omission or `0` skips it. */
  startupWaitMs?: number
}

const DESKTOP_OPERATOR_PERMISSION_COMMAND = /^\/permission[ \t]+[^\s\u0000-\u001f]+$/

/** Desktop operator commands that may run without a GUI; `/permission <preset>` is the one permission write path. */
function isDesktopOperatorCommand(line: string): boolean {
  return line === '/compact' || line === '/plan' || line === '/plan off'
    || DESKTOP_OPERATOR_PERMISSION_COMMAND.test(line)
}

function successStatus(reason: string, options: HarnessSdkJsonRpcServerOptions): 'ok' | 'error' {
  if (reason === 'completed') return 'ok'
  return reason === 'max-tokens' && options.maxTokensAsSuccess === true ? 'ok' : 'error'
}

/**
 * SDK server over one booted harness context and transport peer. Construction
 * subscribes to session, agent, and subagent lifecycle events until shutdown;
 * reinitialization is unsupported.
 */
export class HarnessSdkJsonRpcServer {
  private cwd = process.cwd()
  private provider = 'deepseek-official'
  private model = 'deepseek-official'
  private reasoningEffort: ReasoningEffortId | undefined
  private maxTokens: number | undefined
  private llmFiber: { dispose(): Promise<void> } | undefined
  private authFiber: { dispose(): Promise<void> } | undefined
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly desktopRequests = new Map<string, {
    provider: string; model: string; capturedAt: string; truncated: boolean;
    rows: { id: string; label: string; category: string; text: string; tokens: number }[];
  }>()
  private canvasLink?: { id: string; url: string; close: () => void }

  private async syncCanvas(id: string): Promise<void> {
    const path = process.env.TARNESS_CANVAS_LINK
    const manager = this.ctx.get('mcpManager')
    if (!path || !manager) return
    const directory = dirname(path)
    const targets = join(directory, 'canvas-targets.json')
    const urlFile = join(directory, 'canvas-mcp.url')
    const mountFile = join(directory, 'canvas-mcp.sessions.json')
    const localUrl = (raw: string | undefined): string | undefined => {
      const url = raw?.trim()
      return url !== undefined && /^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}\/mcp$/.test(url) ? url : undefined
    }
    const read = () => {
      try {
        // 1) 画布页自身联动的对话会话（画布可见时写入 canvas-chat.json）。
        try {
          const data = JSON.parse(readFileSync(path, 'utf8'))
          if (data.id === id && Number.isSafeInteger(data.pid) && data.pid > 0 &&
            typeof data.url === 'string' && /^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp$/.test(data.url)) {
            process.kill(data.pid, 0)
            return data.url as string
          }
        } catch { /* fall through to the explicit session mount registry */ }
        // 2) 用户在任意对话里主动连接无限画布 MCP（能力中心一键连接写入的会话清单）。
        try {
          const mounted = JSON.parse(readFileSync(mountFile, 'utf8')) as { sessions?: unknown }
          if (!Array.isArray(mounted.sessions) || !mounted.sessions.includes(id)) return undefined
          return localUrl(readFileSync(urlFile, 'utf8'))
        } catch { return undefined }
      } catch { return undefined }
    }
    const resolveTarget = () => {
      try {
        const config = JSON.parse(readFileSync(targets, 'utf8'))
        if (Object.hasOwn(config.sessions, id)) {
          if (!Number.isSafeInteger(config.pid) || config.pid < 1) return
          process.kill(config.pid, 0)
          const row = config.sessions[id]
          if (!row || ![row.client, row.project].every(v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(v))) return
          const endpoint = localUrl(new URL('/mcp', row.url).href)
          return endpoint && [endpoint, row.client, row.project].join('|')
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
      }
      return read()
    }
    const url = resolveTarget()
    if (this.canvasLink && (this.canvasLink.url !== url || this.canvasLink.id !== id)) this.canvasLink.close()
    if (!url || this.canvasLink) return
    const [endpoint, client, project] = url.split('|')
    const dispose = manager.register('tarness-canvas', { transport: 'streamable-http', url: endpoint!, toolLoading: 'eager',
      ...(client && project ? { headers: { 'x-canvas-client-id': client, 'x-canvas-project-id': project } } : {}) })
    const check = () => { if (resolveTarget() !== url) close() }
    const close = () => {
      unwatchFile(targets, check)
      unwatchFile(path, check)
      unwatchFile(mountFile, check)
      unwatchFile(urlFile, check)
      dispose()
      delete this.canvasLink
    }
    this.canvasLink = { id, url, close }
    watchFile(targets, { persistent: false, interval: 250 }, check)
    watchFile(path, { persistent: false, interval: 250 }, check)
    watchFile(mountFile, { persistent: false, interval: 250 }, check)
    watchFile(urlFile, { persistent: false, interval: 250 }, check)
    await manager.whenSettled(AbortSignal.timeout(5000))
  }

  private readonly desktopCommands = new Map<string, AbortController>()
  private readonly desktopTiers = new Map<string, { provider: string; model: string; tier: "default" | "flex" | "priority" | "ultrafast" }>()
  private readonly goalBudgets = new Map<string, { goalId: string; limit: number; used: number }>()
  private readonly samplings = new Map<string, { temperature: number | null; topP: number | null; topK: number | null }>()
  private readonly sessionCreations = new Map<string, Promise<SessionRecord>>()
  private readonly commandTasks = new Set<Promise<CommandExecution | undefined>>()
  private readonly queryInvocation = new AsyncLocalStorage<QueryActivity>()
  private readonly queryActivities = new Set<QueryActivity>()
  private readonly goalLifetime: { dispose(): Promise<void> }
  private readonly disposers: (() => void)[] = []
  private shutdownTask: Promise<Record<string, never>> | undefined
  private shuttingDown = false
  private readonly unloading = new Set<Fiber>()
  /** Name of the plugin whose unload began while no other was in progress; overlapping unloads can make it an unrelated plugin. */
  private unloadOrigin: string | undefined
  private initialized = false
  private approvalRequests = false
  private readonly lifetime = new AbortController()
  private readonly userQuestions: SdkUserQuestionBridge
  private readonly initialization = Promise.withResolvers<void>()
  /** Restored by a reminder and available for the client's first resume. */
  private readonly scheduledSessions = new Map<string, Promise<SessionRecord>>()

  constructor(
    private readonly ctx: Context,
    private readonly transport: JsonRpcTransportPeer,
    private readonly options: HarnessSdkJsonRpcServerOptions = {},
  ) {
    this.goalLifetime = ctx.inject(['goals'], (goalCtx) => {
      goalCtx.effect(() => () => {
        for (const activity of this.queryActivities) activity.goalUnavailable()
      })
    })
    this.disposers.push(ctx.on('approval/request', async (request, next) => {
      if (!this.approvalRequests || !this.ownsAgent(request.agent)) return next()
      const params: ApprovalRequestParams = {
        sessionId: request.agent.session.id,
        toolName: request.toolName,
        ...(request.callId === undefined ? {} : { callId: request.callId }),
        ...(request.reason === undefined ? {} : { reason: request.reason }),
      }
      const signal = request.signal === undefined
        ? this.lifetime.signal
        : AbortSignal.any([request.signal, this.lifetime.signal])
      const result = await this.transport.request('approval/request', params, signal)
      if (result === null || typeof result !== 'object' || !('outcome' in result)
        || (result.outcome !== 'allowed-once' && result.outcome !== 'rejected' && result.outcome !== 'cancelled')) {
        throw new TypeError('approval/request response requires an allowed-once, rejected, or cancelled outcome')
      }
      return result.outcome
    }))
    const serverOptions = this.options
    this.userQuestions = new SdkUserQuestionBridge(ctx, transport, agent =>
      this.sessions.get(agent.session.id)?.handle.agent === agent)
    this.disposers.push(ctx.on('schedule/resolve-agent', async (sessionId) => {
      // Startup delivery must wait for the SDK model route and output limit.
      await this.initialization.promise
      if (this.shuttingDown) throw new Error('SDK server is shutting down')
      const existing = this.sessions.get(sessionId)
      const pending = this.sessionCreations.get(sessionId)
      if (existing !== undefined) {
        this.assertLiveAgent(existing, sessionId)
        return existing.handle.agent
      }
      if (pending !== undefined) return (await pending).handle.agent
      const restoration = this.openSession(sessionId, true)
      this.scheduledSessions.set(sessionId, restoration)
      try {
        return (await restoration).handle.agent
      } catch (error) {
        this.scheduledSessions.delete(sessionId)
        throw error
      }
    }))
    this.disposers.push(ctx.on('agent/request', async (payload, next) => {
      const base = await next()
      const sessionId = String(payload.agent.session.id)
      const tier = this.desktopTiers.get(sessionId)
      const config = tier && tier.provider === base.provider && tier.model === base.model
        ? { ...base, serviceTier: tier.tier } : base
      const entry = this.samplings.get(sessionId)
      if (entry === undefined) return config
      // A cleared parameter drops an inherited header value so the adapter's
      // own default applies again.
      const { temperature: _temperature, topP: _topP, topK: _topK, ...rest } = config
      return {
        ...rest,
        ...entry.temperature === null ? {} : { temperature: entry.temperature },
        ...entry.topP === null ? {} : { topP: entry.topP },
        ...entry.topK === null ? {} : { topK: entry.topK },
      }
    }))
    this.disposers.push(ctx.on('llm/stream', (options, next) => {
      const id = options.sessionId
      if (!id || !isAgentLoopRequest(options) || !this.sessions.has(id)) return next()
      const meter = ctx.get('tokenMeter')
      const rows: NonNullable<ReturnType<typeof this.desktopRequests.get>>['rows'] = []
      let remaining = 256 * 1024
      let truncated = false
      const add = (category: string, label: string, text: string, tokens: number): void => {
        if (rows.length >= 500 || remaining <= 0) { truncated = true; return }
        const clipped = text.slice(0, Math.min(remaining, 32000))
        if (clipped.length < text.length) truncated = true
        remaining -= clipped.length
        rows.push({ id: String(rows.length), category, label, text: clipped, tokens })
      }
      for (const message of options.messages) {
        const role = message.role
        const category = role === 'system' || role === 'developer' ? 'system-prompt'
          : role === 'assistant' ? 'assistant-messages' : role === 'tool' ? 'tool-output' : 'user-messages'
        const main = message.content.filter(block => block.type !== 'reasoning' && block.type !== 'tool-call')
        const estimate = (content: typeof message.content): number => 'id' in message
          ? meter?.estimateMessage({ ...message, content } as import('@tarness/dsh-llm').Message) ?? Math.ceil(JSON.stringify(content).length / 4)
          : Math.ceil(JSON.stringify(content).length / 4)
        const mainText = main.map(block => block.type === 'text' ? block.text : '[' + block.type + ']').join('\n')
        if (mainText) add(category, role, mainText, estimate(main))
        for (const block of message.content) {
          if (block.type === 'reasoning') add('assistant-thinking', 'reasoning', block.text, estimate([block]))
          if (block.type === 'tool-call') add('tool-calls', block.name, block.arguments ?? '', estimate([block]))
        }
      }
      for (const tool of options.tools ?? []) {
        const text = JSON.stringify(tool)
        add('built-in-tools', tool.name, text, Math.ceil(text.length / 4))
      }
      this.desktopRequests.set(id, { provider: options.provider, model: options.model, capturedAt: new Date().toISOString(), truncated, rows })
      return next()
    }))
    this.disposers.push(ctx.on('session/event', (session, event) => {
      const record = this.sessions.get(session.id)
      const budget = this.goalBudgets.get(session.id)
      if (budget && event.type === 'assistant/message' && event.data.usage) {
        const usage = event.data.usage
        budget.used += usage.totalTokens ?? usage.inputTokens + usage.outputTokens
          + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
      }
      if (budget && record?.handle.agent.session === session && budget.used >= budget.limit && event.type === 'assistant/message') {
        const agent = record.handle.agent
        const goals = ctx.get('goals')
        const current = goals?.get(agent)
        if (goals && current?.id === budget.goalId && current.phase === 'active') {
          // Stop the round driver now. Persist the pause outside the session event dispatch
          // so that the goal mutation does not append a nested session event.
          goals.disarm(agent)
          queueMicrotask(() => {
            if (this.sessions.get(session.id) !== record || this.goalBudgets.get(session.id) !== budget) return
            try {
              const live = goals.get(agent)
              if (live?.id === budget.goalId && live.phase === 'active') goals.pause(agent, live)
            } catch (error) {
              ctx.logger.warn(`Could not persist the goal budget pause: ${String(error)}`)
            }
          })
        }
      }
      if (event.type === 'turn/end' && record?.handle.agent.session === session
        && record.failure !== undefined && event.seq >= record.failure.atOffset) {
        record.failure = undefined
      }
      const payload: SessionEventNotification = { sessionId: String(session.id), event }
      this.transport.notify('session.event', payload)
    }))
    this.disposers.push(ctx.on('agent/error', ({ agent, error }) => {
      const record = this.sessions.get(agent.session.id)
      if (record?.handle.agent !== agent) return
      record.failure = { error, atOffset: agent.session.seq }
    }))
    this.disposers.push(ctx.on('agent/disposed', ({ agent }) => {
      const record = this.sessions.get(agent.session.id)
      if (record?.handle.agent === agent) record.disposal = { at: new Date(), origin: this.unloadOrigin }
    }))
    this.disposers.push(ctx.on('internal/status', (fiber, previous) => {
      if (fiber.state === FiberState.UNLOADING) {
        if (this.unloading.size === 0) this.unloadOrigin = fiber.name
        this.unloading.add(fiber)
      } else if (previous === FiberState.UNLOADING) {
        this.unloading.delete(fiber)
        if (this.unloading.size === 0) this.unloadOrigin = undefined
      }
    }))
    this.disposers.push(ctx.on('agent/status', ({ agent, status }) => {
      this.transport.notify('session.status', { sessionId: String(agent.session.id), status })
    }))
    this.disposers.push(ctx.on('session/created', (session) => {
      const parentSession = session.header.parentSession
      if (session.header.origin !== 'subagent' || parentSession === undefined) return
      const payload: SubagentStartedNotification = {
        parentSessionId: String(parentSession),
        childSessionId: String(session.id),
      }
      this.transport.notify('subagent.started', payload)
    }))
    this.disposers.push(ctx.on('subagent/end', (info: SubagentRunEndInfo) => {
      // This protocol reports only in-process child sessions. The service
      // snapshots the provider name and local flag through child disposal;
      // matching ids or parent lineage alone never establishes locality.
      if (!info.local) return
      const payload: SubagentFinishedNotification = {
        provider: info.provider,
        agentId: String(info.id),
        parentSessionId: String(info.parentSessionId),
        childSessionId: String(info.id),
        status: successStatus(info.stopReason, serverOptions),
        stopReason: info.stopReason,
        ...(info.lastAssistantMessage === undefined
          ? {}
          : { lastAssistantMessage: [...info.lastAssistantMessage] }),
      }
      transport.notify('subagent.finished', payload)
    }))
  }

  /**
   * Validate and configure the SDK route, mounting the DeepSeek fallback only when unowned, then hold the answer for
   * startup work for at most the configured `startupWaitMs`.
   * @param params - SDK handshake parameters.
   * @returns server identity for the handshake.
   */
  async initialize(params: InitializeParams): Promise<InitializeResult> {
    if (params.approvalRequests !== undefined && typeof params.approvalRequests !== 'boolean') {
      throw new TypeError('initialize approvalRequests must be a boolean')
    }
    if (params.reasoningEffort !== undefined
      && (typeof params.reasoningEffort !== 'string' || params.reasoningEffort.length === 0)) {
      throw new TypeError('initialize reasoningEffort must be a non-empty string')
    }
    if (params.maxTokens !== undefined
      && (!Number.isSafeInteger(params.maxTokens) || params.maxTokens <= 0)) {
      throw new TypeError('initialize maxTokens must be a positive safe integer')
    }
    const cwd = resolve(params.cwd)
    const provider = params.provider
    const model = params.model
    const reasoningEffort = params.reasoningEffort === undefined
      ? undefined
      : brandString<ReasoningEffortId>(params.reasoningEffort)
    if (!this.hasAdapterFor(provider)) {
      if (provider !== 'deepseek-official') throw new Error(`no adapter registered for provider "${provider}"`)
      // The route requires the DeepSeek authentication service; a composition without one gets it with the fallback route.
      if (this.ctx.get('deepseekAuth') === undefined) this.authFiber = await this.ctx.plugin(DeepSeekAuth)
      try {
        this.llmFiber = await this.ctx.plugin(LlmDeepSeek)
      } catch (error: unknown) {
        // Without the route nothing here uses the authentication service this call mounted.
        const mounted = this.authFiber
        this.authFiber = undefined
        await mounted?.dispose()
        throw error
      }
    }
    // Adapter presence was read from this service above; a successful fallback mount also requires it.
    const llm = this.ctx.get('llm') as LlmRuntime
    await llm.resolveCallConfig({
      provider,
      model,
      ...reasoningEffort === undefined ? {} : { reasoningEffort },
      ...params.maxTokens === undefined ? {} : { maxTokens: params.maxTokens },
    })
    await this.awaitStartup()
    this.cwd = cwd
    this.provider = provider
    this.model = model
    this.reasoningEffort = reasoningEffort
    this.maxTokens = params.maxTokens
    this.approvalRequests = params.approvalRequests === true
    if (params.capabilities?.assistantDeltas === true) {
      this.disposers.push(this.ctx.on('agent/assistant-stream', ({ agent, frame }) => {
        if (frame.type !== 'chunk' || this.sessions.get(agent.session.id)?.handle.agent !== agent) return
        const { chunk } = frame
        if (chunk.type !== 'text-delta' && chunk.type !== 'reasoning-delta') return
        if (chunk.text.length === 0) return
        this.transport.notify('session.assistantDelta', {
          sessionId: String(agent.session.id), attemptId: String(frame.attemptId), time: frame.time,
          index: chunk.index, type: chunk.type, text: chunk.text,
        })
      }))
    }
    this.userQuestions.enabled = params.capabilities?.userQuestions === true
    this.initialized = true
    this.initialization.resolve()
    return { serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.0.1' } }
  }

  /**
   * Wait, for at most `startupWaitMs`, for startup work that finishes after Loader settlement, so its results reach the
   * first prompt: MCP manager servers in their first connection attempt. An exhausted budget logs the work still
   * pending and returns; that work keeps running and its results join later requests.
   */
  private async awaitStartup(): Promise<void> {
    const timeoutMs = this.options.startupWaitMs
    const manager = this.ctx.get('mcpManager')
    if (manager === undefined || timeoutMs === undefined || timeoutMs === 0) return
    const pending = await manager.whenSettled(AbortSignal.timeout(timeoutMs))
    if (pending.length > 0) {
      this.ctx.logger.warn(`sdk-jsonrpc-server: initialize continues after ${String(timeoutMs)} ms while MCP servers are still connecting: ${pending.join(', ')}`)
    }
  }

  /**
   * Queue one identified prompt without assigning later activity to it.
   * The message records the explicit or sampled canonical zone; an unusable sampled zone records none.
   * @param params - target session, user content, and optional user time zone.
   * @returns the durable message identity.
   * @throws TypeError before Session creation when an explicit time zone is not UTC or IANA Area/Location.
   */
  async prompt(params: SessionPromptParams): Promise<SessionPromptResult> {
    if (!this.initialized) throw new Error('SDK server is not initialized')
    await this.syncCanvas(params.sessionId)
    const clientTimeZone = promptTimeZone(params.timeZone)
    const rec = await this.getOrCreateSession(params.sessionId)
    this.lifetime.signal.throwIfAborted()
    // An agent-loop-only reload disposes the loop's agents while this record
    // survives; a retained agent accepts followup() silently, so validate the
    // record against the live registry before delivery.
    this.assertLiveAgent(rec, params.sessionId)
    const content = await durablePromptContent(this.ctx, params.contentBlocks)
    this.lifetime.signal.throwIfAborted()
    // Attachment admission crosses an async boundary where shutdown or an
    // agent-loop reload may detach the retained handle.
    this.assertLiveAgent(rec, params.sessionId)
    const message = createUserMessage({
      content,
      source: clientTimeZone === undefined ? { kind: 'user' } : { kind: 'user', clientTimeZone },
    })
    rec.handle.agent.followup(message)
    return { messageId: message.id }
  }

  /**
   * Dispatch text as a Desktop-style input; native commands own Session state changes.
   * Only the prompt branch records the time zone; native commands do not, matching Desktop command input.
   * @param params - ordered content blocks, receiving Session, and optional prompt time zone.
   * @returns a prompt receipt or native command acknowledgment; command activity completes by notification.
   * @throws TypeError before routing when an explicit time zone is not UTC or IANA Area/Location.
   * @throws on runtime failure; a recognized command failure never falls back to a prompt.
   */
  async query(params: SessionQueryParams): Promise<SessionQueryResult> {
    if (!this.initialized) throw new Error('SDK server is not initialized')
    if (this.shuttingDown) throw new Error('SDK server is shutting down')
    if (params.timeZone !== undefined) promptTimeZone(params.timeZone)
    const text = params.contentBlocks.find(block => block.type === 'text')
    if (text?.text.trim().startsWith('/')) {
      const commands = this.ctx.get('commands')
      if (commands !== undefined) {
        const rec = await this.getOrCreateSession(params.sessionId)
        this.lifetime.signal.throwIfAborted()
        this.assertLiveAgent(rec, params.sessionId)
        const line = queryCommand(text.text, commands.list(rec.handle.agent))
        if (line !== undefined) {
          const images = queryCommandImages(params.contentBlocks, text)
          const activity: QueryActivity = new QueryActivity(this.ctx, rec.handle.agent, this.transport,
            () => this.queryInvocation.getStore() === activity, this.lifetime.signal,
            (current) => { this.queryActivities.delete(current) })
          this.queryActivities.add(activity)
          try {
            const task = this.queryInvocation.run(activity, () => commands.execute(rec.handle.agent, line, images.map(image => ({
              type: 'image', data: image.data, mediaType: image.mimeType,
              ...image.name === undefined ? {} : { name: image.name },
            })), this.lifetime.signal))
            this.commandTasks.add(task)
            try {
              const execution = await task
              if (execution === undefined) throw new Error('The selected command is unavailable in this SDK profile')
              activity.accept(execution)
              return { kind: 'command', execution }
            } finally {
              this.commandTasks.delete(task)
            }
          } catch (error) {
            activity.close()
            throw error
          }
        }
      }
    }
    const receipt = await this.prompt({
      sessionId: params.sessionId,
      contentBlocks: params.contentBlocks,
      ...params.timeZone === undefined ? {} : { timeZone: params.timeZone },
    })
    return { kind: 'prompt', ...receipt }
  }

  /**
   * Restore a persisted session and repair its interrupted final turn without sending input.
   * Uses the initialized model route while preserving the stored session identity and directory.
   * An explicit permission preset is persisted during setup before execution; omission preserves saved permissions.
   * Already scheduled restorations reject permission overrides because execution may have started.
   * Rejects subagent, missing, unreadable, or already owned sessions; never creates a replacement.
   * @param params - persisted session identity in the configured persistence store.
   * @returns an empty result after the Agent is ready for prompts.
   */
  async resume(params: SessionResumeParams): Promise<Record<string, never>> {
    if (!this.initialized) throw new Error('SDK server is not initialized')
    if (this.shuttingDown) throw new Error('SDK server is shutting down')
    const sessionId = params.sessionId
    const restoration = this.scheduledSessions.get(sessionId)
    if (restoration !== undefined) {
      if (params.permissionMode !== undefined) {
        throw new Error('cannot override permissions of a session already restored by a reminder; use /permission')
      }
      this.scheduledSessions.delete(sessionId)
      const record = await restoration
      this.assertLiveAgent(record, sessionId)
      return {}
    }
    if (this.sessions.has(sessionId) || this.sessionCreations.has(sessionId)) {
      throw new Error(`SDK session is already open or opening: ${sessionId}`)
    }
    await this.openSession(sessionId, true, params.permissionMode)
    return {}
  }

  /**
   * Wait for an existing owned Agent and its managed descendants to finish.
   * The response follows all Session notifications emitted during the wait.
   * Rejects a live Agent failure that has no subsequent durable terminal.
   * @param params - the SDK-owned session to observe without creating one.
   * @returns an empty result after the root stays idle across the descendant check.
   */
  async wait(params: SessionWaitParams): Promise<Record<string, never>> {
    if (!this.initialized) throw new Error('SDK server is not initialized')
    const rec = this.sessions.get(params.sessionId)
    if (rec === undefined) throw new Error(`unknown SDK session: ${params.sessionId}`)
    const agent = rec.handle.agent
    const subagents = this.ctx.get('subagents')
    while (true) {
      this.assertLiveAgent(rec, params.sessionId)
      await agent.whenIdle()
      const idleSeq = agent.session.seq
      const children = await subagents?.waitForTreeWork(agent)
      this.assertLiveAgent(rec, params.sessionId)
      if (!children && agent.status === 'idle' && agent.session.seq === idleSeq) {
        if (rec.failure !== undefined) throw rec.failure.error
        return {}
      }
    }
  }

  /**
   * Resolves live SDK ownership; root lookup failures other than SubagentError/UNAUTHORIZED propagate.
   * @param agent - Agent whose requests need routing.
   * @returns Whether this server owns the Agent or its live subagent tree root.
   */
  private ownsAgent(agent: Agent): boolean {
    const agents = this.ctx.agents
    if (agents.get(agent.id) !== agent) return false
    if (this.sessions.get(agent.session.id)?.handle.agent === agent) return true
    const subagents = this.ctx.get('subagents')
    if (subagents === undefined) return false
    let root: Agent
    try {
      root = subagents.rootOf(agent)
    } catch (error: unknown) {
      if (typeof error === 'object' && error !== null
        && 'name' in error && error.name === 'SubagentError'
        && 'code' in error && error.code === 'UNAUTHORIZED') return false
      throw error
    }
    return this.sessions.get(root.session.id)?.handle.agent === root
  }

  /** Reject a retained record whose Agent left the registry, naming what the server observed. */
  private assertLiveAgent(rec: SessionRecord, sessionId: string): void {
    // Root disposal also unloads the registry; reading it as optional keeps one failure for both stages.
    if (this.ctx.get('agents')?.get(rec.handle.agent.id) === rec.handle.agent) return
    throw new Error(`session agent was disposed outside the server: ${sessionId}; ${this.disposalContext(rec)}`)
  }

  private disposalContext(rec: SessionRecord): string {
    const runtime = this.options.runtime
    if (runtime?.unloading()) {
      const event = runtime.lastProcessEvent()
      return event === undefined
        ? 'the runtime is shutting down; no process event was observed before teardown'
        : `the runtime is shutting down; last process event before teardown: ${event.description} at ${event.at.toISOString()}`
    }
    if (this.shuttingDown) return 'the SDK server is shutting down'
    // Runtime disposal removes this server's listeners before the Agent leaves, so a record exists only here.
    const at = rec.disposal === undefined ? '' : ` at ${rec.disposal.at.toISOString()}`
    const running = runtime === undefined ? '' : ' while the runtime keeps running'
    const origin = rec.disposal?.origin ? `; first plugin unloading at that time: "${rec.disposal.origin}"` : ''
    return `the agent loop was unloaded${at}${running}${origin}`
  }

  /**
   * Read a Session's effective directory, recovering a missing directory to its origin.
   * @param params - target Session; an unknown id creates it.
   * @returns the absolute effective directory.
   */
  async getWorkingDirectory(params: SessionWorkingDirectoryParams): Promise<SessionWorkingDirectoryResult> {
    const agent = await this.workingDirectoryAgent(params.sessionId)
    return { cwd: await this.ctx.workingDirectory.ensure(agent) }
  }

  /**
   * Change a Session's directory and queue its model-visible transition.
   * @param params - target Session and absolute or current-directory-relative path.
   * @returns the validated absolute directory; the origin is unchanged and the workspace-write boundary follows the directory.
   */
  /**
   * Select the provider/model route one Session uses for its next request.
   *
   * The kernel records the choice as a durable `model/selection` event, so a
   * later resume keeps it and the transcript gets the same "model changed"
   * notice a `/model` switch produces. Nothing here rewrites configuration on
   * disk: a switch is a property of the session, not of the installation.
   *
   * @param params - Session identity plus the route to select.
   * @returns the route the Session will now use.
   */
  async setModel(params: SessionModelSetParams): Promise<SessionModelResult> {
    const agent = await this.modelAgent(params.sessionId)
    if (!this.hasAdapterFor(params.provider)) {
      throw new Error(`session/model/set provider "${params.provider}" has no adapter in this runtime`)
    }
    agent.model.select({
      provider: params.provider,
      model: params.model,
      ...params.reasoningEffort === undefined ? {} : { reasoningEffort: brandString<ReasoningEffortId>(params.reasoningEffort) },
    })
    const current = agent.model.current()
    if (current === undefined) throw new Error(`session/model/set left session "${params.sessionId}" without a route`)
    return {
      provider: current.provider,
      model: current.model,
      ...current.reasoningEffort === undefined ? {} : { reasoningEffort: current.reasoningEffort },
    }
  }

  async getModel(params: { sessionId: string }): Promise<SessionModelResult | null> {
    const agent = await this.modelAgent(params.sessionId)
    const current = agent.model.current()
    if (current === undefined) return null
    return {
      provider: current.provider,
      model: current.model,
      ...current.reasoningEffort === undefined ? {} : { reasoningEffort: current.reasoningEffort },
    }
  }

  /**
   * Change the reasoning effort of a Session's current route without changing
   * the route itself. `auto` clears the pinned effort so the adapter default
   * applies again.
   */
  async setThinking(params: SessionThinkingSetParams): Promise<SessionModelResult> {
    const agent = await this.modelAgent(params.sessionId)
    const current = agent.model.current()
    if (current === undefined) throw new Error(`session "${params.sessionId}" has no selected model route`)
    const level = params.level
    if (level !== 'auto') {
      const allowed = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
      if (!allowed.has(level)) throw new TypeError(`unsupported reasoning effort ${JSON.stringify(level)}`)
      let info: Awaited<ReturnType<LlmRuntime['resolveModelInfo']>> | undefined
      try {
        info = await this.ctx.get('llm')?.resolveModelInfo(current.provider, current.model)
      } catch {
        info = undefined
      }
      if (info !== undefined) {
        if (info.reasoning === undefined) {
          if (level !== 'off') {
            throw new Error(`provider "${current.provider}" model "${current.model}" does not support reasoning effort "${level}"`)
          }
        } else if (!info.reasoning.efforts.some(effort => effort.id === level)) {
          throw new Error(`provider "${current.provider}" model "${current.model}" does not support reasoning effort "${level}"`)
        }
      }
    }
    return this.setModel({
      sessionId: params.sessionId,
      provider: current.provider,
      model: current.model,
      ...level === 'auto' || level === 'off' ? {} : { reasoningEffort: brandString<ReasoningEffortId>(level) },
    })
  }

  private samplingParameter(
    sessionId: string,
    agent: Agent,
    parameter: 'temperature' | 'topP' | 'topK',
  ): SessionSamplingParameterState {
    const entry = this.samplings.get(sessionId)
    const authored = entry?.[parameter] ?? null
    const header = (agent.session.requestHeader()?.config ?? {}) as Record<string, unknown>
    const inheritedRaw = header[parameter]
    const inherited = typeof inheritedRaw === 'number' ? inheritedRaw : null
    return { authored, effective: authored ?? inherited, inherited }
  }

  async getSampling(params: { sessionId: string }): Promise<SessionSamplingState> {
    const agent = await this.modelAgent(params.sessionId)
    return {
      sessionId: params.sessionId,
      temperature: this.samplingParameter(params.sessionId, agent, 'temperature'),
      topP: this.samplingParameter(params.sessionId, agent, 'topP'),
      topK: this.samplingParameter(params.sessionId, agent, 'topK'),
    }
  }

  async setSampling(params: SessionSamplingSetParams): Promise<SessionSamplingState> {
    const parameter = params.parameter
    if (parameter !== 'temperature' && parameter !== 'topP' && parameter !== 'topK') {
      throw new TypeError(`unsupported sampling parameter ${JSON.stringify(parameter)}`)
    }
    const value = params.value
    if (value !== null) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new TypeError(`${parameter} must be a finite number or null`)
      }
      if (parameter === 'temperature' && (value < 0 || value > 2)) throw new RangeError('temperature must be between 0 and 2')
      if (parameter === 'topP' && (value < 0 || value > 1)) throw new RangeError('topP must be between 0 and 1')
      if (parameter === 'topK' && (value < 0 || !Number.isInteger(value))) throw new RangeError('topK must be a non-negative integer')
    }
    const current = this.samplings.get(params.sessionId) ?? { temperature: null, topP: null, topK: null }
    current[parameter] = value
    this.samplings.set(params.sessionId, current)
    return this.getSampling({ sessionId: params.sessionId })
  }

  private async modelAgent(sessionId: string): Promise<Agent> {
    if (!this.initialized) throw new Error('SDK server is not initialized')
    const rec = await this.getOrCreateSession(sessionId)
    this.assertLiveAgent(rec, sessionId)
    return rec.handle.agent
  }

  async setWorkingDirectory(params: SessionWorkingDirectorySetParams): Promise<SessionWorkingDirectoryResult> {
    const agent = await this.workingDirectoryAgent(params.sessionId)
    return { cwd: await this.ctx.workingDirectory.set(agent, params.path) }
  }

  private async workingDirectoryAgent(sessionId: string): Promise<Agent> {
    if (!this.initialized) throw new Error('SDK server is not initialized')
    const rec = await this.getOrCreateSession(sessionId)
    this.assertLiveAgent(rec, sessionId)
    return rec.handle.agent
  }

  /**
   * Dispose server-owned agents, adapter, and subscriptions to quiescence.
   * Managed descendants drain before the root Agent handles and adapter are released.
   * The surrounding context remains running.
   * @returns empty JSON-RPC result.
   */
  shutdown(): Promise<Record<string, never>> {
    this.shutdownTask ??= this.performShutdown()
    return this.shutdownTask
  }

  private async performShutdown(): Promise<Record<string, never>> {
    this.shuttingDown = true
    this.canvasLink?.close()
    this.lifetime.abort(new Error('SDK server is shutting down'))
    this.userQuestions.close()
    this.initialization.resolve()
    const pendingCreations = [...this.sessionCreations.values()]
    await Promise.allSettled(pendingCreations)
    await Promise.allSettled([...this.commandTasks])
    this.queryInvocation.disable()
    this.sessionCreations.clear()
    this.scheduledSessions.clear()
    const records = [...this.sessions.values()]
    this.sessions.clear()
    const failures: unknown[] = []
    while (this.disposers.length > 0) {
      try {
        this.disposers.pop()?.()
      } catch (error) {
        failures.push(error)
      }
    }
    try {
      await this.ctx.get('subagents')?.drainDescendants(records.map(rec => rec.handle.agent))
    } catch (error: unknown) {
      failures.push(error)
    }
    const teardownResults = await Promise.allSettled([
      this.goalLifetime.dispose(),
      ...records.map(rec => Promise.resolve().then(() => rec.handle.dispose())),
      ...(this.llmFiber === undefined ? [] : [Promise.resolve().then(async () => {
        // The route requires the authentication service, so the route goes first; its failure does not keep the service.
        try { await this.llmFiber?.dispose() } finally { await this.authFiber?.dispose() }
      })]),
    ])
    this.llmFiber = undefined
    this.authFiber = undefined
    failures.push(...teardownResults
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map(result => result.reason as unknown))
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'SDK server teardown failed')
    return {}
  }

  /**
   * Dispatch one incoming JSON-RPC request to its typed handler. Throws (→ a
   * JSON-RPC error response) on an unknown method.
   * @param method - the JSON-RPC method name.
   * @param params - the raw params object from the wire.
   * @returns the handler's result, to be serialized as the response.
   */
  async handleRequest(method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
    switch (method) {
      case 'initialize':
        return this.initialize(params as unknown as InitializeParams)
      case 'session/prompt':
        if (params?.timeZone !== undefined && typeof params.timeZone !== 'string') {
          throw new TypeError('session/prompt timeZone must be a string')
        }
        return this.prompt(params as unknown as SessionPromptParams)
      case 'session/query': {
        if (typeof params?.sessionId !== 'string' || params.sessionId.length === 0
          || Object.keys(params).some(key => key !== 'sessionId' && key !== 'contentBlocks' && key !== 'timeZone')) {
          throw new TypeError('session/query requires a non-empty sessionId and contentBlocks, with an optional timeZone')
        }
        if (params.timeZone !== undefined && typeof params.timeZone !== 'string') {
          throw new TypeError('session/query timeZone must be a string')
        }
        return this.query({
          sessionId: brandString<SessionId>(params.sessionId), contentBlocks: queryContent(params.contentBlocks),
          ...params.timeZone === undefined ? {} : { timeZone: params.timeZone },
        })
      }
      case 'session/resume': {
        if (typeof params?.sessionId !== 'string' || params.sessionId.length === 0) {
          throw new TypeError('session/resume requires a non-empty sessionId string')
        }
        const unknownKey = Object.keys(params).find(key => key !== 'sessionId' && key !== 'permissionMode')
        if (unknownKey !== undefined) {
          throw new TypeError(`unknown session/resume parameter ${JSON.stringify(unknownKey)}; expected sessionId and optional permissionMode`)
        }
        const { sessionId, permissionMode } = params
        if (permissionMode !== undefined && (typeof permissionMode !== 'string' || permissionMode.length === 0)) {
          throw new TypeError('session/resume permissionMode must be a non-empty string')
        }
        return this.resume({ sessionId, ...permissionMode === undefined ? {} : { permissionMode } })
      }
      case 'session/wait': {
        const sessionId = params?.sessionId
        if (typeof sessionId !== 'string') throw new TypeError('session/wait requires a sessionId string')
        return this.wait({ sessionId })
      }
      case 'session/working-directory/get':
      case 'session/working-directory/set': {
        if (typeof params?.sessionId !== 'string' || params.sessionId.length === 0) {
          throw new TypeError('working-directory requests require a non-empty sessionId')
        }
        if (method === 'session/working-directory/get') {
          return this.getWorkingDirectory({ sessionId: params.sessionId })
        }
        if (typeof params.path !== 'string') throw new TypeError('working-directory set requires a path string')
        return this.setWorkingDirectory({ sessionId: params.sessionId, path: params.path })
      }
      case 'session/desktop-tier': {
        if (typeof params?.sessionId !== 'string') throw new TypeError('Expected a session id')
        const agent = await this.modelAgent(params.sessionId)
        const current = agent.model.current()
        if (!current || current.provider !== params.provider || current.model !== params.model) throw new Error('Model changed')
        const tier = params.tier === 'standard' ? 'default' : params.tier === 'slow' ? 'flex' : params.tier === 'priority' ? 'priority' : params.tier === 'ultrafast' ? 'ultrafast' : undefined
        if (!tier) throw new TypeError('Unsupported service tier')
        this.desktopTiers.set(params.sessionId, { provider: current.provider, model: current.model, tier })
        return true
      }
      case 'session/desktop-context': {
        if (typeof params?.sessionId !== 'string') throw new TypeError('Expected a session id')
        const agent = await this.modelAgent(params.sessionId)
        const request = this.desktopRequests.get(params.sessionId)
        const meter = this.ctx.get('tokenMeter')
        const pressure = meter?.contextPressure(agent.session)
        const measured = meter?.measure(agent.session)
        const route = agent.model.current()
        if (!request && !measured?.totalTokens) return null
        return {
          ...(request ?? {
            provider: route?.provider ?? '', model: route?.model ?? '', capturedAt: new Date().toISOString(),
            truncated: true, rows: [],
          }),
          contextWindow: pressure?.contextWindow, promptTokens: pressure?.pressureTokens,
          currentTokens: measured?.totalTokens, surfaceTokens: measured?.surfaceTokens,
          measuredFromUsage: measured?.baseline.kind === 'usage' && measured.surfaceDeltaTokens === 0,
        }
      }
      case 'session/desktop-loop-condition': {
        if (typeof params?.sessionId !== 'string' || typeof params.command !== 'string' || !params.command.trim() || params.command.length > 4096) throw new TypeError('Invalid loop condition')
        const agent = await this.modelAgent(params.sessionId)
        const shell = agent.ctx.get('shell')
        if (!shell) throw new Error('Shell execution is unavailable in this workspace')
        const workdir = await this.ctx.workingDirectory.ensure(agent)
        const execution = await shell.execute(shell.resolve({ command: params.command, workdir,
          timeoutMs: 30_000, signal: this.lifetime.signal, stdoutMaxBytes: 4096,
          sandboxPolicy: agent.ctx.get('sandboxPolicy')?.resolve({ session: agent.session }) }))
        const result = await execution.result()
        if (result.timedOut || result.sandbox?.denied || result.sandbox?.runnerFailed || typeof result.exitCode !== 'number') {
          throw new Error('The loop condition did not exit normally')
        }
        return result.exitCode === 0
      }
      case 'session/desktop-goal': {
        if (typeof params?.sessionId !== 'string' || !params.sessionId) throw new TypeError('Expected a session id')
        const agent = await this.modelAgent(params.sessionId)
        const goals = this.ctx.get('goals')
        if (!goals) throw new Error('The SDK profile does not provide goals')
        const current = goals.get(agent)
        const limit = params.budget
        if (limit !== undefined && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit <= 0)) throw new TypeError('Token budget must be a positive integer')
        if (params.action === 'create') {
          if (typeof params.objective !== 'string' || !params.objective.trim()) throw new TypeError('Enter a goal objective')
          const created = goals.create(agent, { objective: params.objective })
          this.goalBudgets.delete(params.sessionId)
          if (limit !== undefined) this.goalBudgets.set(params.sessionId, { goalId: created.id, limit, used: 0 })
        } else if (params.action === 'clear' && current) {
          goals.clear(agent, current)
          this.goalBudgets.delete(params.sessionId)
        } else if (params.action === 'budget' && current) {
          const used = this.goalBudgets.get(params.sessionId)?.used ?? 0
          if (limit === undefined) this.goalBudgets.delete(params.sessionId)
          else {
            this.goalBudgets.set(params.sessionId, { goalId: current.id, limit, used })
            if (used >= limit && current.phase === 'active') goals.pause(agent, current)
          }
        } else if (params.action === 'pause' && current) {
          goals.pause(agent, current)
        } else if (params.action === 'resume' && current) {
          const budget = this.goalBudgets.get(params.sessionId)
          if (budget && budget.used >= budget.limit) throw new Error('The goal token budget has been reached')
          goals.resume(agent, current)
        } else if (params.action !== 'get' && params.action !== 'clear') {
          throw new Error('A current goal is required')
        }
        const goal = goals.get(agent)
        if (!goal) return { status: 'off' }
        const status = goal.phase === 'blocked' || (goal.phase === 'active' && goal.activation === 'disarmed') ? 'paused' : goal.phase
        const budget = this.goalBudgets.get(params.sessionId)
        return { status, objective: goal.objective, ...(budget && budget.goalId === goal.id
          ? { tokenBudget: budget.limit, tokensUsed: budget.used } : {}) }
      }
      case 'session/desktop-abort': {
        if (typeof params?.sessionId !== 'string') throw new TypeError('Expected a session id')
        const record = this.sessions.get(params?.sessionId)
        if (!record) throw new Error('Session is not active')
        const command = this.desktopCommands.get(params.sessionId)
        if (command) command.abort()
        else record.handle.agent.cancel({ kind: 'user' })
        return true
      }
      case 'session/desktop-fork': {
        if (typeof params?.sessionId !== 'string' || typeof params.index !== 'number'
          || !Number.isSafeInteger(params.index) || !['head', 'before-user', 'after-entry'].includes(String(params.mode))) {
          throw new TypeError('Invalid fork parameters')
        }
        const record = this.sessions.get(params?.sessionId)
        if (!record) throw new Error('Session is not active')
        const agent = record.handle.agent
        const events = await agent.session.readEvents()
        const boundaries = events.filter(event => {
          if (event.type === 'assistant/message') return params.role === 'assistant'
          if (event.type !== 'user/message' || params.role !== 'user') return false
          const message = event.data
          return !message.source || message.source.kind === 'user'
        })
        const target = boundaries[params.index]
        let end = events.length
        if (params.mode !== 'head') {
          if (!target || target.type !== params.role + '/message') throw new Error('The selected message has changed')
          if (params.mode === 'before-user' && target.type === 'user/message') {
            end = events.slice(0, target.seq).findLast(e => e.type === 'turn/start')?.seq ?? target.seq
          } else if (params.mode === 'after-entry') {
            const stop = events.slice(target.seq + 1).find(e => e.type === 'turn/end' || e.type === 'user/message' || e.type === 'assistant/message')
            end = stop?.type === 'turn/end' ? stop.seq + 1 : target.seq + 1
          } else throw new Error('Invalid fork boundary')
        }
        const seed = events.slice(0, end)
        const id = brandString<SessionId>('session-' + randomUUID().replaceAll('-', ''))
        const child = await this.ctx.agents.create({
          sessionId: id,
          meta: { cwd: agent.session.header.cwd ?? this.cwd, parentSession: agent.session.id, isSeeded: true },
          inheritedEventCount: seed.length as SessionLogOffset,
          seed,
          agentOptions: agent.model.current() ?? {},
        })
        await child.dispose()
        return id
      }
      case 'session/operator-command': {
        if (typeof params?.sessionId !== 'string' || !params.sessionId || typeof params.line !== 'string'
          || !isDesktopOperatorCommand(params.line)) throw new TypeError('Unsupported desktop operator command')
        const agent = await this.modelAgent(params.sessionId)
        const commands = this.ctx.get('commands')
        if (this.desktopCommands.has(params.sessionId)) throw new Error('An operator command is already active')
        const controller = new AbortController()
        this.desktopCommands.set(params.sessionId, controller)
        try {
          const execution = await commands?.execute(agent, params.line, [], AbortSignal.any([this.lifetime.signal, controller.signal]))
          if (!execution) throw new Error('The command is unavailable in this SDK profile')
          return { ok: execution.result.kind === 'success', text: execution.result.text }
        } catch (error) {
          if (!controller.signal.aborted) throw error
          return { ok: false, text: 'Cancelled' }
        } finally {
          this.desktopCommands.delete(params.sessionId)
        }
      }
      case 'session/model/get': {
        if (typeof params?.sessionId !== 'string' || params.sessionId.length === 0) {
          throw new TypeError('session/model/get requires a non-empty sessionId string')
        }
        return this.getModel({ sessionId: params.sessionId })
      }
      case 'session/thinking/set': {
        if (typeof params?.sessionId !== 'string' || params.sessionId.length === 0) {
          throw new TypeError('session/thinking/set requires a non-empty sessionId string')
        }
        if (typeof params.level !== 'string' || params.level.length === 0) {
          throw new TypeError('session/thinking/set level must be a non-empty string')
        }
        return this.setThinking({ sessionId: params.sessionId, level: params.level })
      }
      case 'session/sampling/get': {
        if (typeof params?.sessionId !== 'string' || params.sessionId.length === 0) {
          throw new TypeError('session/sampling/get requires a non-empty sessionId string')
        }
        return this.getSampling({ sessionId: params.sessionId })
      }
      case 'session/sampling/set': {
        if (typeof params?.sessionId !== 'string' || params.sessionId.length === 0) {
          throw new TypeError('session/sampling/set requires a non-empty sessionId string')
        }
        if (typeof params.parameter !== 'string' || !['temperature', 'topP', 'topK'].includes(params.parameter)) {
          throw new TypeError('session/sampling/set parameter must be temperature, topP or topK')
        }
        if (params.value !== null && typeof params.value !== 'number') {
          throw new TypeError('session/sampling/set value must be a number or null')
        }
        return this.setSampling({
          sessionId: params.sessionId,
          parameter: params.parameter as SessionSamplingSetParams['parameter'],
          value: params.value as number | null,
        })
      }
      case 'session/model/set': {
        if (typeof params?.sessionId !== 'string' || params.sessionId.length === 0) {
          throw new TypeError('session/model/set requires a non-empty sessionId string')
        }
        const allowed = new Set(['sessionId', 'provider', 'model', 'reasoningEffort'])
        const unknownKey = Object.keys(params).find(key => !allowed.has(key))
        if (unknownKey !== undefined) {
          throw new TypeError(`unknown session/model/set parameter ${JSON.stringify(unknownKey)}; expected sessionId, provider, model and optional reasoningEffort`)
        }
        if (typeof params.provider !== 'string' || params.provider.length === 0) {
          throw new TypeError('session/model/set provider must be a non-empty string')
        }
        if (typeof params.model !== 'string' || params.model.length === 0) {
          throw new TypeError('session/model/set model must be a non-empty string')
        }
        if (params.reasoningEffort !== undefined && (typeof params.reasoningEffort !== 'string' || params.reasoningEffort.length === 0)) {
          throw new TypeError('session/model/set reasoningEffort must be a non-empty string')
        }
        return this.setModel(params as unknown as SessionModelSetParams)
      }
      case 'shutdown':
        return this.shutdown()
      default:
        throw new Error(`unknown DeepSeek Harness SDK runtime method: ${method}`)
    }
  }

  private async getOrCreateSession(sessionId: string): Promise<SessionRecord> {
    if (this.shuttingDown) throw new Error('SDK server is shutting down')
    this.scheduledSessions.delete(sessionId)
    const existing = this.sessions.get(sessionId)
    if (existing) return existing
    const pending = this.sessionCreations.get(sessionId)
    if (pending) return pending
    return this.openSession(sessionId, false)
  }

  private openSession(sessionId: string, resume: boolean, permissionMode?: string): Promise<SessionRecord> {
    const creation = this.createSession(sessionId, resume, permissionMode)
    this.sessionCreations.set(sessionId, creation)
    void creation.then(
      () => { this.sessionCreations.delete(sessionId) },
      () => { this.sessionCreations.delete(sessionId) },
    )
    return creation
  }

  private async createSession(sessionId: string, resume: boolean, permissionMode?: string): Promise<SessionRecord> {
    const permissions = permissionMode === undefined ? undefined : this.ctx.get('permissionPresets')
    if (permissionMode !== undefined) {
      if (permissions === undefined) throw new Error('session/resume permissionMode requires the permission-presets service')
      permissions.resolve(permissionMode)
    }
    if (resume && (await this.ctx.get('sessionPersistence')?.stat(brandString<SessionId>(sessionId)))?.header.origin === 'subagent') {
      throw new Error(`subagent session "${sessionId}" cannot be resumed directly; resume its root session instead`)
    }
    // No preset composition: this server's compositions keep the model-facing
    // rows in the host plane, so this agent reads them from the global layer. A
    // deployment that configures a roster has to join one here first
    // (@tarness/dsh-agent-preset-registry README, "Composing a child agent").
    const agentOptions = {
      provider: this.provider,
      model: this.model,
      ...this.reasoningEffort === undefined ? {} : { reasoningEffort: this.reasoningEffort },
      ...this.maxTokens === undefined ? {} : { maxTokens: this.maxTokens },
    }
    // The header records the canonical spelling of the configured directory; see SessionHeader.cwd.
    const fs = this.ctx.get('fs')
    const cwd = fs === undefined ? this.cwd : fs.processPath(await fs.resolve(this.cwd))
    const handle = await (resume ? this.ctx.agents.resume({
      resumeSessionId: brandString<SessionId>(sessionId),
      agentOptions,
      // The initialized route replaces the restored Session's model selection.
      setup: (_agentCtx, agent) => {
        if (permissionMode !== undefined && permissions !== undefined) {
          permissions.set(agent.session, permissionMode)
        }
        const previous = agent.model.current()
        const selection = { ...agentOptions }
        if (selection.reasoningEffort === undefined && previous !== undefined
          && previous.provider === selection.provider && previous.model === selection.model
          && previous.reasoningEffort !== undefined) {
          selection.reasoningEffort = previous.reasoningEffort
        }
        agent.model.select(selection)
      },
    }) : this.ctx.agents.create({
      sessionId: brandString<SessionId>(sessionId),
      meta: { cwd },
      agentOptions,
    }))
    const rec: SessionRecord = { handle, failure: undefined, disposal: undefined }
    this.sessions.set(sessionId, rec)
    return rec
  }

  private hasAdapterFor(provider: string): boolean {
    return this.ctx.get('llm')?.listProviders().some(entry => entry.id === provider) ?? false
  }
}
