/**
 * Cordis plugin publishing the dispatch service as `ctx.harnessDispatch`.
 *
 * Without this row, session status can read a binding but no caller can
 * dispatch a model selection through the shared endpoint probe cache.
 *
 * @module @tarness/dsh-harness-dispatch/plugin
 */

import type { Context } from '@tarness/cordis'
import type {} from '@tarness/dsh-harness'
import { HarnessDispatch } from './dispatch.ts'

export const name = 'harness-dispatch'

export const inject = ['harnesses']

/**
 * Mount one dispatch service; its probe cache is disposed with the plugin fiber.
 * @param ctx - host context providing the harness registry.
 */
export function apply(ctx: Context): void {
  void new HarnessDispatch(ctx)
}
