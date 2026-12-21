import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { parse } from 'yaml'
import { writeRuntimeProvidersPatch } from '../lib/provider-registry.js'
import { parseModelsConfig } from '../lib/runtime-provider.js'

test('desktop API models bypass CLI brand routing and keep keys out of the patch', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tarness-providers-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const providers = {
    moonshot: { baseUrl: 'https://api.moonshot.cn/v1/chat/completions', apiKey: 'sk-fake', models: [{ id: 'kimi-k3', reasoning: true }] },
    'kimi-plan': { baseUrl: 'https://api.kimi.com/coding/v1', apiKey: 'KIMI_API_KEY', models: ['kimi-for-coding'] },
    'llama.cpp': { baseUrl: 'http://localhost:8080/v1', auth: 'none', models: ['local/one'] },
    claude: { baseUrl: 'https://api.anthropic.com/v1/messages', api: 'anthropic-messages', models: ['claude'] },
    gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', api: 'google-generative-ai', models: ['gemini'] },
    gpt: { baseUrl: 'https://api.openai.com/v1/responses', api: 'openai-responses', models: ['gpt'] },
    disabled: { baseUrl: 'https://disabled.invalid/v1', models: ['test'] },
  }
  await writeFile(join(dir, 'models.yml'), JSON.stringify({ providers }))
  await writeFile(join(dir, 'config.yml'), 'disabledProviders: [disabled]')
  const registration = await writeRuntimeProvidersPatch(dir)
  const content = await readFile(registration.patchPath, 'utf8')
  assert.ok(!content.includes('sk-fake'))
  const rows = Object.fromEntries(parse(content).map(({ insert: [{ config }] }) => [config.provider, config]))
  assert.equal(rows.moonshot.baseURL, 'https://api.moonshot.cn/v1')
  assert.equal(rows.moonshot.models[0].harness, 'native')
  assert.equal(registration.env[rows.moonshot.apiKeyEnv], 'sk-fake')
  assert.equal(rows['kimi-plan'].apiKeyEnv, 'KIMI_API_KEY')
  assert.equal(rows['llama.cpp'].models[0].id, 'local/one')
  assert.equal(rows.claude.baseURL, 'https://api.anthropic.com')
  assert.equal(rows.gemini.baseURL, providers.gemini.baseUrl)
  assert.equal(rows.gpt.baseURL, 'https://api.openai.com/v1')
  assert.equal(rows.disabled, undefined)
  assert.equal(parseModelsConfig(dir, 'moonshot', 'kimi-k3').length, 6)
  await writeFile(join(dir, 'models.yml'), 'providers: {}')
  await writeFile(join(dir, 'config.yml'), 'modelRoles:\n  default: moonshot/kimi-k3')
  assert.deepEqual(parseModelsConfig(dir, 'moonshot', 'kimi-k3'), [])
})
