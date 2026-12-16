/**
 * Model-to-harness routing.
 *
 * Selecting a model is the only routing input a user provides. This package
 * turns that selection into the engine that should serve it, using declared
 * ownership first, then configured rules, then the built-in brand rules, and
 * finally the native loop. When the selected engine is not installed, the
 * decision carries the substitute that is, so a session still opens.
 *
 * @module @tarness/dsh-harness-routes
 */

export { DEFAULT_ROUTE_RULES, MODEL_PREFIX_RULES, PROVIDER_ROUTE_RULES } from './defaults.ts'
export { HarnessRoutes } from './routes.ts'
export { DEFAULT_HARNESS } from '@tarness/dsh-harness-resolver'
export type {
  HarnessId,
  HarnessRejection,
  HarnessRejectionReason,
  HarnessRouteDecision,
  HarnessRouteOptions,
  HarnessRouteSnapshot,
  HarnessRule,
  HarnessSelection,
  HarnessSelectionOptions,
  ModelHarnessEntry,
  ResolveReason,
  ResolveRequest,
} from './types.ts'

declare module '@tarness/cordis' {
  interface Context {
    /**
     * Routing surface, present only when this package's plugin is mounted.
     *
     * Optional on purpose: a profile that serves every model with the native
     * loop never mounts it, and callers must take the native path rather than
     * treat a missing router as a routing failure.
     */
    harnessRoutes?: import('./routes.ts').HarnessRoutes
  }
}
