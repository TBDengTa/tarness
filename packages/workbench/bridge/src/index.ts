/**
 * @tarness/bridge — the only module that holds both sides at once.
 *
 * It maps the Tarness workbench protocol (`@tarness/studio-protocol`, ported
 * from OMP Studio) onto the Tarness kernel (`@tarness/dsh-*`, forked from
 * deepseek-harness). The P2 closed loop is:
 *
 * ```
 * workbench host  ──frames──▶  StudioBridgeServer  ──▶  BridgeSessionHub  ──▶  KernelPort
 *          ◀──frames──          (codec, handshake)      (state + receipts)      (SDK adapter)
 * ```
 *
 * Only `KernelPort` touches the kernel, and it does so structurally, so the
 * bridge builds and tests without the kernel's build chain. See `docs/BRIDGE.md`
 * for what P2 implements and which capabilities it deliberately leaves
 * unavailable.
 */

export { BRIDGE_CAPABILITIES, BRIDGE_PROFILE, buildCapabilityManifest, buildCommandManifest, hashCapabilities, hashCommandManifest } from './capabilities.js'
export type { KernelApprovalDecision, KernelApprovalRequest, KernelEventSink, KernelIdentity, KernelModelRoute, KernelPort, KernelPromptRequest, KernelPromptResult, KernelSessionHandle, KernelSubagentEvent, KernelTurnOutcome } from './kernel-port.js'
export { SessionEventMapper, SdkKernelPort } from './sdk-kernel-port.js'
export type { HarnessClientLike, HarnessLike, HarnessNotificationLike, HarnessSessionLike, HarnessSubscriptionLike, MappedTurnEnd, SdkKernelPortOptions } from './sdk-kernel-port.js'
export { BridgeSessionHub } from './session-hub.js'
export type { BridgeSessionHubOptions, BridgeSink, BridgeRuntimeSettingsProvider } from './session-hub.js'
export { serveStudioBridge } from './host.js'
export type { BridgeHost, ServeStudioBridgeOptions } from './host.js'
export { StudioBridgeServer, attachStudioBridge, createChallengeProof, verifyChallengeProof } from './studio-server.js'
export type { StudioBridgeHandle, StudioBridgeServerOptions } from './studio-server.js'

/** Version of the bridge slice this build ships. */
export const BRIDGE_VERSION = '0.2.5' as const

/** Where each studio-protocol surface is served from, and when it lands. */
export interface BridgeContractMapEntry {
  /** studio-protocol contract name */
  protocol: string
  /** kernel package(s) backing the contract */
  kernel: string[]
  /** mapping strategy */
  strategy: string
  /** implementation phase */
  phase: 'P2' | 'P3'
}

/**
 * The contract map is documentation as data: it is what `docs/BRIDGE.md`
 * renders, and the phase column is the honest answer to "what does Tarness do
 * today" for every panel the workbench can draw.
 */
export const contractMap: BridgeContractMapEntry[] = [
  { protocol: 'session lifecycle', kernel: ['@tarness/dsh-session', '@tarness/dsh-session-query'], strategy: 'StudioBridgeServer frames -> BridgeSessionHub -> KernelPort.ensureSession', phase: 'P2' },
  { protocol: 'model streaming', kernel: ['@tarness/dsh-llm'], strategy: 'SessionEventMapper replays step streams as conversation deltas', phase: 'P2' },
  { protocol: 'tool cards', kernel: ['@tarness/dsh-shell', '@tarness/dsh-mcp', '@tarness/dsh-browser-use', '@tarness/dsh-computer-use'], strategy: 'tool/call + tool/result -> conversation.tool.started/completed', phase: 'P2' },
  { protocol: 'git worktree panel', kernel: ['@tarness/dsh-shell'], strategy: 'git via sandbox shell channel', phase: 'P3' },
  { protocol: 'file diff review', kernel: ['@tarness/dsh-fs', '@tarness/dsh-deliverables'], strategy: 'diff frames -> review panel', phase: 'P3' },
  { protocol: 'skills/plan/todo', kernel: ['@tarness/dsh-skill', '@tarness/dsh-plan', '@tarness/dsh-todo'], strategy: 'panel data adapters', phase: 'P3' },
  { protocol: 'schedule', kernel: ['@tarness/dsh-schedule', '@tarness/dsh-jobs'], strategy: 'telemetry frame mapping', phase: 'P3' },
]

export { nativeSessionFiles, readNativeTranscript } from './native-transcript.js'
export type { KernelRequestContext } from './kernel-port.js'
