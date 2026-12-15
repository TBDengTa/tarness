/**
 * Failures raised by the harness registry before an engine is started.
 *
 * Every code describes a caller mistake that is detectable from the registry's
 * own state; transport, protocol, and engine-internal failures belong to the
 * provider and surface through its session events instead.
 *
 * @module @tarness/dsh-harness/error
 */

/** Why the registry rejected a registration, a start request, or a routing rule. */
export type HarnessErrorCode = 'duplicate-harness' | 'unknown-harness' | 'unsupported-capability' | 'invalid-config'

/** A registry-level rejection. */
export class HarnessError extends Error {
  constructor(message: string, readonly code: HarnessErrorCode) {
    super(message)
    this.name = 'HarnessError'
  }
}
