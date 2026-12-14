import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  BotFailure,
  matches,
  parseBotFile,
  planRun,
  remember,
  renderBotFile,
  slug,
  type BotEvent,
} from '../src/index.js'

const FILE = [
  '---',
  'id: Triage Bot',
  'name: Triage',
  'purpose: keeps the issue queue honest',
  'triggers: [github.issue, slack.mention]',
  'labels: [bug, needs-repro]',
  'agent: codex',
  'baseBranch: tarness/main',
  'worktreeRoot: .worktrees/',
  '---',
  '',
  '## Soul',
  '',
  'You are terse and you always reproduce before fixing.',
  '',
  '## Memory',
  '',
  '- 2026-12-01 prefers a failing test first',
  '',
].join('\n')

const ISSUE: BotEvent = {
  kind: 'github.issue',
  id: 'TBDengTa/tarness#42',
  author: 'TBDengTa',
  title: 'Adder returns the difference',
  body: 'add(2, 3) gives -1',
  labels: ['bug'],
  repository: 'TBDengTa/tarness',
  url: 'https://github.com/TBDengTa/tarness/issues/42',
}

describe('parseBotFile', () => {
  it('reads the wiring, the soul and the memory', () => {
    const bot = parseBotFile(FILE)
    assert.equal(bot.id, 'triage-bot')
    assert.equal(bot.name, 'Triage')
    assert.deepEqual(bot.triggers, ['github.issue', 'slack.mention'])
    assert.deepEqual(bot.labels, ['bug', 'needs-repro'])
    assert.equal(bot.agent, 'codex')
    assert.equal(bot.baseBranch, 'tarness/main')
    assert.match(bot.soul, /Reproduce before fixing/i)
    assert.match(bot.memory, /failing test first/)
  })

  it('round-trips through renderBotFile', () => {
    const once = parseBotFile(FILE)
    const twice = parseBotFile(renderBotFile(once))
    assert.deepEqual(twice, once)
  })

  it('rejects a file without front matter', () => {
    assert.throws(() => parseBotFile('# just prose'), BotFailure)
  })

  it('rejects an unknown trigger', () => {
    assert.throws(
      () => parseBotFile(FILE.replace('[github.issue, slack.mention]', '[carrier.pigeon]')),
      BotFailure,
    )
  })

  it('rejects a missing required key', () => {
    assert.throws(() => parseBotFile(FILE.replace('name: Triage\n', '')), BotFailure)
  })
})

describe('matches', () => {
  const bot = parseBotFile(FILE)

  it('accepts a matching kind with a declared label', () => {
    assert.equal(matches(bot, ISSUE), true)
  })

  it('rejects a matching kind without the label', () => {
    assert.equal(matches(bot, { ...ISSUE, labels: ['question'] }), false)
  })

  it('treats missing labels as no consent', () => {
    const { labels: _dropped, ...withoutLabels } = ISSUE
    assert.equal(matches(bot, withoutLabels), false)
  })

  it('rejects an unsubscribed kind even with the label', () => {
    assert.equal(matches(bot, { ...ISSUE, kind: 'github.pull_request' }), false)
  })
})

describe('planRun', () => {
  const bot = parseBotFile(FILE)

  it('names a branch and a worktree from the event', () => {
    const plan = planRun(bot, ISSUE)
    assert.equal(plan.branch, 'bot/triage-bot/tbdengta-tarness-42')
    assert.equal(plan.worktreePath, '.worktrees/triage-bot/github-tbdengta-tarness-42')
  })

  it('carries the soul, the memory and the event into the prompt', () => {
    const prompt = planRun(bot, ISSUE).prompt
    assert.match(prompt, /^You are Triage, a bot that keeps the issue queue honest\./)
    assert.match(prompt, /failing test first/)
    assert.match(prompt, /Title: Adder returns the difference/)
    assert.match(prompt, /Link: https:\/\/github\.com\/TBDengTa\/tarness\/issues\/42/)
    assert.match(prompt, /Work on branch `bot\/triage-bot\/tbdengta-tarness-42`/)
  })

  it('refuses an event that does not match', () => {
    assert.throws(() => planRun(bot, { ...ISSUE, labels: [] }), BotFailure)
  })
})

describe('memory', () => {
  it('appends one dated line', () => {
    const bot = remember(parseBotFile(FILE), 'tests live beside sources', '2026-12-14T09:00:00Z')
    assert.match(bot.memory, /- 2026-12-14 tests live beside sources$/)
  })

  it('refuses an empty note', () => {
    assert.throws(() => remember(parseBotFile(FILE), '  ', '2026-12-14T09:00:00Z'), BotFailure)
  })
})

describe('slug', () => {
  it('keeps names branch-safe', () => {
    assert.equal(slug('TBDengTa/tarness#42'), 'tbdengta-tarness-42')
    assert.equal(slug('   '), 'task')
    assert.equal(slug('a'.repeat(80)).length, 48)
  })
})