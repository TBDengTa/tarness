/**
 * Native driver: the host's own loop, registered as a formal harness.
 *
 * The native loop is not an external process. It runs inside the host, driven
 * by the agent loop, so this driver never streams or spawns anything. What it
 * adds is presence: once `native` is registered in `ctx.harnesses`, routing
 * can see the native floor as an installed engine and fall back to it with a
 * recorded reason instead of a nameless absence. Behaviour does not change:
 * the loop bridge already leaves every request routed to `native` to the
 * native path, and the native path keeps running the turn itself.
 *
 * @module @tarness/dsh-harness-native
 */

import { HarnessError } from '@tarness/dsh-harness'
import type {
  HarnessCapabilities,
  HarnessProvider,
  HarnessSession,
  HarnessStartRequest,
} from '@tarness/dsh-harness'

/** The id the human-facing loop is registered under. */
export const NATIVE_HARNESS_ID = 'native'

/**
 * The native loop as a {@link HarnessProvider}.
 *
 * Every capability is declared honestly as absent from an external engine:
 * there is no child protocol, no engine-side tool events, no permission
 * prompt, and no session to resume. `start()` rejects with
 * `unsupported-capability` so a caller that tries to drive the native loop as
 * an engine fails loudly instead of silently receiving an empty stream.
 */
export class NativeHarness implements HarnessProvider {
  readonly id = NATIVE_HARNESS_ID
  readonly family = 'native'

  readonly capabilities: HarnessCapabilities = {
    streaming: false,
    toolEvents: false,
    permission: 'none',
    resume: false,
    usage: false,
    modelOverride: false,
    mcp: false,
  }

  /**
   * Refuse to open a session: the native loop is driven by the agent loop,
   * not by starting a harness session.
   * @param _request - ignored; no session is ever created here.
   * @returns never; the returned promise rejects.
   */
  start(_request: HarnessStartRequest): Promise<HarnessSession> {
    return Promise.reject(new HarnessError(
      'the native loop runs inside the host and cannot be started as a harness session',
      'unsupported-capability',
    ))
  }
}
