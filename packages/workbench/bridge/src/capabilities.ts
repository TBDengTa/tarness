/**
 * Capability and command manifests the bridge publishes in its
 * `studio.hello` handshake.
 *
 * The workbench gates every operation on the hello manifest: it looks for an
 * entry whose `id` equals the operation kind and whose grade is not
 * `unavailable`. Publishing the whole truth here — including what P2 does not
 * implement yet — is what lets the UI hide dead panels instead of sending
 * commands that would fail.
 *
 * @module @tarness/bridge
 */

import { createHash } from 'node:crypto'
import { canonicalJson } from '@tarness/studio-protocol'
import type {
  CapabilityManifest,
  CapabilityManifestEntry,
  OperatorCommandManifest,
} from '@tarness/studio-protocol'

/** Version of this slice of the bridge contract. */
export const BRIDGE_VERSION = '0.2.3-alpha.4' as const

/** Profile the bridge honestly claims: the P2 subset, never full parity. */
export const BRIDGE_PROFILE = 'limited' as const

/** Operations and surfaces the P2 bridge implements, plus the gaps it declares. */
export const BRIDGE_CAPABILITIES: readonly CapabilityManifestEntry[] = [
  {
    id: 'core.prompt',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/core: core.prompt -> KernelPort.prompt, receipt accepted -> completed',
  },
  {
    id: 'core.followUp',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/core: follow-up queues on the kernel while a turn is in flight',
    limitations: ['ordering is kernel-owned; the bridge does not reorder queued prompts'],
  },
  {
    id: 'core.stream',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/core: kernel conversation events re-emitted as studio.event frames',
    limitations: [
      'deltas are replayed from the kernel stream record when the step settles, not forwarded chunk-by-chunk',
    ],
  },
  {
    id: 'session.state',
    grade: 'limited',
    version: 1,
    evidence: 'bridge/core: runtime.snapshot projects one live session',
    limitations: ['single session per bridge instance; no session list or handoff'],
  },
  {
    id: 'session.history',
    grade: 'limited',
    version: 1,
    evidence: 'bridge/core: session.transcript.read serves the items this bridge projected',
    limitations: [
      'process-local: history starts empty for a resumed kernel session',
      'cursor paginates this projection only; it is not a kernel-side reader',
    ],
  },
  {
    id: 'runtime.snapshot',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/core: operator state snapshot with terminal receipts',
  },
  {
    id: 'runtime.settings.get',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/core: serves the runtime settings snapshot (模型服务与重试)',
  },
  {
    id: 'runtime.settings.set',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/core: persists supported runtime settings into the profile dsh home and applies retry/loop-guard settings on the next launch',
  },
  {
    id: 'runtime.capabilities',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/core: re-serves the manifest hello published, so a panel can refresh without reconnecting',
    limitations: ['the manifest is a build-time constant; a refresh cannot reveal operations the bridge binary lacks'],
  },
  {
    id: 'studio.locale',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/core: bridge speaks the workbench locale-neutral frame vocabulary',
  },
  { id: 'core.steer', grade: 'unavailable', version: 1, evidence: 'P3: kernel SDK has no mid-turn steering channel yet' },
  { id: 'core.abort', grade: 'unavailable', version: 1, evidence: 'P3: kernel SDK exposes no per-turn abort; closing the bridge stops the runtime' },
  { id: 'session.fork', grade: 'unavailable', version: 1, evidence: 'P3: fork needs kernel-side branch seeding' },
  { id: 'session.drop', grade: 'unavailable', version: 1, evidence: 'P3: kernel SDK has no session drop' },
  {
    id: 'session.model.set',
    grade: 'limited',
    version: 1,
    evidence: 'bridge/core: session.model.set -> KernelPort.setModel -> kernel session/model/set records a durable model/selection event',
    limitations: [
      'the kernel must serve session/model/set; a build without it refuses this operation instead of dropping the switch',
      'switching does not rewrite installation configuration: the choice belongs to the session and survives resume, not a new session',
    ],
  },
  { id: 'session.thinking.set', grade: 'unavailable', version: 1, evidence: 'P3: thinking level is fixed at kernel launch in P2' },
  { id: 'runtime.pause', grade: 'unavailable', version: 1, evidence: 'P3: no pause seam in the kernel SDK' },
  { id: 'runtime.resume', grade: 'unavailable', version: 1, evidence: 'P3: no pause seam in the kernel SDK' },
  {
    id: 'permissions.mode.set',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/core: persists the selected approval mode and republishes it on runtime.snapshot',
  },
  {
    id: 'approvals.forget',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/core: clears remembered approvals for the runtime settings surface',
  },
  {
    id: 'preferences.features.get',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: serves all feature settings with defaults, global and session overrides',
  },
  {
    id: 'preferences.features.set',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: persists global or session feature setting overrides',
  },
  {
    id: 'preferences.features.clearOverride',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: removes a feature setting override and falls back to the next layer',
  },
  {
    id: 'preferences.native.get',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: serves native preference metadata, defaults and overrides',
  },
  {
    id: 'preferences.native.set',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: persists global or session native preference overrides',
  },
  {
    id: 'preferences.native.clearOverride',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: removes a native preference override',
  },
  {
    id: 'dictation.inspect',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: derives effective dictation configuration from feature settings',
  },
  {
    id: 'prediction.status',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: serves persisted prediction input settings',
  },
  {
    id: 'prediction.configure',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: persists prediction method and scope',
  },
  {
    id: 'prediction.clearOverride',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: clears prediction overrides',
  },
  {
    id: 'session.budget.get',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: serves persisted session budget thresholds',
  },
  {
    id: 'session.budget.set',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: persists session or global budget thresholds',
  },
  {
    id: 'session.budget.clearOverride',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: clears session budget overrides',
  },
  {
    id: 'advisors.config.get',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: serves persisted advisor configuration documents',
  },
  {
    id: 'advisors.config.save',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: persists advisor configuration documents',
  },
  {
    id: 'secrets.listMeta',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: lists named secret metadata for opted-in sessions',
  },
  {
    id: 'secrets.register',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: stores named secrets in the private profile directory without echoing values',
  },
  {
    id: 'secrets.remove',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: removes named secrets from the private profile directory',
  },
  {
    id: 'models.available.read',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: reads configured providers and models from the profile model catalogue',
  },
  {
    id: 'models.available.release',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: releases an availability snapshot',
  },
  {
    id: 'models.available.refresh',
    grade: 'stable',
    version: 1,
    evidence: 'bridge/dsh-runtime: reloads models.yml/config.yml and rotates the availability snapshot generation',
  },
  { id: 'operator.manifest', grade: 'unavailable', version: 1, evidence: 'P3: native command catalogue port not started' },
  { id: 'operator.invoke', grade: 'unavailable', version: 1, evidence: 'P3: native command catalogue port not started' },
  {
    id: 'agent.list',
    grade: 'limited',
    version: 1,
    evidence: 'bridge/core: subagent.started/finished notifications -> runtime.snapshot agents[] (read-only roster)',
    limitations: [
      'lifecycle only: no child transcript, no per-agent job rows, no write operations',
      'a kernel build that does not report subagent lifecycle leaves the roster empty',
      'the roster keeps the last 100 children and is not persisted across bridge restarts',
    ],
  },
  { id: 'job.list', grade: 'unavailable', version: 1, evidence: 'P3: job panels' },
  {
    id: 'skillshare.status',
    grade: 'limited',
    version: 1,
    evidence: 'Tarness Host: built-in dsh marketplace status',
    limitations: ['local/bundled catalogue; publishing and account management are not connected'],
  },
  { id: 'skillshare.home', grade: 'limited', version: 1, evidence: 'Tarness Host: built-in dsh marketplace home' },
  { id: 'skillshare.search', grade: 'limited', version: 1, evidence: 'Tarness Host: built-in dsh marketplace search' },
  { id: 'skillshare.package', grade: 'limited', version: 1, evidence: 'Tarness Host: built-in dsh marketplace package detail' },
  { id: 'skillshare.installed', grade: 'limited', version: 1, evidence: 'Tarness Host: installed project/user skills' },
  { id: 'skillshare.tokens', grade: 'limited', version: 1, evidence: 'Tarness Host: marketplace tokens (none stored)' },
  { id: 'skillshare.prepare', grade: 'limited', version: 1, evidence: 'Tarness Host: prepare marketplace action review' },
  { id: 'skillshare.execute', grade: 'limited', version: 1, evidence: 'Tarness Host: install/update/uninstall bundled or local skills' },
  { id: 'skillshare.action', grade: 'limited', version: 1, evidence: 'Tarness Host: marketplace action state' },
  { id: 'skillshare.discard', grade: 'limited', version: 1, evidence: 'Tarness Host: discard pending marketplace action' },
  {
    id: 'mcp.runtime.status',
    grade: 'limited',
    version: 1,
    evidence: 'Tarness Host: built-in MCP inventory and readiness',
    limitations: ['lists the bundled MCP servers mounted by the built-in dsh runtime'],
  },
  { id: 'mcp.runtime.list', grade: 'limited', version: 1, evidence: 'Tarness Host: built-in MCP server list' },
  { id: 'mcp.runtime.describe', grade: 'limited', version: 1, evidence: 'Tarness Host: built-in MCP server detail' },
  { id: 'mcp.runtime.mount', grade: 'limited', version: 1, evidence: 'Tarness Host: enable a built-in MCP server' },
  { id: 'mcp.runtime.unmount', grade: 'limited', version: 1, evidence: 'Tarness Host: disable a built-in MCP server' },
  { id: 'mcp.runtime.restart', grade: 'limited', version: 1, evidence: 'Tarness Host: probe/restart a built-in MCP server' },
  { id: 'skills.create', grade: 'limited', version: 1, evidence: 'Tarness Host: create a local SKILL.md skill' },
  { id: 'mcp.create', grade: 'limited', version: 1, evidence: 'Tarness Host: create a custom stdio MCP server entry' },
  { id: 'plugins.create', grade: 'limited', version: 1, evidence: 'Tarness Host: scaffold a local dsh plugin bundle' },
] as const

/** Hash of the canonical capability list; the hello `capabilityManifest.hash`. */
export function hashCapabilities(capabilities: readonly CapabilityManifestEntry[]): string {
  return createHash('sha256')
    .update(canonicalJson(capabilities.map(entry => ({ id: entry.id, grade: entry.grade, version: entry.version }))))
    .digest('hex')
}

/** Build the manifest the bridge publishes at hello time. */
export function buildCapabilityManifest(
  capabilities: readonly CapabilityManifestEntry[] = BRIDGE_CAPABILITIES,
  generatedAt: string = new Date().toISOString(),
): CapabilityManifest {
  return {
    profile: BRIDGE_PROFILE,
    generatedAt,
    hash: hashCapabilities(capabilities),
    capabilities: [...capabilities],
  }
}

/**
 * The P2 command catalogue is empty on purpose: native commands belong to the
 * kernel TUI, and the bridge does not yet invoke them. An empty catalogue with
 * a stable hash lets the handshake stay well-formed without promising
 * `/`-commands the bridge cannot run.
 */
export function buildCommandManifest(
  upstreamCommit: string,
  generatedAt: string = new Date().toISOString(),
): OperatorCommandManifest {
  return {
    generatedAt,
    upstreamCommit,
    hash: hashCommandManifest([]),
    commands: [],
    unclassifiedBuiltins: [],
  }
}

/** Hash of the canonical command list; the hello `commandManifestHash`. */
export function hashCommandManifest(commands: OperatorCommandManifest['commands']): string {
  return createHash('sha256').update(canonicalJson(commands)).digest('hex')
}
