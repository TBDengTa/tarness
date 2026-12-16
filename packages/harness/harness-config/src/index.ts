/**
 * Engine configuration bridge.
 *
 * The user fills one provider record in the unified model settings — protocol,
 * base URL, credential variable, model — and this package renders it into the
 * file or environment each external engine reads. Credentials are never part of
 * a render: outputs carry variable names, and the host injects values into the
 * child process from the credential store.
 *
 * @module @tarness/dsh-harness-config
 */

export { engineHomeVariable, isolatedEngineHome } from './home.ts'
export { credentialSource, renderEngineConfig, tomlString } from './render.ts'
export { renderCodexMcpToml, tomlKey } from './toml.ts'
export type { EngineMcpServer } from './types.ts'
export type {
  EngineConfig,
  EngineConfigEnv,
  EngineConfigFile,
  EngineConfigUnsupported,
  EngineId,
  EngineProfile,
  KnownEngine,
} from './types.ts'
