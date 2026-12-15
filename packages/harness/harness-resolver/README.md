---
description: "Model-to-harness resolution library: declares model ownership, resolves the harness a session should use, and plans switch timing."
kind: "package-reference"
---

# @tarness/dsh-harness-resolver

English | [娑擃厽鏋僝(README.zh.md)

## Summary

This package answers one question: **which engine should run the selected model?**

A session can bind to the native loop, an external CLI over ACP (Kimi, MiniMax, OpenCode), or a product protocol such as Codex app-server. `resolveHarness()` decides ownership via catalog, prefix rules, and session override; `planHarnessSwitch()` turns that into a switch plan: same-family changes swap the model parameter, cross-family changes wait for the turn boundary and carry a handoff summary.

It is pure: no I/O, no connections, no Cordis context.

## Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model experience](#model-experience)
- [Known limitations and deferred work](#known-limitations-and-deferred-work)


## Use this package

### Declare model ownership

```ts
import { resolveHarness } from '@tarness/dsh-harness-resolver'

const catalog = [
  { provider: 'moonshot', model: 'kimi-k2', harness: 'kimi' },
  { provider: 'relay', model: 'gpt-5-codex', harness: 'codex', aliases: ['codex'] },
]

resolveHarness({ provider: 'moonshot', model: 'kimi-k2' }, { catalog })
// { harness: 'kimi', reason: 'catalog' }
```

Resolution order:

| Priority | Source | Meaning |
|---|---|---|
| 1 | `sessionHarness` | Session-level manual override, for diagnosis and demos |
| 2 | `catalog` | Declared ownership, aliases included |
| 3 | `rules` | Provider name or model-name prefix |
| 4 | `fallback` | Defaults to `native`, so an engine always exists |

### Plan a switch

```ts
import { planHarnessSwitch } from '@tarness/dsh-harness-resolver'

planHarnessSwitch({ current: 'native', next: 'kimi', familyOf })
// { mode: 'handoff', at: 'turn-end', from: 'native', to: 'kimi' }
```

| Situation | mode | Boundary |
|---|---|---|
| First bind | `none` | immediate |
| Same harness | `none` | immediate |
| Same family, new model | `param-only` | next step |
| Crossing families | `handoff` | turn end |

`familyOf` is supplied by the caller: harnesses in one family share tool vocabulary and history format, so a model change only swaps a parameter; crossing families requires a handoff summary.


## Understand the implementation

### Design principles

- **Pure functions**: resolution has no side effects, so callers compare its answer with the bound harness on every step.
- **Ownership is declared by the model**: a new provider declares its harness inside its own plugin; the resolver never changes.
- **A switch is not a rebind**: resolution and switching are separate, so a running turn is never cut in half.

### Source map

| File | Responsibility |
|---|---|
| [`src/types.ts`](src/types.ts) | Vocabulary: `HarnessDescriptor`, `ModelHarnessEntry`, `ResolveRequest` |
| [`src/resolver.ts`](src/resolver.ts) | Three-layer resolution and `DEFAULT_HARNESS` |
| [`src/switch.ts`](src/switch.ts) | Switch mode and boundary decisions |
| [`src/index.ts`](src/index.ts) | Facade exports |


## Model Experience

### Model-to-harness resolution

#### What the model sees

Nothing. `resolveHarness()` runs on the host before a request exists; it selects the loop rather than writing into the prompt.

#### Token effect

None. The chosen loop owns its own accounting, which sits outside this package.

#### KV Cache effect

None. The package never assembles a request, so it cannot disturb a cache prefix.


## Known Limitations and Deferred Work

- **No availability check**: resolution answers "who should serve this", not whether the engine is installed or whether its endpoint speaks the required protocol; `harness-probe` owns that.
- **No session state**: the binding and switch record live in the session; this package returns decisions only.
- **Exact alias matching**: `aliases` must match exactly, so `gpt-5-codex-mini` is never mistaken for `gpt-5-codex`.
