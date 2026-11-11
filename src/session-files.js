// 直接读会话日志头部，不经过官方的全文列举。
//
// 官方 `persistence.list()` 会把**每个**会话日志的首帧都解一遍（本机 960 个
// 日志实测约 1.5 s），删除只用得上其中极少几个 header。这里按目录直读：
// 先按 cwd 算出精确目录，只解那一个（或那个项目目录下几个）日志的首帧。
//
// 首帧是 zstd 压缩的，必须先扫出它的字节范围才能单独解压 —— 官方
// `readFirstZstdLine` 就是这个思路，但没导出。本文件是同一算法的独立实现，
// 只依赖 node:zlib，不 import 官方内部模块（那些不是公开导出）。
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

/** zstd 帧魔数，按小端读出是 0xFD2FB528。 */
const ZSTD_MAGIC = 0xfd2fb528

/** 单次 read 的块大小；首帧通常远小于这个值。 */
const READ_CHUNK = 8192

/** 日志文件名：`session.jsonl.zstd` / `session.v3.jsonl.zstd` / `session.v4.jsonl.zstd`。 */
const LOG_FILE_PATTERN = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/

/**
 * 扫出前 `maxFrames` 个 zstd 帧的字节范围，不解压。
 * 帧结构不完整时返回已扫到的部分，由调用方决定是否再读更多字节。
 * @returns {{frames: {start: number, end: number}[]}}
 */
export function scanZstdFrames(buf, maxFrames = Number.POSITIVE_INFINITY) {
  const frames = []
  let offset = 0
  while (offset < buf.length) {
    const start = offset
    if (buf.length - offset < 5) return { frames }
    if (buf.readUInt32LE(offset) !== ZSTD_MAGIC) return { frames }
    offset += 4
    const descriptor = buf.readUInt8(offset)
    if ((descriptor & 0x18) !== 0) return { frames } // 保留位非零：不是合法帧
    offset += 1
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    const headerRest = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buf.length - offset < headerRest) return { frames }
    offset += headerRest

    for (;;) {
      if (buf.length - offset < 3) return { frames }
      const blockHeader = buf.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      const blockSize = blockHeader >>> 3
      if (blockType === 0x03) return { frames } // 保留块类型
      const payloadBytes = blockType === 0x01 ? 1 : blockSize
      if (buf.length - offset < payloadBytes) return { frames }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (checksum) {
      if (buf.length - offset < 4) return { frames }
      offset += 4
    }
    frames.push({ start, end: offset })
    if (frames.length >= maxFrames) return { frames }
  }
  return { frames }
}

/**
 * 从目录条目里挑出「版本最高」的那一个日志文件。
 * 同目录可能有 v3 与 v4 两代（升级后未重写），后代才是当前会话的身份来源。
 * @returns {string | undefined} 文件名，不是绝对路径
 */
export function pickNewestLog(files) {
  let best
  let bestVersion = -1
  for (const name of files) {
    const match = LOG_FILE_PATTERN.exec(name)
    if (match === null) continue
    const version = match[1] === undefined ? 0 : Number(match[1])
    if (version > bestVersion) {
      bestVersion = version
      best = name
    }
  }
  return best
}

/**
 * 读一个会话目录里最新那个日志的首帧（会话 header）。
 *
 * 返回 `undefined` 表示「读不出来」（目录不存在、没有日志文件、首帧坏了）。
 * 调用方必须把 `undefined` 当成「不知道」，不能当成「不存在」——两者的
 * 后果不同：后者会让删除跳过仍然存在的目录。
 */
export async function readSessionHeader(sessionDir) {
  let files
  try {
    const entries = await readdir(sessionDir, { withFileTypes: true })
    files = entries.filter((e) => e.isFile()).map((e) => e.name)
  } catch {
    return undefined
  }
  const name = pickNewestLog(files)
  if (name === undefined) return undefined

  const path = join(sessionDir, name)
  const compressed = name.endsWith('.zstd')
  let handle
  try {
    handle = await open(path, 'r')
    let content = Buffer.alloc(0)
    const chunk = Buffer.alloc(READ_CHUNK)
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
      if (bytesRead === 0) return undefined
      content = Buffer.concat([content, chunk.subarray(0, bytesRead)])
      // 首帧还没扫完就继续读；累计超过 1 MiB 仍扫不出，按损坏处理。
      if (content.length > 1024 * 1024) return undefined

      let line
      if (compressed) {
        const frame = scanZstdFrames(content, 1).frames[0]
        if (frame === undefined) continue
        let text
        try {
          text = zstdDecompressSync(content.subarray(frame.start, frame.end)).toString('utf8')
        } catch {
          return undefined
        }
        line = text.slice(0, Math.max(0, text.indexOf('\n')) || text.length)
      } else {
        // 未压缩日志：首行就是 header，读到一个换行就够。
        const end = content.indexOf(0x0a)
        if (end === -1) continue
        line = content.subarray(0, end).toString('utf8')
      }
      try {
        const header = JSON.parse(line)
        return header !== null && typeof header === 'object' ? header : undefined
      } catch {
        return undefined
      }
    }
  } catch {
    return undefined
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * 列出 `projectDir` 下所有会话目录名，键为「编码后的会话 id」。
 * 这一步只 readdir，不读文件内容 —— 本机 31 个项目目录全量 readdir 约 24 ms。
 */
export async function listSessionDirNames(projectDir) {
  try {
    const entries = await readdir(projectDir, { withFileTypes: true })
    return entries.filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return []
  }
}
