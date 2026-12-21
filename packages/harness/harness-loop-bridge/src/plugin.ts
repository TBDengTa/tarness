/**
 * Cordis plugin installing the engine bridge on the `llm/stream` waterfall.
 *
 * The listener is the whole product: when the selected model belongs to a
 * registered engine, the engine answers the step; every other request falls
 * through untouched, so loading this plugin cannot change native behaviour.
 *
 * @module @tarness/dsh-harness-loop-bridge/plugin
 */

import { resolve } from 'node:path'
import type { Context } from '@tarness/cordis'
import { brandString } from '@tarness/dsh-brand'
import type { GenerateOptions, StreamChunk } from '@tarness/dsh-llm'
import type { SessionEvent, SessionId } from '@tarness/dsh-session'
import type {} from '@tarness/dsh-harness'
import type {} from '@tarness/dsh-harness-session-registry'
import type {} from '@tarness/dsh-harness-routes'
import { engineStream } from './index.ts'
import type { ToolActivity } from './index.ts'
import { appendToolActivity } from './tool-events.ts'
import type { ToolActivityPosition } from './tool-events.ts'

export const name = 'harness-loop-bridge'

/** Services the bridge reads; it owns none of them. */
export const inject = ['harnesses', 'harnessSessions', 'llm']

/** Plugin configuration. */
export interface Config {
  /** Working directory handed to a freshly started engine. */
  cwd: string
  /** Instruction text prepended to a freshly started engine's own system prompt. */
  systemPrompt?: string
}

/**
 * Install the waterfall listener and remove it with the plugin fiber.
 * @param ctx - host context carrying the llm, harness, and binding services.
 * @param config - engine working directory and optional instruction text.
 */
export function apply(ctx: Context, config: Config): void {
  const cwd = resolve(config.cwd)
  const positions = new Map<string, ToolActivityPosition>()
  const recorded = new Map<string, { calls: Set<string>; results: Set<string> }>()
  const seenFor = (sessionId: string): { calls: Set<string>; results: Set<string> } => {
    let entry = recorded.get(sessionId)
    if (entry === undefined) {
      entry = { calls: new Set(), results: new Set() }
      recorded.set(sessionId, entry)
    }
    return entry
  }
  const rememberPosition = (session: { readonly id: SessionId }, event: SessionEvent): void => {
    const id = String(session.id)
    if (event.type === 'turn/start') {
      positions.set(id, { turn: event.data.turn, step: 0 })
      recorded.delete(id)
    } else if (event.type === 'step/start') {
      positions.set(id, { turn: event.data.turn, step: event.data.step })
    } else if (event.type === 'turn/end') {
      positions.delete(id)
      recorded.delete(id)
    }
  }
  ctx.on('session/event', rememberPosition, { global: true })
  const recordToolActivity = (activity: ToolActivity): void => {
    const session = ctx.get('sessions')?.get(brandString<SessionId>(activity.sessionId))
    if (session === undefined) return
    const seen = seenFor(activity.sessionId)
    if (activity.phase === 'call') {
      if (seen.calls.has(activity.callId)) return
    } else if (seen.results.has(activity.callId)) {
      return
    }
    const position = positions.get(activity.sessionId) ?? { turn: 1, step: 1 }
    try {
      if (appendToolActivity(session, activity, position)) {
        if (activity.phase === 'call') seen.calls.add(activity.callId)
        else seen.results.add(activity.callId)
      }
    } catch (error: unknown) {
      ctx.logger.warn(`harness-loop-bridge: recording engine tool activity failed: ${String(error)}`)
    }
  }
  ctx.on('llm/stream', (options: GenerateOptions, next: () => AsyncIterable<StreamChunk>) => {
    const routes = ctx.get('harnessRoutes')
    if (routes === undefined) return next()
    const stream = engineStream({
      options,
      routes,
      sessions: ctx.harnessSessions,
      cwd,
      familyOf: harness => ctx.harnesses.get(harness)?.family,
      onToolActivity: (activity) => {
        recordToolActivity(activity)
        ctx.emit('harness/tool-activity', activity)
      },
      ...config.systemPrompt === undefined ? {} : { systemPrompt: config.systemPrompt },
    })
    return stream ?? next()
  })
}
