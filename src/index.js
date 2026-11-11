// 插件宿主半边装配。
//
// 三块功能各自独立挂载，任一服务缺失只让那一块失效，不影响其余：
//   1. 提示词注入（systemPrompt.section）
//   2. 删除 / 批量删除接口（connection.fetch）
//   3. 启动自愈（收尾上次没删完的会话）
//
// 配置变更走 Config schema 的 volatile 字段，宿主会把新值推给 apply 时的
// config 引用；本模块读的是 config.js 里的 current 快照，所以设置页改完
// 下一个模型请求就生效，不需要重启。
import { applyConfig, createConfigSchema, getConfig } from './config.js'
import { installPromptSection } from './prompt.js'
import { registerRoutes } from './routes.js'
import { sweepPending } from './session-delete.js'

export const name = 'dsh-enhance-kit'

/** 需要宿主先就绪的服务；缺任何一个只是该块功能不挂载，不阻止插件加载。 */
export const inject = []

export const Config = createConfigSchema()

/**
 * 插件入口。
 * @param ctx 插件上下文
 * @param config 宿主解析后的配置（缺省时用内置默认值）
 */
export function apply(ctx, config) {
  applyConfig(config)

  // 1) 提示词注入。systemPrompt 与 connection 都是「后到」服务 —— 插件 apply
  //    常常早于它们 active，此刻 ctx.get 只能拿到 undefined。官方插件的写法
  //    一律是 ctx.inject([...])，等服务就绪再取（见 dsh-mcp-resources、
  //    dsh-sandbox-policy、dsh-client-connection 自身）。
  ctx.inject(['systemPrompt'], (promptCtx) => {
    try {
      const dispose = installPromptSection(promptCtx, getConfig)
      if (dispose !== undefined) {
        promptCtx.effect(() => dispose, 'dsh-enhance-kit: prompt section')
      }
    } catch (error) {
      promptCtx.logger?.warn?.(`dsh-enhance-kit: 提示词注入未启用：${error instanceof Error ? error.message : String(error)}`)
    }
  })

  // 2) 删除接口。同理：dsh-client-connection 的 apply 是 async（先 await
  //    BrowserAuth.create 才 provide connection），本插件的 apply 早跑完了。
  //    早先这里直接 registerRoutes(ctx)，取到的 connection 是 undefined，
  //    于是五条精确路由一条都没注册 —— 浏览器点删除打到
  //    /api/dsh-enhance-kit/delete，落进官方网关的 404，客户端报
  //    「增强设置宿主接口不可用」。disposer 挂在 routeCtx 上，依赖消失时
  //    由子 Fiber 自动回滚。
  ctx.inject(['connection'], (routeCtx) => {
    registerRoutes(routeCtx)
      .then((disposers) => {
        if (disposers.length === 0) {
          routeCtx.logger?.warn?.('dsh-enhance-kit: connection 服务不可用，删除按钮与批量操作不会工作')
        }
      })
      .catch((error) => {
        routeCtx.logger?.warn?.(`dsh-enhance-kit: 删除接口注册失败：${error instanceof Error ? error.message : String(error)}`)
      })
  })

  // 3) 启动自愈。延后一点跑：等会话存储与工作区注册表都挂载完，此时会话
  //    还是冷的。用普通 timer + effect 清理，因为插件上下文不保证有
  //    ctx.setTimeout。
  const timer = setTimeout(() => {
    sweepPending(ctx)
      .then((result) => {
        if (result.deleted.length > 0) {
          ctx.logger?.info?.(`dsh-enhance-kit: 收尾了 ${result.deleted.length} 个待删除会话`)
        }
        if (result.remaining.length > 0) {
          ctx.logger?.info?.(`dsh-enhance-kit: ${result.remaining.length} 个待删除会话仍然活着，留到下次启动`)
        }
        for (const warning of result.warnings) ctx.logger?.warn?.(`dsh-enhance-kit: ${warning}`)
      })
      .catch((error) => {
        ctx.logger?.warn?.(`dsh-enhance-kit: 启动自愈失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }, 2500)
  ctx.effect(() => () => clearTimeout(timer), 'dsh-enhance-kit: sweep timer')
}
