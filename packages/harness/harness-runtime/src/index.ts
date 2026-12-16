/**
 * Bundled engine runtime resolution and isolation.
 *
 * @module @tarness/dsh-harness-runtime
 */

export {
  BUILTIN_MCP_PACKAGES,
  resolveBuiltinMcpServers,
} from './builtin-mcp.ts'
export type {
  BuiltinMcpResolveOptions,
  BuiltinMcpServerDefinition,
} from './builtin-mcp.ts'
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
  resolveBundledNodeExecutable,
  resolveEngineCommand,
} from './resolve.ts'
export type {
  BundledEngineEntry,
  BundledEngineManifest,
  EngineCommandSource,
  IsolatedEngineEnvironmentInput,
  ResolveEngineOptions,
  ResolvedEngineCommand,
  ResolvedNodeExecutable,
} from './types.ts'
