---
description: "Engine configuration bridge: renders one unified model-provider record into the config file or environment each external engine reads, with credentials by reference only."
kind: "package-reference"
---

# @tarness/dsh-harness-config

English | [中文](README.zh.md)

## Summary

One provider record — protocol, base URL, credential variable, model — becomes the configuration each external engine reads. Codex receives `config.toml`, OpenCode receives `opencode.json`, Claude receives environment variables, and anything else renders through a caller-supplied template.

Credentials never appear in an output: files carry an environment-variable name, and the host injects the value at launch. Each engine also gets its own isolated home, so it never reads the user's own `~/.codex` or `~/.kimi`.

## Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

```ts
import { renderEngineConfig, isolatedEngineHome, engineHomeVariable } from '@tarness/dsh-harness-config'

const profile = {
  engine: 'codex',
  providerId: 'my-relay',
  displayName: '我的中转站',
  protocol: 'openai' as const,
  baseUrl: 'https://relay.example.com/v1',
  apiKeyEnv: 'TARNESS_ENGINE_KEY',
  model: 'gpt-5-codex',
}

const rendered = renderEngineConfig(profile)
// { kind: 'file', path: 'config.toml', contents: '...', format: 'toml' }

const home = isolatedEngineHome('/data/engines', 'codex', 'my-relay')
// /data/engines/codex/my-relay
const homeVar = engineHomeVariable('codex')
// CODEX_HOME
```

### Render targets

| Engine | Output | Credential handling |
|---|---|---|
| `codex` | `config.toml` with `model_providers.<id>` | `env_key = "<apiKeyEnv>"` |
| `opencode` | `opencode.json` with `@ai-sdk/openai-compatible` | `"apiKey": "{env:<apiKeyEnv>}"` |
| `claude` | Environment: `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL` | `secretFrom: { target: ANTHROPIC_AUTH_TOKEN }` |
| any other | Caller template at the given path | `{{apiKeyEnv}}` placeholder |

### Template placeholders

`{{providerId}}`, `{{displayName}}`, `{{baseUrl}}`, `{{model}}`, `{{apiKeyEnv}}`, `{{wireApi}}`. Unknown placeholders are left untouched rather than blanked, so a typo is visible in the rendered file.

## Understand the implementation

### Design principles

- **Credential by reference**: no renderer accepts a secret, so no renderer can leak one.
- **Isolated homes**: every engine profile gets its own directory and its own home variable, which keeps a session off the user's personal CLI configuration.
- **Explicit refusal**: an engine without a renderer and without a template returns `unsupported` with a reason instead of emitting a guess.
- **Smallest possible TOML writer**: the emitted field set is closed, so escaping is tested directly instead of pulling a parser.

### Source map

| File | Responsibility |
|---|---|
| [`src/types.ts`](src/types.ts) | `EngineProfile` and the three render outcomes |
| [`src/toml.ts`](src/toml.ts) | String and key escaping, Codex TOML |
| [`src/render.ts`](src/render.ts) | Engine dispatch, OpenCode JSON, Claude environment, templates |
| [`src/home.ts`](src/home.ts) | Isolated home construction and home variables |
| [`src/index.ts`](src/index.ts) | Facade exports |

## Model Experience

### Provider identity in the engine

#### What the model sees

Nothing from this package. It writes the `config.toml`, `opencode.json`, or environment entries the engine reads at startup, so the model's prompt, tools, and instructions are unchanged by the bridge.

#### Token effect

None. Configuration is read once by the engine process; no text is added to any request.

#### KV Cache effect

None. The bridge runs before a session exists and never touches request content.

## Known Limitations and Deferred Work

- **Two engines without a native renderer**: Kimi and MiniMax configuration formats are not verified yet, so they render only through a caller template.
- **No write-through**: the package returns contents and paths but does not create files or launch processes; the host owns persistence and cleanup.
- **No format validation after render**: a template can still produce invalid TOML or JSON, and the bridge will not catch it.
- **One provider per render**: multi-provider files need a merge step that is not implemented here.