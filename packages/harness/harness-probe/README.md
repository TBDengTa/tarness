---
description: "Endpoint capability probe: measures model listing, streaming, tool calls, and Responses API support so a model is never routed into an engine that cannot drive it."
kind: "package-reference"
---

# @tarness/dsh-harness-probe

English | [娑擃厽鏋僝(README.zh.md)

## Summary

Relay gateways and self-hosted endpoints implement only part of a provider protocol. This package measures what an endpoint actually serves 閳?model listing, chat completions, streaming, tool calls, and the Responses API 閳?before a harness is selected.

The probe is conservative: only a 2xx answer proves support, 404/405 prove absence, and everything else is recorded as unknown and treated as unsupported. `recommendHarnesses()` turns the measurements into an ordered candidate list, so a gateway without Responses support never receives a Codex thread.

## Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model experience](#model-experience)
- [Known limitations and deferred work](#known-limitations-and-deferred-work)


## Use this package

```ts
import { probeEndpoint } from '@tarness/dsh-harness-probe'

const result = await probeEndpoint({
  baseUrl: 'https://relay.example.com/v1',
  apiKey: process.env.RELAY_API_KEY,
  model: 'kimi-k2',
})

result.capabilities
// { models: true, chat: true, stream: true, tools: true, responses: false }
result.recommended
// ['kimi', 'minimax', 'opencode', 'native']
result.diagnostics
// ['/responses: 404 (absent)']
```

| Capability | Probe | Meaning |
|---|---|---|
| `models` | `GET /models` | Model listing available |
| `chat` | `POST /chat/completions` | Chat completions served |
| `stream` | chat response content type | Event stream returned |
| `tools` | chat request carrying `tools` | Tool calls accepted |
| `responses` | `POST /responses` | Codex-compatible Responses API |

### Recommendation order

| Measured | Candidates |
|---|---|
| tools + responses | `codex`, `kimi`, `minimax`, `opencode`, `native` |
| tools only | `kimi`, `minimax`, `opencode`, `native` |
| chat only | `native` |
| no chat | none |


## Understand the implementation

### Design principles

- **Conservative classification**: a 400 or 422 is unknown, not support. Guessing high routes a model into an engine that fails later.
- **Transport injection**: `deps.fetch` lets tests and hosts supply their own transport without patching globals.
- **Bounded cost**: every request carries `max_tokens: 16` and a per-request deadline, so probing never becomes a paid completion.

### Source map

| File | Responsibility |
|---|---|
| [`src/types.ts`](src/types.ts) | `ProbeTarget`, `ProbeCapabilities`, `ProbeDeps` |
| [`src/probe.ts`](src/probe.ts) | Request construction, classification, and recommendation |
| [`src/index.ts`](src/index.ts) | Facade exports |


## Model Experience

### Capability probe

#### What the model sees

One fixed ping per capability request, capped at sixteen tokens. `probeEndpoint()` sends no user input and never establishes a session.

#### Token effect

Bounded: at most three short requests per probe run, each capped at sixteen tokens.

#### KV Cache effect

None. Probe requests share no prefix with a conversation and are never reused as context.


## Known Limitations and Deferred Work

- **No Anthropic-native probe**: the current probes speak the OpenAI surface; an Anthropic-only gateway reports no chat capability until a dedicated probe lands.
- **No caching**: every call re-measures; callers that need a stable answer cache the result themselves.
- **No thinking-format detection**: whether a gateway returns `reasoning_content` is not measured yet, so `compat.thinkingFormat` still needs manual configuration.
