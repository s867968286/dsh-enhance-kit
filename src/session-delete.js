// 会话删除编排：定位目录、级联 subagent、写墓碑、删目录、崩溃自愈。
//
// 顺序与理由见 docs/删除与批量删除-方案比对.md §3.4，此处只复述约束：
//   · detach 必须在 archive 之前 —— 归档期间会话仍是隐藏的，不会在
//     两帧之间闪回工作区列表；
//   · archive 必须带 stopActivity —— 否则对有运行工作的会话直接抛错，
//     而墓碑必须无条件写下去；
//   · 待收尾标记在任何变更之前落盘 —— 中途崩溃下次启动能接着删完。
//
// 本模块不接收任何调用方传入的路径。目录一律由本插件按官方编码算法
// 从 header.cwd 正向算出，再用 realpath 校验它仍在 sessions 根之内。
import { join, resolve } from 'node:path'
import { lstat, readdir, readFile, realpath, mkdir, open, rename, unlink } from 'node:fs/promises'

import { dshHome, projectionCacheDir, encodeSegment, isInside } from './paths.js'
import { disposeDir, disposeFile } from './trash.js'
import { readSessionHeader, listSessionDirNames } from './session-files.js'

/** 会话 id 的保守字符集。官方 encodeSegment 已能中和路径穿越，这里是第二道。 */
const ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/

/** 待收尾标记文件；与官方其它插件一样放在 dshHome 的 storages 下。 */
const PENDING_FILE = 'dsh-enhance-kit.pending.json'
const PENDING_VERSION = 1

/** 一次请求最多处理多少个 id（批量删除的护栏）。 */
const MAX_BATCH = 200

/** 目录扫描时并发读 header 的上限。本机实测串行 115 ms、并发 8 为 71 ms，再高无收益。 */
const SCAN_CONCURRENCY = 8

export class DeleteError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function assertId(sessionId) {
  if (typeof sessionId !== 'string' || !ID_PATTERN.test(sessionId) || sessionId === '.' || sessionId === '..') {
    throw new DeleteError('session/invalid-id', `invalid session id: ${String(sessionId)}`)
  }
  return sessionId
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 取会话存储根；优先读后端的 `root` 字段（后端可被配置到别处）。 */
function sessionsRootOf(persistence) {
  const root = persistence?.root
  return typeof root === 'string' && root !== '' ? root : join(dshHome(), 'sessions')
}

/**
 * 定位器：一次删除操作内共享，批量删除也只建一次。
 *
 * 早先的做法是每个会话调一次 `persistence.list()`（官方实现会把**每个**日志
 * 的首帧都解一遍，本机 960 个日志约 1.4 s）再调一次 `persistence.stat()`
 * （内部同样要遍历 31 个项目目录，约 25 ms）。批量删 N 个就是 N 倍 —— 这是
 * 删除时 node 进程 CPU 飙升的主因。
 *
 * 这里改成：项目目录名 readdir 一次（31 项），按编码后的 id 直接拼路径逐个
 * lstat 反查（31 次 lstat 约 3 ms，只碰元数据不读文件），header 只读命中的
 * 那个目录的首帧（约 0.2 ms）。
 */
function createLocator(persistence) {
  const root = sessionsRootOf(persistence)
  /** id → 目录列表（lstat 反查结果）。 */
  const dirs = new Map()
  /** 目录 → header（含「读不出来」的 undefined）。 */
  const headers = new Map()
  /** 项目目录 → parentSession → 子会话 id 列表。 */
  const childIndex = new Map()
  let projectDirsPromise

  const projectDirs = async () => {
    projectDirsPromise ??= readdir(root, { withFileTypes: true })
      .then((entries) => entries.filter((e) => e.isDirectory()).map((e) => e.name))
      .catch(() => [])
    return projectDirsPromise
  }

  /** id → 已确认所在的项目目录（扫描时顺带得知，用于把反查缩到 1 次 lstat）。 */
  const projectHints = new Map()

  /** 该会话可能占用的所有目录，纯元数据反查，不读文件内容。 */
  const dirsOf = async (sessionId) => {
    const cached = dirs.get(sessionId)
    if (cached !== undefined) return cached
    const encoded = encodeSegment(sessionId)
    const hint = projectHints.get(sessionId)
    const found = []
    // 扫描过该项目目录的（绝大多数子会话），只需 1 次 lstat；否则退回全域反查。
    for (const projectDir of hint === undefined ? (await projectDirs()).map((p) => join(root, p)) : [hint]) {
      const candidate = join(projectDir, encoded)
      try {
        const info = await lstat(candidate)
        if (info.isDirectory() || info.isSymbolicLink()) found.push(candidate)
      } catch {
        // 不存在即跳过；这是反查，不是断言。
      }
    }
    if (found.length === 0 && hint !== undefined) {
      projectHints.delete(sessionId)
      return dirsOf(sessionId)
    }
    dirs.set(sessionId, found)
    return found
  }

  /** 读某个会话目录的 header；读不出来返回 undefined（调用方须当作「不知道」）。 */
  const headerOf = async (dir) => {
    if (headers.has(dir)) return headers.get(dir)
    const header = await readSessionHeader(dir).catch(() => undefined)
    headers.set(dir, header)
    return header
  }

  /** 某个项目目录下的 parentSession → 子会话，只扫这一个目录。 */
  const childrenIn = async (projectDir) => {
    const cached = childIndex.get(projectDir)
    if (cached !== undefined) return cached
    const names = await listSessionDirNames(projectDir)
    const children = new Map()
    let cursor = 0
    // 读 header 是 I/O 密集的；限并发比串行快约 1.6 倍，再往上没有收益。
    const worker = async () => {
      for (;;) {
        const index = cursor
        cursor += 1
        if (index >= names.length) return
        const header = await headerOf(join(projectDir, names[index]))
        if (header === undefined || header === null) continue
        if (header.origin !== 'subagent') continue
        if (header.parentSession === undefined || header.parentSession === null) continue
        const parent = String(header.parentSession)
        const child = String(header.id ?? names[index])
        // 扫描时就知道了它的确切项目目录，后续 dirsOf 只需 1 次 lstat。
        projectHints.set(child, projectDir)
        const list = children.get(parent)
        if (list === undefined) children.set(parent, [child])
        else list.push(child)
      }
    }
    await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, names.length) }, worker))
    childIndex.set(projectDir, children)
    return children
  }

  return { root, dirsOf, headerOf, childrenIn, projectDirs }
}

/** 目录是否直接位于会话根的项目层之下（`<root>/<项目键>/<会话id>`）。 */
function projectDirOf(root, dir) {
  const relative = dir.slice(root.length).replace(/^[\\/]+/, '')
  const separator = relative.search(/[\\/]/)
  return separator === -1 ? undefined : join(root, relative.slice(0, separator))
}

// ---------------------------------------------------------------------------
// 待收尾标记
// ---------------------------------------------------------------------------

function pendingPath() {
  return join(dshHome(), 'storages', PENDING_FILE)
}

/**
 * 读标记。文件不存在 → 空表；文件损坏 → 抛错（宁可让删除失败，也不能
 * 把「读不出来」当成「没有待收尾项」，那会让已写下的墓碑永远没人清）。
 */
async function readPending() {
  let text
  try {
    text = await readFile(pendingPath(), 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new DeleteError('session/pending-unreadable', 'the pending-delete marker is not valid JSON')
  }
  const entries = Array.isArray(parsed?.entries) ? parsed.entries : []
  return entries.filter((e) => typeof e?.id === 'string')
}

async function writePending(entries) {
  const path = pendingPath()
  await mkdir(join(dshHome(), 'storages'), { recursive: true })
  // 原子写：同目录临时文件（O_EXCL 独占创建）→ fsync 刷盘 → rename 覆盖。
  // 早先直接 writeFile 覆盖正式文件，进程写到一半被杀会留下截断 JSON，下次
  // 启动 readPending 解析失败就把「收尾/删除入口」整条堵死。rename 是原子的：
  // 磁盘上要么是旧内容、要么是完整新内容，绝不会出现半截。
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  const data = JSON.stringify({ version: PENDING_VERSION, entries }, null, 2)
  let handle
  try {
    handle = await open(tmp, 'wx')
    await handle.writeFile(data, 'utf8')
    await handle.sync()
  } finally {
    await handle?.close()
  }
  try {
    await rename(tmp, path)
  } catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
}

async function addPending(sessionId, workspaceIds) {
  const entries = await readPending()
  const next = entries.filter((e) => e.id !== sessionId)
  next.push({ id: sessionId, workspaces: workspaceIds, at: new Date().toISOString() })
  await writePending(next)
}

async function removePending(sessionId) {
  const entries = await readPending()
  const next = entries.filter((e) => e.id !== sessionId)
  if (next.length !== entries.length) await writePending(next)
}

// ---------------------------------------------------------------------------
// 现状探测
// ---------------------------------------------------------------------------

/** 会话是否在本进程里活着（打开着）。无法判定时按「活着」处理，交给调用方决定。 */
function isLive(ctx, sessionId) {
  const sessions = ctx.get('sessions')
  if (sessions === undefined || sessions === null || typeof sessions.get !== 'function') {
    return { live: false, known: false }
  }
  try {
    return { live: sessions.get(sessionId) !== undefined, known: true }
  } catch {
    return { live: false, known: false }
  }
}

/** 是否有模型步骤正在执行。读不到就当作不在跑（只能放宽、不能收紧）。 */
function isRunning(ctx, sessionId) {
  const agents = ctx.get('agents')
  if (agents === undefined || agents === null || typeof agents.get !== 'function') return false
  try {
    return agents.get(sessionId)?.status === 'running'
  } catch {
    return false
  }
}

/** 从 subagents 投影补全后代（内存态；磁盘 header 可能缺失或尚未 flush）。读不出返回空。 */
async function inMemoryDescendants(ctx, rootId) {
  const subagents = ctx.get('subagents')
  if (subagents === undefined || subagents === null || typeof subagents.listDescendants !== 'function') return []
  try {
    const list = await subagents.listDescendants(rootId)
    if (!Array.isArray(list)) return []
    return list
      .filter((entry) => entry !== null && typeof entry === 'object' && entry.id !== undefined && entry.id !== null)
      .map((entry) => ({
        id: String(entry.id),
        depth: typeof entry.depth === 'number' && entry.depth > 0 ? entry.depth : 1,
      }))
      .filter((entry) => entry.id !== '' && entry.id !== String(rootId))
  } catch {
    // 投影未挂载（SUBAGENT_CONTROL_PROJECTIONS_UNAVAILABLE）或其它异常：忽略。
    // 磁盘 header 扫描仍是主来源，这里只是补漏。
    return []
  }
}

/**
 * 目标会话的 subagent 后代，最深优先。
 *
 * 官方侧栏从不渲染 `origin === 'subagent'` 的会话（渲染期过滤），所以漏掉
 * 的子会话会成为「看不见也点不到」的孤儿。最深优先是为了崩在中途时可重入：
 * 剩下的每个孩子其父都还在盘上，再跑一次仍能找到它。
 *
 * 子会话一定与父会话同属一个项目目录（继承父的 cwd，header 里 cwd 为空时
 * 官方退回 `_no-cwd`），所以只扫父会话所在的那一个目录，不再全库列举。
 * 每层都从「该父的父目录」开始扫，是为了容忍跨目录的历史数据。
 */
async function descendantsOf(ctx, locator, rootId) {
  const scanned = new Set()
  const depth = new Map([[rootId, 0]])
  const ordered = []

  const walk = async (parent, level) => {
    const parents = await locator.dirsOf(parent)
    const seed = parents.length > 0 ? parents : [locator.root]
    for (const dir of seed) {
      const projectDir = dir === locator.root ? locator.root : projectDirOf(locator.root, dir)
      if (projectDir === undefined || scanned.has(`${projectDir}\u0000${parent}`)) continue
      scanned.add(`${projectDir}\u0000${parent}`)
      for (const child of (await locator.childrenIn(projectDir)).get(parent) ?? []) {
        if (depth.has(child)) continue
        depth.set(child, level)
        ordered.push(child)
        await walk(child, level + 1)
      }
    }
  }
  await walk(rootId, 1)
  // 磁盘 header 损坏或尚未 flush 的实时子会话扫不出来，从 subagents 投影补全。
  // 只补「确实有独立磁盘目录」的：纯内存/旁注若没有目录就没有文件可删，硬塞
  // 进来只会在 deleteOne 里变成 not-found 噪音。
  for (const entry of await inMemoryDescendants(ctx, rootId)) {
    if (depth.has(entry.id)) continue
    const dirs = await locator.dirsOf(entry.id)
    if (dirs.length === 0) continue
    depth.set(entry.id, entry.depth)
    ordered.push(entry.id)
  }
  // 深的后代先删：级别降序即最深优先。
  return ordered.sort((a, b) => (depth.get(b) ?? 0) - (depth.get(a) ?? 0))
}

// ---------------------------------------------------------------------------
// 删除
// ---------------------------------------------------------------------------

/**
 * 删除一个会话（不含级联），调用方保证已通过拒绝条件检查。
 * @returns `{ live, warnings, notes }`；notes 是删除成功后的说明性提示，不按错误处理。
 */
async function deleteOne(ctx, sessionId, { locator, workspaces, registry }) {
  const warnings = []
  const notes = []
  const live = isLive(ctx, sessionId)

  const dirs = await locator.dirsOf(sessionId)

  if (dirs.length === 0 && !live.live) {
    throw new DeleteError('session/not-found', `session "${sessionId}" does not exist`)
  }

  // 待收尾标记先落盘。它必须早于任何变更：中途崩溃时标记是唯一让下次启动
  // 知道「这条删到一半」的凭据。
  const accounted = workspaces.filter((w) => w.sessionIds.includes(sessionId))
  let markerDurable = false
  try {
    await addPending(sessionId, accounted.map((w) => String(w.id)))
    markerDurable = true
  } catch (error) {
    if (live.live) throw error
    warnings.push(`待收尾标记写入失败（${messageOf(error)}），本次删除不具备崩溃安全`)
  }

  // detach 在 archive 之前。accounted 为空时退化为全部工作区扫描：header 的
  // cwd 对不上目录时 sessionIds 会把它过滤掉，那时仍可能残留在账本里。
  const detachTargets = accounted.length > 0 ? accounted : workspaces
  for (const workspace of detachTargets) {
    try {
      await workspace.detachSession(sessionId)
    } catch (error) {
      warnings.push(`无法从工作区「${String(workspace.id)}」移除：${messageOf(error)}`)
    }
  }

  // 墓碑。stopActivity 是必须的：不带它，有运行工作的会话会让 archive 抛错，
  // 而墓碑恰恰是这一刻最需要写下去的东西。
  let tombstoned = false
  if (markerDurable) {
    try {
      await registry.archiveSession(sessionId, { stopActivity: true })
      tombstoned = true
    } catch (error) {
      warnings.push(`归档集合写入失败（${messageOf(error)}），下次启动会继续完成删除`)
    }
  }

  // 文件：会话目录 + 投影缓存。
  const realRoot = await realpath(locator.root).catch(() => resolve(locator.root))
  for (const dir of dirs) {
    try {
      const info = await lstat(dir)
      if (info.isSymbolicLink()) {
        warnings.push(`跳过符号链接目标：${dir}`)
        continue
      }
      const realDir = await realpath(dir)
      if (!isInside(realRoot, realDir)) {
        warnings.push(`目录不在会话根内，已跳过：${dir}`)
        continue
      }
      await disposeDir(realDir)
    } catch (error) {
      if (error?.code === 'ENOENT') warnings.push(`会话目录已不存在：${dir}`)
      else warnings.push(`会话目录删除失败：${dir}（${messageOf(error)}）`)
    }
  }
  if (dirs.length === 0) warnings.push('未能在会话根下定位到会话目录，仅完成了账本与元数据清理')

  const cacheDir = projectionCacheDir()
  const cacheFile = join(cacheDir, `${sessionId}.json`)
  try {
    const info = await lstat(cacheFile)
    if (info.isFile()) await disposeFile(cacheFile)
  } catch {
    // 缓存不存在是正常情况。
  }

  // 冷会话当场收尾：没有内存副本会活在删除之后，墓碑和标记留着只会让这条
  // 永远隐藏。文件阶段有警告则保留，交给下次启动重试，避免「报告已删但还
  // 能列出来」。
  if (markerDurable && !live.live) {
    if (warnings.length === 0) {
      try {
        if (tombstoned) await registry.unarchiveSession(sessionId)
        await removePending(sessionId)
      } catch (error) {
        warnings.push(`文件已删除但账本收尾失败（${messageOf(error)}），下次启动会继续`)
      }
    } else {
      warnings.push('删除保留在待收尾队列中，下次启动会继续')
    }
  }

  // 会话仍活在内存里（打开着或刚聊过、agent 未释放）。插件层没有 dispose 能力
  // （AgentHandle.dispose 只在 create/resume 调用方手里），磁盘记录虽已删，内存
  // 副本要到进程重启才消失；A′ 不硬拦，只如实告警，让用户知道刷新后可能再现。
  if (live.live) {
    notes.push(`会话「${sessionId}」仍打开在运行内存中，磁盘记录已删除；彻底释放需重启 DSH，刷新列表时它可能再次出现`)
  }

  // 广播移除，让所有已连接的客户端立刻把这一行丢掉。级联的子会话也要广播：
  // 官方侧栏是在渲染期过滤 subagent 行，不是把它们挡在 store 之外。
  try {
    ctx.emit('api-session/removed', sessionId)
  } catch {
    // 纯展示用：漏一次广播只是让列表刷新得晚一点。
  }

  return { live: live.live, warnings, notes }
}

/**
 * 删除一个会话及其 subagent 子树。
 * @param options.currentSessionId 客户端声明的当前会话；等于目标时拒绝。
 */
export async function deleteSession(ctx, sessionId, options = {}) {
  assertId(sessionId)
  if (options.currentSessionId === sessionId) {
    throw new DeleteError('session/current', '不能删除当前正在查看的会话，请先切换到其它会话')
  }
  const persistence = ctx.get('sessionPersistence')
  const registry = ctx.get('workspaceRegistry')
  if (persistence === undefined || persistence === null) {
    throw new DeleteError('session/unavailable', '会话存储服务不可用')
  }
  if (registry === undefined || registry === null) {
    throw new DeleteError('session/unavailable', '工作区服务不可用')
  }

  // 批量删除时由调用方共享同一个 locator：项目目录 readdir 与各会话的 lstat
  // 反查结果都能复用，N 个会话不必做 N 遍。
  const locator = options.locator ?? createLocator(persistence)
  // 工作区账本每次现取：detach 会改写它，缓存下来会让后续会话的 accounted 失真。
  const workspaces = registry.list()

  const descendants = await descendantsOf(ctx, locator, sessionId)

  const targets = [sessionId, ...descendants]
  for (const id of targets) {
    if (isRunning(ctx, id)) {
      throw new DeleteError(
        'session/running',
        id === sessionId
          ? '该会话正在运行，请等它结束后再删除'
          : `子会话 ${id} 正在运行，请先停止`,
      )
    }
  }

  const warnings = []
  const notes = []
  const deletedSubagents = []
  // 最深优先；单个子会话失败不中断整棵子树，它已经进了待收尾队列。
  for (const id of descendants) {
    try {
      const result = await deleteOne(ctx, id, { locator, workspaces, registry })
      deletedSubagents.push(id)
      warnings.push(...result.warnings)
      notes.push(...result.notes)
    } catch (error) {
      warnings.push(`子会话 ${id} 删除失败：${messageOf(error)}`)
    }
  }

  const result = await deleteOne(ctx, sessionId, { locator, workspaces, registry })
  warnings.push(...result.warnings)
  notes.push(...result.notes)

  return {
    sessionId,
    live: result.live,
    warnings,
    notes,
    ...(deletedSubagents.length > 0
      ? { subagents: { total: deletedSubagents.length, sessionIds: deletedSubagents } }
      : {}),
  }
}

/** 批量删除。逐个独立成败，整体不因一个失败而中断。 */
export async function deleteSessions(ctx, sessionIds, options = {}) {
  if (!Array.isArray(sessionIds)) throw new DeleteError('session/invalid-id', 'sessionIds must be an array')
  if (sessionIds.length === 0) return { results: [] }
  if (sessionIds.length > MAX_BATCH) {
    throw new DeleteError('session/too-many', `一次最多删除 ${MAX_BATCH} 个会话`)
  }
  // 整批共享一个 locator：项目目录 readdir 一次，同项目内的会话共用 lstat 与
  // header 缓存 —— 否则删 50 个就要把 31 个项目目录反查 50 遍。
  const persistence = ctx.get('sessionPersistence')
  const locator = persistence === undefined || persistence === null
    ? undefined
    : createLocator(persistence)
  const results = []
  for (const sessionId of sessionIds) {
    try {
      const value = await deleteSession(ctx, sessionId, { ...options, locator })
      results.push({ sessionId, ok: true, value })
    } catch (error) {
      results.push({
        sessionId: String(sessionId),
        ok: false,
        error: { code: error?.code ?? 'session/delete-failed', message: messageOf(error) },
      })
    }
  }
  return { results }
}

/** 批量归档。 */
export async function archiveSessions(ctx, sessionIds) {
  if (!Array.isArray(sessionIds)) throw new DeleteError('session/invalid-id', 'sessionIds must be an array')
  if (sessionIds.length > MAX_BATCH) {
    throw new DeleteError('session/too-many', `一次最多归档 ${MAX_BATCH} 个会话`)
  }
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined || registry === null) {
    throw new DeleteError('session/unavailable', '工作区服务不可用')
  }
  const results = []
  for (const raw of sessionIds) {
    const sessionId = String(raw)
    try {
      assertId(sessionId)
      await registry.archiveSession(sessionId, { stopActivity: true })
      results.push({ sessionId, ok: true })
    } catch (error) {
      results.push({
        sessionId,
        ok: false,
        error: { code: error?.code ?? 'session/archive-failed', message: messageOf(error) },
      })
    }
  }
  return { results }
}

// ---------------------------------------------------------------------------
// 启动自愈
// ---------------------------------------------------------------------------

/**
 * 收尾上次没删完的会话。
 *
 * 跳过仍然活着的：它们的文件可能已经被删（那正是墓碑存在的原因），但内存里
 * 还有副本，收尾要等下一次冷启动。liveness 读不出来时也保持排队 —— 这是
 * 无人值守的路径，判断不了就不动。
 */
export async function sweepPending(ctx) {
  const persistence = ctx.get('sessionPersistence')
  const registry = ctx.get('workspaceRegistry')
  if (persistence === undefined || persistence === null) return { deleted: [], remaining: [], warnings: [] }
  if (registry === undefined || registry === null) return { deleted: [], remaining: [], warnings: [] }

  let entries
  try {
    entries = await readPending()
  } catch (error) {
    return { deleted: [], remaining: [], warnings: [`待收尾标记不可读：${messageOf(error)}`] }
  }

  const locator = createLocator(persistence)
  const realRoot = await realpath(locator.root).catch(() => resolve(locator.root))
  const deleted = []
  const remaining = []
  const warnings = []

  for (const entry of entries) {
    const liveness = isLive(ctx, entry.id)
    if (!liveness.known || liveness.live) {
      remaining.push(entry.id)
      continue
    }
    const dirs = await locator.dirsOf(entry.id)
    let failed = false
    for (const dir of dirs) {
      try {
        const info = await lstat(dir)
        if (info.isSymbolicLink()) continue
        const realDir = await realpath(dir)
        if (!isInside(realRoot, realDir)) continue
        await disposeDir(realDir)
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        failed = true
        warnings.push(`待收尾会话 ${entry.id} 的目录删除失败：${dir}（${messageOf(error)}）`)
      }
    }
    const cacheFile = join(projectionCacheDir(), `${entry.id}.json`)
    try {
      if ((await lstat(cacheFile)).isFile()) await disposeFile(cacheFile)
    } catch {
      // 不存在即无需清理。
    }
    if (!failed) {
      try {
        await registry.unarchiveSession(entry.id)
      } catch {
        // 可能本来就不在归档集合里。
      }
      try {
        await removePending(entry.id)
      } catch (error) {
        warnings.push(`待收尾会话 ${entry.id} 的标记清理失败：${messageOf(error)}`)
      }
      deleted.push(entry.id)
      try {
        ctx.emit('api-session/removed', entry.id)
      } catch {
        // 启动期还没有客户端连着，漏掉无妨。
      }
    } else {
      remaining.push(entry.id)
    }
  }

  return { deleted, remaining, warnings }
}
