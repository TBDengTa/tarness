---
description: "Turn a model selection into the loop that owns the next turn: native, or an open engine session."
kind: "package-reference"
---

# @tarness/dsh-harness-dispatch

English | [中文](README.zh.md)

## Summary

Dispatch answers what to run next for a model the user picked. It asks routing where the model belongs, checks whether that engine is installed, then either reports that the native loop keeps the turn or opens the engine session and hands it back.

Nothing is cached: every `open` call re-reads the routing table, so a user who installs an engine mid-session gets it on the next dispatch. A start failure propagates instead of silently falling back.

## Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

```ts
import { HarnessDispatch } from '@tarness/dsh-harness-dispatch'

const dispatch = new HarnessDispatch(ctx)
const result = await dispatch.open({
  sessionId: 'session-1',
  cwd: '/workspace/project',
  provider: 'moonshot',
  model: 'kimi-k2',
  baseUrl: 'https://relay.example.com/v1',
  apiKey: process.env.MOONSHOT_API_KEY,
})

if (result.kind === 'native') {
  // the existing agent loop keeps the turn
} else {
  await result.session.send({ text: 'hello' })
}
```

`cwd` is optional: when omitted, dispatch reads the live session's working-directory projection, so engine sessions follow local worktree moves and a selected SSH environment (`workspace-root/change`) automatically instead of requiring a manual path.

### Outcomes

| Outcome | Meaning |
|---|---|
| `{ kind: 'native' }` | No engine process started; the native loop owns the turn |
| `{ kind: 'harness', session }` | Engine started; the caller owns the session and must dispose it |
| `degradedFrom` | The engine the model belonged to was not installed |

## Understand the implementation

### Design principles

- **One decision point**: routing decides, dispatch acts; neither re-implements the other.
- **Availability before startup**: a missing engine becomes a native turn rather than a registry error.
- **Caller owns the session**: dispatch never disposes what it opened, because the caller may reuse it for the whole conversation.

### Source map

| File | Responsibility |
|---|---|
| [`src/dispatch.ts`](src/dispatch.ts) | `HarnessDispatch.open`: resolve, check availability, start |
| [`src/types.ts`](src/types.ts) | Request and outcome vocabulary |

## Model Experience

### Opening the owning loop

#### What the model sees

Nothing added by dispatch. On the native branch no process exists; on the engine branch the engine supplies its own system prompt, and `DispatchRequest` carries no prompt text.

#### Token effect

None. Dispatch forwards `provider`, `model`, and `baseUrl` unchanged, so no request text is produced or altered here.

#### KV Cache effect

None within a turn. A dispatch that starts an engine begins a fresh engine-side cache, which is a property of process launch.

## Known Limitations and Deferred Work

- **No turn driving**: dispatch opens and returns; `send`, `cancel`, and `dispose` belong to the caller.
- **No session reuse**: every `open` starts a new engine session, so callers must keep the returned session rather than re-opening per turn.
- **No capability probe**: `canServe` evidence from `@tarness/dsh-harness-probe` is not consulted; a route whose endpoint cannot serve the engine still starts and fails at the first request.
- **No retry**: a start failure propagates on the first attempt.
