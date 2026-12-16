/**
 * Desktop bundle manifest validation and safe path resolution.
 *
 * @module @tarness/dsh-harness-runtime/manifest
 */

import { isAbsolute, relative, resolve } from 'node:path'
import type { BundledEngineEntry, BundledEngineManifest } from './types.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`bundled engine manifest: ${label} must be a non-empty string`)
  }
  return value
}

function parseEntry(value: unknown, engine: string): BundledEngineEntry {
  if (!isRecord(value)) throw new Error(`bundled engine manifest: engine "${engine}" must be an object`)
  const runtime = value.runtime
  if (runtime !== undefined && runtime !== 'native' && runtime !== 'node') {
    throw new Error(`bundled engine manifest: engine "${engine}" has invalid runtime`)
  }
  const source = value.source
  if (source !== undefined && typeof source !== 'string') {
    throw new Error(`bundled engine manifest: engine "${engine}" source must be a string`)
  }
  const entry: BundledEngineEntry = {
    version: nonEmptyString(value.version, `engines.${engine}.version`),
    license: nonEmptyString(value.license, `engines.${engine}.license`),
    entry: nonEmptyString(value.entry, `engines.${engine}.entry`),
    ...runtime === undefined ? {} : { runtime },
    ...source === undefined ? {} : { source },
  }
  return entry
}

/**
 * Parse and validate one bundle manifest.
 * @param text - raw JSON contents of `manifest.json`.
 * @param expected - platform and architecture the current host requires.
 * @returns the validated manifest.
 */
export function parseBundledEngineManifest(
  text: string,
  expected: { platform: string; arch: string },
): BundledEngineManifest {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error('bundled engine manifest: invalid JSON')
  }
  if (!isRecord(value)) throw new Error('bundled engine manifest: root must be an object')
  if (value.schemaVersion !== 1) throw new Error('bundled engine manifest: unsupported schemaVersion')
  const platform = nonEmptyString(value.platform, 'platform')
  const arch = nonEmptyString(value.arch, 'arch')
  if (platform !== expected.platform || arch !== expected.arch) {
    throw new Error(`bundled engine manifest: built for ${platform}-${arch}, host is ${expected.platform}-${expected.arch}`)
  }
  const node = value.node
  if (node !== undefined && typeof node !== 'string') {
    throw new Error('bundled engine manifest: node must be a string')
  }
  if (!isRecord(value.engines)) throw new Error('bundled engine manifest: engines must be an object')
  const engines: Record<string, BundledEngineEntry> = {}
  for (const [engine, entry] of Object.entries(value.engines)) {
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(engine)) {
      throw new Error(`bundled engine manifest: invalid engine id "${engine}"`)
    }
    engines[engine] = parseEntry(entry, engine)
  }
  return {
    schemaVersion: 1,
    platform,
    arch,
    engines,
    ...node === undefined || node.length === 0 ? {} : { node },
  }
}

/**
 * Resolve a relative path inside one engine directory, refusing escapes.
 * @param engineDir - absolute engine directory.
 * @param entry - relative entry path from the manifest.
 * @returns absolute path guaranteed to stay inside `engineDir`.
 */
export function safeEngineEntryPath(engineDir: string, entry: string): string {
  if (isAbsolute(entry) || /^[A-Za-z]:/u.test(entry) || entry.includes('\\')) {
    throw new Error(`bundled engine manifest: entry "${entry}" must be a relative POSIX path`)
  }
  const normalized = entry.split('/')
  if (normalized.some(part => part === '' || part === '.' || part === '..')) {
    throw new Error(`bundled engine manifest: entry "${entry}" contains an unsafe segment`)
  }
  const root = resolve(engineDir)
  const target = resolve(root, ...normalized)
  const rel = relative(root, target)
  if (rel.length === 0 || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`bundled engine manifest: entry "${entry}" escapes its engine directory`)
  }
  return target
}
