// 记忆插件与伙伴插件的设置页一致性检查。
//
// 这两个插件都自绘过一个 switch（当时官方还没有 primitives.Switch），
// 自绘那份的 border-radius:10px 在 20px 高的控件上不是胶囊形，和「通用设置」
// 放在一起能看出差别。现在统一改回官方组件。
//
// 同时锁定行排版：官方只有分组标题用 600，行标题不加粗。
import { readFileSync } from 'node:fs'

const PLUGINS = [
  { name: 'dsh-memory-md', path: 'D:/workspaces/ai/dsh-memory-md/client/client.js', prefix: 'mmd' },
  { name: 'dsh-companion', path: 'D:/workspaces/ai/dsh-companion/client/client.js', prefix: 'cmd' },
]

const failures = []
function assert(condition, what) {
  if (!condition) failures.push(what)
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

for (const plugin of PLUGINS) {
  const raw = readFileSync(plugin.path, 'utf8')
  const code = stripComments(raw)
  const label = plugin.name

  // 1) 必须从 primitives 取官方 Switch，且**包在 try/catch 里**。
  //    这两个插件都栽过「顶层 require 一个当时不存在的包 → factory 抛错 →
  //    apply 从不执行 → 设置页变裸 HTML」的事故，那条保护不能因为改组件而丢。
  assert(code.includes("require('@deepseek-ai/dsh-client-ui-primitives')"),
    `${label}: 必须使用官方 primitives 的 Switch`)
  const switchReqAt = code.indexOf("require('@deepseek-ai/dsh-client-ui-primitives')")
  const beforeReq = code.slice(Math.max(0, switchReqAt - 400), switchReqAt)
  assert(/try\s*\{[^]*$/.test(beforeReq),
    `${label}: primitives 的 require 必须在 try/catch 内（缺包时不能让整个 factory 崩掉）`)
  assert(/let Switch = null|const Switch = null/.test(code),
    `${label}: Switch 必须有 null 初值以便降级`)
  assert(/Switch === null\s*\?/.test(code),
    `${label}: Switch 取不到时必须有降级分支`)

  // 2) toggle 必须走官方 Switch，不能是自绘 button[role=switch]
  assert(/h\(Switch, \{/.test(code),
    `${label}: toggle 必须渲染官方 Switch`)
  assert(!/role: 'switch'/.test(code),
    `${label}: 不能再自绘 role=switch 的按钮`)
  assert(!/className: '[a-z]+-switch'/.test(code),
    `${label}: 不能再给开关挂自绘类名`)

  // 3) 自绘 switch 的样式规则必须全部删掉
  for (const marker of [`'.${plugin.prefix}-switch`, `'.${plugin.prefix}-thumb`]) {
    assert(!code.includes(marker), `${label}: 残留自绘开关样式 ${marker}`)
  }
  assert(!code.includes(`border-radius:10px;flex:none;width:36px`),
    `${label}: 自绘开关的 10px 圆角必须移除（官方是 999px 胶囊）`)

  // 4) 行排版对齐官方「通用设置」
  //    标题 14px / 不加粗；说明 12px / label-secondary
  const titleRule = new RegExp(`\\.${plugin.prefix}-set-label b\\{[^}]*\\}`)
  const title = titleRule.exec(code)
  assert(title !== null, `${label}: 找不到行标题样式 .${plugin.prefix}-set-label b`)
  if (title !== null) {
    assert(title[0].includes('font-size:14px'), `${label}: 行标题字号必须是 14px`)
    assert(!/font-weight:(600|700|bold)/.test(title[0]),
      `${label}: 行标题不能加粗（600 只留给分组标题）`)
  }

  const descRule = new RegExp(`\\.${plugin.prefix}-set-label span\\{[^}]*\\}`)
  const desc = descRule.exec(code)
  assert(desc !== null, `${label}: 找不到行说明样式`)
  if (desc !== null) {
    assert(desc[0].includes('font-size:12px'), `${label}: 行说明字号必须是 12px`)
    assert(desc[0].includes('label-secondary'), `${label}: 行说明必须用 label-secondary`)
  }

  // 5) 行容器：16px 纵向内边距 + .5px 分隔线
  const rowRule = new RegExp(`\\.${plugin.prefix}-set-row\\{[^}]*\\}`)
  const row = rowRule.exec(code)
  assert(row !== null, `${label}: 找不到行样式`)
  if (row !== null) {
    assert(row[0].includes('padding:16px 0'), `${label}: 行内边距必须是 16px 0`)
    assert(row[0].includes('border-bottom:.5px'), `${label}: 行必须有 .5px 底边分隔线`)
  }
}

if (failures.length > 0) {
  console.error('FAILED:')
  for (const failure of failures) console.error('  - ' + failure)
  process.exitCode = 1
} else {
  console.log('OK: 记忆/伙伴插件均已改用官方 Switch，行排版对齐通用设置')
}
