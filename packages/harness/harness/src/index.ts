/**
 * Harness capability seam.
 *
 * This package owns the Service Definition role: it defines what an engine is
 * (`HarnessProvider`), what it produces (`HarnessSession` events), and how one
 * is published and resolved (`ctx.harnesses`). Concrete engines — the native
 * loop, ACP-driven CLIs, Codex app-server — are separate Service Providers that
 * register into this registry without changing it.
 *
 * The seam stays vocabulary-only on purpose: no provider-specific field leaks
 * in, so adding an engine never changes the contract every other engine signed.
 *
 * @module @tarness/dsh-harness
 */

import type { HarnessRegistry } from './registry.ts'
import type { HarnessProvider } from './types.ts'

export { HarnessRegistry } from './registry.ts'
export { HarnessError } from './error.ts'
export type { HarnessErrorCode } from './error.ts'
export type {
  HarnessCapabilities,
  HarnessEvent,
  HarnessId,
  HarnessInput,
  HarnessPermissionMode,
  HarnessProvider,
  HarnessSession,
  HarnessStartRequest,
  HarnessStopReason,
} from './types.ts'

declare module '@tarness/cordis' {
  interface Context {
    harnesses: HarnessRegistry
  }

  interface Events {
    /**
     * A provider became resolvable in the registry.
     * @param provider - the registered provider.
     * @mode emit
     */
    'harness/registered'(provider: HarnessProvider): void
    /**
     * A provider left the registry. Sessions already started remain caller-owned.
     * @param id - the provider id that no longer resolves.
     * @mode emit
     */
    'harness/removed'(id: string): void
  }
}
