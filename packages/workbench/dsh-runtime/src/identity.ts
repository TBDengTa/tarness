import { buildCapabilityManifest, buildCommandManifest } from '@tarness/bridge'
import type { KernelIdentity } from '@tarness/bridge'
import type { RuntimeInstallationManifest } from '@tarness/studio-protocol'

/** Runtime version reported by the bundled dsh runtime host. */
export const DSH_RUNTIME_VERSION = '0.2.3-alpha.4'
/** Upstream dsh package version. */
export const DSH_RUNTIME_UPSTREAM_VERSION = '0.2.3-alpha.4'
/** Stable upstream marker shared by hello and the synthetic installation manifest. */
export const DSH_RUNTIME_UPSTREAM_COMMIT = 'tarness-dsh'
/** Protocol patchset marker for the synthetic installation manifest. */
export const DSH_RUNTIME_PATCHSET_VERSION = 'tarness-dsh-v1'

/** Identity published in the studio hello handshake. */
export const DSH_RUNTIME_IDENTITY: KernelIdentity = {
  runtimeVersion: DSH_RUNTIME_VERSION,
  upstreamVersion: DSH_RUNTIME_UPSTREAM_VERSION,
  upstreamCommit: DSH_RUNTIME_UPSTREAM_COMMIT,
}

/** Hash of the bridge capability manifest published in hello. */
export const DSH_RUNTIME_CAPABILITY_HASH = buildCapabilityManifest().hash
/** Hash of the empty bridge command catalogue published in hello. */
export const DSH_RUNTIME_COMMAND_MANIFEST_HASH = buildCommandManifest(DSH_RUNTIME_UPSTREAM_COMMIT).hash

/** Build the installation manifest the desktop expects for its managed runtime. */
export function createDshRuntimeManifest(platform: string): RuntimeInstallationManifest {
  return {
    runtimeVersion: DSH_RUNTIME_VERSION,
    upstreamVersion: DSH_RUNTIME_UPSTREAM_VERSION,
    upstreamCommit: DSH_RUNTIME_UPSTREAM_COMMIT,
    patchsetVersion: DSH_RUNTIME_PATCHSET_VERSION,
    studioProtocol: { min: 1, max: 1 },
    profile: 'limited',
    capabilityHash: DSH_RUNTIME_CAPABILITY_HASH,
    commandManifestHash: DSH_RUNTIME_COMMAND_MANIFEST_HASH,
    platform,
    entrypoint: 'dsh-runtime',
    channel: 'stable',
  }
}
