import { describe, expect, it } from 'vitest'
import {
  credentialSource,
  engineHomeVariable,
  isolatedEngineHome,
  renderEngineConfig,
  tomlKey,
  tomlString,
} from '../src/index.ts'
import type { EngineProfile } from '../src/index.ts'

const relay: EngineProfile = {
  engine: 'codex',
  providerId: 'my-relay',
  displayName: '我的中转站',
  protocol: 'openai',
  baseUrl: 'https://relay.example.com/v1/',
  apiKeyEnv: 'TARNESS_ENGINE_KEY',
  model: 'gpt-5-codex',
}

describe('toml emission', () => {
  it('escapes quotes, backslashes, and control characters', () => {
    expect(tomlString('a"b\\c\nd\re\tf')).toBe('"a\\"b\\\\c\\nd\\re\\tf"')
  })

  it('quotes only keys that need it', () => {
    expect(tomlKey('my-relay')).toBe('my-relay')
    expect(tomlKey('my relay')).toBe('"my relay"')
  })
})

describe('renderEngineConfig', () => {
  it('renders Codex config.toml with an env key reference and chat wire', () => {
    const rendered = renderEngineConfig(relay)
    expect(rendered.kind).toBe('file')
    if (rendered.kind !== 'file') return

    expect(rendered.path).toBe('config.toml')
    expect(rendered.format).toBe('toml')
    expect(rendered.contents).toContain('model = "gpt-5-codex"')
    expect(rendered.contents).toContain('model_provider = "my-relay"')
    expect(rendered.contents).toContain('[model_providers.my-relay]')
    expect(rendered.contents).toContain('base_url = "https://relay.example.com/v1"')
    expect(rendered.contents).toContain('env_key = "TARNESS_ENGINE_KEY"')
    expect(rendered.contents).toContain('wire_api = "chat"')
    expect(rendered.contents).not.toContain('sk-')
  })

  it('honours the Responses wire selection', () => {
    const rendered = renderEngineConfig({ ...relay, wireApi: 'responses' })
    if (rendered.kind !== 'file') throw new Error('expected a file')
    expect(rendered.contents).toContain('wire_api = "responses"')
  })

  it('renders OpenCode config with an env reference instead of a secret', () => {
    const rendered = renderEngineConfig({ ...relay, engine: 'opencode' })
    if (rendered.kind !== 'file') throw new Error('expected a file')

    expect(rendered.path).toBe('opencode.json')
    const parsed = JSON.parse(rendered.contents) as {
      model: string
      provider: Record<string, { options: { baseURL: string; apiKey: string } }>
    }
    expect(parsed.model).toBe('my-relay/gpt-5-codex')
    expect(parsed.provider['my-relay']?.options.baseURL).toBe('https://relay.example.com/v1')
    expect(parsed.provider['my-relay']?.options.apiKey).toBe('{env:TARNESS_ENGINE_KEY}')
  })

  it('renders Claude as environment plus a credential source', () => {
    const rendered = renderEngineConfig({ ...relay, engine: 'claude', protocol: 'anthropic' })
    if (rendered.kind !== 'env') throw new Error('expected an environment')

    expect(rendered.vars).toEqual({
      ANTHROPIC_BASE_URL: 'https://relay.example.com/v1',
      ANTHROPIC_MODEL: 'gpt-5-codex',
    })
    expect(rendered.secretFrom).toEqual({
      target: 'ANTHROPIC_AUTH_TOKEN',
      source: 'TARNESS_ENGINE_KEY',
    })
  })

  it('reports the credential source for environment engines', () => {
    expect(credentialSource({ ...relay, engine: 'claude' }))
      .toEqual({ target: 'ANTHROPIC_AUTH_TOKEN', source: 'TARNESS_ENGINE_KEY' })
    expect(credentialSource(relay)).toBeUndefined()
  })

  it('renders an unknown engine through a template', () => {
    const rendered = renderEngineConfig({
      ...relay,
      engine: 'kimi',
      template: {
        path: 'config.toml',
        contents: 'base_url = "{{baseUrl}}"\nmodel = "{{model}}"\nkey_env = "{{apiKeyEnv}}"\n',
      },
    })
    if (rendered.kind !== 'file') throw new Error('expected a file')

    expect(rendered.contents).toBe([
      'base_url = "https://relay.example.com/v1"',
      'model = "gpt-5-codex"',
      'key_env = "TARNESS_ENGINE_KEY"',
      '',
    ].join('\n'))
  })

  it('leaves unknown placeholders untouched', () => {
    const rendered = renderEngineConfig({
      ...relay,
      engine: 'minimax',
      template: { path: 'settings.json', contents: '{"model":"{{model}}","x":"{{nope}}"}\n' },
    })
    if (rendered.kind !== 'file') throw new Error('expected a file')
    expect(rendered.contents).toContain('"x":"{{nope}}"')
    expect(rendered.format).toBe('json')
  })

  it('refuses an engine with no renderer and no template', () => {
    const rendered = renderEngineConfig({ ...relay, engine: 'gemini' })
    expect(rendered).toEqual({
      kind: 'unsupported',
      reason: 'no renderer for engine "gemini" and no template supplied',
    })
  })
})

describe('isolatedEngineHome', () => {
  it('joins validated segments', () => {
    const home = isolatedEngineHome('/data/engines', 'codex', 'my-relay')
    expect(home.replace(/\\/gu, '/')).toBe('/data/engines/codex/my-relay')
  })

  it('rejects traversal in either segment', () => {
    expect(() => isolatedEngineHome('/data', '..', 'p')).toThrow(/not a safe path segment/u)
    expect(() => isolatedEngineHome('/data', 'codex', '../etc')).toThrow(/not a safe path segment/u)
    expect(() => isolatedEngineHome('/data', 'codex', 'a/b')).toThrow(/not a safe path segment/u)
  })

  it('maps engines to their home variable', () => {
    expect(engineHomeVariable('codex')).toBe('CODEX_HOME')
    expect(engineHomeVariable('claude')).toBe('CLAUDE_CONFIG_DIR')
    expect(engineHomeVariable('kimi')).toBe('KIMI_HOME')
    expect(engineHomeVariable('unknown-engine')).toBeUndefined()
  })
})
