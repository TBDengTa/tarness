/**
 * Cordis plugin publishing one ACP engine.
 *
 * The plugin is deliberately thin: it reads configuration, builds an
 * {@link AcpHarness}, and hands the registry a registration it can dispose. The
 * two host seams it binds are the only environment-specific parts — `spawn`
 * rides `ctx.subprocess` so the child inherits the scrubbed environment and the
 * managed process range, and `connect` wraps that child's stdio in NDJSON.
 *
 * Named exports only: a default export would hide the loader metadata the
 * inject list depends on.
 *
 * @module @tarness/dsh-harness-acp-plugin
 */

import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { Context } from '@tarness/cordis'
import z from '@tarness/schemastery'
import type {} from '@tarness/dsh-harness'
import type {} from '@tarness/dsh-subprocess'
import { AcpHarness, connectProcess } from '@tarness/dsh-harness-acp'
import type { AcpPermissionVerdict } from '@tarness/dsh-harness-acp'
import { isolatedEngineHome } from '@tarness/dsh-harness-config'
import { buildIsolatedEngineEnvironment, resolveEngineCommand } from '@tarness/dsh-harness-runtime'

function expandHome(raw: string): string {
  if (raw === '~') return homedir()
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(homedir(), raw.slice(2))
  return raw
}

function deriveEngine(config: Config): string {
  const explicit = config.engine.trim().toLowerCase()
  if (explicit.length > 0) return explicit
  const names = `${config.providerName} ${config.family}`.toLowerCase()
  if (names.includes('kimi') || names.includes('moonshot')) return 'kimi'
  if (names.includes('minimax') || names.includes('mcode')) return 'minimax'
  if (names.includes('codex')) return 'codex'
  if (names.includes('claude')) return 'claude'
  if (names.includes('opencode')) return 'opencode'
  return config.providerName.toLowerCase()
}

declare module '@tarness/cordis' {
  interface Events {
    /**
     * One external engine asks whether a tool call may run. Answerers are the
     * workbench dialog and any host policy; the waterfall returns the verdict
     * the engine receives. With no answerer, or when one throws, the prompt is
     * denied rather than leaving the engine waiting.
     * @param prompt - engine session, tool, and the options the engine offered.
     * @mode waterfall
     */
    'harness/permission-request'(
      prompt: import('@tarness/dsh-harness-acp').AcpPermissionPrompt,
      next: () => Promise<AcpPermissionVerdict>,
    ): Promise<AcpPermissionVerdict>
  }
}

export const name = 'harness-acp'
export const inject = ['harnesses', 'subprocess']

/** Configuration of one published ACP engine. */
export interface Config {
  /** Registration name on `ctx.harnesses`. */
  providerName: string
  /** Conversation family shared with sibling engines. */
  family: string
  /** Engine executable. */
  command: string
  /** Arguments appended to the command; `acp` is the common subcommand. */
  args: string[]
  /** Permission answer policy; `ask` routes each prompt to the workbench. */
  permission: 'never' | 'auto' | 'ask'
  /** Extra child environment, typically gateway credentials or a home override. */
  env: Record<string, string>
  /** Termination grace for the managed process range, in milliseconds. */
  graceMs: number
  /** Engine id for runtime resolution and isolated environment; empty derives from providerName/family. */
  engine: string
  /** Root under which the isolated engine home is created; empty uses Tarness's default data directory. */
  engineHomeRoot: string
  /** Profile id segment of the isolated home; empty falls back to providerName. */
  profileId: string
}

export const Config: z<Config> = z.object({
  providerName: z.string().default('acp'),
  family: z.string().default('acp'),
  command: z.string().required(),
  args: z.array(z.string()).default(['acp']),
  permission: z.union(['never', 'auto', 'ask'] as const).default('never'),
  env: z.dict(z.string()).default({}),
  graceMs: z.number().default(5_000),
  engine: z.string().default(''),
  engineHomeRoot: z.string().default(''),
  profileId: z.string().default(''),
})

/**
 * Publish the configured engine and tie its registration to the plugin fiber.
 * @param ctx - host context providing the harness and subprocess seams.
 * @param config - engine command, arguments, and environment.
 */
export function apply(ctx: Context, config: Config): void {
  const engine = deriveEngine(config)
  const profileId = config.profileId.length > 0 ? config.profileId : config.providerName
  const rawHomeRoot = config.engineHomeRoot.trim()
  const homeRoot = rawHomeRoot.length > 0
    ? expandHome(rawHomeRoot)
    : join(homedir(), '.tarness', 'engines')
  const launch = resolveEngineCommand({
    engine,
    explicitCommand: config.command,
    defaultCommand: config.command,
    args: config.args,
  })
  const harness = new AcpHarness(config.providerName, {
    family: config.family,
    command: launch.command,
    args: launch.args,
    env: config.env,
    permission: config.permission,
    // `ask` hands every permission prompt to the `harness/permission-request`
    // waterfall: the workbench dialog (or any host policy) answers, and the
    // verdict travels back to the engine. No answerer, or a throwing one,
    // denies — a prompt must never hang a turn.
    ...config.permission === 'ask'
      ? {
        ask: (prompt: import('@tarness/dsh-harness-acp').AcpPermissionPrompt): Promise<AcpPermissionVerdict> =>
          ctx.waterfall('harness/permission-request', prompt, () => Promise.resolve<AcpPermissionVerdict>('deny'))
            .catch((): AcpPermissionVerdict => 'deny'),
      }
      : {},
    spawn: (spec) => {
      const home = isolatedEngineHome(homeRoot, engine, profileId)
      const tempDir = join(homeRoot, '_tmp', engine, profileId)
      mkdirSync(home, { recursive: true })
      mkdirSync(tempDir, { recursive: true })
      const env = buildIsolatedEngineEnvironment({
        engine,
        homeDir: home,
        tempDir,
        extraEnv: { ...spec.env, ...launch.env },
      })
      const handle = ctx.subprocess.spawn({
        argv: [spec.command, ...spec.args],
        cwd: spec.cwd,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
        graceMs: config.graceMs,
        env,
      })
      return Promise.resolve({
        stdin: handle.stdin,
        stdout: handle.stdout,
        kill: () => { handle.terminate() },
      })
    },
    connect: child => Promise.resolve(connectProcess({
      stdout: child.stdout as Readable,
      stdin: child.stdin as Writable,
    })),
  })

  const dispose = ctx.harnesses.register(harness)
  ctx.effect(() => dispose, 'harness-acp.registration()')
}
