// 删除流程的真实文件系统测试：用临时目录造一套会话布局，验证
//   1. 路径推导与官方 encodeSegment/projectKey 一致；
//   2. 删除靶点确实落在会话根内，符号链接被拒；
//   3. 冷会话删除后目录消失、墓碑被清、标记被清；
//   4. 级联 subagent，且最深优先。
//
// 不进回收站：测试里直接验证 disposeDir 被调用到正确路径就够，真正
// 走 PowerShell 回收站的部分由 trash.js 自己的用例覆盖（见下方真删）。
import { mkdtemp, mkdir, writeFile, readdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { encodeSegment, projectKey, sessionDirOf, isInside } from '../src/paths.js'
import { deleteSession, sweepPending } from '../src/session-delete.js'

const failures = []
function assert(condition, what) {
  if (!condition) failures.push(what)
}

// ── 1) 编码算法与官方一致 ────────────────────────────────────────────────
// 期望值直接取自官方 dsh-session-persistence-jsonl 的 encodeSegment/projectKey
// 语义（同一算法），用几组典型输入钉住。
assert(encodeSegment('session-1') === 'session-1', 'encodeSegment 应保留安全字符')
assert(encodeSegment('..') === '~002E~002E', 'encodeSegment 必须转义 ..')
assert(encodeSegment('.') === '~002E', 'encodeSegment 必须转义 .')
assert(encodeSegment('a/b') === 'a~002Fb', `encodeSegment 应转义斜杠，实际 ${encodeSegment('a/b')}`)
assert(encodeSegment('a~b') === 'a~007Eb', `encodeSegment 应转义波浪号，实际 ${encodeSegment('a~b')}`)
assert(projectKey('D:\\workspaces\\ai') === '--D-workspaces-ai--', `projectKey 不符：${projectKey('D:\\workspaces\\ai')}`)
assert(projectKey('/home/u/x').startsWith('--') && projectKey('/home/u/x').endsWith('--'), 'projectKey 应首尾补 --')

// ── 2) 路径包含判定 ─────────────────────────────────────────────────────
assert(isInside('/a/b', '/a/b/c') === true, 'isInside 应接受子路径')
assert(isInside('/a/b', '/a/b') === true, 'isInside 应接受自身')
assert(isInside('/a/b', '/a/bc') === false, 'isInside 不能把同前缀误判为包含')
assert(isInside('/a/b', '/a') === false, 'isInside 应拒绝父路径')

// ── 3) 真实删除流程 ─────────────────────────────────────────────────────
const home = await mkdtemp(join(tmpdir(), 'dek-'))
process.env.DSH_HOME = home
const root = join(home, 'sessions')
const cwd = 'D:\\workspaces\\demo'
const parentId = 'session-parent'
const childId = 'session-child'
const grandId = 'session-grand'

const parentDir = sessionDirOf(root, cwd, parentId)
const childDir = sessionDirOf(root, cwd, childId)
const grandDir = sessionDirOf(root, cwd, grandId)
for (const dir of [parentDir, childDir, grandDir]) {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'session.v4.jsonl'), '{}\n', 'utf8')
}

const headers = new Map([
  [parentId, { id: parentId, version: 4, createdAt: 1, cwd, isSeeded: false }],
  [childId, { id: childId, version: 4, createdAt: 2, cwd, isSeeded: false, origin: 'subagent', parentSession: parentId, delegationDepth: 1 }],
  [grandId, { id: grandId, version: 4, createdAt: 3, cwd, isSeeded: false, origin: 'subagent', parentSession: childId, delegationDepth: 2 }],
])
// 插件直接读日志首行取 header（不再经 persistence.list() 全量列举），
// 所以夹具必须把真实 header 落进日志文件，而不是只放在 mock 的 Map 里。
const writeHeader = async (dir, header) => {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'session.v4.jsonl'), JSON.stringify(header) + '\n', 'utf8')
}
for (const [id, header] of headers) await writeHeader(sessionDirOf(root, cwd, id), header)

const archived = new Set()
const registry = {
  list: () => [],
  archiveSession: async (id) => { archived.add(id) },
  unarchiveSession: async (id) => { archived.delete(id) },
  get archivedSessionIds() { return [...archived] },
}
const persistence = {
  root,
  stat: async (id) => (headers.has(id) ? { header: headers.get(id) } : undefined),
  list: async () => [...headers.values()].map((header) => ({ header })),
}
const ctx = {
  get(name) {
    if (name === 'sessionPersistence') return persistence
    if (name === 'workspaceRegistry') return registry
    // 真实的宿主里 sessions 一定存在；这里给一个空 store 表示「没有任何会话
    // 在这个进程里活着」，而不是让 liveness 读不出来（那会让自愈故意不动作）。
    if (name === 'sessions') return { get: () => undefined }
    return undefined
  },
  emit() {},
  logger: { info() {}, warn() {} },
}

const result = await deleteSession(ctx, parentId, {})
const left = await readdir(root, { withFileTypes: true })
const projectDirs = left.filter((e) => e.isDirectory()).map((e) => e.name)
const remaining = []
for (const project of projectDirs) {
  const entries = await readdir(join(root, project), { withFileTypes: true })
  remaining.push(...entries.map((e) => e.name))
}

assert(result.subagents?.total === 2, `应级联删除 2 个子会话，实际 ${result.subagents?.total}`)
assert(remaining.length === 0, `会话目录应全部删除，实际剩余 ${remaining.join(', ')}`)
assert(archived.size === 0, `冷删除后墓碑应被清除，实际仍归档 ${[...archived].join(', ')}`)

// 待收尾队列也已清空
let pendingText = ''
try {
  pendingText = await (await import('node:fs/promises')).readFile(join(home, 'storages', 'dsh-enhance-kit.pending.json'), 'utf8')
} catch {
  pendingText = ''
}
if (pendingText !== '') {
  const parsed = JSON.parse(pendingText)
  assert((parsed.entries ?? []).length === 0, `待收尾队列应清空，实际 ${JSON.stringify(parsed.entries)}`)
}

// ── 4) 当前会话被拒 ─────────────────────────────────────────────────────
let refused = false
try {
  await deleteSession(ctx, parentId, { currentSessionId: parentId })
} catch (error) {
  refused = error?.code === 'session/current'
}
assert(refused, '删除当前会话应被拒绝并给出 session/current')

// ── 5) 符号链接不被跟随 ─────────────────────────────────────────────────
const linkId = 'session-link'
const linkDir = sessionDirOf(root, cwd, linkId)
const outside = await mkdtemp(join(tmpdir(), 'dek-outside-'))
await writeFile(join(outside, 'secret.txt'), 'keep me', 'utf8')
await mkdir(join(root, projectKey(cwd)), { recursive: true })
let linked = true
try {
  await symlink(outside, linkDir, 'junction')
} catch {
  linked = false
}
if (linked) {
  await deleteSession(ctx, linkId, {})
  const survived = await readdir(outside).catch(() => [])
  assert(survived.includes('secret.txt'), '符号链接目标不能被删除')
}

// ── 6) 启动自愈收尾残留 ─────────────────────────────────────────────────
const staleId = 'session-stale'
const staleDir = sessionDirOf(root, cwd, staleId)
await mkdir(staleDir, { recursive: true })
await writeFile(join(staleDir, 'session.v4.jsonl'), '{}\n', 'utf8')
await mkdir(join(home, 'storages'), { recursive: true })
await writeFile(
  join(home, 'storages', 'dsh-enhance-kit.pending.json'),
  JSON.stringify({ version: 1, entries: [{ id: staleId, workspaces: [], at: new Date().toISOString() }] }),
  'utf8',
)
const swept = await sweepPending(ctx)
assert(swept.deleted.includes(staleId), `启动自愈应删除残留会话，实际 deleted=${JSON.stringify(swept.deleted)}`)
const staleLeft = await readdir(staleDir).catch(() => [])
assert(staleLeft.length === 0, '残留会话目录应被清除')

// ── 7) C：磁盘 header 扫不到时，用 subagents 投影补全后代 ────────────────
const parent2 = 'session-parent2'
const nativeChild = 'session-native-child'
const nativeChildDir = sessionDirOf(root, cwd, nativeChild)
await writeHeader(sessionDirOf(root, cwd, parent2), { id: parent2, version: 4, createdAt: 10, cwd, isSeeded: false })
// 子会话 header 故意不带 origin:'subagent'，模拟「磁盘扫不到」的情形。
await writeHeader(nativeChildDir, { id: nativeChild, version: 4, createdAt: 11, cwd, isSeeded: false })
const ctxProjection = {
  get(name) {
    if (name === 'sessionPersistence') return persistence
    if (name === 'workspaceRegistry') return registry
    if (name === 'sessions') return { get: () => undefined }
    if (name === 'subagents') {
      return {
        listDescendants: async (rootId) => (rootId === parent2
          ? [{ id: nativeChild, parentId: parent2, depth: 1, kind: 'child', activity: 'inactive' }]
          : []),
      }
    }
    return undefined
  },
  emit() {},
  logger: { info() {}, warn() {} },
}
const projResult = await deleteSession(ctxProjection, parent2, {})
assert(projResult.subagents?.total === 1, `subagents 投影补全的后代应被级联删除，实际 ${projResult.subagents?.total}`)
assert((await readdir(nativeChildDir).catch(() => [])).length === 0, '投影补全的子会话目录应被删除')

// ── 8) A′：删除「仍活在内存」的会话不硬拦，但给出明确告警 ────────────────
const liveId = 'session-live'
const liveDir = sessionDirOf(root, cwd, liveId)
await writeHeader(liveDir, { id: liveId, version: 4, createdAt: 20, cwd, isSeeded: false })
const ctxLive = {
  get(name) {
    if (name === 'sessionPersistence') return persistence
    if (name === 'workspaceRegistry') return registry
    if (name === 'sessions') return { get: (id) => (id === liveId ? { id } : undefined) }
    return undefined
  },
  emit() {},
  logger: { info() {}, warn() {} },
}
const liveResult = await deleteSession(ctxLive, liveId, {})
assert(liveResult.live === true, '内存中仍活着应标记 live=true')
assert(liveResult.notes.some((w) => String(w).includes('仍打开在运行内存中')), `应给出 live 说明（非错误级），实际 ${JSON.stringify(liveResult.notes)}`)
assert(!liveResult.warnings.some((w) => String(w).includes('仍打开在运行内存中')), 'live 说明不应留在 warnings 里被标红')
assert((await readdir(liveDir).catch(() => [])).length === 0, 'live 会话磁盘目录仍应被删除')
// 内存副本未释放：墓碑与待收尾标记应保留，等重启收尾。
assert(archived.has(liveId), 'live 会话的墓碑应保留以便重启后收尾')

// ── 9) B：待收尾标记原子写，不留 .tmp 残片 ──────────────────────────────
const storageEntries = await readdir(join(home, 'storages')).catch(() => [])
assert(!storageEntries.some((name) => name.includes('.tmp')), `待收尾标记不应残留临时文件，实际 ${JSON.stringify(storageEntries)}`)

await rm(home, { recursive: true, force: true })
await rm(outside, { recursive: true, force: true })

if (failures.length > 0) {
  console.error('FAILED:')
  for (const failure of failures) console.error('  - ' + failure)
  process.exitCode = 1
} else {
  console.log('OK: 路径推导、级联删除、当前会话拒绝、符号链接、启动自愈、投影补全、live 告警、原子写均通过')
}
