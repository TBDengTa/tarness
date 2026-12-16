---
description: "Native harness driver: registers the host's built-in loop as a formal harness so routing can select, verify, and fall back to it."
kind: "package-reference"
---

# @tarness/dsh-harness-native

English | [中文](README.zh.md)

## Summary

The native loop is the host's own agent loop, not an external process. This package registers it in `ctx.harnesses` under the id `native` so routing sees the built-in path as an installed engine: a model routed to a missing engine falls back to `native` with `degradedFrom` recorded, and a model with no rule lands on `native` with `available: true`.

The driver starts no child and opens no session: `start()` rejects with `unsupported-capability`, because the host drives the native loop itself. Registering it changes nothing about how turns run.

## Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model experience](#model-experience)
- [Known limitations and deferred work](#known-limitations-and-deferred-work)

## Use this package

Mount the plugin so routing can resolve the native floor:

```ts
import * as nativeHarness from '@tarness/dsh-harness-native/src/plugin.ts'

// cordis.yml entry: harness-native
// inject: ['harnesses']
```

Or register the provider directly when composing a registry by hand:

```ts
import { NativeHarness } from '@tarness/dsh-harness-native'

ctx.harnesses.register(new NativeHarness())
```

### What registration changes

| Situation | Without native registered | With native registered |
|---|---|---|
| Model routed to a missing engine | `available: false`, no substitute | `available: false`, `effective: 'native'`, `degradedFrom` set |
| Model with no matching rule | `available: false` | `available: true`, `effective: 'native'` |
| `permission: 'ask'` start request | rejected when the engine declares `none` | rejected the same way (`permission: 'none'`) |

## Understand the implementation

### Design principles

- **Presence, not transport**: the driver exists so the routing table can name the built-in loop; it never spawns, never streams, and never holds a conversation.
- **Honest capabilities**: streaming, tool events, permission prompts, resume, usage, model override, and MCP are all `false`. A caller that treats `native` like a child process fails loudly instead of receiving an empty stream.
- **Zero behaviour change**: the loop bridge already sends every request routed to `native` to the native path; registering the id only gives that outcome a name.

### Source map

| File | Responsibility |
|---|---|
| [`src/native.ts`](src/native.ts) | `NativeHarness` provider and `NATIVE_HARNESS_ID` |
| [`src/plugin.ts`](src/plugin.ts) | Cordis plugin registering the provider |
| [`src/index.ts`](src/index.ts) | Library exports |

## Model Experience

### Native loop registration

#### What the model sees

Nothing from this package. `NativeHarness` registers an id in `ctx.harnesses` and never constructs a message, prompt, or tool declaration; the native loop it names builds its own requests elsewhere.

#### Token effect

None. No request is made, shortened, or lengthened by registering the driver.

#### KV Cache effect

None. The driver never touches a model request or its prefix.

## Known Limitations and Deferred Work

- **No direct execution through `start()`**: the native loop cannot be driven through the `HarnessSession` interface; a caller needing it must use the host's agent loop instead.
- **No resume or usage reporting**: the driver exposes no session state beyond its registry entry.
