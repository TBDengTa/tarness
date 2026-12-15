/**
 * Enforce the license declaration of every repository-owned npm package.
 *
 * The rule is Apache-2.0 for our own code. It cannot be the rule for packages
 * that carry upstream code, because their licenses are not ours to change:
 * `vendor/*` is Cordis (BSD-3-Clause), `native/*` is the upstream node addon
 * workspace (BSD-3-Clause), and `@tarness/canvas` is a fork of
 * basketikun/infinite-canvas (MIT). Those keep their upstream license, and the
 * attribution lives in NOTICE and THIRD-PARTY-NOTICES.md.
 *
 * The first version of this gate matched `@tarness/dsh*` only, which is why the
 * eight `@tarness/*` packages we wrote ourselves kept declaring MIT while the
 * gate reported that everything declared Apache-2.0.
 *
 * @module scripts/verify-dsh-package-licenses
 */

import { globSync, readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')

/** Any package in the repository's own scope, prefixed or not. */
const REPO_PACKAGE_NAME = /^@tarness(?:\/|$)/

/** Directories holding upstream work, whose licenses are inherited rather than chosen. */
const UPSTREAM_ROOTS = ['vendor/', 'native/']

/**
 * Packages outside `vendor/` that still carry upstream code, mapped to the
 * license they must keep. A package listed here is exempt from Apache-2.0 and is
 * required to declare exactly the license shown.
 */
const INHERITED_LICENSES: ReadonlyMap<string, string> = new Map([
  // Fork of basketikun/infinite-canvas, MIT. See THIRD-PARTY-NOTICES.md §3.
  ['@tarness/canvas', 'MIT'],
])

/** Result of checking every package reachable through the root workspace list. */
export interface DshPackageLicenseReport {
  /** Number of repository-owned package manifests checked. */
  packageCount: number
  /** Repository-relative diagnostics for wrong or missing declarations. */
  failures: string[]
}

function readManifest(root: string, file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(resolve(root, file), 'utf8'))
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`verify-dsh-package-licenses: ${file} must contain a JSON object.`)
  }
  return parsed as Record<string, unknown>
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === 'string')
}

function workspaceManifestPaths(root: string): string[] {
  const rootManifest = readManifest(root, 'package.json')
  const workspaces = rootManifest.workspaces
  if (!isStringArray(workspaces)) {
    throw new Error('verify-dsh-package-licenses: package.json workspaces must be a string array.')
  }

  const files = new Set(['package.json'])
  for (const pattern of workspaces) {
    for (const file of globSync(`${pattern}/package.json`, { cwd: root })) {
      files.add(file)
    }
  }
  return [...files].sort()
}

function printable(value: unknown): string {
  return value === undefined ? 'undefined' : JSON.stringify(value)
}

/** The license a package must declare, or undefined when the gate does not own it. */
function requiredLicense(file: string, name: string): string | undefined {
  if (UPSTREAM_ROOTS.some(prefix => file.startsWith(prefix))) return undefined
  if (!REPO_PACKAGE_NAME.test(name)) return undefined
  return INHERITED_LICENSES.get(name) ?? 'Apache-2.0'
}

/**
 * Check every repository-owned npm package declared by the workspace.
 * @param root - absolute repository root containing the workspace package.json.
 * @returns the checked package count and every wrong or missing declaration.
 */
export function inspectDshPackageLicenses(root: string): DshPackageLicenseReport {
  let packageCount = 0
  const failures: string[] = []

  for (const file of workspaceManifestPaths(root)) {
    const manifest = readManifest(root, file)
    const name = manifest.name
    if (typeof name !== 'string') continue
    const relative = file.split(sep).join('/')
    const expected = requiredLicense(relative, name)
    if (expected === undefined) continue

    packageCount++
    if (manifest.license !== expected) {
      const reason = INHERITED_LICENSES.has(name) ? 'carries upstream code' : 'is our own code'
      failures.push(
        `${relative}: ${name} ${reason} and must declare "license": "${expected}"; found ${printable(manifest.license)}.`,
      )
    }
  }

  return { packageCount, failures }
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  const report = inspectDshPackageLicenses(ROOT)
  if (report.failures.length > 0) {
    process.stderr.write('verify-dsh-package-licenses: wrong license declarations found:\n')
    for (const failure of report.failures) process.stderr.write(`  ${failure}\n`)
    process.exitCode = 1
  } else {
    process.stdout.write(
      `verify-dsh-package-licenses: ${String(report.packageCount)} repository package(s) checked; all declare the expected license.\n`,
    )
  }
}