---
description: "Model-to-harness routing: resolves a selected model to its engine and degrades to a registered substitute when that engine is absent."
kind: "package-reference"
---

# @tarness/dsh-harness-routes

English | [中文](README.zh.md)

## Summary

This package answers one question per step: which agent loop should serve the model the user selected. Declarations come first, then configured rules, then the built-in brand rules — `kimi-*` and `moonshot` to the Kimi engine, `claude-*` to Claude, `gpt-5-codex` to Codex, and a generic compatible model to the native loop.

The answer carries availability: when the selected engine is not installed, `effective` names the registered substitute, so a session opens instead of failing.

## Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

The service installs as `ctx.harnessRoutes` and reads `ctx.harnesses` for availability.

```ts
import { Context } from '@tarness/cordis'
import { HarnessRoutes } from '@tarness/dsh-harness-routes'

const routes = new HarnessRoutes(ctx, {
  fallback: 'native',
  rules: [{ modelPrefix: 'kimi', harness: 'kimi' }],
})

const decision = routes.resolve({ provider: 'relay', model: 'kimi-k2' })
// { harness: 'kimi', reason: 'rule', available: true, effective: 'kimi' }
```

### Declaring a model the rules cannot guess

```ts
routes.register({ provider: 'relay', model: 'k2-turbo', harness: 'kimi', aliases: ['k2'] })
```

### Reading the table

| Call | Answer |
|---|---|
| `resolve(request)` | selected harness, deciding layer, availability, and the harness to start |
| `candidates()` | every harness the table can produce |
| `describe()` | declarations, expanded rules, and the fallback |

## Understand the implementation

### Design principles

- **Model before route**: a branded model id decides on its own, so one relay serving several vendors still routes each model correctly.
- **Degrade, never fail**: resolution always answers; availability is a field, not an exception.
- **Spelling tolerance at the edge**: a rule with uppercase letters is paired with its lowercase twin before matching, because gateways publish `MiniMax-M2` and `minimax-m2` alike.

### Source map

| File | Responsibility |
|---|---|
| [`src/routes.ts`](src/routes.ts) | `HarnessRoutes`: declarations, rules, resolution, availability |
| [`src/defaults.ts`](src/defaults.ts) | Built-in model-prefix and provider-route rules |
| [`src/types.ts`](src/types.ts) | Decision, options, and snapshot vocabulary |

## Model Experience

### Routing a selection

#### What the model sees

Nothing. `resolve` decides which loop receives the conversation; the prompt, tools, and history are untouched by this package.

#### Token effect

None per turn. Resolution is a pure in-memory lookup with no serialized output.

#### KV Cache effect

None within a session. Routing never rewrites the request prefix, so a session that stays on one harness keeps its cache.

## Known Limitations and Deferred Work

- **No capability consultation**: routing reads registration only, so an engine registered without `toolEvents` is still selected for a tool-heavy session; callers check capabilities before starting.
- **Prefixes only**: matching is `startsWith` plus exact provider names, with no glob or regex rules.
- **No probing**: a route whose endpoint cannot serve the engine is routed anyway; `@tarness/dsh-harness-probe` holds that decision.
- **Uppercase variants beyond two spellings** are not generated; a gateway publishing `MINIMAX-M2` needs an explicit rule.