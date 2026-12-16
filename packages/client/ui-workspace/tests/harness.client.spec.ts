import { describe, expect, it } from 'vitest'
import { harnessLabel } from '../src/client/harness.ts'

describe('harnessLabel', () => {
  it('keeps the product casing of the engines the router binds', () => {
    expect(harnessLabel('kimi')).toBe('Kimi')
    expect(harnessLabel('minimax')).toBe('MiniMax')
    expect(harnessLabel('codex')).toBe('Codex')
    expect(harnessLabel('claude')).toBe('Claude')
    expect(harnessLabel('opencode')).toBe('OpenCode')
  })

  it('shows a user-named harness id as written', () => {
    expect(harnessLabel('my-loop')).toBe('my-loop')
  })
})
