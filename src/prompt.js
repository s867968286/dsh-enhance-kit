// 提示词注入（主机半边）。
//
// 走官方 `ctx.systemPrompt.section()` 注册一个 prompt section，而不是像
// zh_pro 那样 monkey-patch `systemPrompt.assemble`。理由是官方已经有正规接缝：
// section 带 order，按序拼进系统提示词；用户改文本后重新注册即生效。
//
// 文本处理的两个边界：
//   1. 文本为空 → 注册空 section 会被官方 `renderPrompt` 过滤掉（它 filter
//      掉 length === 0 的 section），所以不必自己判断开关；
//   2. 文本含 `{{...}}` → 官方插值对无法解析的引用**直接抛错**，整个模型请求
//      会在准入前失败。用户在自己的提示词里写个 `{{cwd}}` 就把自己坑死，
//      而且报错点离输入很远极难排查。因此这里做保守判定：只要可能出现
//      「解析不了的引用」，就把 section 标成 `interpolate: false`（原样保留）。
const SECTION_NAME = 'dsh-enhance-kit:prompt'

// 官方插值的三条失败路径（照抄 system-prompt 的判据，见其 lib/index.js 的
// interpolate()）：组名正则、未注册变量、已注册但值为 undefined。
const GROUP_AT = /^\{\{([^{}]*)\}\}/
const VARIABLE_NAME = /^[a-z][a-z0-9_]*$/

/**
 * 该文本在官方插值下是否可能抛错（保守：能抛就返回 true）。
 * `{{` 之后找不到 `}}` 时官方按字面 prose 处理、不抛错，故返回 false。
 */
function wouldFailInterpolation(text, variables) {
  let pos = 0
  for (;;) {
    const open = text.indexOf('{{', pos)
    if (open < 0) return false
    const group = GROUP_AT.exec(text.slice(open))
    if (group === null) {
      return text.indexOf('}}', open + 2) >= 0
    }
    const name = group[1]
    if (!VARIABLE_NAME.test(name)) return true
    const value = variables !== null && typeof variables === 'object' ? variables[name] : undefined
    if (typeof value !== 'string') return true
    pos = open + group[0].length
  }
}

/**
 * 安装提示词注入。返回 disposer（随插件 Fiber 释放）。
 *
 * 每次组装时现读配置，所以用户在设置里改完文本，下一个模型请求就带上新内容。
 * 插值安全性依赖组装时的 variables —— section 的 text 可以传函数，
 * 但 `interpolate` 是静态字段，无法按次决定。折中：只要文本里出现了
 * **任何** `{{` 就可能有问题，统一标 `interpolate: false`，宁可不插值
 * 也不让请求失败。
 */
export function installPromptSection(ctx, readConfig) {
  const systemPrompt = ctx.get('systemPrompt')
  if (systemPrompt === undefined || systemPrompt === null || typeof systemPrompt.section !== 'function') {
    return undefined
  }
  const dispose = systemPrompt.section({
    name: SECTION_NAME,
    // 放在 harness 身份之后、工具说明之前： persona 是 0，工具类从 1000 起。
    order: 500,
    text: () => {
      const config = readConfig()
      return config.promptEnabled === true ? config.promptText : ''
    },
    interpolate: false,
  })
  return dispose
}

export { wouldFailInterpolation, SECTION_NAME }
