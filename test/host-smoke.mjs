// 宿主半边的离线自检：不启动 DSH，只用假的 ctx 与服务验证装配逻辑。
//
// 覆盖三件事：
//   1. 模块能被 import，apply 不抛错；
//   2. 提示词 section 注册的参数正确，且读配置是「现读」；
//   3. 路由注册到 connection.fetch，路径与官方约定一致。
import { apply } from '../src/index.js'
import { createConfigSchema, getConfig, applyConfig } from '../src/config.js'

const failures = []
function assert(condition, what) {
  if (!condition) failures.push(what)
}

/**
 * 最小假 ctx：只实现本插件真正用到的成员。
 * @param preload 哪些服务在 apply 那一刻已就绪（空数组 = 全都是「后到」服务）。
 */
function fakeCtx(preload = ['systemPrompt', 'connection']) {
  const sections = []
  const routes = []
  const effects = []
  const events = []
  const logs = []
  const services = new Map()
  const pending = []
  const systemPromptService = {
    section(spec) {
      sections.push(spec)
      return () => {}
    },
  }
  const connectionService = {
    fetch: {
      register(route) {
        routes.push(route)
        return async () => {}
      },
    },
  }
  // preload 控制哪些服务在 apply 那一刻就绪；空数组模拟「服务后到」。
  if (preload.includes('systemPrompt')) services.set('systemPrompt', systemPromptService)
  if (preload.includes('connection')) services.set('connection', connectionService)
  const ctx = {
    get(name) {
      return services.get(name)
    },
    inject(deps, callback) {
      if (deps.every((dep) => services.has(dep))) {
        callback(ctx)
        return () => {}
      }
      pending.push({ deps, callback })
      return () => {}
    },
    provide(name, value) {
      services.set(name, value)
      for (const item of [...pending]) {
        if (!item.deps.every((dep) => services.has(dep))) continue
        pending.splice(pending.indexOf(item), 1)
        item.callback(ctx)
      }
    },
    effect(fn) {
      effects.push(fn)
      return () => {}
    },
    on(name, handler) {
      events.push({ name, handler })
      return () => {}
    },
    emit() {},
    logger: {
      info: (m) => logs.push(['info', m]),
      warn: (m) => logs.push(['warn', m]),
    },
  }
  return { ctx, sections, routes, effects, events, logs, services, pending, systemPromptService, connectionService }
}

const { ctx, sections, routes, effects } = fakeCtx()
apply(ctx, {})

// 1) 提示词 section
assert(sections.length === 1, `应注册 1 个 prompt section，实际 ${sections.length}`)
const section = sections[0]
assert(section?.name === 'dsh-enhance-kit:prompt', `section name 应为 dsh-enhance-kit:prompt，实际 ${section?.name}`)
assert(typeof section?.order === 'number', 'section 必须带 order')
assert(section?.interpolate === false, 'section 必须标 interpolate:false，否则用户写 {{x}} 会让请求失败')

// 默认关闭时文本为空
assert(typeof section.text === 'function', 'section text 必须是函数（现读配置）')
assert(section.text() === '', `默认 promptEnabled=false 时应输出空串，实际 ${JSON.stringify(section.text())}`)

// 打开后立刻生效（无需重新注册）
applyConfig({ promptEnabled: true, promptText: '测试提示词' })
assert(section.text() === '测试提示词', `打开后应输出自定义文本，实际 ${JSON.stringify(section.text())}`)
assert(getConfig().promptEnabled === true, '配置快照应已更新')

// 2) 路由
const expected = ['ping', 'delete', 'delete-many', 'archive-many', 'deleted-ids']
const paths = routes.map((r) => r.path)
for (const endpoint of expected) {
  assert(paths.includes(`/api/dsh-enhance-kit/${endpoint}`), `缺少路由 /api/dsh-enhance-kit/${endpoint}`)
}
for (const route of routes) {
  assert(Array.isArray(route.methods) && route.methods.includes('POST'), `${route.path} 应接受 POST`)
  assert(typeof route.fetch === 'function', `${route.path} 缺 fetch 处理器`)
  assert(route.requestBody === 'buffered', `${route.path} requestBody 应为 buffered`)
}

// 3) effect 清理已登记（prompt section + 启动自愈定时器）
assert(effects.length >= 2, `应登记至少 2 个 effect（prompt section + 定时器），实际 ${effects.length}`)

// 4) Config schema 可导出（schemastery 拿不到时为 undefined 也算通过）
const schema = createConfigSchema()
assert(schema === undefined || typeof schema === 'function' || typeof schema === 'object', 'Config schema 形态异常')

// 5) 「服务后到」：apply 那一刻 connection / systemPrompt 都还没 active。
//    这是真实宿主里的常态（dsh-client-connection 的 apply 是 async），
//    所以此处必须做到「先不注册、等服务起来再补注册」。
//    回归点：旧实现直接 ctx.get('connection')，这两条断言都会挂 ——
//    路由一条都没有，浏览器点删除就是 404「增强集合宿主接口不可用」。
const late = fakeCtx([])
apply(late.ctx, {})
assert(late.routes.length === 0, `服务未就绪时不应注册路由，实际 ${late.routes.length}`)
assert(late.sections.length === 0, `服务未就绪时不应注册 prompt section，实际 ${late.sections.length}`)
late.ctx.provide('systemPrompt', late.systemPromptService)
late.ctx.provide('connection', late.connectionService)
assert(late.sections.length === 1, `systemPrompt 就绪后应补注册 prompt section，实际 ${late.sections.length}`)
assert(late.routes.length === expected.length, `connection 就绪后应补注册 ${expected.length} 条路由，实际 ${late.routes.length}`)

if (failures.length > 0) {
  console.error('FAILED:')
  for (const failure of failures) console.error('  - ' + failure)
  process.exitCode = 1
} else {
  console.log('OK: prompt section、路由、config、effect 均符合预期')
  console.log(`  section: ${section.name} order=${section.order}`)
  console.log(`  routes: ${paths.join(', ')}`)
  console.log(`  后到服务补注册: routes=${late.routes.length}`)
}
