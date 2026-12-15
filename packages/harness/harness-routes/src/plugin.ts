/**
 * Configuration entry for the routing service.
 *
 * A deployment declares its routing table once, in the same configuration
 * directory as the provider routes: which models are owned by which engine,
 * plus any rules that spell out what the built-in brand rules cannot guess.
 * Loading the entry installs `ctx.harnessRoutes`; unloading it disposes the
 * service with the plugin fiber.
 *
 * @module @tarness/dsh-harness-routes/plugin
 */

import type { Context } from '@tarness/cordis'
import z from '@tarness/schemastery'
import { HarnessError } from '@tarness/dsh-harness'
import type {} from '@tarness/dsh-harness'
import { HarnessRoutes } from './routes.ts'
import type { HarnessRule, ModelHarnessEntry } from './types.ts'

export const name = 'harness-routes'
export const inject = ['harnesses']

/** One configured rule; an empty field means "not constrained". */
export interface RuleConfig {
  /** Provider route this rule applies to. */
  provider: string
  /** Model-name prefix this rule applies to. */
  modelPrefix: string
  /** Harness selected when the rule matches. */
  harness: string
}

/** One declared model ownership. */
export interface CatalogConfig {
  /** Provider route name. */
  provider: string
  /** Model identifier. */
  model: string
  /** Harness serving that model. */
  harness: string
  /** Alternative wire names for the same model. */
  aliases: string[]
}

/** Configuration of the routing entry. */
export interface Config {
  /** Harness used when nothing matches. */
  fallback: string
  /** Rules consulted before the built-in brand rules. */
  rules: RuleConfig[]
  /** Explicit model ownership, consulted before every rule. */
  catalog: CatalogConfig[]
}

export const Config: z<Config> = z.object({
  fallback: z.string().default('native'),
  rules: z.array(z.object({
    provider: z.string().default(''),
    modelPrefix: z.string().default(''),
    harness: z.string().required(),
  })).default([]),
  catalog: z.array(z.object({
    provider: z.string().required(),
    model: z.string().required(),
    harness: z.string().required(),
    aliases: z.array(z.string()).default([]),
  })).default([]),
})

/**
 * Install the routing table.
 * @param ctx - host context providing the harness registry.
 * @param config - fallback, rules, and declarations.
 */
export function apply(ctx: Context, config: Config): void {
  const rules: HarnessRule[] = config.rules.map((rule) => {
    if (rule.provider === '' && rule.modelPrefix === '') {
      throw new HarnessError('a routing rule needs a provider or a modelPrefix', 'invalid-config')
    }
    return {
      ...rule.provider === '' ? {} : { provider: rule.provider },
      ...rule.modelPrefix === '' ? {} : { modelPrefix: rule.modelPrefix },
      harness: rule.harness,
    }
  })
  const catalog: ModelHarnessEntry[] = config.catalog.map(entry => ({
    provider: entry.provider,
    model: entry.model,
    harness: entry.harness,
    ...entry.aliases.length === 0 ? {} : { aliases: entry.aliases },
  }))
  void new HarnessRoutes(ctx, { fallback: config.fallback, rules, catalog })
}
