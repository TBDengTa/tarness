/**
 * 本地存储策略：统一管理聊天记录、下载文件、无限画布项目三类目录。
 *
 * - 聊天记录：OMP 仍读取固定 `<agentDir>/sessions`，Tarness 用目录链接
 *   （Windows junction / POSIX symlink）把它适配到用户选择的位置，两个入口
 *   实际指向同一份数据；迁移前保留原目录备份，可回滚。
 * - 下载文件：更新内嵌浏览器默认下载目录与应用 downloads 路径。
 * - 无限画布项目：先复制到新位置，再让画布服务切换到新数据目录；旧目录保留
 *   为备份，切换失败自动切回。
 */

import { cp, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'

import { canvasAgentDir } from '@tarness/canvas'

export type StorageCategory = 'chatHistory' | 'downloads' | 'canvasProjects' | 'defaultWorkspace'

export interface StorageCategoryState {
  readonly id: StorageCategory
  readonly path: string
  readonly defaultPath: string
  readonly custom: boolean
  readonly exists: boolean
  readonly linked?: boolean
}

export interface StoragePolicySnapshot {
  readonly categories: readonly StorageCategoryState[]
  readonly backups: Readonly<Record<string, string>>
  readonly updatedAt?: string
}

interface StoredPolicy {
  version: 1
  chatHistory?: string
  downloads?: string
  canvasProjects?: string
  defaultWorkspace?: string
  backups?: Record<string, string>
  chatBackups?: { sessions?: string; archive?: string }
  previousCanvasDir?: string
  updatedAt?: string
}

export interface StoragePolicyHooks {
  readonly defaultDownloadsDir: string
  readonly defaultCanvasDir: string
  /** 当前生效的画布数据目录（由 CanvasDesktopService 提供）。 */
  readonly canvasDataDir: () => string
  readonly relocateCanvas: (dir: string) => Promise<unknown>
  readonly setDownloadsDir: (dir: string) => Promise<void> | void
}

export interface StoragePolicyOptions {
  readonly agentDir?: string
  readonly userDataDir: string
  readonly home: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly hooks: StoragePolicyHooks
}

const CATEGORIES: readonly StorageCategory[] = ['chatHistory', 'downloads', 'canvasProjects', 'defaultWorkspace']

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

async function isLink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink()
  } catch {
    return false
  }
}

async function isDirectoryEmpty(path: string): Promise<boolean> {
  try {
    return (await readdir(path)).length === 0
  } catch {
    return true
  }
}

function normalizeInputDir(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error('请选择有效的文件夹')
  if (value.includes('\0')) throw new Error('文件夹路径无效')
  const trimmed = value.trim()
  if (!isAbsolute(trimmed)) throw new Error('请选择绝对路径文件夹')
  return resolve(trimmed)
}

function stripWin32Namespace(path: string): string {
  if (path.startsWith('\\\\?\\UNC\\')) return `\\\\${path.slice(8)}`
  if (path.startsWith('\\\\?\\')) return path.slice(4)
  return path
}

export class StoragePolicyService {
  readonly #options: StoragePolicyOptions
  readonly #file: string
  readonly #chatRoot: string
  readonly #archiveRoot: string
  #policy: StoredPolicy = { version: 1 }
  #loaded = false
  #queue: Promise<unknown> = Promise.resolve()

  constructor(options: StoragePolicyOptions) {
    this.#options = options
    this.#file = join(resolve(options.userDataDir), 'storage-policy.json')
    const agentDir = options.agentDir ?? canvasAgentDir({ home: options.home, ...(options.env === undefined ? {} : { env: options.env }) })
    this.#chatRoot = join(agentDir, 'sessions')
    this.#archiveRoot = join(agentDir, 'archive', 'sessions')
  }

  async #load(): Promise<void> {
    if (this.#loaded) return
    this.#loaded = true
    try {
      const parsed: unknown = JSON.parse(await readFile(this.#file, 'utf8'))
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        this.#policy = { ...(parsed as StoredPolicy), version: 1 }
      }
    } catch {
      this.#policy = { version: 1 }
    }
  }

  async #save(next: StoredPolicy): Promise<void> {
    const policy = { ...next, version: 1 as const, updatedAt: new Date().toISOString() }
    await mkdir(dirname(this.#file), { recursive: true })
    const temporary = `${this.#file}.${process.pid}.tmp`
    await writeFile(temporary, `${JSON.stringify(policy, null, 2)}\n`, 'utf8')
    await rename(temporary, this.#file)
    this.#policy = policy
  }

  /** 启动时读取已保存的策略（不迁移、不重建链接）。 */
  async initialize(): Promise<{ downloads: string; canvasProjects: string; defaultWorkspace: string }> {
    await this.#load()
    const downloads = this.#configuredPath('downloads') ?? this.#defaultPath('downloads')
    const canvasProjects = this.#configuredPath('canvasProjects') ?? this.#defaultPath('canvasProjects')
    const defaultWorkspace = this.#configuredPath('defaultWorkspace') ?? this.#defaultPath('defaultWorkspace')
    // 默认对话工作区即使尚未使用也先准备好，用户可以直接“不在项目中工作”与 AI 对话。
    await mkdir(defaultWorkspace, { recursive: true }).catch(() => undefined)
    if (this.#configuredPath('defaultWorkspace') === undefined) await this.#ensureDefaultWorkspaceGuide(defaultWorkspace)
    return { downloads, canvasProjects, defaultWorkspace }
  }

  async #ensureDefaultWorkspaceGuide(directory: string): Promise<void> {
    const guide = join(directory, 'AGENTS.md')
    try {
      await lstat(guide)
    } catch {
      const content = [
        '# Tarness 默认对话工作区',
        '',
        '这是 Tarness 的默认对话工作区，用户可以直接在这里与 AI 对话，让 AI 创建 SKILL、插件或整理文件。',
        '',
        '## 当用户要求创建 SKILL',
        '',
        '- 在当前工作区的 `.dsh/skills/<英文 slug>/SKILL.md` 创建文件。',
        '- 使用 YAML frontmatter，至少包含 `name`、`description`、`version`、`icon` 字段，并写清适用场景、执行步骤、检查清单和输出格式。',
        '- 创建完成后告诉用户文件路径，并提示可在能力中心刷新查看。',
        '',
        '## 当用户要求创建插件',
        '',
        '- 在当前工作区的 `.dsh/plugins/<英文 slug>/` 创建 `package.json`、`patch.yml` 和 `index.js`。',
        '- `package.json` 需包含 `name`（`tarness-plugin-<slug>`）、`version`、`description`、`type: "module"`、`main: "index.js"`、`exports`，以及 `dsh.bundle.patch: "patch.yml"`。',
        '- `patch.yml` 按本地插件格式写入 `- insert:` 条目；`index.js` 导出 `name`、`inject` 与 `apply()`。',
        '- 不要创建 `node_modules`，不要执行危险外部命令。完成后告诉用户在能力中心刷新或重启应用后启用。',
        '',
        '## 当用户要求安装现成 SKILL',
        '',
        '- 提示用户打开 能力中心 → Skills → 发现市场（ClawHub 开源技能市场），搜索并一键安装。',
        '',
      ].join('\n')
      await writeFile(guide, content, { encoding: 'utf8', flag: 'wx' }).catch(() => undefined)
    }
  }

  #serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(task, task)
    this.#queue = next.then(() => undefined, () => undefined)
    return next
  }

  #defaultPath(id: StorageCategory): string {
    if (id === 'chatHistory') return this.#chatRoot
    if (id === 'downloads') return resolve(this.#options.hooks.defaultDownloadsDir)
    if (id === 'defaultWorkspace') return resolve(this.#options.home, 'TarnessWorkspace')
    return resolve(this.#options.hooks.defaultCanvasDir)
  }

  #configuredPath(id: StorageCategory): string | undefined {
    const value = this.#policy[id]
    if (typeof value !== 'string' || value.trim().length === 0) return undefined
    const resolved = resolve(value)
    return resolved === this.#defaultPath(id) ? undefined : resolved
  }

  #effectivePath(id: StorageCategory): string {
    if (id === 'canvasProjects') {
      const current = this.#options.hooks.canvasDataDir()
      if (current && resolve(current) !== resolve(this.#options.hooks.defaultCanvasDir)) return resolve(current)
    }
    return this.#configuredPath(id) ?? this.#defaultPath(id)
  }

  async snapshot(): Promise<StoragePolicySnapshot> {
    await this.#load()
    const categories: StorageCategoryState[] = []
    for (const id of CATEGORIES) {
      const path = this.#effectivePath(id)
      const custom = path !== this.#defaultPath(id)
      const exists = await pathExists(path)
      const linked = id === 'chatHistory' ? await isLink(this.#chatRoot) : false
      categories.push({ id, path, defaultPath: this.#defaultPath(id), custom, exists, ...(id === 'chatHistory' ? { linked } : {}) })
    }
    const backups: Record<string, string> = {}
    if (this.#policy.previousCanvasDir && resolve(this.#policy.previousCanvasDir) !== resolve(this.#options.hooks.defaultCanvasDir)) {
      backups.canvasProjects = this.#policy.previousCanvasDir
    }
    const backup = this.#policy.chatBackups?.sessions ?? this.#policy.chatBackups?.archive
    if (backup && await pathExists(backup)) backups.chatHistory = backup
    return {
      categories,
      backups,
      ...(this.#policy.updatedAt === undefined ? {} : { updatedAt: this.#policy.updatedAt }),
    }
  }

  setDirectory(id: StorageCategory, rawDir: unknown): Promise<StoragePolicySnapshot> {
    return this.#serialize(async () => {
      await this.#load()
      if (!CATEGORIES.includes(id)) throw new Error('不支持的存储类型')
      const target = normalizeInputDir(rawDir)
      const current = this.#effectivePath(id)
      if (target === this.#defaultPath(id)) return await this.#restoreDefault(id)
      if (target === current) return await this.snapshot()
      if (id === 'chatHistory') await this.#applyChatHistory(target)
      else if (id === 'downloads') await this.#applyDownloads(target)
      else if (id === 'defaultWorkspace') await this.#applyDefaultWorkspace(target)
      else await this.#applyCanvasProjects(target)
      return await this.snapshot()
    })
  }

  restoreDefault(id: StorageCategory): Promise<StoragePolicySnapshot> {
    return this.#serialize(async () => {
      await this.#load()
      if (!CATEGORIES.includes(id)) throw new Error('不支持的存储类型')
      return await this.#restoreDefault(id)
    })
  }

  async #restoreDefault(id: StorageCategory): Promise<StoragePolicySnapshot> {
    if (id === 'chatHistory') await this.#unlinkChatHistory()
    else if (id === 'downloads') {
      await this.#options.hooks.setDownloadsDir(this.#defaultPath('downloads'))
      const next = { ...this.#policy }
      delete next.downloads
      await this.#save(next)
    } else if (id === 'defaultWorkspace') {
      const fallback = this.#defaultPath('defaultWorkspace')
      await mkdir(fallback, { recursive: true })
      await this.#ensureDefaultWorkspaceGuide(fallback)
      const next = { ...this.#policy }
      delete next.defaultWorkspace
      await this.#save(next)
    } else {
      const current = this.#options.hooks.canvasDataDir()
      const fallback = this.#defaultPath('canvasProjects')
      if (resolve(current) !== resolve(fallback)) {
        await mkdir(fallback, { recursive: true })
        // 迁移后新增/修改的画布工程保存在自定义目录；恢复默认前先合并回默认目录，
        // 只覆盖同名文件、不删除默认目录里原有的其他文件，避免恢复后丢失新画的工程。
        if (await pathExists(current)) {
          try {
            await cp(current, fallback, { recursive: true, force: true })
          } catch (error) {
            throw new Error(`恢复默认画布目录失败，当前目录未改动：${errorMessage(error)}`)
          }
        }
        try {
          await this.#options.hooks.relocateCanvas(fallback)
        } catch (error) {
          await Promise.resolve(this.#options.hooks.relocateCanvas(current)).catch(() => undefined)
          throw new Error(`恢复默认画布目录失败，已保留当前目录：${errorMessage(error)}`)
        }
      }
      const next = { ...this.#policy }
      delete next.canvasProjects
      delete next.previousCanvasDir
      await this.#save(next)
    }
    return await this.snapshot()
  }

  async #applyDownloads(target: string): Promise<void> {
    const previous = this.#effectivePath('downloads')
    await mkdir(target, { recursive: true })
    try {
      await this.#options.hooks.setDownloadsDir(target)
      await this.#save({ ...this.#policy, downloads: target, backups: { ...this.#policy.backups, downloads: previous } })
    } catch (error) {
      await Promise.resolve(this.#options.hooks.setDownloadsDir(previous)).catch(() => undefined)
      throw error
    }
  }

  async #applyDefaultWorkspace(target: string): Promise<void> {
    await mkdir(target, { recursive: true })
    await this.#save({ ...this.#policy, defaultWorkspace: target })
  }

  async #applyCanvasProjects(target: string): Promise<void> {
    const current = resolve(this.#options.hooks.canvasDataDir())
    const sourceExists = await pathExists(current)
    await mkdir(target, { recursive: true })
    const targetHasProjects = await pathExists(join(target, 'projects'))
    if (!targetHasProjects) {
      if (!(await isDirectoryEmpty(target))) {
        throw new Error('目标文件夹不为空且不是画布项目目录，请选择空文件夹或其他有效目录')
      }
      if (sourceExists) {
        await cp(current, target, { recursive: true, force: false, errorOnExist: false })
      }
    }
    try {
      await this.#options.hooks.relocateCanvas(target)
    } catch (error) {
      await Promise.resolve(this.#options.hooks.relocateCanvas(current)).catch(() => undefined)
      throw new Error(`画布目录切换失败，已恢复原目录：${errorMessage(error)}`)
    }
    await this.#save({
      ...this.#policy,
      canvasProjects: target,
      previousCanvasDir: current,
      backups: { ...this.#policy.backups, canvasProjects: current },
    })
  }

  async #copyIfNeeded(source: string, target: string): Promise<void> {
    await mkdir(target, { recursive: true })
    if (!await pathExists(source)) return
    const info = await lstat(source)
    if (info.isSymbolicLink() || info.isFile()) return
    if (resolve(source) === resolve(target)) return
    // force:false + errorOnExist:false：只补缺失文件，不覆盖目标里已有/更新过的内容。
    await cp(source, target, { recursive: true, force: false, errorOnExist: false })
  }

  async #applyChatHistory(target: string): Promise<void> {
    const sessionsTarget = join(target, 'sessions')
    const archiveTarget = join(target, 'archive', 'sessions')
    for (const [source, destination] of [[this.#chatRoot, sessionsTarget], [this.#archiveRoot, archiveTarget]] as const) {
      const from = resolve(await this.#readLinkTarget(source) ?? source)
      const to = resolve(destination)
      if (from === to || to.startsWith(from + sep) || from.startsWith(to + sep)) {
        throw new Error('聊天记录目录不能与原目录相同或互相嵌套')
      }
    }
    await mkdir(sessionsTarget, { recursive: true })
    await mkdir(archiveTarget, { recursive: true })
    const previousStates = new Map<'sessions' | 'archive', { linkTarget?: string; backup?: string }>()
    const pairs: Array<{ key: 'sessions' | 'archive'; linkPath: string; source: string; nextTarget: string }> = [
      { key: 'sessions', linkPath: this.#chatRoot, source: this.#chatRoot, nextTarget: sessionsTarget },
      { key: 'archive', linkPath: this.#archiveRoot, source: this.#archiveRoot, nextTarget: archiveTarget },
    ]
    // 先记录旧状态并从当前位置合并复制已有数据。
    for (const pair of pairs) {
      const linkTarget = await this.#readLinkTarget(pair.linkPath)
      previousStates.set(pair.key, linkTarget === undefined ? {} : { linkTarget })
      const source = linkTarget ?? pair.source
      if (resolve(source) !== resolve(pair.nextTarget)) await this.#copyIfNeeded(source, pair.nextTarget)
    }
    const nextBackups = { ...this.#policy.chatBackups }

    const linkPair = async (pair: { key: 'sessions' | 'archive'; linkPath: string; nextTarget: string }): Promise<void> => {
      const exists = await pathExists(pair.linkPath)
      if (!exists) {
        await mkdir(dirname(pair.linkPath), { recursive: true })
        await symlink(pair.nextTarget, pair.linkPath, process.platform === 'win32' ? 'junction' : 'dir')
        return
      }
      const info = await lstat(pair.linkPath)
      if (info.isSymbolicLink()) {
        const previousTarget = stripWin32Namespace(await readlink(pair.linkPath))
        if (resolve(previousTarget) === resolve(pair.nextTarget)) return
        await unlink(pair.linkPath)
        await mkdir(dirname(pair.linkPath), { recursive: true })
        await symlink(pair.nextTarget, pair.linkPath, process.platform === 'win32' ? 'junction' : 'dir')
        return
      }
      const backup = `${pair.linkPath}.tarness-backup-${Date.now()}`
      await rename(pair.linkPath, backup)
      previousStates.get(pair.key)!.backup = backup
      try {
        await mkdir(dirname(pair.linkPath), { recursive: true })
        await symlink(pair.nextTarget, pair.linkPath, process.platform === 'win32' ? 'junction' : 'dir')
      } catch (error) {
        await rename(backup, pair.linkPath).catch(() => undefined)
        previousStates.get(pair.key)!.backup = undefined
        throw error
      }
    }

    try {
      for (const pair of pairs) {
        await linkPair(pair)
        const backup = previousStates.get(pair.key)?.backup
        if (backup) nextBackups[pair.key] = backup
      }
      await this.#save({ ...this.#policy, chatHistory: target, chatBackups: nextBackups })
    } catch (error) {
      for (const pair of pairs) {
        const previous = previousStates.get(pair.key)
        if (!previous) continue
        const currentInfo = await lstat(pair.linkPath).catch(() => undefined)
        if (previous.linkTarget !== undefined) {
          // 换成自定义目录前本身是目录链接：切回原目标。
          if (currentInfo?.isSymbolicLink()) await this.#restoreLink(pair.linkPath, previous.linkTarget)
          else if (currentInfo === undefined) await this.#restoreLink(pair.linkPath, previous.linkTarget)
          continue
        }
        if (previous.backup) {
          if (currentInfo?.isSymbolicLink()) await unlink(pair.linkPath).catch(() => undefined)
          if (await pathExists(previous.backup)) await rename(previous.backup, pair.linkPath).catch(() => undefined)
        } else if (currentInfo?.isSymbolicLink()) {
          // 本次新建的链接：失败时撤掉，避免把空目录留给 OMP。
          await unlink(pair.linkPath).catch(() => undefined)
        }
      }
      throw new Error(`聊天记录目录切换失败，已恢复原目录：${errorMessage(error)}`)
    }
  }

  async #restoreLink(linkPath: string, target: string): Promise<void> {
    try {
      if (await pathExists(linkPath)) await unlink(linkPath)
      await mkdir(dirname(linkPath), { recursive: true })
      await symlink(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      /* 回滚尽力而为 */
    }
  }

  async #readLinkTarget(path: string): Promise<string | undefined> {
    try {
      const info = await lstat(path)
      if (!info.isSymbolicLink()) return undefined
      const target = stripWin32Namespace(await readlink(path))
      return isAbsolute(target) ? target : resolve(dirname(path), target)
    } catch {
      return undefined
    }
  }

  async #unlinkChatHistory(): Promise<void> {
    const pairs: Array<{ linkPath: string; key: 'sessions' | 'archive' }> = [
      { linkPath: this.#chatRoot, key: 'sessions' },
      { linkPath: this.#archiveRoot, key: 'archive' },
    ]
    if (!this.#policy.chatHistory) return
    const backups = this.#policy.chatBackups
    const switched: Array<{ linkPath: string; target: string; staged: string }> = []
    const staged: string[] = []
    try {
      for (const { linkPath } of pairs) {
        const target = await this.#readLinkTarget(linkPath)
        if (!target) continue
        // Copy the current tree before detaching. Restoring the old backup first
        // would lose appended frames and resurrect deleted sessions.
        const folder = await mkdtemp(linkPath + '.restore-')
        staged.push(folder)
        await cp(target, folder, { recursive: true, verbatimSymlinks: true })
        await unlink(linkPath)
        switched.push({ linkPath, target, staged: folder })
        await rename(folder, linkPath)
      }
      const next = { ...this.#policy }
      delete next.chatHistory
      delete next.chatBackups
      await this.#save(next)
    } catch (error) {
      for (const entry of switched.reverse()) {
        if (await pathExists(entry.linkPath)) await rename(entry.linkPath, entry.staged)
        await symlink(entry.target, entry.linkPath, process.platform === 'win32' ? 'junction' : 'dir')
      }
      throw error
    } finally {
      for (const folder of staged) await rm(folder, { recursive: true, force: true }).catch(() => undefined)
    }
    for (const { key, linkPath } of pairs) {
      const backup = backups?.[key]
      if (backup?.startsWith(linkPath + '.tarness-backup-') && /^\d+$/.test(backup.slice((linkPath + '.tarness-backup-').length))) {
        await rm(backup, { recursive: true, force: true }).catch(() => undefined)
      }
    }
  }
}