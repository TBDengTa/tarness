/**
 * Rendering one provider record into each engine's own configuration.
 *
 * Every branch follows the same rule: the record carries an environment
 * variable name, never the credential itself. A file renderer writes that name,
 * an environment renderer reports the variable the host must fill at launch.
 *
 * @module @tarness/dsh-harness-config/render
 */

import { renderCodexToml, tomlString } from './toml.ts'
import type { EngineConfig, EngineProfile } from './types.ts'

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/u, '')
}

function renderTemplate(profile: EngineProfile): EngineConfig {
  if (profile.template === undefined) {
    return {
      kind: 'unsupported',
      reason: `no renderer for engine "${profile.engine}" and no template supplied`,
    }
  }
  const vars: Record<string, string> = {
    providerId: profile.providerId,
    displayName: profile.displayName ?? profile.providerId,
    baseUrl: normalizeBaseUrl(profile.baseUrl),
    model: profile.model,
    apiKeyEnv: profile.apiKeyEnv,
    wireApi: profile.wireApi ?? 'chat',
  }
  const contents = profile.template.contents.replace(
    /\{\{(\w+)\}\}/gu,
    (match, name: string) => vars[name] ?? match,
  )
  return {
    kind: 'file',
    path: profile.template.path,
    contents,
    format: profile.template.path.endsWith('.json') ? 'json' : 'toml',
  }
}

function renderOpenCode(profile: EngineProfile): EngineConfig {
  const config = {
    $schema: 'https://opencode.ai/config.json',
    model: `${profile.providerId}/${profile.model}`,
    provider: {
      [profile.providerId]: {
        npm: '@ai-sdk/openai-compatible',
        name: profile.displayName ?? profile.providerId,
        options: {
          baseURL: normalizeBaseUrl(profile.baseUrl),
          apiKey: `{env:${profile.apiKeyEnv}}`,
        },
        models: { [profile.model]: {} },
      },
    },
  }
  return {
    kind: 'file',
    path: 'opencode.json',
    contents: `${JSON.stringify(config, null, 2)}\n`,
    format: 'json',
  }
}

function renderClaude(profile: EngineProfile): EngineConfig {
  return {
    kind: 'env',
    vars: {
      ANTHROPIC_BASE_URL: normalizeBaseUrl(profile.baseUrl),
      ANTHROPIC_MODEL: profile.model,
    },
    secretFrom: { target: 'ANTHROPIC_AUTH_TOKEN', source: profile.apiKeyEnv },
  }
}

/**
 * Render one provider record for its engine.
 * @param profile - unified provider record.
 * @returns a config file, an environment, or an explicit refusal.
 */
export function renderEngineConfig(profile: EngineProfile): EngineConfig {
  switch (profile.engine) {
    case 'codex':
      return {
        kind: 'file',
        path: 'config.toml',
        contents: renderCodexToml(profile),
        format: 'toml',
      }
    case 'opencode':
      return renderOpenCode(profile)
    case 'claude':
      return renderClaude(profile)
    default:
      return renderTemplate(profile)
  }
}

/**
 * Render the environment pair an engine needs, including its credential source.
 * @param profile - unified provider record.
 * @returns the entry name and the variable that must supply it.
 */
export function credentialSource(profile: EngineProfile): { target: string; source: string } | undefined {
  const rendered = renderEngineConfig(profile)
  return rendered.kind === 'env' ? rendered.secretFrom : undefined
}

/** Quote helper re-exported so callers can build extra TOML fragments consistently. */
export { tomlString }
