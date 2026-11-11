// 插件配置：走官方 Config schema（宿主把 profile 行 config 投影成设置表单）。
//
// 字段全部标 volatile：用户在设置页改完立即生效，不需要重启。
// schemastery 从 profile 的模块解析上下文加载（与宿主同一份实例），
// 拿不到就导出 undefined —— 宿主会跳过 schema，config 以普通值传入，
// 功能仍然可用，只是设置页没有表单。
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dshHome } from './paths.js'

/** profile 目录（用于按宿主的解析上下文加载 schemastery）。 */
function profileDir() {
  const name = process.env.DSH_PROFILE
  const base = profileDirFromEnv()
  return name !== undefined && name !== '' ? join(base, name) : join(base, 'web')
}

function profileDirFromEnv() {
  const dir = process.env.DSH_PROFILE_DIR
  if (dir !== undefined && dir !== '') return dirname(dir)
  return join(dshHome(), 'profiles')
}

/** 取包的真实入口（优先 exports 的 import 条目）。 */
function entryOf(requireFromProfile, name) {
  const fallback = requireFromProfile.resolve(name)
  try {
    const manifestPath = requireFromProfile.resolve(`${name}/package.json`)
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    const selfExport = manifest?.exports?.['.']
    const entry = typeof selfExport === 'string'
      ? selfExport
      : selfExport !== null && typeof selfExport === 'object'
        ? (selfExport.import ?? selfExport.default)
        : undefined
    if (typeof entry === 'string') return resolve(dirname(manifestPath), entry)
    if (typeof manifest?.main === 'string') return resolve(dirname(manifestPath), manifest.main)
  } catch {
    // exports 不可读时退回 require 解析结果。
  }
  return fallback
}

let schemaCache
try {
  const requireFromProfile = createRequire(join(profileDir(), 'package.json'))
  const entry = entryOf(requireFromProfile, '@deepseek-ai/schemastery')
  const mod = await import(pathToFileURL(entry).href)
  schemaCache = mod !== null && mod !== undefined && mod.default !== undefined ? mod.default : mod
} catch {
  schemaCache = null
}

/** 默认值：提示词关闭、删除与多选开启、设置弹窗放大关闭。 */
export const DEFAULTS = Object.freeze({
  promptEnabled: false,
  promptText: '思考过程和回复始终使用中文输出',
  deleteEnabled: true,
  batchEnabled: true,
  bigSettings: false,
})

/** 当前生效的配置快照（apply 时由宿主注入，volatile 变更时更新）。 */
let current = { ...DEFAULTS }

export function getConfig() {
  return current
}

/** 宿主物化的 volatile 引用（带 .get()）读成普通值；普通值原样保留。 */
export function snapshotConfig(config) {
  const out = {}
  for (const [key, value] of Object.entries(config ?? {})) {
    out[key] = value !== null && typeof value === 'object' && typeof value.get === 'function'
      ? value.get()
      : value
  }
  return out
}

export function applyConfig(config) {
  const snap = snapshotConfig(config)
  current = {
    promptEnabled: snap.promptEnabled === true,
    promptText: typeof snap.promptText === 'string' ? snap.promptText : DEFAULTS.promptText,
    deleteEnabled: snap.deleteEnabled !== false,
    batchEnabled: snap.batchEnabled !== false,
    bigSettings: snap.bigSettings === true,
  }
  return current
}

/** 把字段标成 volatile（旧版 schemastery 无 .volatile() 时打 meta 标记）。 */
function volatileField(field) {
  if (field === null || field === undefined) return field
  if (typeof field.volatile === 'function') return field.volatile()
  field.meta = Object.assign({}, field.meta, { volatile: true })
  return field
}

/** 宿主读取的 Config schema；schemastery 不可用时返回 undefined。 */
export function createConfigSchema() {
  const z = schemaCache
  if (z === null || z === undefined || typeof z.object !== 'function') return undefined
  return z.object({
    promptEnabled: volatileField(z.boolean().default(DEFAULTS.promptEnabled)),
    promptText: volatileField(z.string().default(DEFAULTS.promptText)),
    deleteEnabled: volatileField(z.boolean().default(DEFAULTS.deleteEnabled)),
    batchEnabled: volatileField(z.boolean().default(DEFAULTS.batchEnabled)),
    bigSettings: volatileField(z.boolean().default(DEFAULTS.bigSettings)),
  })
}
