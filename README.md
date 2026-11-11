# dsh-enhance-kit（增强设置）

个人自用的小功能合集 —— 那些**不值得单独做一个插件**的东西，一个功能
一个模块，合在这里。

目标 DSH：`0.2.1-rc.2`

## 包含的功能

| 功能 | 位置 | 说明 |
| --- | --- | --- |
| 提示词注入 | 设置 → 增强设置 | 自定义一段文字追加进系统提示词，改完即时生效 |
| 放大设置弹窗 | 设置 → 增强设置 | 开启后设置弹窗铺满窗口，不再固定 800×800 |
| 删除会话 | 会话行「⋯」菜单 | 永久删除，客户端有二次确认 |
| 批量删除/归档 | 会话行「⋯」菜单 | 菜单里「批量操作…」进入，之后菜单项带计数：批量删除（N）/ 批量归档（N）/ 退出批量模式 |

批量模式**默认关闭**，行首平时不渲染任何元素。进入后每行才出现复选框；
页面上不浮任何操作条 —— 与 zh_pro 的原理一致（往菜单追加带计数的项，
而不是在列表上方压一条工具栏）。

删除会话会**连带删掉它的 subagent 子会话**（最深优先）—— 官方侧栏从不
渲染 subagent 会话，漏掉就成了看不见也点不到的孤儿。

删除**当前正在查看的会话会被拒绝**，请先切到别的会话。

## 不包含

汉化、服务监控、网络搜索、自动归档、归档视图、插件同步、热重载、
CLI、插件内回收站列表、跨工作区移动、收藏/标签、全文搜索。

## 实现要点

**不用** MutationObserver 扫 DOM、`__reactFiber$` 反查、`cloneNode`、
`display:none` 藏行。会话身份由官方槽位以 props 交给组件：

| 界面 | 官方槽位 |
| --- | --- |
| 「删除会话」/「批量操作…」/「批量删除（N）」等菜单项 | `sidebar.workspaces.session.menu.item`（order 500） |
| 行首复选框（仅批量模式） | `sidebar.session.row.leading`（order 100） |
| 确认框 | `shell.overlay` |
| 设置页 | `settings.section` |

HTTP 接口用 `connection.fetch.register` 注册精确路由：

```
POST /api/dsh-enhance-kit/ping
POST /api/dsh-enhance-kit/delete
POST /api/dsh-enhance-kit/delete-many
POST /api/dsh-enhance-kit/archive-many
POST /api/dsh-enhance-kit/deleted-ids
```

**不用** `rpc.intercept('/api', ...)`：那是全局唯一槽位，官方
`dsh-api-gateway` 已占着，第二个注册会抛错；抢到槽位的一方还会让官方
网关静默失效，届时整个侧栏变空白。

## 删除的执行顺序

```
0. 校验 id 字符集 + 拒绝条件（运行中 / 当前会话 / 子树有运行中）
1. 读 header（sessionPersistence.stat）→ cwd
2. 算目录：sessionDir(root, header.cwd, id)      ← 正向算，不扫目录
3. 校验：lstat 排除符号链接 + realpath 仍在 sessions 根内
4. 写待收尾标记                                  ← 崩溃安全
5. detachSession 从工作区账本                    ← 先 detach
6. archiveSession(id, { stopActivity: true })    ← 再写墓碑（防闪回）
7. 目录永久删除（node rm）
8. 删投影缓存 session_projcache/sessions/<id>.json
9. 广播 api-session/removed
10. 冷会话当场收尾清墓碑；打开中的留到下次启动
```

顺序不可换：detach 在 archive 之前，会话在整个过程中都是隐藏的，
不会在两帧之间闪回工作区列表。

## 崩溃安全

删除前会写 `<DSH_HOME>/storages/dsh-enhance-kit.pending.json`。启动
2.5 秒后扫描一次，把上次没删完的会话收尾掉。仍然活着的会话保持排队，
留到下一次冷启动。

## 配置

在 profile 的 `cordis.patch.yml` 里，或在设置页改：

```yaml
- id: dsh-enhance-kit
  config:
    promptEnabled: true
    promptText: '思考过程和回复始终使用中文输出'
    deleteEnabled: true
    batchEnabled: true
    bigSettings: false
```

## 已知边界

- **打开中的会话无法真正关闭**：官方没有公开 API 释放一个已打开会话的
  内存副本。删除时文件会立刻被删掉，但该会话的内存摘要活到进程退出，
  因此用墓碑把它挡在所有官方视图之外，下次启动时收尾。
- 删除不可撤销：客户端确认后即永久删除，不进系统回收站。

## 开发

```bash
node --check src/*.js client/client.js
node test/host-smoke.mjs        # 宿主装配自检
node test/delete-flow.mjs       # 真实文件系统的删除流程
node test/client-behavior.mjs   # 客户端静态回归（含放大弹窗样式）
```
