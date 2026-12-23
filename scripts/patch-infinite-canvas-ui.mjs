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

// The upstream storage adapter serializes writes per collection. A pending
// request otherwise blocks all later deletes (including retries) in this view.
function patchProjectDeletion(assetsDir, bundles) {
  const patches = [
    {
      file: 'index-', before: 'async function De(t,e,r=!1){try{const n=await fetch(t,e);',
      after: 'async function De(t,e,r=!1){try{const n=await fetch(t,t.startsWith("/api/storage/")&&!e?.signal?{...e,signal:AbortSignal.timeout(20000)}:e);',
    },
    {
      file: 'mermaid-', before: 'await i([e]),await a.getState().flush(e),await a.getState().deleteProjectThreads([e]),await n.deleteProjects([e])',
      // Time out each prerequisite separately. Never resume the destructive
      // sequence after a timed-out prerequisite resolves in the background.
      after: 'const waitForCanvas=async task=>{let timer;try{return await Promise.race([task,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("Canvas operation timed out")),25000)})])}finally{clearTimeout(timer)}};await waitForCanvas(i([e])),await waitForCanvas(a.getState().flush(e)),await waitForCanvas(a.getState().deleteProjectThreads([e])),await n.deleteProjects([e])',
    },
    {
      file: 'runtime-', before: 'for(;r.has(M)||i.has(M);)await Promise.allSettled([r.get(M)?.promise,i.get(M)?.promise]);',
      after: 'for(;r.has(M)||i.has(M);){const writes=[r.get(M)?.promise,i.get(M)?.promise].filter(Boolean);if(!writes.length)throw new Ze("STORAGE_UNAVAILABLE");let timer;try{await Promise.race([Promise.allSettled(writes),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Ze("STORAGE_UNAVAILABLE")),25000)})])}finally{clearTimeout(timer)}}',
    },
  ]
  for (const { file, before, after } of patches) {
    const found = bundles.filter(name => name.startsWith(file)).some(name => {
      const path = join(assetsDir, name)
      const source = readFileSync(path, 'utf8')
      if (source.includes(after)) return true
      if (!source.includes(before)) return false
      writeFileSync(path, source.replace(before, () => after), 'utf8')
      return true
    })
    if (!found) throw new Error('画布删除流程版本不匹配 ' + file)
  }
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
  patchProjectDeletion(assetsDir, bundles)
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