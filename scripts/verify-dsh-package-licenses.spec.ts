import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectDshPackageLicenses } from './verify-dsh-package-licenses.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function writeManifest(root: string, file: string, manifest: Record<string, unknown>): void {
  const path = join(root, file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`)
}

function createWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-package-licenses-'))
  roots.push(root)
  writeManifest(root, 'package.json', {
    name: '@tarness/dsh-root',
    license: 'Apache-2.0',
    workspaces: ['apps/*', 'packages/*/*', 'vendor/*', 'native/*'],
  })
  return root
}

describe('repository package license gate', () => {
  it('requires Apache-2.0 of every own package, prefixed or not, and ignores upstream roots', () => {
    const root = createWorkspace()
    writeManifest(root, 'apps/cli/package.json', { name: '@tarness/dsh', license: 'Apache-2.0' })
    writeManifest(root, 'packages/workbench/git/package.json', { name: '@tarness/git', license: 'MIT' })
    writeManifest(root, 'packages/core/agent/package.json', { name: '@tarness/dsh-agent' })
    writeManifest(root, 'vendor/cordis/package.json', { name: '@tarness/cordis', license: 'BSD-3-Clause' })
    writeManifest(root, 'native/system/package.json', { name: '@tarness/node-addon-system-workspace', license: 'BSD-3-Clause' })

    expect(inspectDshPackageLicenses(root)).toEqual({
      packageCount: 4,
      failures: [
        'packages/core/agent/package.json: @tarness/dsh-agent is our own code and must declare "license": "Apache-2.0"; found undefined.',
        'packages/workbench/git/package.json: @tarness/git is our own code and must declare "license": "Apache-2.0"; found "MIT".',
      ],
    })
  })

  it('keeps the upstream license of a package that carries upstream code', () => {
    const root = createWorkspace()
    writeManifest(root, 'packages/canvas/canvas/package.json', { name: '@tarness/canvas', license: 'MIT' })

    expect(inspectDshPackageLicenses(root)).toEqual({ packageCount: 2, failures: [] })
  })

  it('rejects a package carrying upstream code that switched to Apache-2.0', () => {
    const root = createWorkspace()
    writeManifest(root, 'packages/canvas/canvas/package.json', { name: '@tarness/canvas', license: 'Apache-2.0' })

    expect(inspectDshPackageLicenses(root).failures).toEqual([
      'packages/canvas/canvas/package.json: @tarness/canvas carries upstream code and must declare "license": "MIT"; found "Apache-2.0".',
    ])
  })

  it('ignores a package outside the repository scope', () => {
    const root = createWorkspace()
    writeManifest(root, 'apps/other/package.json', { name: '@someone/else', license: 'MIT' })

    expect(inspectDshPackageLicenses(root)).toEqual({ packageCount: 1, failures: [] })
  })
})