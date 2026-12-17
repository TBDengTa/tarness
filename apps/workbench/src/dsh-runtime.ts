/**
 * Locate the bundled dsh runtime host inside the desktop app.
 *
 * The desktop no longer downloads or launches the OMP runtime binary. Instead
 * it spawns the bundled Node 24 executable with `@tarness/dsh-runtime`, which
 * serves the same studio bridge over the dsh SDK kernel.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { BundledEngineReadModel, BundledRuntimeReadModel } from '@tarness/client-contract'
import { fileURLToPath } from 'node:url'
import { createDshRuntimeManifest, DSH_RUNTIME_IDENTITY } from '@tarness/dsh-runtime/identity'
import type { InstalledRuntimeManifest } from '@tarness/runtime-installer'
import { STUDIO_PROTOCOL_VERSION } from '@tarness/studio-protocol'
import type { RuntimeResolution } from '@tarness/studio-host'

export interface BundledDshRuntime {
  /** Node executable used to spawn the runtime host (bundled Node 24 when present). */
  readonly nodeExecutable: string
  /** Absolute path to `@tarness/dsh-runtime`'s main module. */
  readonly scriptPath: string
  /** Installation manifest the desktop consumes as its managed runtime record. */
  readonly installed: InstalledRuntimeManifest
  /** Managed runtime resolution synthesized for the bridge hello checks. */
  readonly resolution: RuntimeResolution
  /** Installer-like lookup consumed by the runtime session worker. */
  readonly installerInstance: { currentManifest(): Promise<InstalledRuntimeManifest> }
  /** Root holding the bundled agent engines for this process. */
  readonly enginesRoot: string | undefined
  /** Public, path-free identity shown by Environment and Diagnostics pages. */
  readonly bundledRuntime: BundledRuntimeReadModel
}

const BUNDLED_ENGINE_NAMES = ['codex', 'kimi', 'minimax'] as const

function readBundledRuntimeIdentity(
  enginesRoot: string | undefined,
  platform: string,
  arch: string,
  fallbackNodeVersion: string,
): BundledRuntimeReadModel {
  let nodeVersion = fallbackNodeVersion
  const manifestEngines = new Map<string, string>()
  if (enginesRoot !== undefined) {
    try {
      const raw = JSON.parse(readFileSync(join(enginesRoot, `${platform}-${arch}`, 'manifest.json'), 'utf8')) as {
        nodeVersion?: unknown
        engines?: Record<string, { version?: unknown }>
      }
      if (typeof raw.nodeVersion === 'string' && raw.nodeVersion.length > 0) nodeVersion = raw.nodeVersion
      if (raw.engines !== null && typeof raw.engines === 'object') {
        for (const [name, value] of Object.entries(raw.engines)) {
          if (typeof value?.version === 'string') manifestEngines.set(name, value.version)
        }
      }
    } catch {
      // A missing or malformed engine manifest still leaves the bundled runtime identity usable.
    }
  }
  const extraNames = [...manifestEngines.keys()].filter(name => !(BUNDLED_ENGINE_NAMES as readonly string[]).includes(name))
  const engines: BundledEngineReadModel[] = [...BUNDLED_ENGINE_NAMES, ...extraNames].map(name => ({
    name,
    version: manifestEngines.get(name) ?? 'bundled',
    available: manifestEngines.has(name),
  }))
  return {
    kind: 'dsh',
    label: '内置 dsh Runtime',
    runtimeVersion: DSH_RUNTIME_IDENTITY.runtimeVersion,
    upstreamVersion: DSH_RUNTIME_IDENTITY.upstreamVersion,
    upstreamCommit: DSH_RUNTIME_IDENTITY.upstreamCommit,
    nodeVersion,
    profile: 'sdk',
    engines,
  }
}

function existingFile(candidates: readonly string[]): string | undefined {
  for (const candidate of candidates) {
    if (candidate.length > 0 && existsSync(candidate)) return resolve(candidate)
  }
  return undefined
}

function nodeBinaryName(): string {
  return process.platform === 'win32' ? 'node.exe' : 'node'
}

function repositoryDshRuntimeCandidates(here: string): string[] {
  return [
    join(here, '../../node_modules/@tarness/dsh-runtime/lib/main.js'),
    join(here, '../../../../packages/workbench/dsh-runtime/lib/main.js'),
    join(here, '../../../node_modules/@tarness/dsh-runtime/lib/main.js'),
  ]
}

function bundledNodeCandidates(here: string, platform: string, arch: string): string[] {
  const name = nodeBinaryName()
  const platformDir = `${platform}-${arch}`
  const candidates: string[] = []
  const configuredNode = process.env.TARNESS_DSH_RUNTIME_NODE
  if (configuredNode !== undefined && configuredNode.length > 0) candidates.push(configuredNode)
  const configuredEnginesRoot = process.env.TARNESS_BUNDLED_ENGINES_ROOT
  if (configuredEnginesRoot !== undefined && configuredEnginesRoot.length > 0) {
    candidates.push(join(configuredEnginesRoot, platformDir, 'node', name))
  }
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (typeof resources === 'string' && resources.length > 0) {
    candidates.push(join(resources, 'engines', platformDir, 'node', name))
  }
  candidates.push(join(here, '../../../../.cache/desktop-engines', platformDir, 'node', name))
  candidates.push(join(here, '../../../.cache/desktop-engines', platformDir, 'node', name))
  return candidates
}

function enginesRootFor(here: string, platform: string, arch: string): string | undefined {
  const configured = process.env.TARNESS_BUNDLED_ENGINES_ROOT
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const candidates = [
    ...(configured !== undefined && configured.length > 0 ? [configured] : []),
    ...(typeof resources === 'string' && resources.length > 0 ? [join(resources, 'engines')] : []),
    join(here, '../../../../.cache/desktop-engines'),
    join(here, '../../../.cache/desktop-engines'),
  ]
  for (const root of candidates) {
    if (existsSync(join(root, `${platform}-${arch}`, 'manifest.json'))) return resolve(root)
  }
  return undefined
}

/**
 * Resolve the bundled dsh runtime host, or `undefined` when this checkout /
 * package does not ship one.
 */
export function resolveBundledDshRuntime(input: {
  readonly platform: string
  readonly arch: string
}): BundledDshRuntime | undefined {
  const here = dirname(fileURLToPath(import.meta.url))
  const configuredScript = process.env.TARNESS_DSH_RUNTIME_ENTRY
  const scriptPath = existingFile([
    ...(configuredScript !== undefined && configuredScript.length > 0 ? [configuredScript] : []),
    ...repositoryDshRuntimeCandidates(here),
  ])
  if (scriptPath === undefined) return undefined

  const nodeExecutable = existingFile(bundledNodeCandidates(here, input.platform, input.arch)) ?? process.execPath
  const platformTag = `${input.platform}-${input.arch}`
  const manifest = createDshRuntimeManifest(platformTag)
  const installed: InstalledRuntimeManifest = {
    record: {
      runtimeVersion: manifest.runtimeVersion,
      activatedAt: new Date(0).toISOString(),
    },
    manifest,
    entrypointPath: nodeExecutable,
  }
  const resolution: RuntimeResolution = {
    classification: 'managed',
    source: 'managed',
    executableIdentity: `tarness-dsh-runtime:${DSH_RUNTIME_IDENTITY.runtimeVersion}`,
    runtimeVersion: manifest.runtimeVersion,
    upstreamVersion: manifest.upstreamVersion,
    upstreamCommit: manifest.upstreamCommit,
    selectedProtocolVersion: STUDIO_PROTOCOL_VERSION,
    capabilityHash: manifest.capabilityHash,
    commandManifestHash: manifest.commandManifestHash,
    missingCapabilities: [],
    warnings: [],
    profile: manifest.profile,
    commandManifestVerified: true,
    smokeStatus: 'skipped',
    shutdownStatus: 'skipped',
  }
  const enginesRoot = enginesRootFor(here, input.platform, input.arch)
  return {
    nodeExecutable,
    scriptPath,
    installed,
    resolution,
    installerInstance: {
      currentManifest: async () => installed,
    },
    enginesRoot,
    bundledRuntime: readBundledRuntimeIdentity(enginesRoot, input.platform, input.arch, process.versions.node),
  }
}
