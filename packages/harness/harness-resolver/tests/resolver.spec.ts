import { describe, expect, it } from 'vitest'
import { DEFAULT_HARNESS, planHarnessSwitch, resolveHarness } from '../src/index.ts'
import type { HarnessDescriptor, ModelHarnessEntry } from '../src/index.ts'

const catalog: ModelHarnessEntry[] = [
  { provider: 'moonshot', model: 'kimi-k2', harness: 'kimi' },
  { provider: 'relay', model: 'gpt-5-codex', harness: 'codex', aliases: ['codex', 'gpt-5-codex-high'] },
  { provider: 'relay', model: 'MiniMax-M2', harness: 'minimax' },
]

const families: HarnessDescriptor[] = [
  { id: 'native', family: 'tarness' },
  { id: 'kimi', family: 'moonshot' },
  { id: 'codex', family: 'openai' },
  { id: 'minimax', family: 'minimax' },
]

const familyOf = (harness: string): string | undefined =>
  families.find(entry => entry.id === harness)?.family

describe('resolveHarness', () => {
  it('prefers the session override over everything else', () => {
    const resolution = resolveHarness(
      { provider: 'moonshot', model: 'kimi-k2', sessionHarness: 'native' },
      { catalog },
    )
    expect(resolution).toEqual({ harness: 'native', reason: 'override' })
  })

  it('ignores an empty override', () => {
    const resolution = resolveHarness(
      { provider: 'moonshot', model: 'kimi-k2', sessionHarness: '' },
      { catalog },
    )
    expect(resolution).toEqual({ harness: 'kimi', reason: 'catalog' })
  })

  it('matches a declared model', () => {
    expect(resolveHarness({ provider: 'moonshot', model: 'kimi-k2' }, { catalog }))
      .toEqual({ harness: 'kimi', reason: 'catalog' })
  })

  it('matches a declared alias', () => {
    expect(resolveHarness({ provider: 'relay', model: 'codex' }, { catalog }))
      .toEqual({ harness: 'codex', reason: 'catalog' })
  })

  it('does not match a model under a different provider', () => {
    expect(resolveHarness({ provider: 'official', model: 'kimi-k2' }, { catalog }))
      .toEqual({ harness: DEFAULT_HARNESS, reason: 'fallback' })
  })

  it('falls through to prefix rules in declaration order', () => {
    const rules = [
      { provider: 'moonshot', harness: 'kimi' },
      { modelPrefix: 'MiniMax-', harness: 'minimax' },
    ]
    expect(resolveHarness({ provider: 'moonshot', model: 'kimi-k2.5' }, { catalog, rules }))
      .toEqual({ harness: 'kimi', reason: 'rule' })
    expect(resolveHarness({ provider: 'relay', model: 'MiniMax-M3' }, { catalog, rules }))
      .toEqual({ harness: 'minimax', reason: 'rule' })
  })

  it('reports fallback when nothing declares the model', () => {
    expect(resolveHarness({ provider: 'acme', model: 'unknown' }, { catalog }))
      .toEqual({ harness: DEFAULT_HARNESS, reason: 'fallback' })
  })

  it('honours a custom fallback', () => {
    expect(resolveHarness({ provider: 'acme', model: 'unknown' }, { fallback: 'opencode' }))
      .toEqual({ harness: 'opencode', reason: 'fallback' })
  })
})

describe('planHarnessSwitch', () => {
  it('binds immediately before the first harness exists', () => {
    expect(planHarnessSwitch({ next: 'kimi', familyOf }))
      .toEqual({ mode: 'none', at: 'immediate', to: 'kimi' })
  })

  it('does nothing when the harness is unchanged', () => {
    expect(planHarnessSwitch({ current: 'kimi', next: 'kimi', familyOf }))
      .toEqual({ mode: 'none', at: 'immediate', from: 'kimi', to: 'kimi' })
  })

  it('keeps history when only the model version changes', () => {
    expect(planHarnessSwitch({ current: 'kimi', next: 'kimi', familyOf }))
      .toMatchObject({ mode: 'none', at: 'immediate' })
    const sibling: HarnessDescriptor[] = [
      { id: 'kimi', family: 'moonshot' },
      { id: 'kimi-legacy', family: 'moonshot' },
    ]
    const siblingFamily = (harness: string): string | undefined =>
      sibling.find(entry => entry.id === harness)?.family
    expect(planHarnessSwitch({ current: 'kimi', next: 'kimi-legacy', familyOf: siblingFamily }))
      .toEqual({ mode: 'param-only', at: 'next-step', from: 'kimi', to: 'kimi-legacy' })
  })

  it('waits for the turn boundary when crossing families', () => {
    expect(planHarnessSwitch({ current: 'native', next: 'kimi', familyOf }))
      .toEqual({ mode: 'handoff', at: 'turn-end', from: 'native', to: 'kimi' })
  })

  it('treats an unregistered current harness as a family crossing', () => {
    expect(planHarnessSwitch({ current: 'ghost', next: 'kimi', familyOf }))
      .toEqual({ mode: 'handoff', at: 'turn-end', from: 'ghost', to: 'kimi' })
  })
})
