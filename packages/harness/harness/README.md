---
description: "Harness capability seam: a named-provider registry that publishes agent engines, validates their declared capabilities, and starts sessions that stream normalized events."
kind: "package-reference"
---

# @tarness/dsh-harness

English | [涓枃](README.zh.md)

## Summary

The harness seam defines what an engine is and how one is published. Providers register under a stable id, declare capabilities, and return a session that streams normalized events. `ctx.harnesses` resolves them by name and validates every request against the declared flags before starting, so a refusal lands at the registry boundary instead of mid-turn.

Concrete engines 鈥?native loop, ACP CLIs, Codex app-server 鈥?live in their own packages and never change this contract.

## Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)


## Use this package

### Register an engine

```ts
import type { HarnessProvider } from '@tarness/dsh-harness'

const kimi: HarnessProvider = {
  id: 'kimi',
  family: 'moonshot',
  capabilities: {
    streaming: true,
    toolEvents: true,
    permission: 'interactive',
    resume: true,
    usage: true,
    modelOverride: true,
    mcp: true,
  },
  async start(request) {
    return kimiAcpSession(request)
  },
}

const dispose = ctx.harnesses.register(kimi)
```

### Start a session

```ts
const session = await ctx.harnesses.start('kimi', {
  sessionId,
  cwd: workspace,
  provider: 'relay',
  model: 'kimi-k2',
  baseUrl: 'https://relay.example.com/v1',
  apiKey,
  permission: 'ask',
})

for await (const event of session.events) {
  switch (event.type) {
    case 'chunk': render(event.text); break
    case 'tool-call': showToolCard(event); break
    case 'done': closeTurn(event.reason); break
    case 'error': failTurn(event.message); break
  }
}
```

### Declared capabilities

| Flag | Meaning | Refuses at `start()` |
|---|---|---|
| `streaming` | Emits incremental text | 鈥?|
| `toolEvents` | Emits `tool-call` / `tool-result` | 鈥?|
| `permission` | `none` / `interactive` / `auto` | `permission: 'ask'` on `none` |
| `resume` | Accepts `resumeSessionId` | resume on a non-resumable engine |
| `usage` | Emits token or cost figures | 鈥?|
| `modelOverride` | Accepts a per-session `model` | a model on a fixed-model engine |
| `mcp` | Can mount MCP servers | 鈥?|

### Normalized events

| Event | Carries |
|---|---|
| `chunk` | Assistant text delta |
| `tool-call` | Call id, tool name, input |
| `tool-result` | Call id, output, error flag |
| `permission` | Request id, tool, decision |
| `usage` | Input/output tokens, cost |
| `done` | Stop reason, exactly once |
| `error` | Message, terminal |


## Understand the implementation

### Design principles

- **Vocabulary only**: no provider-specific field enters the seam, so adding an engine never changes the contract other engines signed.
- **Capability-validating start**: every refusal that can be decided from declared flags happens before the engine is touched.
- **Exact-identity disposal**: a disposer removes the provider it registered, never a replacement that reused the id.
- **Caller-owned sessions**: unregistering a provider does not stop sessions already started; their owner disposes them.

### Source map

| File | Responsibility |
|---|---|
| [`src/types.ts`](src/types.ts) | `HarnessProvider`, `HarnessSession`, events, start request |
| [`src/registry.ts`](src/registry.ts) | Registration, lookup, family grouping, validating start |
| [`src/error.ts`](src/error.ts) | `HarnessError` and its codes |
| [`src/index.ts`](src/index.ts) | Facade exports and `ctx.harnesses` declaration |


## Model Experience

### Session start validation

#### What the model sees

Nothing. Validation reads `HarnessCapabilities` flags between the host and the registry, before any engine or model request exists.

#### Token effect

None. The check reads declared capability flags only.

#### KV Cache effect

None. No request is assembled and no prefix is produced.


## Known Limitations and Deferred Work

- **No engine availability check**: registration says an engine exists, not that its binary is installed or its endpoint answers; `harness-probe` and each provider own that.
- **No persistence**: bindings and switch history live in the session layer; this registry is process-local.
- **No remote exposure**: the seam is same-process only; a remote surface would need a separate Service Definition with its own access control.
