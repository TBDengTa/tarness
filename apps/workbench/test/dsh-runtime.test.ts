import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { DSH_RUNTIME_CAPABILITY_HASH, DSH_RUNTIME_COMMAND_MANIFEST_HASH, DSH_RUNTIME_IDENTITY } from '@tarness/dsh-runtime/identity'
import { resolveBundledDshRuntime } from '../src/dsh-runtime.js'

test('desktop resolves the bundled dsh runtime without an OMP runtime binary', async () => {
  const previousEntry = process.env.TARNESS_DSH_RUNTIME_ENTRY
  const previousNode = process.env.TARNESS_DSH_RUNTIME_NODE
  const script = fileURLToPath(new URL('../../../../packages/workbench/dsh-runtime/lib/main.js', import.meta.url))
  assert.ok(existsSync(script), 'dsh runtime main must be built before the workbench tests run')
  process.env.TARNESS_DSH_RUNTIME_ENTRY = script
  process.env.TARNESS_DSH_RUNTIME_NODE = process.execPath
  try {
    const runtime = resolveBundledDshRuntime({ platform: process.platform === 'win32' ? 'win32' : process.platform, arch: process.arch })
    assert.ok(runtime !== undefined, 'bundled dsh runtime must resolve')
    assert.equal(runtime.scriptPath, script)
    assert.equal(runtime.installed.manifest.runtimeVersion, DSH_RUNTIME_IDENTITY.runtimeVersion)
    assert.equal(runtime.installed.manifest.upstreamCommit, DSH_RUNTIME_IDENTITY.upstreamCommit)
    assert.equal(runtime.installed.manifest.capabilityHash, DSH_RUNTIME_CAPABILITY_HASH)
    assert.equal(runtime.installed.manifest.commandManifestHash, DSH_RUNTIME_COMMAND_MANIFEST_HASH)
    assert.equal(runtime.resolution.classification, 'managed')
    assert.equal(runtime.resolution.source, 'managed')
    assert.equal(runtime.resolution.runtimeVersion, DSH_RUNTIME_IDENTITY.runtimeVersion)
    const installed = await runtime.installerInstance.currentManifest()
    assert.equal(installed.entrypointPath, process.execPath)
    assert.equal(installed.manifest.runtimeVersion, DSH_RUNTIME_IDENTITY.runtimeVersion)
  } finally {
    if (previousEntry === undefined) delete process.env.TARNESS_DSH_RUNTIME_ENTRY
    else process.env.TARNESS_DSH_RUNTIME_ENTRY = previousEntry
    if (previousNode === undefined) delete process.env.TARNESS_DSH_RUNTIME_NODE
    else process.env.TARNESS_DSH_RUNTIME_NODE = previousNode
  }
})
