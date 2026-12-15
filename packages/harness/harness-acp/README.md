---
description: "ACP harness backend: turns any Agent Client Protocol engine into a persistent, multi-turn Tarness harness with normalized events and policy-driven permissions."
kind: "package-reference"
---

# @tarness/dsh-harness-acp

English | [中文](README.zh.md)

## Summary

This package turns any Agent Client Protocol engine — Kimi Code, MiniMax Code, OpenCode, Gemini CLI, Qwen Code — into a Tarness harness. It owns the ACP handshake, maps `session/update` notifications into normalized events, and answers permission prompts by policy while surfacing what was decided.

Transport is a dependency-free NDJSON implementation, and the process is injected: the same provider runs on the subprocess seam in production and on memory streams in tests.

## Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

### Register an engine

```ts
import { AcpHarness } from '@tarness/dsh-harness-acp'

const kimi = new AcpHarness('kimi', {
  family: 'moonshot',
  command: 'kimi',
  args: ['acp'],
  env: { KIMI_BASE_URL: 'https://relay.example.com/v1' },
  permission: 'never',
  spawn: spec => ctx.subprocess.spawn(spec),
  connect: child => connectAcp(child),
})

ctx.harnesses.register(kimi)
```

### Drive a session

```ts
const session = await ctx.harnesses.start('kimi', {
  sessionId,
  cwd: workspace,
  provider: 'relay',
  model: 'kimi-k2',
})

session.send({ text: '给 parse.ts 补一个边界测试' })
for await (const event of session.events) {
  if (event.type === 'done') break
}
```

### Event mapping

| ACP notification | Harness event |
|---|---|
| `session/update` `agent_message_chunk` | `chunk` |
| `session/update` `tool_call` | `tool-call` |
| `session/update` `tool_call_update` (completed / failed) | `tool-result` |
| `session/request_permission` | `permission` + policy answer |
| `session/prompt` result | `done` with normalized stop reason |
| `session/prompt` rejection | `error` |

### Permission policy

| Policy | Answer | Still reported |
|---|---|---|
| `never` | `cancelled` | Yes, with `allow: false` |
| `auto` | First `allow_once` / `allow_always` option, else `cancelled` | Yes, with the real decision |

## Understand the implementation

### Design principles

- **Transport injected**: the provider never imports a process API or the ACP SDK; `spawn` and `connect` come from the host.
- **Handshake or reap**: a child that fails `initialize` or `session/new` is killed before the error escapes.
- **Turns do not close the stream**: the engine stays alive across turns; only `dispose` ends iteration.
- **Unknown updates are dropped**: thoughts, plans, and future update kinds are consumed without inventing events.

### Source map

| File | Responsibility |
|---|---|
| [`src/connection.ts`](src/connection.ts) | Four-method ACP seam and method names |
| [`src/ndjson.ts`](src/ndjson.ts) | JSON-RPC 2.0 over newline-delimited JSON, request correlation, chunk reassembly |
| [`src/queue.ts`](src/queue.ts) | Buffered async queue joining callbacks to iteration |
| [`src/session.ts`](src/session.ts) | Event mapping, permission policy, cancel, dispose |
| [`src/provider.ts`](src/provider.ts) | Spawn, handshake, child reaping |
| [`src/index.ts`](src/index.ts) | Facade exports |

## Model Experience

### Engine turn boundary

#### What the model sees

The engine's own system prompt, tools, and context rules stay untouched. Tarness contributes exactly one `session/prompt` text block per turn through `send()`, and nothing else.

#### Token effect

No Tarness-added tokens. Prompt assembly, tool schemas, and compaction belong to the engine; the session adds no wrapper text around the user's input.

#### KV Cache effect

The engine owns its cache. Because the session never injects extra system text and never rewrites earlier turns, the engine's prefix stays stable across turns in one session.

## Known Limitations and Deferred Work

- **No resume**: `session/load` is not wired yet, so `capabilities.resume` is false and a restart starts a new ACP conversation.
- **No usage reporting**: ACP does not surface token figures in the updates consumed here, so `capabilities.usage` is false rather than a guessed number.
- **No MCP mount**: `session/new` sends an empty `mcpServers` array; forwarding Tarness tools over MCP is the next integration step.
- **Model is engine-configured**: the session does not pass a per-turn model, so the model comes from the engine's own configuration written by the config bridge.
