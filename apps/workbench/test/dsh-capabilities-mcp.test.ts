import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  BUILTIN_PLUGIN_MARKET_URL,
  createDshCapabilityAdapters,
  dshCapabilityPrefsPath,
  dshProfileDirectory,
  MCP_CATALOG,
} from '../src/dsh-capabilities.js'

function tempProfile(): string {
  const root = mkdtempSync(join(tmpdir(), 'tarness-cap-'))
  mkdirSync(dshProfileDirectory(root), { recursive: true })
  writeFileSync(
    join(dshProfileDirectory(root), 'package.json'),
    JSON.stringify({
      name: 'dsh-profile-sdk',
      private: true,
      dependencies: { '@tarness/dsh-base': 'workspace:*', '@tarness/dsh-sdk-app': 'workspace:*' },
      dsh: { profile: { bundles: ['@tarness/dsh-base', '@tarness/dsh-sdk-app'] } },
    }, null, 2),
  )
  return root
}

test('MCP catalog installs into the profile directory and launches with Node (no npx)', async () => {
  const profile = tempProfile()
  try {
    const installedPaths: string[] = []
    const installedPackages: string[] = []
    const fakeServer = join(profile, 'fake-mcp-server.mjs')
    writeFileSync(fakeServer, [
      "import readline from 'node:readline';",
      "const rl = readline.createInterface({ input: process.stdin });",
      "rl.on('line', (line) => {",
      '  let msg; try { msg = JSON.parse(line); } catch { return; }',
      "  if (msg.id === 2) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'a' }, { name: 'b' }] } }) + '\\n');",
      "  if (msg.id === 1) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }) + '\\n');",
      '});',
    ].join('\n'))
    const adapters = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      installMcpPackage: async ({ installRoot, packageName }) => {
        installedPaths.push(installRoot)
        installedPackages.push(packageName)
        return { entryPath: fakeServer, version: '9.9.9' }
      },
    })

    const before = await adapters.mcp.get()
    assert.equal(before.catalog?.length, MCP_CATALOG.length)
    assert.ok(before.catalog?.every(entry => entry.installed === false))

    const installed = await adapters.mcp.install({
      id: 'memory',
      values: {},
    })
    assert.equal(installed.applied, true)
    assert.match(installed.message ?? '', /memory|记忆图谱/u)
    assert.equal(installedPaths.length, 1)
    assert.ok(installedPaths[0]?.includes(join('dsh-home', 'mcp-servers', 'memory')))
    assert.equal(installedPackages[0], '@modelcontextprotocol/server-memory')

    const prefs = JSON.parse(readFileSync(dshCapabilityPrefsPath(profile), 'utf8')) as {
      customMcp: Record<string, { command: string; args: string[]; env: Record<string, string>; version: string }>
    }
    const record = prefs.customMcp.memory
    assert.ok(record !== undefined)
    assert.equal(record.command, process.execPath)
    assert.deepEqual(record.args, [fakeServer])
    assert.equal(record.version, '9.9.9')
    assert.equal(record.command.toLowerCase().includes('npx'), false)

    const after = await adapters.mcp.get()
    assert.equal(after.catalog?.find(entry => entry.id === 'memory')?.installed, true)
    assert.ok(after.servers.some(server => server.name === 'memory' && server.sourceLabel === '目录'))

    const probe = await adapters.mcp.test({ name: 'memory' })
    assert.equal(probe.ok, true)
    assert.equal(probe.toolCount, 2)

    const disabled = await adapters.mcp.setEnabled({ name: 'memory', enabled: false })
    assert.equal(disabled.applied, true)
    const afterDisable = await adapters.mcp.get()
    assert.equal(afterDisable.servers.find(server => server.name === 'memory')?.enabled, false)
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('MCP catalog validates required fields and argument/env mapping', async () => {
  const profile = tempProfile()
  try {
    const adapters = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      installMcpPackage: async () => ({ entryPath: '/fake/entry.js', version: '1.0.0' }),
    })

    const missing = await adapters.mcp.install({ id: 'github', values: {} })
    assert.equal(missing.applied, false)
    assert.match(missing.message ?? '', /Personal Access Token/u)

    const installed = await adapters.mcp.install({
      id: 'github',
      values: { token: 'ghp_secret' },
    })
    assert.equal(installed.applied, true)
    const prefs = JSON.parse(readFileSync(dshCapabilityPrefsPath(profile), 'utf8')) as {
      customMcp: Record<string, { env: Record<string, string> }>
    }
    assert.equal(prefs.customMcp.github?.env.GITHUB_PERSONAL_ACCESS_TOKEN, 'ghp_secret')

    const filesystem = await adapters.mcp.install({ id: 'filesystem', values: {} })
    assert.equal(filesystem.applied, true)
    const prefs2 = JSON.parse(readFileSync(dshCapabilityPrefsPath(profile), 'utf8')) as {
      customMcp: Record<string, { args: string[] }>
    }
    assert.deepEqual(prefs2.customMcp.filesystem?.args.slice(1), ['.'])

    const unknown = await adapters.mcp.install({ id: 'not-a-server', values: {} })
    assert.equal(unknown.applied, false)
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('plugin market uses the built-in public index, filters dsh plugins and installs into the profile', async () => {
  const profile = tempProfile()
  try {
    const market = {
      format: 1,
      title: { zh: '测试插件市场', en: 'Test market' },
      plugins: [
        {
          name: 'dsh-pet',
          title: { zh: '桌面宠物', en: 'Desktop pet' },
          description: { zh: '可爱的桌面宠物插件', en: 'A cute desktop pet' },
          author: 'someone',
          metadata: { category: 'appearance', labels: ['install-verified'], sortKeys: { stars: 1200 } },
          versions: [{ version: '0.4.14', source: { type: 'npm' }, engines: { dsh: '>=0.2.0-rc.1' } }],
        },
        {
          name: 'dsh-agent-teams',
          title: { en: 'Agent Teams' },
          description: { en: 'Team agents' },
          metadata: { category: 'ai', labels: ['install-verified'], sortKeys: { stars: 900 } },
          versions: [{ version: '0.1.34', source: { type: 'npm' }, engines: { dsh: '^0.2.0' } }],
        },
        {
          name: 'git-only-plugin',
          metadata: { labels: [] },
          versions: [{ version: '1.0.0', source: { type: 'git', url: 'https://example.com/x' }, engines: { dsh: '^0.2.0' } }],
        },
        {
          name: 'no-dsh-engine',
          metadata: { labels: [] },
          versions: [{ version: '1.0.0', source: { type: 'npm' }, engines: {} }],
        },
      ],
    }
    const installedCalls: string[] = []
    const adapters = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      fetchMarketIndex: async () => JSON.stringify(market),
      installPluginPackage: async ({ name, spec }) => {
        installedCalls.push(spec)
        const manifestPath = join(dshProfileDirectory(profile), 'package.json')
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dependencies: Record<string, string> }
        manifest.dependencies[name] = spec.split('@').slice(-1)[0] ?? '0.0.0'
        writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
        return { bundle: true, version: spec.split('@').slice(-1)[0] }
      },
    })

    const page = await adapters.extensibility.market({ query: '', page: 1, pageSize: 30 })
    assert.equal(page.sourceUrl, BUILTIN_PLUGIN_MARKET_URL)
    assert.equal(page.total, 2)
    assert.deepEqual(page.plugins.map(plugin => plugin.name), ['dsh-pet', 'dsh-agent-teams'])
    assert.equal(page.plugins[0]?.installed, false)

    const filtered = await adapters.extensibility.market({ query: '宠物', page: 1, pageSize: 30 })
    assert.equal(filtered.total, 1)
    assert.equal(filtered.plugins[0]?.name, 'dsh-pet')

    const installed = await adapters.extensibility.install({ name: 'dsh-pet' })
    assert.equal(installed.applied, true)
    assert.deepEqual(installedCalls, ['dsh-pet@0.4.14'])
    const manifest = JSON.parse(readFileSync(join(dshProfileDirectory(profile), 'package.json'), 'utf8')) as {
      dsh: { profile: { bundles: string[] } }
    }
    assert.ok(manifest.dsh.profile.bundles.includes('dsh-pet'))

    const afterInstall = await adapters.extensibility.market({ query: '', page: 1, pageSize: 30 })
    assert.equal(afterInstall.plugins.find(plugin => plugin.name === 'dsh-pet')?.installed, true)

    const duplicate = await adapters.extensibility.install({ name: 'dsh-pet' })
    assert.equal(duplicate.applied, false)

    const blocked = await adapters.extensibility.install({ name: 'no-dsh-engine' })
    assert.equal(blocked.applied, false)

    const inventory = await adapters.extensibility.get()
    assert.equal(inventory.plugins.filter(plugin => plugin.srcLabel === '内置').length, 10)
    assert.ok(inventory.plugins.some(plugin => plugin.name === '@tarness/dsh-skill-builtin' && plugin.enabled))
    assert.ok(inventory.plugins.some(plugin => plugin.name === 'dsh-pet' && plugin.srcLabel === '市场' && plugin.enabled))

    // Installing an external plugin exposes it in the inventory and can be toggled.
    const adaptersWithExternal = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      fetchMarketIndex: async () => JSON.stringify(market),
    })
    const withExternal = await adaptersWithExternal.extensibility.get()
    assert.ok(withExternal.plugins.some(plugin => plugin.name === 'dsh-pet' && plugin.enabled))
    const off = await adaptersWithExternal.extensibility.setEnabled({ name: 'dsh-pet', enabled: false })
    assert.equal(off.applied, true)
    const builtinOff = await adaptersWithExternal.extensibility.setEnabled({ name: '@tarness/dsh-skill-builtin', enabled: false })
    assert.equal(builtinOff.applied, false)
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('plugin market reports unavailableReason when the public index cannot be fetched', async () => {
  const profile = tempProfile()
  try {
    const adapters = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      fetchMarketIndex: async () => { throw new Error('network offline') },
    })
    const page = await adapters.extensibility.market({ page: 1 })
    assert.equal(page.plugins.length, 0)
    assert.match(page.unavailableReason ?? '', /network offline/u)
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})