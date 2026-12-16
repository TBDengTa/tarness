---
description: "Cross-engine handoff summaries: turn one conversation into the briefing another agent loop can continue from."
kind: "package-reference"
---

# @tarness/dsh-harness-handoff

English | [中文](README.zh.md)

## Summary

Crossing harness families is not a model swap: the receiving loop has never seen the conversation. This package turns what happened into a briefing the new engine can act on — endpoints, objective, and the newest part of the transcript, trimmed to a token budget from the end so the current request always survives.

Same-family switches produce no briefing at all, because those engines already share a history format.

## Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

```ts
import { planHandoff } from '@tarness/dsh-harness-handoff'

const plan = planHandoff({
  from: { harness: 'kimi', family: 'moonshot', model: 'kimi-k2' },
  to: { harness: 'claude', family: 'anthropic', model: 'claude-sonnet-4' },
  messages: conversation,
  objective: 'Ship the retry policy with tests',
  budget: 2000,
})

if (plan.required) engine.send({ text: plan.text })
```

### What the briefing contains

| Section | Content |
|---|---|
| Title | `# Handoff: <from> → <to>` |
| Endpoints | Harness, family, and model on both sides |
| Objective | The caller's goal, or "continue the task" |
| Conversation so far | Numbered transcript, oldest first |
| How to continue | Re-read files rather than trusting the summary |

## Understand the implementation

### Design principles

- **Trim from the end**: the newest message carries the live request, so the budget is spent backwards and the transcript is restored to chronological order afterwards.
- **Pure function**: no I/O, no model call, no clock — the same inputs always produce the same briefing, which makes it testable and cacheable.
- **Silence on same-family switches**: `required: false` keeps callers from paying for a briefing nobody needs.

### Source map

| File | Responsibility |
|---|---|
| [`src/handoff.ts`](src/handoff.ts) | `planHandoff`: preface, budget allocation, truncation |
| [`src/types.ts`](src/types.ts) | Endpoint, message, and plan vocabulary |

## Model Experience

### Briefing a new engine

#### What the model sees

One user-role briefing inserted ahead of the next request. It states both `harness` endpoints, the objective, and the retained transcript; it never claims to be the original conversation.

#### Token effect

Bounded by `budget`, defaulting to 2000 tokens. Trimming drops whole messages before it cuts text, so the estimate stays close to the real cost instead of thinning every message.

#### KV Cache effect

None. A briefing is sent once at the switch boundary, and the receiving engine's cache starts from whatever prefix that first request establishes.

## Known Limitations and Deferred Work

- **Truncation, not summarization**: the briefing selects and cuts text; it does not compress semantics, so a very long early decision can be lost when the budget is small.
- **Character-based estimation**: the default counter assumes four characters per token, which undercounts Chinese text and asks the caller to supply `countTokens` for accuracy.
- **No tool structure**: tool messages arrive as flat text, so call arguments and results lose their shape.
- **No file contents**: the briefing points at files rather than embedding them, leaving re-reads to the receiving engine.
