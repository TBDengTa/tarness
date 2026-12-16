/**
 * Cordis plugin publishing the harness registry as `ctx.harnesses`.
 *
 * @module @tarness/dsh-harness/plugin
 */

import type { Context } from '@tarness/cordis'
import { HarnessRegistry } from './registry.ts'

export const name = 'harness-registry'

/**
 * Mount one registry on the host context; it is disposed with the plugin fiber.
 * @param ctx - host context.
 */
export function apply(ctx: Context): void {
  void new HarnessRegistry(ctx)
}
