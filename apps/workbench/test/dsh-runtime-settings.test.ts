import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  DSH_RUNTIME_SETTING_KEYS,
  DshRuntimeSettingsStore,
  RUNTIME_SETTINGS_FILE,
  RUNTIME_SETTINGS_PATCH_FILE,
  writeRuntimeSettingsPatch,
} from '@tarness/dsh-runtime/runtime-settings'

test('dsh runtime exposes the model service settings with schema defaults', async () => {
  const dshHome = mkdtempSync(join(tmpdir(), 'tarness-settings-'))
  try {
    const store = new DshRuntimeSettingsStore(dshHome)
    const snapshot = store.snapshot()
    assert.equal(Object.keys(snapshot.values).length, DSH_RUNTIME_SETTING_KEYS.length)
    assert.equal(snapshot.values['retry.enabled'], true)
    assert.equal(snapshot.values['retry.maxRetries'], 10)
    assert.equal(snapshot.values['model.toolCallLoopGuard.enabled'], true)
    assert.equal(snapshot.values['model.toolCallLoopGuard.threshold'], 5)
    assert.equal(snapshot.values['providers.cacheWarming'], 'idle')
    assert.equal(snapshot.values['tier.openai'], 'none')
    assert.equal(snapshot.values['tier.anthropic'], 'none')
    assert.equal(snapshot.values['tier.google'], 'none')
    assert.deepEqual(snapshot.activation.restartRequired, [])
    assert.equal(snapshot.activation.sources?.['retry.enabled'], 'global')

    const set = await store.set({ key: 'retry.maxRetries', value: 4, persist: true })
    assert.equal(set.persisted, true)
    assert.equal(set.value, 4)
    assert.equal(set.restartRequired, true)
    assert.deepEqual(store.snapshot().activation.restartRequired, ['retry.maxRetries'] as never)
    assert.equal(store.get({ keys: ['retry.maxRetries'] }).values['retry.maxRetries'], 4)
    assert.equal(store.get().values['retry.enabled'], true)

    // Persisted values reload for the next runtime launch.
    const reloaded = new DshRuntimeSettingsStore(dshHome)
    assert.equal(reloaded.get().values['retry.maxRetries'], 4)
    assert.deepEqual(reloaded.activation().restartRequired, [])

    await assert.rejects(() => store.set({ key: 'tier.openai', value: 'not-a-tier', persist: false }))
    await assert.rejects(() => store.set({ key: 'unknown.key', value: true, persist: false }))
    await assert.rejects(() => store.set({ key: 'retry.enabled', value: 'yes', persist: false }))
  } finally {
    rmSync(dshHome, { recursive: true, force: true })
  }
})

test('dsh runtime normalizes the remember approval mode to review', async () => {
  const dshHome = mkdtempSync(join(tmpdir(), 'tarness-settings-'))
  try {
    const store = new DshRuntimeSettingsStore(dshHome)
    assert.equal(store.approvalModeValue(), 'always-ask')

    // Remember has no kernel grant cache, so it collapses onto one-shot Review.
    assert.equal(await store.setApprovalMode('always-ask-cached', true), 'always-ask')
    assert.equal(store.approvalModeValue(), 'always-ask')
    assert.equal(JSON.parse(readFileSync(join(dshHome, RUNTIME_SETTINGS_FILE), 'utf8')).approvalMode, 'always-ask')

    // A legacy profile that persisted Remember reloads as Review too.
    writeFileSync(join(dshHome, RUNTIME_SETTINGS_FILE), JSON.stringify({ approvalMode: 'always-ask-cached' }))
    const reloaded = new DshRuntimeSettingsStore(dshHome)
    assert.equal(reloaded.approvalModeValue(), 'always-ask')

    assert.equal(await store.setApprovalMode('yolo', true), 'yolo')
    assert.equal(store.approvalModeValue(), 'yolo')
    await assert.rejects(() => store.setApprovalMode('nope' as never, false))
  } finally {
    rmSync(dshHome, { recursive: true, force: true })
  }
})

test('runtime settings patch maps retry and tool-call loop guard onto kernel rows', async () => {
  const dshHome = mkdtempSync(join(tmpdir(), 'tarness-settings-'))
  try {
    const store = new DshRuntimeSettingsStore(dshHome)
    await store.set({ key: 'retry.maxRetries', value: 7, persist: true })
    await store.set({ key: 'model.toolCallLoopGuard.threshold', value: 4, persist: true })
    await store.set({ key: 'tier.openai', value: 'priority', persist: true })
    const patchPath = await writeRuntimeSettingsPatch(dshHome, store)
    assert.equal(patchPath, join(dshHome, RUNTIME_SETTINGS_PATCH_FILE))
    const yaml = readFileSync(patchPath, 'utf8')
    assert.match(yaml, /- id: llm-deepseek[\s\S]*retryPolicy:[\s\S]*maxRetries: 7/u)
    assert.match(yaml, /- id: repeat-tool-reminder[\s\S]*thresholds: \[4\]/u)
    // Non-mapped settings are still persisted for the settings page.
    assert.equal(JSON.parse(readFileSync(join(dshHome, RUNTIME_SETTINGS_FILE), 'utf8')).values['tier.openai'], 'priority')

    await store.set({ key: 'retry.enabled', value: false, persist: true })
    await store.set({ key: 'model.toolCallLoopGuard.enabled', value: false, persist: true })
    await writeRuntimeSettingsPatch(dshHome, store)
    const disabledYaml = readFileSync(patchPath, 'utf8')
    assert.match(disabledYaml, /maxRetries: 0/u)
    assert.match(disabledYaml, /- id: repeat-tool-reminder\n  disabled: true/u)
  } finally {
    rmSync(dshHome, { recursive: true, force: true })
  }
})
