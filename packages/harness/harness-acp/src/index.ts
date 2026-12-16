/**
 * ACP harness backend.
 *
 * This package turns any Agent Client Protocol engine — Kimi Code, MiniMax
 * Code, OpenCode, Gemini CLI, Qwen Code — into a Tarness harness. It owns the
 * protocol translation and the handshake, and nothing about transport: the host
 * supplies `spawn` and `connect`, so the same provider rides the subprocess
 * seam in production and a fake child in tests.
 *
 * @module @tarness/dsh-harness-acp
 */

export { AcpMethods } from './connection.ts'
export type { AcpAgentConnection } from './connection.ts'
export { connectProcess, NdjsonConnection } from './ndjson.ts'
export { EventQueue } from './queue.ts'
export { AcpHarnessSession } from './session.ts'
export type {
  AcpHarnessSessionOptions,
  AcpPermissionChoice,
  AcpPermissionPolicy,
  AcpPermissionPrompt,
  AcpPermissionVerdict,
} from './session.ts'
export { ACP_PROTOCOL_VERSION, AcpHarness } from './provider.ts'
export type { AcpChildProcess, AcpHarnessOptions, AcpMcpServerDeclaration, AcpSpawnSpec } from './provider.ts'
