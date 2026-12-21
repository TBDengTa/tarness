import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { StoragePolicyService } from '../src/storage-policy.js'

async function workspace(): Promise<{ root: string; home: string; userData: string; defaultDownloads: string; defaultCanvas: string }> {
  const root = await mkdtemp(join(tmpdir(), 'tarness-storage-policy-'))
  const home = join(root, 'home')
  const userData = join(root, 'user-data')
  const defaultDownloads = join(root, 'downloads-default')
  const defaultCanvas = join(root, 'canvas-default')
  await mkdir(home, { recursive: true })
  await mkdir(userData, { recursive: true })
  await mkdir(defaultDownloads, { recursive: true })
  await mkdir(join(defaultCanvas, 'projects'), { recursive: true })
  return { root, home, userData, defaultDownloads, defaultCanvas }
}

test('聊天记录迁移为目录链接、可读取原数据并可恢复默认', async () => {
  const dirs = await workspace()
  const agent = join(dirs.userData, 'dsh-home')
  await mkdir(join(agent, 'sessions'), { recursive: true })
  await mkdir(join(agent, 'archive', 'sessions'), { recursive: true })
  await writeFile(join(agent, 'sessions', 'old.jsonl'), 'old\n', 'utf8')
  await writeFile(join(agent, 'archive', 'sessions', 'archived.jsonl'), 'archived\n', 'utf8')
  let canvasDir = dirs.defaultCanvas
  let downloadsDir = dirs.defaultDownloads
  const service = new StoragePolicyService({
    agentDir: agent,
    userDataDir: dirs.userData,
    home: dirs.home,
    env: {},
    hooks: {
      defaultDownloadsDir: dirs.defaultDownloads,
      defaultCanvasDir: dirs.defaultCanvas,
      canvasDataDir: () => canvasDir,
      relocateCanvas: async (dir) => { canvasDir = dir },
      setDownloadsDir: async (dir) => { downloadsDir = dir },
    },
  })

  const custom = join(dirs.root, 'chat-custom')
  await assert.rejects(service.setDirectory('chatHistory', agent), /嵌套/)
  const snapshot = await service.setDirectory('chatHistory', custom)
  const state = snapshot.categories.find(item => item.id === 'chatHistory')
  assert.equal(state?.custom, true)
  assert.equal(state?.linked, true)
  assert.equal((await lstat(join(agent, 'sessions'))).isSymbolicLink(), true)
  assert.equal(await readFile(join(agent, 'sessions', 'old.jsonl'), 'utf8'), 'old\n')
  assert.equal(await readFile(join(custom, 'sessions', 'old.jsonl'), 'utf8'), 'old\n')
  assert.equal(await readFile(join(custom, 'archive', 'sessions', 'archived.jsonl'), 'utf8'), 'archived\n')
  const backups = (await readdir(agent)).filter(name => name.startsWith('sessions.tarness-backup-'))
  assert.equal(backups.length, 1)
  assert.equal(snapshot.backups.chatHistory, join(agent, backups[0]!))
  // 迁移后新写入的数据也走自定义目录。
  await writeFile(join(agent, 'sessions', 'new.jsonl'), 'new\n', 'utf8')
  assert.equal(await readFile(join(custom, 'sessions', 'new.jsonl'), 'utf8'), 'new\n')

  await writeFile(join(agent, 'sessions', 'old.jsonl'), 'appended', 'utf8')
  const restored = await service.restoreDefault('chatHistory')
  assert.equal(restored.categories.find(item => item.id === 'chatHistory')?.custom, false)
  assert.equal((await lstat(join(agent, 'sessions'))).isSymbolicLink(), false)
  assert.equal(await readFile(join(agent, 'sessions', 'old.jsonl'), 'utf8'), 'appended')
  assert.equal(await readFile(join(agent, 'sessions', 'new.jsonl'), 'utf8'), 'new\n')
  assert.equal((await readdir(agent)).filter(name => name.includes('tarness-backup')).length, 0)
  await rm(dirs.root, { recursive: true, force: true })
})

test('下载目录切换与恢复默认', async () => {
  const dirs = await workspace()
  let downloadsDir = dirs.defaultDownloads
  const service = new StoragePolicyService({
    userDataDir: dirs.userData,
    home: dirs.home,
    env: {},
    hooks: {
      defaultDownloadsDir: dirs.defaultDownloads,
      defaultCanvasDir: dirs.defaultCanvas,
      canvasDataDir: () => dirs.defaultCanvas,
      relocateCanvas: async () => undefined,
      setDownloadsDir: async (dir) => { downloadsDir = dir },
    },
  })
  const custom = join(dirs.root, 'my-downloads')
  const snapshot = await service.setDirectory('downloads', custom)
  assert.equal(downloadsDir, custom)
  assert.equal(snapshot.categories.find(item => item.id === 'downloads')?.path, custom)
  await service.restoreDefault('downloads')
  assert.equal(downloadsDir, dirs.defaultDownloads)
  await rm(dirs.root, { recursive: true, force: true })
})

test('无限画布目录复制迁移，切换失败时回滚', async () => {
  const dirs = await workspace()
  await writeFile(join(dirs.defaultCanvas, 'projects', 'p1.json'), JSON.stringify({ value: { id: 'p1', title: '项目', nodes: [1, 2] } }), 'utf8')
  let canvasDir = dirs.defaultCanvas
  let failNext = false
  const relocated: string[] = []
  const service = new StoragePolicyService({
    userDataDir: dirs.userData,
    home: dirs.home,
    env: {},
    hooks: {
      defaultDownloadsDir: dirs.defaultDownloads,
      defaultCanvasDir: dirs.defaultCanvas,
      canvasDataDir: () => canvasDir,
      relocateCanvas: async (dir) => {
        if (failNext) { failNext = false; throw new Error('端口占用') }
        relocated.push(dir)
        canvasDir = dir
      },
      setDownloadsDir: async () => undefined,
    },
  })
  const target = join(dirs.root, 'canvas-custom')
  const snapshot = await service.setDirectory('canvasProjects', target)
  assert.equal(canvasDir, target)
  assert.equal(snapshot.categories.find(item => item.id === 'canvasProjects')?.path, target)
  assert.equal(await readFile(join(target, 'projects', 'p1.json'), 'utf8'), await readFile(join(dirs.defaultCanvas, 'projects', 'p1.json'), 'utf8'))
  // 原目录保留为备份，不删除用户数据
  assert.equal(await readFile(join(dirs.defaultCanvas, 'projects', 'p1.json'), 'utf8'), await readFile(join(target, 'projects', 'p1.json'), 'utf8'))

  const nextTarget = join(dirs.root, 'canvas-next')
  await mkdir(nextTarget, { recursive: true })
  failNext = true
  await assert.rejects(() => service.setDirectory('canvasProjects', nextTarget), /已恢复原目录/)
  assert.equal(canvasDir, target)
  assert.equal(relocated.at(-1), target)
  // 迁移后写入的新工程和旧工程修改都应随恢复默认合并回默认目录。
  await writeFile(join(target, 'projects', 'p1.json'), JSON.stringify({ value: { id: 'p1', title: '项目（新）', nodes: [1, 2, 3] } }), 'utf8')
  await writeFile(join(target, 'projects', 'p2.json'), JSON.stringify({ value: { id: 'p2', title: '新项目', nodes: [] } }), 'utf8')
  await service.restoreDefault('canvasProjects')
  assert.equal(canvasDir, dirs.defaultCanvas)
  assert.match(await readFile(join(dirs.defaultCanvas, 'projects', 'p1.json'), 'utf8'), /项目（新）/)
  assert.equal(await readFile(join(dirs.defaultCanvas, 'projects', 'p2.json'), 'utf8'), await readFile(join(target, 'projects', 'p2.json'), 'utf8'))
  await rm(dirs.root, { recursive: true, force: true })
})

test('默认对话工作区可设置、恢复并带 AI 创建指南', async () => {
  const dirs = await workspace()
  const service = new StoragePolicyService({
    userDataDir: dirs.userData,
    home: dirs.home,
    env: {},
    hooks: {
      defaultDownloadsDir: dirs.defaultDownloads,
      defaultCanvasDir: dirs.defaultCanvas,
      canvasDataDir: () => dirs.defaultCanvas,
      relocateCanvas: async () => undefined,
      setDownloadsDir: async () => undefined,
    },
  })
  const initialized = await service.initialize()
  assert.equal(initialized.defaultWorkspace, join(dirs.home, 'TarnessWorkspace'))
  assert.match(await readFile(join(initialized.defaultWorkspace, 'AGENTS.md'), 'utf8'), /当用户要求创建插件/)
  const custom = join(dirs.root, 'my-workspace')
  const snapshot = await service.setDirectory('defaultWorkspace', custom)
  assert.equal(snapshot.categories.find(item => item.id === 'defaultWorkspace')?.path, custom)
  assert.equal(snapshot.categories.find(item => item.id === 'defaultWorkspace')?.custom, true)
  const restored = await service.restoreDefault('defaultWorkspace')
  assert.equal(restored.categories.find(item => item.id === 'defaultWorkspace')?.path, initialized.defaultWorkspace)
  assert.equal(restored.categories.find(item => item.id === 'defaultWorkspace')?.custom, false)
  await rm(dirs.root, { recursive: true, force: true })
})