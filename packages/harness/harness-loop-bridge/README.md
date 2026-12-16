# @tarness/dsh-harness-loop-bridge

## Summary

Serves a conversation from the engine that owns its model by answering the `llm/stream` waterfall. When the route table resolves a model to a registered engine, the bridge binds the session to that engine, forwards only the newest user turn (the engine keeps its own history), and translates engine events into the chunk vocabulary the loop already consumes. Every other request falls through to `next()`, so loading the plugin cannot change native behaviour.

## Model Experience

### Running a turn inside an engine

#### What the model sees

Whatever the engine builds for itself. The bridge forwards the newest user turn as plain text through `HarnessSession.send` and never re-sends the loop's assembled history, so the engine's own system prompt, tool definitions, and compaction rules apply. The loop's tool list reaches the engine only through the engine's own configuration.

#### Token effect

Lower per turn than a native call, because only the newest user message crosses the boundary instead of the full derived history. The trade is paid once: on a rebound, the engine rebuilds its context from its own session state.

#### KV Cache effect

Neutral to positive. The engine keeps its own conversation and prefix cache across turns; the bridge never restarts it while the model is unchanged, so the engine's cache survives every step. A model change inside one engine reuses the process when the engine accepts overrides.

## Known Limitations and Deferred Work

- Engine tool calls are dropped rather than replayed. The engine executes its own tools; forwarding them would make the native loop run them a second time. Hosts that want to show the activity subscribe to the `harness/tool-activity` event, which carries session, engine, phase, and call identity.
- The bridge forwards text only. Images and file attachments in the newest user turn are not yet carried across.
- A request without `sessionId` always falls through, because bindings are per session and an unbound call has no engine to reuse.
- A rebuilt engine receives a briefing built from the loop's transcript, capped by the handoff budget. Turns that fall outside that budget are dropped rather than summarized.
- A reused engine gets no briefing at all, so a conversation that outlives the engine's own compaction window loses the oldest turns from the engine's point of view.