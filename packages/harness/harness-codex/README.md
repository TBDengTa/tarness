---
description: "Codex harness driver: drives the Codex app-server over JSON-RPC as a persistent, multi-turn Tarness harness with an isolated CODEX_HOME."
kind: "package-reference"
---

# @tarness/dsh-harness-codex

English | [中文](README.zh.md)

## Summary

Drives the Codex app-server as a persistent, multi-turn Tarness harness. The driver runs `initialize`, `thread/start`, and `turn/start` over JSON-RPC, keeps one thread alive across turns, and maps verified app-server notifications onto normalized `HarnessEvent` values: assistant messages to `chunk`, command and file items to `tool-call` and `tool-result`, and terminal turn states to `done` or `error`. Approval requests follow the `never`, `auto`, or `ask` policy. With a provider profile, `harness-config` renders the Codex TOML into an isolated `CODEX_HOME`.

## Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

### Register an engine

```ts
import { CodexHarness } from '@tarness/dsh-harness-codex'

const codex = new CodexHarness('codex', {
  family: 'codex',
  command: 'codex',
  args: ['app-server', '--stdio'],
  permission: 'never',
  profile: {
    engine: 'codex',
    providerId: 'relay',
    protocol: 'openai',
    baseUrl: 'https://relay.example.com/v1',
    apiKeyEnv: 'RELAY_API_KEY',
    model: 'gpt-5-codex',
    wireApi: 'responses',
  },
  engineHomeRoot: '/data/engines',
  profileId: 'relay',
})

ctx.harnesses.register(codex)
```

### Drive a session

```ts
const session = await ctx.harnesses.start('codex', {
  sessionId,
  cwd: workspace,
  provider: 'relay',
  model: 'gpt-5-codex',
})

await session.send({ text: '给 parse.ts 补一个边界测试' })
for await (const event of session.events) {
  if (event.type === 'done' || event.type === 'error') break
}
```

### Event mapping

| App-server message | Harness event |
|---|---|
| `item/completed` `agentMessage` (`final_answer`, `partial_answer`, or null phase) | `chunk` | 
| `item/completed` `commandExecution` | `tool-call` + `tool-result` |
| `item/completed` `fileChange` | `tool-call` + `tool-result` |
| `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` | `permission` + policy decision |
| `item/permissions/requestApproval` | `permission` (`allow: false`) + denial |
| `turn/completed` `completed` / `interrupted` | `done` (`completed` / `aborted`) |
| `turn/completed` `failed` (`contextWindowExceeded`) | `done` (`max-tokens`) |
| `turn/completed` `failed` (other) | `error` with a fixed category message |

### Permission policy

| Policy | Answer |
|---|---|
| `never` | `decline` (or `cancel` when offered and decisions are listed) |
| `auto` | `accept`, else `acceptForSession` |
| `ask` | Host verdict mapped onto the offered decisions; fails closed to `decline` |

## Understand the implementation

### Design principles

- **Persistent thread**: one app-server child and one `thread/start` per session; every `send` submits a `turn/start` on the same thread.
- **Verified protocol only**: only the notifications and server requests exercised against the real app-server in the repository are handled; unknown notifications are dropped instead of guessed.
- **Isolated home**: the user's own `~/.codex` is never read; a profile renders `config.toml` inside `CODEX_HOME` via `harness-config`.
- **No leaked engine text**: failed turns surface a fixed category, never the engine's raw error message.

### Source map

| File | Responsibility |
|---|---|
| [`src/rpc.ts`](src/rpc.ts) | JSON-RPC 2.0 over NDJSON, request correlation, server requests |
| [`src/queue.ts`](src/queue.ts) | Buffered async queue joining callbacks to iteration |
| [`src/session.ts`](src/session.ts) | Event mapping, permission policy, cancel, dispose |
| [`src/provider.ts`](src/provider.ts) | Spawn, handshake, thread creation, isolated home |
| [`src/plugin.ts`](src/plugin.ts) | Cordis plugin publishing and configuring one engine |
| [`src/index.ts`](src/index.ts) | Facade exports |

## Model Experience

### Codex thread session

#### What the model sees

The Codex engine keeps its own system prompt, tools, and compaction. Tarness contributes the user's turn text through `turn/start`; optional instruction text is sent as one leading text block on the thread's first turn only.

#### Token effect

No wrapper text beyond the optional first-turn instruction block. Prompt assembly and tool schemas belong to the Codex app-server.

#### KV Cache effect

The thread is reused across turns and earlier turns are never rewritten, so the app-server keeps a stable prefix inside one session.

## Known Limitations and Deferred Work

- **No resume**: `thread/resume` is not wired, so `capabilities.resume` is false and a restart opens a new thread.
- **No per-turn model override**: `model` is set at `thread/start`; `capabilities.modelOverride` is false, so a model change restarts the engine.
- **No usage reporting**: token figures are not mapped, so `capabilities.usage` stays false rather than guessing.
- **No streaming deltas**: assistant text is emitted once per completed answer message, not token by token.
- **No MCP mount**: `capabilities.mcp` is false and no MCP server is passed to the app-server.
