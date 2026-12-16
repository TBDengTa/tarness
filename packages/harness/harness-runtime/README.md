---
description: "Bundled engine runtime resolver: locates desktop-bundled CLI engines, launches them without a shell or window, and isolates their homes and environment."
kind: "package-reference"
---

# @tarness/dsh-harness-runtime

English | [中文](README.zh.md)

## Summary

Resolves the executable and arguments for a bundled Agent CLI engine. It checks an explicit non-default command first, then desktop bundle directories under `resources/engines/<platform>-<arch>/`, then the development cache, and finally falls back to the usual command name on PATH. Bundle manifests are validated, entry paths cannot escape their engine directory, and isolated environments point each engine at Tarness-owned home and temp directories while scrubbing inherited credentials and engine homes.

## Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

### Resolve an engine command

```ts
import { resolveEngineCommand } from '@tarness/dsh-harness-runtime'

const resolved = resolveEngineCommand({ engine: 'codex', args: ['app-server', '--stdio'] })
console.log(resolved.source, resolved.command, resolved.args)
```

### Build an isolated environment

```ts
import { buildIsolatedEngineEnvironment } from '@tarness/dsh-harness-runtime'

const env = buildIsolatedEngineEnvironment({
  engine: 'kimi',
  homeDir: '/data/tarness/engines/kimi/profile',
  tempDir: '/data/tarness/engines/kimi/tmp',
  extraEnv: { MOONSHOT_API_KEY: key },
})
```

`buildIsolatedEngineEnvironment` keeps ordinary system variables such as `PATH`, proxy, and certificate variables, drops every engine home variable and credential-shaped variable from the parent environment, applies the explicit environment, and then forces `HOME`, `USERPROFILE`, `TMP`, `TEMP`, `TMPDIR`, and the engine home variable to the Tarness-owned directories.

## Understand the implementation

### Design principles

- **Bundle first, PATH last**: bare default commands such as `codex`, `kimi`, and `mcode` prefer the bundled runtime, so a separately installed CLI is never picked by accident.
- **No shell**: bundled entries resolve to absolute paths and spawn directly; Windows npm shim resolution stays only as the PATH fallback.
- **Fail soft with reasons**: malformed manifests, architecture mismatches, and missing entry files are recorded in `issues`, then resolution continues to the next candidate and finally PATH.
- **Node entries**: `runtime: "node"` entries use a bundled node executable when the manifest names one, otherwise the host executable with `ELECTRON_RUN_AS_NODE` when running inside Electron.

### Source map

| File | Responsibility |
|---|---|
| [`src/resolve.ts`](src/resolve.ts) | Candidate order, manifest scanning, bundled and PATH resolution |
| [`src/manifest.ts`](src/manifest.ts) | Manifest schema validation and safe entry path resolution |
| [`src/env.ts`](src/env.ts) | Isolated engine environment construction and home variables |
| [`src/types.ts`](src/types.ts) | Manifest, resolution, and environment types |
| [`src/index.ts`](src/index.ts) | Facade exports |

## Model Experience

### Bundled engine startup

#### What the model sees

Nothing from this package. It chooses the executable and constructs the child environment before the engine starts; prompts, tools, and instructions belong to the engine.

#### Token effect

None. Resolution and environment construction add no text to any request.

#### KV Cache effect

None. The package runs before a session exists and never touches conversation content.

## Known Limitations and Deferred Work

- **No download or install**: this package only resolves what is already bundled or on PATH; packaging scripts vendor binaries into the desktop artifact.
- **Host platform only**: a bundle root must match the running platform and architecture; cross-architecture launch is rejected with an issue string.
- **Manifest checks are structural**: entry existence and safe paths are checked, but file hashes are not verified at startup; packaging validates integrity.
- **Bundled Node is optional**: when a manifest omits `node`, Node-based entries rely on the host Node or Electron executable meeting the CLI's version requirement.