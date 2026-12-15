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

import type { Readable, Writable } from 'node:stream'
import type { Context } from '@tarness/cordis'
import z from '@tarness/schemastery'
import type {} from '@tarness/dsh-harness'
import type {} from '@tarness/dsh-subprocess'
import { AcpHarness, connectProcess } from '@tarness/dsh-harness-acp'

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
  /** Permission answer policy. */
  permission: 'never' | 'auto'
  /** Extra child environment, typically gateway credentials or a home override. */
  env: Record<string, string>
  /** Termination grace for the managed process range, in milliseconds. */
  graceMs: number
}

export const Config: z<Config> = z.object({
  providerName: z.string().default('acp'),
  family: z.string().default('acp'),
  command: z.string().required(),
  args: z.array(z.string()).default(['acp']),
  permission: z.union(['never', 'auto'] as const).default('never'),
  env: z.dict(z.string()).default({}),
  graceMs: z.number().default(5_000),
})

/**
 * Publish the configured engine and tie its registration to the plugin fiber.
 * @param ctx - host context providing the harness and subprocess seams.
 * @param config - engine command, arguments, and environment.
 */
export function apply(ctx: Context, config: Config): void {
  const harness = new AcpHarness(config.providerName, {
    family: config.family,
    command: config.command,
    args: config.args,
    env: config.env,
    permission: config.permission,
    spawn: (spec) => {
      const handle = ctx.subprocess.spawn({
        argv: [spec.command, ...spec.args],
        cwd: spec.cwd,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
        graceMs: config.graceMs,
        env: { ...spec.env },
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
