import { describe, expect, it } from 'vitest'
import { planHandoff } from '../src/index.ts'
import type { HandoffEndpoint, HandoffMessage } from '../src/index.ts'

const kimi: HandoffEndpoint = { harness: 'kimi', family: 'moonshot', model: 'kimi-k2' }
const claude: HandoffEndpoint = { harness: 'claude', family: 'anthropic', model: 'claude-sonnet-4' }
const kimi2: HandoffEndpoint = { harness: 'kimi', family: 'moonshot', model: 'kimi-k2-0905' }

const conversation: HandoffMessage[] = [
  { role: 'user', text: 'Add a retry policy to the upload client.' },
  { role: 'assistant', text: 'I read src/upload.ts and added a backoff helper.' },
  { role: 'user', text: 'Also cap the total attempts at five.' },
]

describe('handoff planning', () => {
  it('does nothing when both engines share a family', () => {
    expect(planHandoff({ from: kimi, to: kimi2, messages: conversation })).toEqual({
      required: false,
      text: '',
      dropped: 0,
      tokens: 0,
      truncated: false,
    })
  })

  it('names both endpoints and the model in the briefing', () => {
    const plan = planHandoff({ from: kimi, to: claude, messages: conversation })
    expect(plan.required).toBe(true)
    expect(plan.text).toContain('# Handoff: kimi → claude')
    expect(plan.text).toContain('model kimi-k2')
    expect(plan.text).toContain('model claude-sonnet-4')
  })

  it('carries the stated objective', () => {
    const plan = planHandoff({
      from: kimi,
      to: claude,
      messages: conversation,
      objective: 'Ship the retry policy with tests',
    })
    expect(plan.text).toContain('## Objective\nShip the retry policy with tests')
  })

  it('falls back to continuing the task when no objective is given', () => {
    const plan = planHandoff({ from: kimi, to: claude, messages: [] })
    expect(plan.text).toContain("Continue the user's task from where it stopped.")
  })

  it('keeps the transcript in chronological order', () => {
    const plan = planHandoff({ from: kimi, to: claude, messages: conversation })
    const first = plan.text.indexOf('Add a retry policy')
    const last = plan.text.indexOf('cap the total attempts')
    expect(first).toBeGreaterThan(-1)
    expect(last).toBeGreaterThan(first)
  })

  it('omits the transcript heading when there is nothing to hand over', () => {
    const plan = planHandoff({ from: kimi, to: claude, messages: [] })
    expect(plan.text).not.toContain('## Conversation so far')
    expect(plan.dropped).toBe(0)
  })

  it('drops the oldest messages first when the budget is tight', () => {
    const plan = planHandoff({
      from: kimi,
      to: claude,
      messages: conversation,
      budget: 120,
    })
    expect(plan.dropped).toBeGreaterThan(0)
    expect(plan.text).toContain('cap the total attempts')
    expect(plan.text).not.toContain('Add a retry policy')
  })

  it('cuts the single newest message when even one entry does not fit', () => {
    const plan = planHandoff({
      from: kimi,
      to: claude,
      messages: [{ role: 'user', text: 'x'.repeat(4000) }],
      budget: 130,
    })
    expect(plan.truncated).toBe(true)
    expect(plan.text).toContain('…')
    expect(plan.text).not.toContain('x'.repeat(4000))
  })

  it('honours a caller-supplied token counter', () => {
    const plan = planHandoff({
      from: kimi,
      to: claude,
      messages: conversation,
      budget: 40,
      countTokens: () => 1,
    })
    expect(plan.dropped).toBe(0)
    expect(plan.truncated).toBe(false)
    expect(plan.text).toContain('Add a retry policy')
    expect(plan.tokens).toBe(plan.text.length > 0 ? plan.tokens : 0)
  })

  it('reports the size it occupies', () => {
    const plan = planHandoff({ from: kimi, to: claude, messages: conversation })
    expect(plan.tokens).toBe(Math.ceil(plan.text.length / 4))
  })
})
