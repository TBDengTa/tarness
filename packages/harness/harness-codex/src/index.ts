/**
 * Codex harness driver.
 *
 * Drives the Codex app-server (`codex app-server --stdio`) over JSON-RPC as a
 * persistent, multi-turn harness: `initialize` → `thread/start` → `turn/start`,
 * with app-server notifications mapped onto the normalized `HarnessEvent`
 * vocabulary. Rendering the Codex TOML and isolating `CODEX_HOME` reuses
 * `@tarness/dsh-harness-config`.
 *
 * @module @tarness/dsh-harness-codex
 */

export { CODEX_DEFAULT_ARGS, CodexHarness, defaultCodexSpawn, materializeCodexHome, resolveCodexSpawn } from './provider.ts'
export type {
  CodexChildProcess,
  CodexEngineProfile,
  CodexHarnessOptions,
  CodexSpawnSpec,
  MaterializedCodexHome,
} from './provider.ts'
export { CodexHarnessSession } from './session.ts'
export type {
  CodexHarnessSessionOptions,
  CodexPermissionChoice,
  CodexPermissionPolicy,
  CodexPermissionPrompt,
  CodexPermissionVerdict,
} from './session.ts'
export { connectCodexProcess, LineRpc } from './rpc.ts'
export type { CodexConnection } from './rpc.ts'
