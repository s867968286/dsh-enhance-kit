// 会话存储路径推导（与官方 JSONL 后端同一套编码算法）。
//
// 官方把会话放进 `<DSH_HOME>/sessions/<项目键>/<编码后的会话 id>/`，
// 项目键由 cwd 推导。这里复刻同一算法，用于「定位要删除的目录」与
// 「校验删除目标确实落在 sessions 根内」。算法本身很短，复刻比反向
// 解析目录名更可靠（目录名是不可逆的截断结果）。
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'

/** DSH 主目录；优先环境变量，与官方 `dshHome()` 同口径。 */
export function dshHome() {
  const fromEnv = process.env.DSH_HOME
  return fromEnv !== undefined && fromEnv !== '' ? fromEnv : join(homedir(), '.dsh')
}

/** 投影缓存目录（`<dshHome>/storages/session_projcache/sessions/`，实测布局）。 */
export function projectionCacheDir() {
  return join(dshHome(), 'storages', 'session_projcache', 'sessions')
}

/** 把任意字符串编码成一个安全的路径段（官方 encodeSegment 同算法）。 */
export function encodeSegment(raw) {
  if (raw.length === 0) throw new Error('cannot encode an empty path segment')
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    out += ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)
      ? ch
      : `~${raw.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')}`
  }
  return out
}

/**
 * 由 cwd 推导项目目录名（官方 projectKey 同算法）。
 * 分隔符折叠成单个 `-`，不可打印字符用 `~XXXX` 转义，首尾补 `--`，截断到 251。
 */
export function projectKey(cwd) {
  if (cwd.length === 0) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i += 1) {
    const ch = cwd[i]
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += `~${cwd.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')}`
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

/** 会话私有目录：`<sessions>/<cwd 的项目键>/<编码 id>`；没有 cwd 时归入 `_no-cwd`。 */
export function sessionDirOf(sessionsRoot, cwd, sessionId) {
  const project = cwd === undefined || cwd === ''
    ? '_no-cwd'
    : projectKey(cwd)
  return join(sessionsRoot, project, encodeSegment(sessionId))
}

/**
 * 判定 `target` 是否落在 `root` 内部（不跟随符号链接的那一层判断）。
 * 删除是不可逆操作，路径必须由本插件按官方算法算出来再校验一次，
 * 绝不接受调用方传入的路径。
 */
export function isInside(root, target) {
  const base = resolve(root)
  const full = resolve(target)
  return full === base || full.startsWith(base.endsWith(sep) ? base : base + sep)
}
