#!/usr/bin/env node
/**
 * 修正无限画布设置弹窗的前端入口。
 *
 * 上游 @basketikun/infinite-canvas 的打包产物里内置了「渠道 / Agent配置 / 插件 /
 * 本地代理 / 对象存储 / 本地存储」等设置页签。Tarness 已统一接管模型与插件配置，
 * 这些页签不应出现；此前由注入脚本在渲染后再打 data-tarness-hidden 隐藏，打开设置
 * 时会先闪一下。这里直接从画布前端源码（打包后的 UI 资源）中删除这些页签条目，
 * 让它们不再参与渲染。
 *
 * 脚本可重复执行（幂等）；如果上游包版本更新导致结构变化，会明确报错而不是静默跳过。
 */
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const explicitDir = process.argv[2]
const packageDirs = explicitDir
  ? [resolve(explicitDir)]
  : [
      join(repoRoot, 'packages', 'canvas', 'canvas', 'node_modules', '@basketikun', 'infinite-canvas'),
      join(repoRoot, 'node_modules', '@basketikun', 'infinite-canvas'),
    ]

const UNWANTED_TAB_IDS = [
  'builtin:channels',
  'builtin:external-agent',
  'builtin:plugins',
  'builtin:local-proxy',
  'builtin:object-storage',
  'builtin:local-storage',
]

const PATCHED_TABS = [
  '{id:"builtin:appearance",title:"外观",icon:d.jsx(pK,{className:"size-[18px]"}),Content:vnt}',
  '{id:"builtin:preferences",title:"偏好设置",icon:d.jsx(ac,{className:"size-[18px]"}),Content:rft}',
  '{id:"builtin:prompt-sources",title:"提示词来源",icon:d.jsx(vOe,{className:"size-[18px]"}),Content:vft}',
].join(',')

function patchBundle(source) {
  const marker = 'const wft=['
  const start = source.indexOf(marker)
  if (start === -1) throw new Error('未找到设置页签列表 wft 的定义')
  const tail = '].filter(e=>!e.hidden);'
  const end = source.indexOf(tail, start)
  if (end === -1) throw new Error('未找到设置页签列表的结束标记')
  const current = source.slice(start + marker.length, end)
  const hasUnwanted = UNWANTED_TAB_IDS.some((id) => current.includes(`id:"${id}"`))
  if (!hasUnwanted) {
    if (current === PATCHED_TABS) return { source, changed: false }
    throw new Error('设置页签列表结构已变化，无法确认是否已应用补丁')
  }
  const next = `${source.slice(0, start)}${marker}${PATCHED_TABS}${source.slice(end)}`
  return { source: next, changed: true }
}

function findUiAssets(packageDir) {
  const assetsDir = join(packageDir, 'dist', 'ui', 'assets')
  if (!existsSync(assetsDir)) return packageDir
  return assetsDir
}

let checked = 0
let patched = 0
const seen = new Set()
for (const configuredDir of packageDirs) {
  if (!existsSync(configuredDir)) continue
  const packageDir = realpathSync(configuredDir)
  if (seen.has(packageDir)) continue
  seen.add(packageDir)
  const assetsDir = findUiAssets(packageDir)
  if (assetsDir === packageDir) {
    throw new Error(`未找到画布 UI 资源目录：${packageDir}`)
  }
  const bundles = readdirSync(assetsDir).filter((name) => name.endsWith('.js'))
  let matched = false
  for (const name of bundles) {
    const file = join(assetsDir, name)
    const before = readFileSync(file, 'utf8')
    if (!before.includes('const wft=[') || !before.includes('builtin:appearance')) continue
    matched = true
    checked++
    const result = patchBundle(before)
    if (result.changed) {
      writeFileSync(file, result.source, 'utf8')
      patched++
      console.log(`[canvas-ui] 已移除画布设置中的多余页签：${name}`)
    } else {
      console.log(`[canvas-ui] 画布设置页签已是精简版本：${name}`)
    }
  }
  if (!matched) throw new Error(`未在画布 UI 资源中找到设置页签定义：${assetsDir}`)
}

if (checked === 0) {
  throw new Error('未找到 @basketikun/infinite-canvas，请先安装依赖')
}
console.log(`[canvas-ui] 完成（检查 ${checked} 个前端资源，更新 ${patched} 个）`)