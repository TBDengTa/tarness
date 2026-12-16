/**
 * Cordis plugin registering the native loop as a harness.
 *
 * Registering is the whole plugin: it publishes {@link NativeHarness} under
 * `native` and removes the registration with its fiber. No configuration is
 * read and no service besides `ctx.harnesses` is touched.
 *
 * @module @tarness/dsh-harness-native/plugin
 */

import type { Context } from '@tarness/cordis'
import type {} from '@tarness/dsh-harness'
import { NativeHarness } from './native.ts'

export const name = 'harness-native'

/** The one service this plugin needs: the harness registry. */
export const inject = ['harnesses']

/**
 * Publish the native driver and tie its registration to the plugin fiber.
 * @param ctx - host context providing the harness registry.
 */
export function apply(ctx: Context): void {
  const dispose = ctx.harnesses.register(new NativeHarness())
  ctx.effect(() => dispose, 'harness-native.registration()')
}
