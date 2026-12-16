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
import type { GenerateOptions, StreamChunk } from '@tarness/dsh-llm'
import type {} from '@tarness/dsh-harness'
import type {} from '@tarness/dsh-harness-session-registry'
import type {} from '@tarness/dsh-harness-routes'
import { engineStream } from './index.ts'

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
  ctx.on('llm/stream', (options: GenerateOptions, next: () => AsyncIterable<StreamChunk>) => {
    const routes = ctx.harnessRoutes
    if (routes === undefined) return next()
    const stream = engineStream({
      options,
      routes,
      sessions: ctx.harnessSessions,
      cwd,
      familyOf: harness => ctx.harnesses.get(harness)?.family,
      onToolActivity: (activity) => { ctx.emit('harness/tool-activity', activity) },
      ...config.systemPrompt === undefined ? {} : { systemPrompt: config.systemPrompt },
    })
    return stream ?? next()
  })
}
