import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { copyBundledEnginesInto } from './vendor-desktop-engines.mjs'

it('pins every bundled engine and the node runtime in desktop-engines.json', () => {
  const config = JSON.parse(readFileSync(join(import.meta.dirname, 'desktop-engines.json'), 'utf8')) as {
    node: { version: string; license: string; source: string }
    engines: Record<string, { package: string; version: string; license: string; runtime: string }>
  }
  expect(config.node.version).toMatch(/^24\.\d+\.\d+$/u)
  expect(config.node.license).toBe('MIT')
  for (const id of ['codex', 'kimi', 'minimax']) {
    const engine = config.engines[id]
    expect(engine, `missing engine ${id}`).toBeDefined()
    expect(engine!.version).toMatch(/^\d+\.\d+\.\d+$/u)
    expect(engine!.package.startsWith('@')).toBe(true)
    expect(engine!.license.length).toBeGreaterThan(0)
    expect(['native', 'node']).toContain(engine!.runtime)
  }
  expect(config.engines.codex!.runtime).toBe('native')
  expect(config.engines.kimi!.runtime).toBe('node')
  expect(config.engines.minimax!.runtime).toBe('node')
})

it('copies only the current platform-arch bundle and requires a manifest', () => {
  const root = mkdtempSync(join(tmpdir(), 'tarness-engines-copy-'))
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true })
  })
  const sourceRoot = join(root, 'cache')
  const source = join(sourceRoot, 'win32-x64')
  mkdirSync(join(source, 'codex'), { recursive: true })
  writeFileSync(join(source, 'manifest.json'), JSON.stringify({ schemaVersion: 1, platform: 'win32', arch: 'x64', engines: {} }))
  writeFileSync(join(source, 'codex', 'entry.bin'), 'binary')
  const resourcesDir = join(root, 'resources')
  const destination = copyBundledEnginesInto({ sourceRoot, resourcesDir, platform: 'win32', arch: 'x64' })
  expect(destination).toBe(join(resourcesDir, 'engines', 'win32-x64'))
  expect(existsSync(join(destination, 'manifest.json'))).toBe(true)
  expect(readFileSync(join(destination, 'codex', 'entry.bin'), 'utf8')).toBe('binary')
  expect(existsSync(join(resourcesDir, 'engines', 'linux-x64'))).toBe(false)
  expect(() => copyBundledEnginesInto({ sourceRoot, resourcesDir, platform: 'linux', arch: 'x64' })).toThrow(/missing for linux-x64/u)
})
