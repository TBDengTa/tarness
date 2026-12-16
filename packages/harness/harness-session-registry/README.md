# @tarness/dsh-harness-session-registry

## Summary

Binds one conversation to the engine that serves its model and keeps that binding scoped to the session. An unchanged model reuses the live engine, an override-capable engine accepts a new model in place, and a different engine disposes the old one before starting the next. Concurrent binds for one session collapse into a single start, so a double click never spawns two engine processes. Exposed as `ctx.harnessSessions`.

## Model Experience

### Binding a conversation to an engine

#### What the model sees

Nothing. Engine selection is a host decision made from the model the user picked, so no tool schema, prompt section, or system text changes. The model in the engine session receives the turns the host forwards through `HarnessSession.send`.

#### Token effect

No direct effect. The registry forwards requests it is given and never rewrites prompt text, so the token count of a turn is whatever the engine itself builds.

#### KV Cache effect

Reuse is what protects the cache: a repeated `bind` with the same model returns the existing session instead of starting a new one, so the engine keeps its own prefix cache warm. A model change on an override-capable engine also keeps the process, at the cost of whatever the engine does internally when the model name changes.

## Known Limitations and Deferred Work

- The registry does not drive the main conversation loop. It owns bindings; wiring a binding into `packages/core/agent-loop` still needs an `Agent` implementation that reads `ctx.harnessSessions`.
- Releasing the last binding of a session is the caller's job. No session lifecycle event is subscribed here, because the session service owns that vocabulary.
- Cross-engine rebinds report `plan.mode: 'handoff'` but do not build the briefing. Pair the call with `@tarness/dsh-harness-handoff`.
