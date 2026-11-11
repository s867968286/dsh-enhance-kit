// 浏览器侧 RPC 接口。
//
// 走官方 `connection.fetch.register` 注册精确路径，和官方
// dsh-session-log-export 同一套写法。**不要**用 `rpc.intercept('/api', ...)`：
// 那是一条全局唯一的槽位，官方 dsh-api-gateway 已经占着它，第二个注册会抛错；
// 更糟的是抢到槽位的一方会让官方网关静默失效，届时 session/list、
// workspace/list 全部 404，整个侧栏变空白。
//
// 信任边界由载体负责：只有 owner Peer（本机已认证的浏览器）能到达精确路由，
// 其它 principal 一律 403。这里不重复做鉴权，但仍校验入参形状与体积。
import { CHANNEL, ENDPOINTS } from './constants.js'
import { getConfig } from './config.js'
import { deleteSession, deleteSessions, archiveSessions, DeleteError } from './session-delete.js'

/** 单个请求体上限；批量删除 200 个 id 也远小于这个数。 */
const MAX_BODY_BYTES = 1024 * 1024

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function fail(code, message, status = 400) {
  return json({ ok: false, error: { code, message } }, status)
}

/** 读请求体并解析 JSON；超过上限或不是合法 JSON 时返回 undefined。 */
async function readBody(request) {
  const declared = Number(request.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return undefined
  const text = await request.text()
  if (text.length > MAX_BODY_BYTES) return undefined
  if (text.trim() === '') return {}
  try {
    const parsed = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

/** 把一个 endpoint 的实现包成路由处理器：统一 envelope 与错误码。 */
function handlerFor(ctx, endpoint) {
  return async (request) => {
    const body = await readBody(request)
    if (body === undefined) return fail('request/invalid-body', '请求体不是合法 JSON 或超过 1 MiB', 400)

    try {
      switch (endpoint) {
        case 'ping':
          return json({ ok: true, value: { ok: true } })

        case 'delete': {
          if (getConfig().deleteEnabled !== true) {
            return fail('session/disabled', '删除功能已在设置中关闭', 403)
          }
          const sessionId = body.sessionId
          if (typeof sessionId !== 'string' || sessionId === '') {
            return fail('session/invalid-id', '缺少 sessionId')
          }
          const value = await deleteSession(ctx, sessionId, {
            currentSessionId: typeof body.currentSessionId === 'string' ? body.currentSessionId : undefined,
          })
          return json({ ok: true, value })
        }

        case 'delete-many': {
          if (getConfig().batchEnabled !== true) {
            return fail('session/disabled', '多选批量操作已在设置中关闭', 403)
          }
          if (getConfig().deleteEnabled !== true) {
            return fail('session/disabled', '删除功能已在设置中关闭', 403)
          }
          const sessionIds = body.sessionIds
          if (!Array.isArray(sessionIds)) return fail('session/invalid-id', 'sessionIds 必须是数组')
          const value = await deleteSessions(ctx, sessionIds.map(String), {
            currentSessionId: typeof body.currentSessionId === 'string' ? body.currentSessionId : undefined,
          })
          return json({ ok: true, value })
        }

        case 'archive-many': {
          if (getConfig().batchEnabled !== true) {
            return fail('session/disabled', '多选批量操作已在设置中关闭', 403)
          }
          const sessionIds = body.sessionIds
          if (!Array.isArray(sessionIds)) return fail('session/invalid-id', 'sessionIds 必须是数组')
          const value = await archiveSessions(ctx, sessionIds.map(String))
          return json({ ok: true, value })
        }

        case 'deleted-ids': {
          // 供客户端启动时对齐：哪些 id 已经删掉了（墓碑里的 + 待收尾的）。
          const registry = ctx.get('workspaceRegistry')
          const archived = registry !== undefined && registry !== null
            ? registry.archivedSessionIds.map(String)
            : []
          return json({ ok: true, value: { archived } })
        }

        default:
          return fail('request/unknown-endpoint', `未知接口：${endpoint}`, 404)
      }
    } catch (error) {
      if (error instanceof DeleteError) return fail(error.code, error.message, 400)
      return fail('internal/error', error instanceof Error ? error.message : String(error), 500)
    }
  }
}

/**
 * 注册全部接口。返回 disposer 列表（随插件 Fiber 释放）。
 * `connection` 服务缺失时返回空表，插件其余功能照常工作。
 */
export async function registerRoutes(ctx) {
  const connection = ctx.get('connection')
  if (connection === undefined || connection === null || typeof connection.fetch?.register !== 'function') {
    return []
  }
  const disposers = []
  for (const endpoint of ENDPOINTS) {
    const dispose = connection.fetch.register({
      path: `${CHANNEL}/${endpoint}`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: handlerFor(ctx, endpoint),
    })
    disposers.push(dispose)
  }
  return disposers
}
