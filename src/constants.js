// 两端共享的常量。
//
// 客户端半是独立的 CJS 工厂模块，不能 require 这个文件（服务端 ESM 与浏览器
// 打包模块属于两套模块系统），所以那边把同样的字符串再写一遍。这里的
// ENDPOINTS 是 host 注册循环的唯一来源，新增接口只需改这一处 + 客户端调用点。
export const NAME = 'dsh-enhance-kit'

/** 接口命名空间；线上路径是 `${CHANNEL}/${endpoint}`。 */
export const RPC_NAMESPACE = NAME

/** 挂在共享 `/api` 通道下的命名空间路径。 */
export const CHANNEL = `/api/${RPC_NAMESPACE}`

export const ENDPOINTS = Object.freeze([
  'ping',
  'delete',
  'delete-many',
  'archive-many',
  'deleted-ids',
])

/** 设置页命名空间（对应 profile 行 config 的投影表单）。 */
export const SETTINGS_NAMESPACE = NAME
