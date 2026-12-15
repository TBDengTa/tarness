---
description: "Cordis plugin that publishes one ACP engine on ctx.harnesses and rides the subprocess seam for its child process."
kind: "package-reference"
---

# @tarness/dsh-harness-acp-plugin

English | [中文](README.zh.md)

## Summary

This plugin publishes one ACP engine on `ctx.harnesses`. It reads the engine command, arguments, and environment, builds an `AcpHarness`, and binds the two host seams: `spawn` rides `ctx.subprocess` so the child inherits the scrubbed environment and managed process range, and `connect` wraps that child's stdio in the package's NDJSON transport.

The registration is tied to the plugin fiber, so unloading never leaves a provider behind.

## Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

```yaml
- id: harness-kimi
  name: '@tarness/dsh-harness-acp-plugin'
  config:
    providerName: kimi
    family: moonshot
    command: kimi
    args: ['acp']
    permission: never
    graceMs: 5000
    env:
      KIMI_HOME: /data/engines/kimi/relay
      TARNESS_ENGINE_KEY: ${KIMI_API_KEY}
```

### Config fields

| Field | Default | Meaning |
|---|---|---|
| `providerName` | `acp` | Registration name on `ctx.harnesses` |
| `family` | `acp` | Conversation family used by switch planning |
| `command` | required | Engine executable |
| `args` | `['acp']` | Arguments appended to the command |
| `permission` | `never` | How permission prompts are answered |
| `env` | `{}` | Extra child environment; merged under the per-session env |
| `graceMs` | `5000` | Termination grace for the managed process range |

### What the child inherits

| Aspect | Source |
|---|---|
| Command and arguments | `argv = [command, ...args]` |
| Working directory | The session's `cwd` |
| Environment | Scrubbed parent env + plugin `env` + session `env` |
| stdio | `pipe` on all three streams |
| Lifetime | Managed range owned by `ctx.subprocess` |

## Understand the implementation

### Design principles

- **Thin plugin**: no protocol logic lives here; the provider and transport are separate packages. This file only reads config and binds seams.
- **Fiber-scoped registration**: `ctx.effect` disposes the registry entry with the plugin, so a reload cannot leave a stale provider answering.
- **No credential handling**: the plugin forwards environment names and values supplied by configuration; it never reads or writes a secret store.

### Source map

| File | Responsibility |
|---|---|
| [`src/index.ts`](src/index.ts) | Config schema, `spawn` binding, `connect` binding, registration |

## Model Experience

### Engine process launch

#### What the model sees

Nothing new. The engine starts with its own system prompt and tool set; Tarness contributes only `argv`, the working directory, and environment entries supplied by configuration.

#### Token effect

None. Launching a process adds no prompt text and changes no request.

#### KV Cache effect

None per turn. A new child process starts with an empty engine-side cache, which is a property of process launch rather than of this plugin.

## Known Limitations and Deferred Work

- **One engine per plugin instance**: publishing three engines needs three config entries.
- **No readiness probe**: a wrong `command` surfaces as a failed `initialize` rather than a pre-flight check.
- **stderr is piped but unread**: diagnostics from the engine are dropped instead of forwarded to the host log.
- **No restart policy**: a crashed engine is not respawned; the caller observes a rejected request and starts a new session.
