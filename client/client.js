// 增强设置 — 浏览器半边。
//
// 手写、无打包器，与官方客户端模块同一套约定：模块系统把本文件包进 CJS
// 工厂，内核从回报的 exports 上取 `{ apply, inject }`。
//
// 两个界面，全部在官方槽位里：
//   1. 会话「⋯」菜单（sidebar.workspaces.session.menu.item，order 500）：
//      · 平时    —— 「删除会话」+「批量操作…」
//      · 批量中  —— 「批量删除（N）」「批量归档（N）」「退出批量模式」
//   2. 会话行首复选框（sidebar.session.row.leading）：**只在批量模式下渲染**，
//      平时该座位不渲染任何元素。
//
// 批量模式默认关闭，入口在菜单里；页面上不浮任何操作条 —— 与 zh_pro 的原理
// 一致（它的做法是往菜单追加带计数的项，而不是在列表上方压一条工具栏）。
//
// 绝不做的事：MutationObserver 扫 DOM、__reactFiber$ 反查、cloneNode、
// display:none 藏行。会话身份由槽位以 props 交给组件，DOM 匹配在官方改一次
// 标记后就会静默失效。
window.__ModuleLoader__.load({
  id: 'dsh-enhance-kit',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const { useEffect, useMemo, useRef, useState, useSyncExternalStore } = React
    const {
      MenuItemButton,
      Switch,
      IconTrashOutlineRegular,
      IconArchiveOutlineRegular,
      IconChecklistOutlineRegular,
      IconCloseOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives')

    const NS = 'dsh-enhance-kit'
    // exact Fetch 路由挂在共享 /api 前缀下；客户端直接用浏览器 fetch 调用，
    // 与官方 dsh-session-log-export 相同（不走 RPC envelope）。
    const ROUTE = `/api/${NS}`

    // ── 文案 ────────────────────────────────────────────────────────────────
    const zh = {
      'menu.delete': '删除会话',
      'menu.deleteConfirm': '删除会话？',
      'menu.deleteBody': '会话「{title}」及其全部记录将被永久删除，无法恢复。若它仍在打开状态，彻底释放内存副本需要重启 DSH。',
      'menu.confirm': '删除',
      'menu.cancel': '取消',
      'menu.deleting': '正在删除…',
      'menu.deleted': '已删除会话「{title}」',
      'menu.deletedWithSubagents': '已删除会话「{title}」及其 {n} 个子会话',
      'menu.failed': '删除失败：{msg}',
      'menu.current': '不能删除当前正在查看的会话',
      'menu.confirmFailed': '确认框无法显示，请重试',
      'batch.enterMode': '批量操作模式',
      'batch.exitMode': '退出批量模式',
      'batch.deleteLabel': '批量删除（{n}）',
      'batch.archiveLabel': '批量归档（{n}）',
      'batch.deleteTitle': '删除 {n} 个会话？',
      'batch.deleteBody': '所选会话及其全部记录将被永久删除，无法恢复。仍在打开状态的那些，彻底释放内存副本需要重启 DSH。',
      'batch.archiveTitle': '归档 {n} 个会话？',
      'batch.archiveBody': '所选会话将从会话列表移到归档中，可随时取消归档。',
      'batch.archiveConfirm': '归档',
      'batch.done': '完成：成功 {ok} 个，失败 {fail} 个',
      'batch.confirm': '删除',
      'batch.cancel': '取消',
      'batch.working': '正在处理…',
      'batch.pickRow': '选择此会话',
      'settings.nav': '增强设置',
      'settings.title': '增强设置',
      'settings.promptEnabled': '注入自定义提示词',
      'settings.promptEnabledHint': '开启后，下面这段文字会追加进每个会话的系统提示词。',
      'settings.promptText': '提示词内容',
      'settings.promptTextHint': '直接写要模型遵守的指令。留空则等同关闭。',
      'settings.deleteEnabled': '启用删除会话',
      'settings.deleteEnabledHint': '关闭后，会话「⋯」菜单里不再显示「删除会话」，多选也不可用。',
      'settings.batchEnabled': '启用多选批量操作',
      'settings.batchEnabledHint': '关闭后，会话行首不再显示勾选入口，批量删除/归档一并不可用。',
      'settings.bigSettings': '放大设置弹窗',
      'settings.bigSettingsHint': '开启后，设置弹窗铺满窗口，不再固定为 800×800。',
      'settings.refused': '宿主拒绝了写入',
      'settings.saved': '已保存',
      'settings.failed': '保存失败：{msg}',
      'settings.unavailable': '设置服务不可用，请在 profile 的 cordis.patch.yml 中修改本插件配置。',
    }
    const en = {
      'menu.delete': 'Delete session',
      'menu.deleteConfirm': 'Delete session?',
      'menu.deleteBody': 'Session "{title}" and all of its records will be permanently deleted. If it is still open, a DSH restart is required to fully release it.',
      'menu.confirm': 'Delete',
      'menu.cancel': 'Cancel',
      'menu.deleting': 'Deleting…',
      'menu.deleted': 'Deleted session "{title}"',
      'menu.deletedWithSubagents': 'Deleted session "{title}" and {n} subagent session(s)',
      'menu.failed': 'Delete failed: {msg}',
      'menu.current': 'The session you are viewing cannot be deleted',
      'menu.confirmFailed': 'The confirmation dialog could not be shown; please retry',
      'batch.enterMode': 'Batch mode',
      'batch.exitMode': 'Exit batch mode',
      'batch.deleteLabel': 'Delete selected ({n})',
      'batch.archiveLabel': 'Archive selected ({n})',
      'batch.deleteTitle': 'Delete {n} sessions?',
      'batch.deleteBody': 'The selected sessions and all of their records will be permanently deleted. Any still open require a DSH restart to fully release.',
      'batch.archiveTitle': 'Archive {n} sessions?',
      'batch.archiveBody': 'The selected sessions move to the archive and can be unarchived later.',
      'batch.archiveConfirm': 'Archive',
      'batch.done': 'Done: {ok} succeeded, {fail} failed',
      'batch.confirm': 'Delete',
      'batch.cancel': 'Cancel',
      'batch.working': 'Working…',
      'batch.pickRow': 'Select this session',
      'settings.nav': 'Enhance Settings',
      'settings.title': 'Enhance Settings',
      'settings.promptEnabled': 'Inject a custom system prompt',
      'settings.promptEnabledHint': 'When on, the text below is appended to every session\'s system prompt.',
      'settings.promptText': 'Prompt text',
      'settings.promptTextHint': 'Write the instructions the model must follow. Empty text behaves like off.',
      'settings.deleteEnabled': 'Enable session deletion',
      'settings.deleteEnabledHint': 'When off, the session menu no longer offers Delete and multi-select is unavailable.',
      'settings.batchEnabled': 'Enable multi-select batch actions',
      'settings.batchEnabledHint': 'When off, rows show no selection entry and batch delete/archive are unavailable.',
      'settings.bigSettings': 'Enlarge the settings dialog',
      'settings.bigSettingsHint': 'When on, the settings dialog fills the window instead of 800×800.',
      'settings.refused': 'the host refused the write',
      'settings.saved': 'Saved',
      'settings.failed': 'Save failed: {msg}',
      'settings.unavailable': 'The settings service is unavailable; edit this plugin\'s config in the profile cordis.patch.yml instead.',
    }

    function interpolate(text, values) {
      if (text === undefined || text === null) return ''
      return String(text).replace(/\{(\w+)\}/g, (whole, key) => (
        values !== null && typeof values === 'object' && key in values ? String(values[key]) : whole
      ))
    }

    /** 探一次壳，取宿主方向；失败退回中文。 */
    let dict = zh
    function t(key, values) {
      return interpolate(dict[key] ?? key, values)
    }

    // 语言切换必须能让已渲染的组件重算文案，否则要刷新整页才生效。
    // 用一个极小的快照 store 承载「当前词典」，t 之外所有组件都通过
    // useLocaleRevision() 订阅它。
    let localeRevision = 0
    const localeListeners = new Set()

    function setDict(next) {
      if (dict === next) return
      dict = next
      localeRevision += 1
      for (const listener of localeListeners) listener()
    }

    function useLocaleRevision() {
      return useSyncExternalStore(
        (listener) => {
          localeListeners.add(listener)
          return () => localeListeners.delete(listener)
        },
        () => localeRevision,
        () => localeRevision,
      )
    }

    function messageOf(error) {
      return error instanceof Error ? error.message : String(error)
    }

    // ── 宿主调用 ────────────────────────────────────────────────────────────

    /** POST 一个接口，把宿主的 `{ ok, value|error }` 信封摊平。 */
    async function callHost(endpoint, payload) {
      let response
      try {
        response = await fetch(`${ROUTE}/${endpoint}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify(payload ?? {}),
        })
      } catch (error) {
        throw new Error(`无法连接宿主：${messageOf(error)}`)
      }
      if (!response.ok) {
        // 路由层的 403/404 是「插件没挂上」而非业务失败，单独说明。
        if (response.status === 403 || response.status === 404) {
          throw new Error('增强设置宿主接口不可用，请确认插件已启用后刷新页面')
        }
        throw new Error(`宿主返回 ${response.status}`)
      }
      let body
      try {
        body = await response.json()
      } catch (error) {
        throw new Error(`宿主返回了无法解析的响应：${messageOf(error)}`)
      }
      if (body === null || typeof body !== 'object') throw new Error('宿主返回了空响应')
      if (body.ok !== true) {
        const error = body.error ?? {}
        const failure = new Error(error.message ?? '宿主拒绝了这次操作')
        if (typeof error.code === 'string') failure.code = error.code
        throw failure
      }
      return body.value
    }

    // ── 提示条（纯 DOM） ─────────────────────────────────────────────────────
    //
    // 菜单路径除了它没有别的反馈通道：删除成功或失败都必须说出来，否则
    // 用户会以为点了没反应。toast 属于全局，故与菜单组件的生命周期解耦。
    const liveToasts = new Set()

    function plainToast(kind, text) {
      try {
        const failed = kind === 'err'
        const node = document.createElement('div')
        node.setAttribute('data-dsh-enhance-kit-toast', '1')
        node.setAttribute('role', failed ? 'alert' : 'status')
        node.setAttribute('aria-live', failed ? 'assertive' : 'polite')
        node.textContent = text
        Object.assign(node.style, {
          position: 'fixed',
          left: '50%',
          bottom: '32px',
          transform: 'translateX(-50%)',
          zIndex: '2147483000',
          maxWidth: 'min(560px, 88vw)',
          padding: '10px 16px',
          borderRadius: '10px',
          font: '13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif',
          color: failed ? '#fff' : '#fff',
          background: failed ? 'rgba(196, 44, 44, 0.96)' : 'rgba(32, 32, 36, 0.94)',
          boxShadow: '0 6px 24px rgba(0, 0, 0, 0.28)',
          pointerEvents: 'none',
          transition: 'opacity 160ms ease',
          opacity: '1',
        })
        document.body.appendChild(node)
        const entry = { node, timer: null }
        entry.timer = setTimeout(() => {
          node.style.opacity = '0'
          setTimeout(() => {
            node.remove()
            liveToasts.delete(entry)
          }, 200)
        }, failed ? 5200 : 3200)
        liveToasts.add(entry)
      } catch {
        // 连提示都画不出来时不再抛：调用方已经在 catch 里了。
      }
    }

    function clearToasts() {
      for (const entry of liveToasts) {
        clearTimeout(entry.timer)
        entry.node.remove()
      }
      liveToasts.clear()
    }

    // ── 批量选择状态 ─────────────────────────────────────────────────────────
    //
    // 选择集跨组件共享（行首复选框每行一个实例），用模块级快照 store +
    // useSyncExternalStore，而不是把状态塞进某个组件再靠 context 往下传
    // —— 槽位不给组件传 context。
    let selected = new Set()
    const selectionListeners = new Set()
    // 是否处于批量模式。默认**关闭**：复选框座位在每一行都挂载，常驻的话
    // 整个侧栏会变成一堆勾选框。用户从「⋯」菜单点「批量操作」进入。
    let selectionMode = false
    const selectionModeListeners = new Set()

    function emitSelection() {
      for (const listener of selectionListeners) listener()
    }

    function emitSelectionMode() {
      for (const listener of selectionModeListeners) listener()
    }

    function getSelection() {
      return selected
    }

    function toggleSelection(sessionId) {
      const next = new Set(selected)
      if (next.has(sessionId)) next.delete(sessionId)
      else next.add(sessionId)
      selected = next
      emitSelection()
    }

    function clearSelection() {
      if (selected.size === 0) return
      selected = new Set()
      emitSelection()
    }

    function enterSelectionMode() {
      if (selectionMode) return
      selectionMode = true
      emitSelectionMode()
    }

    function exitSelectionMode() {
      const changed = selectionMode
      selectionMode = false
      if (selected.size > 0) {
        selected = new Set()
        emitSelection()
      }
      if (changed) emitSelectionMode()
    }

    function useSelection() {
      return useSyncExternalStore(
        (listener) => {
          selectionListeners.add(listener)
          return () => selectionListeners.delete(listener)
        },
        getSelection,
        getSelection,
      )
    }

    function useSelectionMode() {
      return useSyncExternalStore(
        (listener) => {
          selectionModeListeners.add(listener)
          return () => selectionModeListeners.delete(listener)
        },
        () => selectionMode,
        () => selectionMode,
      )
    }

    // ── 功能开关（客户端侧快照） ─────────────────────────────────────────────
    //
    // 三个开关存在宿主配置里，客户端只知道「当前值是什么」以决定画不画入口。
    // 宿主那边的 Config schema 是权限真源（关掉后接口也会拒绝），这里只是
    // 让界面同步消失，不做第二套判定。
    // （promptEnabled 不在这里：它纯宿主侧生效，设置页自己读 form 快照。）
    let features = { deleteEnabled: true, batchEnabled: true, bigSettings: false }
    const featureListeners = new Set()

    // 放大设置弹窗：官方面板写死了 800×800，这里用属性选择器覆盖。
    // 用 `data-shortcut-modal="settings"` 而不是 CSS Modules 的哈希类名
    // （官方那一个是 VOzbGW_panel，随每次构建变化）；该属性由官方
    // SettingsPanel 直接写在面板节点上，是稳定标识。
    // 官方样式没有 !important，所以覆盖不依赖样式表先后顺序。
    // 高度沿用官方的 --dsh-frame-overlay-top，只把 800px 上限拿掉，
    // 免得桌面端窗口顶部被 frame chrome 压住。
    const PANEL_STYLE_ID = 'dsh-enhance-kit-settings-panel'
    const PANEL_STYLE_CSS = '[data-shortcut-modal="settings"]{'
      + 'width:calc(100vw - 48px)!important;'
      + 'height:calc(100vh - 2 * max(24px, var(--dsh-frame-overlay-top,24px)))!important;'
      + 'max-width:calc(100vw - 48px)!important}'

    function syncSettingsScale(enabled) {
      if (typeof document === 'undefined') return
      const existing = document.getElementById(PANEL_STYLE_ID)
      if (enabled === true) {
        if (existing !== null) return
        const tag = document.createElement('style')
        tag.id = PANEL_STYLE_ID
        tag.textContent = PANEL_STYLE_CSS
        document.head.appendChild(tag)
        return
      }
      if (existing !== null) existing.remove()
    }

    function setFeatures(next) {
      const merged = {
        deleteEnabled: next?.deleteEnabled !== false,
        batchEnabled: next?.batchEnabled !== false,
        bigSettings: next?.bigSettings === true,
      }
      if (
        features.deleteEnabled === merged.deleteEnabled
        && features.batchEnabled === merged.batchEnabled
        && features.bigSettings === merged.bigSettings
      ) return
      features = merged
      if (!merged.batchEnabled) exitSelectionMode()
      syncSettingsScale(merged.bigSettings)
      for (const listener of featureListeners) listener()
    }

    function useFeatures() {
      return useSyncExternalStore(
        (listener) => {
          featureListeners.add(listener)
          return () => featureListeners.delete(listener)
        },
        () => features,
        () => features,
      )
    }

    // ── 删除执行 ────────────────────────────────────────────────────────────

    /**
     * 当前正在查看的会话 id。
     * 用 URL 判定而不是去读会话状态：路由形如 `/session/<id>`，无会话时是 `/`。
     * 判不出来返回 undefined —— 那只是少一道本地预检，宿主仍会拒绝。
     */
    function currentSessionId() {
      try {
        const match = /^\/sessions?\/([^/?#]+)/.exec(window.location.pathname)
        return match === null ? undefined : decodeURIComponent(match[1])
      } catch {
        return undefined
      }
    }

    /** 删一个会话。 */
    async function deleteOne(sessionId, displayTitle) {
      const value = await callHost('delete', {
        sessionId,
        currentSessionId: currentSessionId(),
      })
      if (selected.has(sessionId)) {
        const next = new Set(selected)
        next.delete(sessionId)
        selected = next
        emitSelection()
      }
      const subagents = value?.subagents?.total
      if (typeof subagents === 'number' && subagents > 0) {
        plainToast('ok', t('menu.deletedWithSubagents', { title: displayTitle || sessionId, n: subagents }))
      } else {
        plainToast('ok', t('menu.deleted', { title: displayTitle || sessionId }))
      }
      for (const warning of value?.warnings ?? []) plainToast('err', warning)
      // 仍在内存中的说明属成功提示，批量删除同样按成功处理，故用普通级别。
      for (const note of value?.notes ?? []) plainToast('ok', note)
      return value
    }

    // ── 确认对话框 ──────────────────────────────────────────────────────────
    //
    // 挂在 shell.overlay 上渲染，而不是在菜单组件内部渲染：菜单打开时点击
    // 任何一项都会把菜单卸载掉（setMenuOpen(false)），挂在菜单里的对话框会
    // 跟着一起消失。
    let pendingConfirm = null
    const confirmListeners = new Set()

    function emitConfirm() {
      for (const listener of confirmListeners) listener()
    }

    function requestConfirm(request) {
      pendingConfirm = request
      emitConfirm()
    }

    function settleConfirm() {
      pendingConfirm = null
      emitConfirm()
    }

    function usePendingConfirm() {
      return useSyncExternalStore(
        (listener) => {
          confirmListeners.add(listener)
          return () => confirmListeners.delete(listener)
        },
        () => pendingConfirm,
        () => pendingConfirm,
      )
    }

    function overlayStyle() {
      return {
        position: 'fixed',
        inset: '0',
        zIndex: '2147482000',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0, 0, 0, 0.42)',
        // shell.overlay 整层是点击穿透的，条目必须自己接回指针事件，
        // 否则遮罩层拦不住底下的点击（对话框就变成了摆设）。
        pointerEvents: 'auto',
      }
    }

    function panelStyle() {
      return {
        minWidth: '320px',
        maxWidth: 'min(460px, 88vw)',
        padding: '20px 22px',
        borderRadius: '12px',
        background: 'Canvas',
        color: 'CanvasText',
        boxShadow: '0 18px 48px rgba(0, 0, 0, 0.32)',
        font: '13px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif',
      }
    }

    function buttonStyle(danger) {
      return {
        padding: '7px 14px',
        borderRadius: '8px',
        border: danger === true ? '1px solid transparent' : '1px solid rgba(128, 128, 128, 0.42)',
        background: danger === true ? '#c42c2c' : 'transparent',
        color: danger === true ? '#fff' : 'inherit',
        font: 'inherit',
        cursor: 'pointer',
      }
    }

    /** 确认框：只负责把用户的选择回给发起方。 */
    function ConfirmOverlay() {
      useLocaleRevision()
      const pending = usePendingConfirm()
      if (pending === null) return null
      const confirm = () => {
        const request = pending
        settleConfirm()
        request.onConfirm()
      }
      return React.createElement(
        'div',
        {
          style: overlayStyle(),
          onClick: (event) => {
            if (event.target === event.currentTarget) settleConfirm()
          },
        },
        React.createElement(
          'div',
          { style: panelStyle(), role: 'dialog', 'aria-modal': 'true' },
          React.createElement('div', {
            style: { fontSize: '15px', fontWeight: '600', marginBottom: '8px' },
            children: pending.title,
          }),
          React.createElement('div', { style: { opacity: '0.82' }, children: pending.body }),
          React.createElement(
            'div',
            { style: { display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '18px' } },
            React.createElement('button', {
              type: 'button',
              style: buttonStyle(false),
              onClick: () => settleConfirm(),
              children: pending.cancelLabel ?? t('menu.cancel'),
            }),
            React.createElement('button', {
              type: 'button',
              style: buttonStyle(true),
              onClick: confirm,
              children: pending.confirmLabel ?? t('menu.confirm'),
            }),
          ),
        ),
      )
    }

    // ── 菜单项 ──────────────────────────────────────────────────────────────
    //
    // 每个会话行的「⋯」菜单里最多出现三项：
    //   · 删除会话                          —— 单个删除（deleteEnabled）
    //   · 批量操作                          —— 进入批量模式（batchEnabled，且当前不在批量模式）
    //   · 批量删除（N）/ 批量归档（N）/ 退出批量  —— 批量模式下带计数（N = 已选数）
    //
    // 批量项不依赖「当前这一行是哪个会话」：只要选中集合非空，任意会话的
    // 菜单里都能发起批量操作 —— 这是 zh_pro 的做法，页面上不浮任何操作条。

    function DeleteSessionMenuItem({ sessionId, displayTitle, useMenuOpenState }) {
      useLocaleRevision()
      const flags = useFeatures()
      const selecting = useSelectionMode()
      const selection = useSelection()
      const [, setMenuOpen] = useMenuOpenState()
      const [busy, setBusy] = useState(false)

      const count = selection.size
      const rows = []

      if (flags.deleteEnabled) {
        const onDelete = () => {
          setMenuOpen(false)
          requestConfirm({
            title: t('menu.deleteConfirm'),
            body: t('menu.deleteBody', { title: displayTitle || sessionId }),
            confirmLabel: t('menu.confirm'),
            cancelLabel: t('menu.cancel'),
            onConfirm: () => {
              setBusy(true)
              deleteOne(sessionId, displayTitle)
                .catch((error) => {
                  if (error?.code === 'session/current') plainToast('err', t('menu.current'))
                  else plainToast('err', t('menu.failed', { msg: messageOf(error) }))
                })
                .finally(() => setBusy(false))
            },
          })
        }
        rows.push(React.createElement(MenuItemButton, {
          key: 'delete',
          danger: true,
          // 官方 pin/rename/fork/archive 之后的分隔视觉。
          separatorBefore: true,
          icon: React.createElement(IconTrashOutlineRegular, { size: 14 }),
          onSelect: onDelete,
          children: busy ? t('menu.deleting') : t('menu.delete'),
        }))
      }

      if (flags.batchEnabled && !selecting) {
        rows.push(React.createElement(MenuItemButton, {
          key: 'enter-batch',
          // 清单图标：表示「按条目批量处理」，比勾号更贴合语义。
          icon: React.createElement(IconChecklistOutlineRegular, { size: 14 }),
          onSelect: () => {
            setMenuOpen(false)
            enterSelectionMode()
          },
          children: t('batch.enterMode'),
        }))
      }

      if (flags.batchEnabled && selecting) {
        if (flags.deleteEnabled && count > 0) {
          rows.push(React.createElement(MenuItemButton, {
            key: 'batch-delete',
            danger: true,
            icon: React.createElement(IconTrashOutlineRegular, { size: 14 }),
            onSelect: () => {
              setMenuOpen(false)
              const ids = [...selected]
              requestConfirm({
                title: t('batch.deleteTitle', { n: ids.length }),
                body: t('batch.deleteBody'),
                confirmLabel: t('batch.confirm'),
                cancelLabel: t('batch.cancel'),
                onConfirm: () => runBatch('delete', ids),
              })
            },
            children: t('batch.deleteLabel', { n: count }),
          }))
        }
        if (count > 0) {
          rows.push(React.createElement(MenuItemButton, {
            key: 'batch-archive',
            icon: React.createElement(IconArchiveOutlineRegular, { size: 14 }),
            onSelect: () => {
              setMenuOpen(false)
              const ids = [...selected]
              requestConfirm({
                title: t('batch.archiveTitle', { n: ids.length }),
                body: t('batch.archiveBody'),
                confirmLabel: t('batch.archiveConfirm'),
                cancelLabel: t('batch.cancel'),
                onConfirm: () => runBatch('archive', ids),
              })
            },
            children: t('batch.archiveLabel', { n: count }),
          }))
        }
        rows.push(React.createElement(MenuItemButton, {
          key: 'exit-batch',
          // 退出用叉号：原本用警告三角，语义过重（退出并不是危险操作）。
          icon: React.createElement(IconCloseOutlineRegular, { size: 14 }),
          onSelect: () => {
            setMenuOpen(false)
            exitSelectionMode()
          },
          children: t('batch.exitMode'),
        }))
      }

      return React.createElement(React.Fragment, null, rows)
    }

    /** 执行一次批量操作；逐项结果汇总成提示。 */
    function runBatch(action, ids) {
      const promise = action === 'archive'
        ? callHost('archive-many', { sessionIds: ids })
        : callHost('delete-many', { sessionIds: ids, currentSessionId: currentSessionId() })
      return promise
        .then((value) => {
          const results = Array.isArray(value?.results) ? value.results : []
          const ok = results.filter((r) => r.ok === true).length
          const failed = results.length - ok
          plainToast(failed === 0 ? 'ok' : 'err', t('batch.done', { ok, fail: failed }))
          for (const result of results) {
            if (result.ok === true) continue
            plainToast('err', `${result.sessionId}：${result.error?.message ?? '失败'}`)
          }
          // 成功的从选择集里摘掉；失败的留着让用户能重试。
          const doneIds = new Set(results.filter((r) => r.ok === true).map((r) => r.sessionId))
          const next = new Set(selected)
          for (const id of doneIds) next.delete(id)
          selected = next
          emitSelection()
          // 全部成功就退出批量模式：没有剩余目标，留着勾选框只会碍眼。
          if (next.size === 0) exitSelectionMode()
        })
        .catch((error) => plainToast('err', messageOf(error)))
    }

    // ── 行首复选框 ──────────────────────────────────────────────────────────
    //
    // 只在批量模式下列出来。平时这个座位**不渲染任何东西** —— 座位在每一行
    // 都挂载，常驻任何可见元素都会把侧栏弄乱。
    //
    // 点击只走 onChange：不要在 onClick 里 preventDefault —— 那会取消 input
    // 的默认切换，onChange 也就不触发，表现就是「点了没用」。
    function SessionRowCheckbox({ sessionId }) {
      const flags = useFeatures()
      const selecting = useSelectionMode()
      const selection = useSelection()

      if (!flags.batchEnabled || !selecting) return null

      const checked = selection.has(sessionId)
      return React.createElement('input', {
        type: 'checkbox',
        checked,
        'aria-label': t('batch.pickRow'),
        title: t('batch.pickRow'),
        onChange: () => toggleSelection(sessionId),
        onClick: (event) => {
          // 只拦冒泡（避免顺带打开会话），绝不能 preventDefault。
          event.stopPropagation()
        },
        style: {
          width: '14px',
          height: '14px',
          margin: '0',
          cursor: 'pointer',
          accentColor: 'currentColor',
        },
      })
    }

    // ── 设置页 ──────────────────────────────────────────────────────────────
    //
    // 读写走官方 ctx.configForms.get(entryId)：它背后是宿主投影的 Config
    // schema。字段全是 volatile，所以改完保存后下一个模型请求就带上新提示词。
    // 服务缺失时组件渲染一段说明，不静默空着。

    function SettingsSection(props) {
      useLocaleRevision()
      const form = props?.form
      if (form === undefined || form === null) {
        return React.createElement('div', {
          style: { padding: '16px', fontSize: '13px', opacity: '0.8' },
          children: t('settings.unavailable'),
        })
      }

      const snapshot = useSyncExternalStore(
        (listener) => form.subscribe(listener),
        () => form.getSnapshot(),
        () => form.getSnapshot(),
      )
      const value = snapshot?.value ?? {}
      const focused = value.promptEnabled === true
      const [text, setText] = useState(typeof value.promptText === 'string' ? value.promptText : '')
      const [status, setStatus] = useState(null)
      const [busy, setBusy] = useState(false)
      const dirtyText = useRef(false)

      // 外部（别处写配置）更新时同步输入框；用户正在打字时不覆盖。
      useEffect(() => {
        if (dirtyText.current) return
        const next = typeof value.promptText === 'string' ? value.promptText : ''
        setText((current) => (current === next ? current : next))
      }, [value.promptText])

      const save = async (field, next) => {
        setBusy(true)
        try {
          const accepted = await form.set(field, next)
          setStatus(accepted === false
            ? { kind: 'err', text: t('settings.failed', { msg: t('settings.refused') }) }
            : { kind: 'ok', text: t('settings.saved') })
        } catch (error) {
          setStatus({ kind: 'err', text: t('settings.failed', { msg: messageOf(error) }) })
        } finally {
          setBusy(false)
        }
      }

      // 尺寸、颜色、间距逐项对齐官方「通用设置」的行：
      //   · 行     —— padding 16px 0，底边 .5px 分隔线（最后一行去掉）
      //   · 行标题 —— 14px、**不加粗**（加粗只留给分组标题 h3，见下）
      //   · 行说明 —— 12px、label-secondary、margin-top 4px
      // 之前把行标题也加粗了，结果分组标题和每行标题一样重，层次就没了。
      // 颜色用官方 CSS 变量而不是 opacity：变量会跟随主题明暗，opacity 不会。
      const rowDivider = '0.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.28))'
      const rowStyle = {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '24px',
        padding: '16px 0',
        borderBottom: rowDivider,
      }
      const titleStyle = {
        fontSize: '14px',
        lineHeight: '20px',
        color: 'var(--dsw-alias-label-primary, inherit)',
      }
      const descriptionStyle = {
        marginTop: '4px',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary, inherit)',
      }
      const headingStyle = {
        margin: '0',
        fontSize: '13px',
        fontWeight: '600',
        lineHeight: '1.5',
        color: 'var(--dsw-alias-label-primary, inherit)',
      }

      // 一行开关：官方 Switch 组件，右侧开关、左侧标题 + 说明。
      const toggleRow = (key, labelKey, hintKey, disabled, last) => React.createElement(
        'div',
        { style: last === true ? { ...rowStyle, borderBottom: 'none' } : rowStyle },
        React.createElement(
          'div',
          { style: { minWidth: '0' } },
          React.createElement('div', { style: titleStyle, children: t(labelKey) }),
          React.createElement('div', { style: descriptionStyle, children: t(hintKey) }),
        ),
        React.createElement(Switch, {
          checked: value[key] === true,
          label: t(labelKey),
          disabled: disabled === true || busy,
          onChange: (next) => save(key, next === true),
        }),
      )

      return React.createElement(
        'div',
        {
          style: {
            // 官方 section 自己不画外框，只堆行；宽度交给设置面板的内容列。
            display: 'flex',
            flexDirection: 'column',
            width: '100%',
            font: '13px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif',
          },
        },

        // 分组标题用 h3（13px / 600）—— 官方设置页里 600 只出现在这一级，
        // 行标题不加粗，两者对比才立得住。
        React.createElement('h3', {
          style: { ...headingStyle, margin: '0 0 4px' },
          children: t('settings.title'),
        }),

        toggleRow('promptEnabled', 'settings.promptEnabled', 'settings.promptEnabledHint'),

        // 文本框与它的开关是同一个设置的两半，所以紧贴其后，且共用行样式
        // （同样的 16px 内边距、同样的分隔线），视觉上属于同一组。
        React.createElement(
          'div',
          { style: rowStyle },
          React.createElement(
            'div',
            { style: { minWidth: '0', width: '100%' } },
            React.createElement('div', { style: titleStyle, children: t('settings.promptText') }),
            React.createElement('div', { style: descriptionStyle, children: t('settings.promptTextHint') }),
            React.createElement('textarea', {
              value: text,
              rows: 5,
              // 注入总开关关着时文本区置灰：先开开关再写内容，避免写了不生效。
              disabled: busy || !focused,
              spellCheck: false,
              'aria-label': t('settings.promptText'),
              onChange: (event) => {
                dirtyText.current = true
                setText(event.target.value)
              },
              onBlur: () => {
                dirtyText.current = false
                if (text !== (value.promptText ?? '')) save('promptText', text)
              },
              style: {
                width: '100%',
                marginTop: '10px',
                padding: '8px 10px',
                borderRadius: '8px',
                border: '1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.38))',
                background: 'transparent',
                color: 'inherit',
                font: 'inherit',
                resize: 'vertical',
                boxSizing: 'border-box',
                // 禁用态用 opacity 是对的：这里表达的是「不可编辑」，
                // 而不是强调层级（说明文字才该用颜色变量）。
                opacity: focused ? '1' : '0.55',
              },
            }),
          ),
        ),

        toggleRow('deleteEnabled', 'settings.deleteEnabled', 'settings.deleteEnabledHint'),
        toggleRow('batchEnabled', 'settings.batchEnabled', 'settings.batchEnabledHint'),
        toggleRow('bigSettings', 'settings.bigSettings', 'settings.bigSettingsHint', false, true),

        status === null
          ? null
          : React.createElement('div', {
            role: status.kind === 'err' ? 'alert' : 'status',
            style: {
              marginTop: '12px',
              fontSize: '12px',
              lineHeight: '18px',
              color: status.kind === 'err'
                ? 'var(--dsw-alias-state-error-primary, #c42c2c)'
                : 'var(--dsw-alias-label-secondary, inherit)',
            },
            children: status.text,
          }),
      )
    }

    // ── 插件入口 ────────────────────────────────────────────────────────────

    function apply(ctx) {
      // 语言：locale 服务的真实接口是 getLocale()（返回快照）+ locale/change
      // 事件，没有 `current` 字段也没有带参订阅。拿不到服务就保持中文。
      const adoptLocale = (active) => {
        setDict(String(active ?? '').toLowerCase().startsWith('en') ? en : zh)
      }
      try {
        const locale = ctx.get('locale')
        if (locale !== undefined && locale !== null && typeof locale.getLocale === 'function') {
          adoptLocale(locale.getLocale()?.active)
          ctx.effect(() => ctx.on('locale/change', (snapshot) => {
            adoptLocale(snapshot?.active)
          }), 'dsh-enhance-kit: locale listener')
        }
      } catch {
        setDict(zh)
      }

      // 1) 菜单项
      ctx.effect(() => ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
        { name: 'sidebar.workspaces.session.menu.item', id: 'dsh-enhance-kit-delete', order: 500 },
        DeleteSessionMenuItem,
      )), 'dsh-enhance-kit: session menu item')

      // 2) 行首复选框
      ctx.effect(() => ctx.slots.inject('sidebar.session.row.leading', () => ctx.slots.register(
        { name: 'sidebar.session.row.leading', id: 'dsh-enhance-kit-pick', order: 100 },
        SessionRowCheckbox,
      )), 'dsh-enhance-kit: session row checkbox')

      // 3) 确认框。挂在根级覆盖层，不随菜单卸载。
      ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register(
        { name: 'shell.overlay', id: 'dsh-enhance-kit-confirm', order: 900 },
        ConfirmOverlay,
      )), 'dsh-enhance-kit: confirm overlay')

      // 4) 设置页与功能开关。configForms 已声明为 inject 依赖，此时一定就绪。
      //    同一个 form 既喂设置页，也喂界面用的开关快照，两者不会读数不一致。
      try {
        const form = ctx.configForms.get(NS)
        const read = () => setFeatures(form.getSnapshot()?.value)

        // 首帧就读一次：否则开关关着时入口仍会闪一帧。
        read()
        ctx.effect(() => {
          const unsubscribe = form.subscribe(read)
          return () => {
            try {
              unsubscribe()
            } catch {
              // 卸载期尽力而为。
            }
          }
        }, 'dsh-enhance-kit: feature flags')

        const injectForm = () => ({ form })
        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register(
          {
            name: 'settings.section',
            id: 'dsh-enhance-kit',
            order: 500,
            label: () => t('settings.nav'),
            inject: injectForm,
          },
          SettingsSection,
        )), 'dsh-enhance-kit: settings section')
      } catch {
        // 设置服务不可用不影响删除与提示词注入，界面按默认全开处理。
      }

      ctx.effect(() => () => {
        clearToasts()
        clearSelection()
        syncSettingsScale(false)
      }, 'dsh-enhance-kit: teardown')
    }

    exports.apply = apply
    // configForms 必须声明为依赖，而不是在 apply 里 ctx.get 试运气：宿主对
    // 浏览器插件按 inject 列表等待服务就绪，现取可能拿到 undefined。
    exports.inject = ['slots', 'locale', 'configForms']
    return module.exports
  },
})
