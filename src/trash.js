// 彻底删除会话目录与投影缓存文件。
//
// 早先 Windows 上走 PowerShell + Microsoft.VisualBasic 把目录送进系统回收站，
// 换来「删错了还能从回收站还原」。代价是每删一个目录要起一个
// powershell.exe（冷启动实测约 800 ms，且 Add-Type 加载 VisualBasic 程序集
// 还要另付 1.3 s），回收站写入又要通知 shell 重建 $R/$I 条目，explorer.exe
// 会跟着扫索引 —— 一次批量删除把这两笔开销乘上会话数，这就是删除时 node
// 进程先飙、资源管理器后飙的来源。
//
// 客户端删除前已有二次确认，回收站的还原价值抵不上这个代价。改为直接删除：
// node 的 rm 一路系统调用，本机 10 个会话目录（30 MB）实测 54 ms。
import { rm } from 'node:fs/promises'

/**
 * Windows 上删除可能撞见杀软扫描或索引器刚打开句柄，重试几次比直接失败好。
 * 会话日志本身不再被写入（调用方已确认没有模型步骤在跑），这只对付短暂占用。
 */
const RETRY = { maxRetries: 5, retryDelay: 50 }

/**
 * 删除一个目录（递归）。
 * 失败时异常原样上抛，由调用方决定「报告警告 / 留在待收尾队列」。
 */
export async function disposeDir(dir) {
  await rm(dir, { recursive: true, force: true, ...RETRY })
}

/** 删除单个文件（投影缓存）。 */
export async function disposeFile(file) {
  await rm(file, { force: true, ...RETRY })
}
