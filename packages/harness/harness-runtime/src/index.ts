/**
 * Bundled engine runtime resolution and isolation.
 *
 * @module @tarness/dsh-harness-runtime
 */

export {
  buildIsolatedEngineEnvironment,
  engineHomeEnv,
  engineHomeVariables,
} from './env.ts'
export {
  parseBundledEngineManifest,
  safeEngineEntryPath,
} from './manifest.ts'
export {
  DEFAULT_ENGINE_COMMANDS,
  resolveEngineCommand,
} from './resolve.ts'
export type {
  BundledEngineEntry,
  BundledEngineManifest,
  EngineCommandSource,
  IsolatedEngineEnvironmentInput,
  ResolveEngineOptions,
  ResolvedEngineCommand,
} from './types.ts'
