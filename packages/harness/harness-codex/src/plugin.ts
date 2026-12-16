/**
 * Cordis plugin publishing one Codex app-server engine.
 *
 * The plugin is deliberately thin: it reads configuration, builds a
 * {@link CodexHarness}, and hands the registry a registration it can dispose.
 * `spawn` rides `ctx.subprocess` so the child inherits the scrubbed host
 * environment and the managed process range. When the unified provider fields
 * (`model`, `baseUrl`, `apiKeyEnv`) are filled, the plugin also renders the
 * Codex TOML into an isolated `CODEX_HOME` under `engineHomeRoot`.
 *
 * Named exports only: a default export would hide the loader metadata the
 * inject list depends on.
 *
 * @module @tarness/dsh-harness-codex/plugin
 */

import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { Context } from '@tarness/cordis'
import z from '@tarness/schemastery'
import type {} from '@tarness/dsh-harness'
import type {} from '@tarness/dsh-harness-acp-plugin'
import type {} from '@tarness/dsh-subprocess'
import { isolatedEngineHome } from '@tarness/dsh-harness-config'
import { buildIsolatedEngineEnvironment, resolveEngineCommand } from '@tarness/dsh-harness-runtime'
import { CodexHarness } from './provider.ts'
import type { CodexEngineProfile } from './provider.ts'
import type { CodexPermissionVerdict } from './session.ts'

function expandHome(raw: string): string {
  if (raw === '~') return homedir()
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(homedir(), raw.slice(2))
  return raw
}

export const name = 'harness-codex'

/** Services the plugin needs: the registry and the subprocess seam. */
export const inject = ['harnesses', 'subprocess']

/** Configuration of one published Codex engine. */
export interface Config {
  /** Registration name on `ctx.harnesses`. */
  providerName: string
  /** Conversation family shared with sibling engines. */
  family: string
  /** Engine executable. */
  command: string
  /** Arguments appended to the command. */
  args: string[]
  /** Permission answer policy; `ask` routes each approval to the workbench. */
  permission: 'never' | 'auto' | 'ask'
  /** Extra child environment, typically gateway credentials. */
  env: Record<string, string>
  /** Termination grace for the managed process range, in milliseconds. */
  graceMs: number
  /** Default model for the isolated Codex profile; empty disables the profile. */
  model: string
  /** Gateway or official endpoint rendered into `config.toml`. */
  baseUrl: string
  /** Environment variable carrying the credential at run time. */
  apiKeyEnv: string
  /** Human-readable provider name for engine pickers; empty falls back to providerName. */
  displayName: string
  /** Codex wire selection for the rendered profile. */
  wireApi: 'chat' | 'responses'
  /** Root under which the isolated `CODEX_HOME` is created; required with a profile. */
  engineHomeRoot: string
  /** Profile id segment of the isolated home; empty falls back to providerName. */
  profileId: string
}

export const Config: z<Config> = z.object({
  providerName: z.string().default('codex'),
  family: z.string().default('codex'),
  command: z.string().default('codex'),
  args: z.array(z.string()).default(['app-server', '--stdio']),
  permission: z.union(['never', 'auto', 'ask'] as const).default('never'),
  env: z.dict(z.string()).default({}),
  graceMs: z.number().default(5_000),
  model: z.string().default(''),
  baseUrl: z.string().default(''),
  apiKeyEnv: z.string().default(''),
  displayName: z.string().default(''),
  wireApi: z.union(['chat', 'responses'] as const).default('chat'),
  engineHomeRoot: z.string().default(''),
  profileId: z.string().default(''),
})

/**
 * Publish the configured engine and tie its registration to the plugin fiber.
 * @param ctx - host context providing the harness and subprocess seams.
 * @param config - engine command, arguments, environment, and isolated home.
 */
export function apply(ctx: Context, config: Config): void {
  let profile: CodexEngineProfile | undefined
  if (config.model.length > 0 && config.baseUrl.length > 0 && config.apiKeyEnv.length > 0) {
    if (config.engineHomeRoot.length === 0) {
      throw new Error('harness-codex: engineHomeRoot is required when model, baseUrl and apiKeyEnv are set')
    }
    profile = {
      engine: 'codex',
      providerId: config.profileId.length > 0 ? config.profileId : config.providerName,
      ...config.displayName.length > 0 ? { displayName: config.displayName } : {},
      protocol: 'openai',
      baseUrl: config.baseUrl,
      apiKeyEnv: config.apiKeyEnv,
      model: config.model,
      wireApi: config.wireApi,
    }
  }
  const profileId = config.profileId.length > 0 ? config.profileId : config.providerName
  const configuredRoot = expandHome(config.engineHomeRoot)
  const homeRoot = configuredRoot.length > 0 ? configuredRoot : join(homedir(), '.tarness', 'engines')
  const launch = resolveEngineCommand({
    engine: 'codex',
    explicitCommand: config.command,
    defaultCommand: 'codex',
    args: config.args,
  })

  const harness = new CodexHarness(config.providerName, {
    family: config.family,
    command: launch.command,
    args: launch.args,
    env: config.env,
    permission: config.permission,
    ...config.permission === 'ask'
      ? {
        // Same workbench funnel as ACP engines: the dialog answers the
        // waterfall, and a missing or throwing answerer denies.
        ask: (prompt: import('./session.ts').CodexPermissionPrompt): Promise<CodexPermissionVerdict> =>
          ctx.waterfall('harness/permission-request', prompt, () => Promise.resolve<CodexPermissionVerdict>('deny'))
            .catch((): CodexPermissionVerdict => 'deny'),
      }
      : {},
    ...profile === undefined
      ? {}
      : { profile, engineHomeRoot: homeRoot },
    spawn: (spec) => {
      const home = isolatedEngineHome(homeRoot, 'codex', profileId)
      const tempDir = join(homeRoot, '_tmp', 'codex', profileId)
      mkdirSync(home, { recursive: true })
      mkdirSync(tempDir, { recursive: true })
      const env = buildIsolatedEngineEnvironment({
        engine: 'codex',
        homeDir: home,
        tempDir,
        extraEnv: { ...config.env, ...spec.env, ...launch.env },
      })
      const handle = ctx.subprocess.spawn({
        argv: [spec.command, ...spec.args],
        cwd: spec.cwd,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
        graceMs: config.graceMs,
        env,
      })
      return Promise.resolve({
        stdin: handle.stdin as Writable,
        stdout: handle.stdout as Readable,
        kill: () => { handle.terminate() },
        waitForExit: async () => { await handle.waitForExit() },
      })
    },
  })

  const dispose = ctx.harnesses.register(harness)
  ctx.effect(() => dispose, 'harness-codex.registration()')
}
