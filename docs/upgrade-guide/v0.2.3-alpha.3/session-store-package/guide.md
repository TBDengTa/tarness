---
kind: upgrade-guide
description: "`@tarness/dsh-session` is no longer a plugin: compositions mount `@tarness/dsh-session-store`, which also exports the `Session` and `SessionStore` classes and the other names that moved with them."
---

# Mount `@tarness/dsh-session-store` to provide `ctx.sessions`

English | [中文](guide.zh.md)

## Change

`@tarness/dsh-session` was both the plugin that provides `ctx.sessions` and the library that other packages import. It is now two packages:

- `@tarness/dsh-session` is a library with two entries, the root and `/types`. It keeps every export that the table below does not move, and it declares `Session` and `SessionStore` as interfaces. It has no default export and no `apply` function.
- `@tarness/dsh-session-store` is the plugin that provides `ctx.sessions`. It default-exports the `SessionStore` service class and exports the `Session` class and the other names that the table below moves to it.

A composition row that names `@tarness/dsh-session` does not start: the Loader logs `invalid plugin, expect function or object with an "apply" method, received object`, and plugins that inject `sessions` do not start. The shipped bundles name the new package in the row with id `session`, so a profile needs a change only when its own `cordis.yml`, patch, or overlay names the old package.

The type checker rejects imports of the moved names and value uses of `Session` and `SessionStore` from `@tarness/dsh-session`. At load, a value import of a moved name fails with `does not provide an export named`, and an import from the removed `/surface`, `/fork`, or `/locale/*.json` entries fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`.

Persisted Session data does not change.

## Migration

1. In each `cordis.yml`, patch, or overlay that names `@tarness/dsh-session`, name the new package in that row and keep the row's id:

   ```yaml
   - id: session
     name: '@tarness/dsh-session-store'
   ```

2. Move the imports in this table. Every other import from `@tarness/dsh-session` and `@tarness/dsh-session/types` stays.

   | Old import | New import |
   |---|---|
   | From `@tarness/dsh-session`: the default import; `Session` or `SessionStore` used as a value; `SessionPreparation`, `SessionPreparationOptions`, `appendPluginRecord`, `pluginRecordOf`, `foldSurface`, `canonicalHeader`, `headerEquals`, `foldRequestHeader`, `validateSessionLog` | `@tarness/dsh-session-store` |
   | `foldSurface` from `@tarness/dsh-session/surface` | `@tarness/dsh-session-store` |
   | `SurfaceManager` from `@tarness/dsh-session/surface` | No export; read `session.surface`, typed `SessionSurface` |
   | Other names from `@tarness/dsh-session/surface` | `@tarness/dsh-session/types` or `@tarness/dsh-session` |
   | `buildForkSeed` from `@tarness/dsh-session/fork` | `@tarness/dsh-session` |
   | `@tarness/dsh-session/locale/*.json` | `@tarness/dsh-session-store/locale/*.json` |

3. Import the class from `@tarness/dsh-session-store` where code uses it as a value: `Session.fromData`, `instanceof`, and `ctx.plugin(SessionStore)`. Keep type annotations on the interfaces from `@tarness/dsh-session`, which `ctx.sessions` and its methods return. `Session.fromData` returns the class, which has private members, so a value typed by the interface is not assignable to a parameter typed by the class. A file that needs both names imports one under another local name.
4. Declare `@tarness/dsh-session-store` in each `package.json` whose code imports it or whose composition names it, in the section that declares `@tarness/dsh-session`.
5. Run the type checker and start the composition: neither reports a missing export or an `invalid plugin` error, and plugins that inject `sessions` start.
