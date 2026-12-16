/**
 * Cordis plugin publishing the session-scoped engine registry.
 *
 * Thin on purpose: the service class owns every decision, this file only binds
 * its lifetime to the plugin fiber so a reload never leaves an engine process
 * orphaned.
 *
 * @module @tarness/dsh-harness-session-registry/plugin
 */

import type { Context } from '@tarness/cordis'
import type {} from '@tarness/dsh-harness'
import { HarnessSessionRegistry } from './index.ts'

export const name = 'harness-session-registry'
export const inject = ['harnesses']

/**
 * Mount `ctx.harnessSessions` and release every binding when the fiber unloads.
 * @param ctx - host context providing the harness registry.
 */
export function apply(ctx: Context): void {
  const registry = new HarnessSessionRegistry(ctx)
  ctx.effect(() => () => { void registry.releaseAll() }, 'harness-session-registry.release()')
}
