// 客户端行为的静态回归测试。
//
// 不跑浏览器：这里锁定的是「源码里必须/不能出现什么」，因为这几条的失效
// 方式都是静默的 —— 界面照常渲染，只是点了没用、或者开关是摆设。
//
// 覆盖已修的反馈：
//   1. 批量模式默认关闭，且默认**不渲染任何东西**（不能每行常驻勾选图标）
//   2. 复选框点击不能 preventDefault —— 否则 onChange 不触发，点了没用
//   3. 批量入口在「⋯」菜单里且带计数，页面上不浮操作条（照 zh_pro 的原理）
//   4. 设置页四个开关，用官方 Switch，且宿主接口按开关拒绝
//   5. 提示词文本框紧跟在它的开关之后
//   6. 放大设置弹窗：开关翻转必须真的插入/移除那段覆盖样式
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const client = readFileSync(join(here, '..', 'client', 'client.js'), 'utf8')
const routes = readFileSync(join(here, '..', 'src', 'routes.js'), 'utf8')
const config = readFileSync(join(here, '..', 'src', 'config.js'), 'utf8')
const manifest = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'))

const failures = []
function assert(condition, what) {
  if (!condition) failures.push(what)
}

/** 去掉行注释与块注释，避免把注释里提到的 API 名当成真实调用。 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

// ── 1) 批量模式默认关闭，且默认什么都不画 ───────────────────────────────
assert(client.includes('function useSelectionMode()'), '必须存在独立的批量模式 store')
assert(/let selectionMode = false/.test(client), '批量模式必须默认关闭')

const code = stripComments(client)
const rowCheckbox = code.slice(
  code.indexOf('function SessionRowCheckbox'),
  code.indexOf('// ── 设置页'),
)
assert(rowCheckbox.length > 0, '找不到 SessionRowCheckbox 实现')
assert(
  rowCheckbox.includes('if (!flags.batchEnabled || !selecting) return null'),
  '非批量模式时行首座位必须不渲染任何东西（不能只剩一个图标/按钮）',
)
assert(!rowCheckbox.includes("type: 'button'"), '行首不该再有「进入批量模式」的图标按钮（入口移到菜单）')

// ── 2) 复选框点击不能取消默认行为 ───────────────────────────────────────
assert(!rowCheckbox.includes('preventDefault'), '复选框的 onClick 里不能出现 preventDefault（会取消切换）')
assert(rowCheckbox.includes('onChange: () => toggleSelection(sessionId)'), '勾选必须走 onChange')

// ── 3) 批量入口在菜单里、带计数、页面无浮条 ──────────────────────────────
const menu = code.slice(
  code.indexOf('function DeleteSessionMenuItem'),
  code.indexOf('function runBatch'),
)
assert(menu.includes("t('batch.enterMode')"), '菜单里必须有进入批量模式的入口')
// 入口文案与图标：用户明确要求叫「批量操作模式」，且不要勾号图标。
assert(client.includes("'batch.enterMode': '批量操作模式'"), '中文入口文案必须是「批量操作模式」')
assert(!menu.includes('IconCheckOutlineRegular'), '批量入口不能再用勾号图标')
assert(menu.includes('IconChecklistOutlineRegular'), '批量入口应使用清单图标')
assert(menu.includes('IconCloseOutlineRegular'), '退出批量模式应使用叉号而非警告三角')
assert(menu.includes("t('batch.deleteLabel', { n: count })"), '批量删除项必须带计数')
assert(menu.includes("t('batch.archiveLabel', { n: count })"), '批量归档项必须带计数')
assert(menu.includes("t('batch.exitMode')"), '批量模式下菜单里必须能退出')
assert(!code.includes('function BatchBar'), '页面上不应再有浮动批量操作条（照 zh_pro：全部走菜单）')
assert(!code.includes("'shell.overlay', id: 'dsh-enhance-kit-batch'"), '不应再注册批量操作条覆盖层')

// ── 4) 设置页四个开关 + 官方 Switch + 宿主按开关拒绝 ─────────────────────
for (const field of ['promptEnabled', 'deleteEnabled', 'batchEnabled', 'bigSettings']) {
  assert(code.includes(`toggleRow('${field}'`), `设置页缺少开关 ${field}`)
}
assert(client.includes('Switch,'), '必须从 primitives 取 Switch 组件')
assert(client.includes('React.createElement(Switch'), '开关必须渲染成官方 Switch')
const settings = code.slice(code.indexOf('function SettingsSection'), code.indexOf('// ── 插件入口'))
assert(!settings.includes("type: 'checkbox'"), '设置页不应再出现原生复选框')

// 必须分别落在对应的 case 分支里：只查「文件里有没有」会被另一个分支满足，
// 那样删掉 delete 的守卫测试也不会红。
const deleteCase = routes.slice(routes.indexOf("case 'delete':"), routes.indexOf("case 'delete-many':"))
assert(deleteCase.includes('getConfig().deleteEnabled'), 'delete 分支必须按 deleteEnabled 拒绝')
const manyCase = routes.slice(routes.indexOf("case 'delete-many':"), routes.indexOf("case 'archive-many':"))
assert(manyCase.includes('getConfig().batchEnabled'), 'delete-many 分支必须按 batchEnabled 拒绝')
const archiveCase = routes.slice(routes.indexOf("case 'archive-many':"), routes.indexOf("case 'deleted-ids':"))
assert(archiveCase.includes('getConfig().batchEnabled'), 'archive-many 分支必须按 batchEnabled 拒绝')

// ── 5) 提示词文本框紧跟它的开关 ─────────────────────────────────────────
const promptToggleAt = settings.indexOf("toggleRow('promptEnabled'")
const textareaAt = settings.indexOf("t('settings.promptText')")
const deleteToggleAt = settings.indexOf("toggleRow('deleteEnabled'")
assert(promptToggleAt >= 0 && textareaAt > promptToggleAt, '提示词文本框必须排在提示词开关之后')
assert(
  textareaAt < deleteToggleAt,
  '提示词文本框必须紧跟在提示词开关后面，不能被「删除/批量」两个无关开关隔开',
)

// ── 6) 设置页排版对齐官方「通用设置」 ───────────────────────────────────
// 官方规格（取自 dsh-client-ui-settings-general 的 CSS）：
//   行标题   font-size:14px，**不加粗**
//   行说明   12px + label-secondary + margin-top:4px
//   分组标题 13px / 600（600 只留给这一级）
//   行       padding:16px 0 + .5px 底边分隔线
const titleBlock = settings.slice(settings.indexOf('const titleStyle'), settings.indexOf('const descriptionStyle'))
assert(titleBlock.includes("fontSize: '14px'"), '行标题字号必须是 14px')
assert(!titleBlock.includes('fontWeight'),
  '行标题不能加粗：600 只留给分组标题，都加粗等于没加粗')

const descBlock = settings.slice(settings.indexOf('const descriptionStyle'), settings.indexOf('const headingStyle'))
assert(descBlock.includes("fontSize: '12px'"), '行说明字号必须是 12px')
assert(descBlock.includes('label-secondary'), '行说明必须用 label-secondary 颜色变量而不是 opacity')

const headingBlock = settings.slice(settings.indexOf('const headingStyle'), settings.indexOf('// 一行开关'))
assert(headingBlock.includes("fontWeight: '600'"), '分组标题必须是 600（这是唯一该加粗的一级）')
assert(headingBlock.includes("fontSize: '13px'"), '分组标题字号必须是 13px')

assert(settings.includes("padding: '16px 0'"), '行内边距必须是 16px 0（对齐官方）')
assert(settings.includes('borderBottom: rowDivider'), '行之间必须有底边分隔线')
assert(settings.includes("borderBottom: 'none'"), '最后一行必须去掉分隔线')
assert(!settings.includes("React.createElement('h2'"), '不应再用 h2 大标题（官方分组标题是 h3）')

// ── 7) 放大设置弹窗：样式必须真的插进文档，且能被移除 ────────────────────
// 这条的失效方式是静默的：开关能点、值也存进配置了，但页面尺寸没变。
assert(config.includes('bigSettings'), 'config 必须声明 bigSettings 字段（否则设置页存不进去）')
assert(/bigSettings: false,/.test(config), 'bigSettings 默认必须关闭')
assert(config.includes('bigSettings: snap.bigSettings === true'), 'applyConfig 必须解析 bigSettings')

const scale = code.slice(
  code.indexOf('function syncSettingsScale'),
  code.indexOf('function setFeatures'),
)
assert(scale.length > 0, '找不到 syncSettingsScale 实现')
assert(scale.includes('document.getElementById(PANEL_STYLE_ID)'), '插入前必须查重，否则每次切换都会堆积 style 节点')
assert(scale.includes('document.head.appendChild(tag)'), '开启时必须把覆盖样式插入 document.head')
assert(scale.includes('existing.remove()'), '关闭时必须移除覆盖样式（不能只加不删）')
assert(code.includes('[data-shortcut-modal="settings"]'), '覆盖样式必须用 data-shortcut-modal 属性选择器（类名是构建哈希，会变）')
assert(!/width:800px/.test(scale), '覆盖样式不能保留 800px 宽度')

const setFeaturesBlock = code.slice(
  code.indexOf('function setFeatures'),
  code.indexOf('function useFeatures'),
)
assert(setFeaturesBlock.includes('syncSettingsScale(merged.bigSettings)'), '开关值变化时必须调用 syncSettingsScale')
assert(setFeaturesBlock.includes('features.bigSettings === merged.bigSettings'), 'bigSettings 必须参与变化判定，否则不会触发同步')

const teardown = code.slice(code.indexOf('function apply(ctx)'))
assert(teardown.includes('syncSettingsScale(false)'), '插件卸载时必须清掉覆盖样式，避免影响下次启动')

// ── 8) primitives 是 shell 静态模块，不能写进 dsh.client.inject ─────────
const inject = manifest.dsh.client.inject ?? []
assert(!inject.some((n) => n.includes('primitives')), 'dsh.client.inject 里不能写 primitives（那是静态模块，不是插件行）')
assert(manifest.dsh.client.platform === 'web', 'dsh.client.platform 必须是 web')

if (failures.length > 0) {
  console.error('FAILED:')
  for (const failure of failures) console.error('  - ' + failure)
  process.exitCode = 1
} else {
  console.log('OK: 批量模式默认关闭、入口在菜单带计数、无浮条、复选框可点、四开关、官方 Switch、提示词位置正确、放大弹窗样式可插可删')
}
