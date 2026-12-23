// 把桌面端的真实资料库推到平板（整库迁移：元数据/副本/封面/索引/笔记）。
// 数据格式两端一致，推过去即可续读；进度、分类、笔记全部保留。
//
// 用法：npm run push:library [-- --wipe] [--serial <设备序列号>]
//   --wipe   整库替换（默认 adb push 只往里合并）；平板端专有的手写标注
//            （annotations/）、摘录链接锚点（links/）与空白画板/草稿（boards/）
//            随旧库一并移除，桌面端没有这三份数据，无从恢复。不可恢复，
//            交互终端会先要求确认；非交互（管道/脚本）必须显式加 --yes
//   --yes    跳过 --wipe 的确认
//   --serial 多设备连接时指定目标（adb devices 查看）；缺省走 adb 默认设备
//
// 合并模式只追加文件，但 library.json 会被桌面端的整份覆盖：平板端此后
// 新增的书会从书目里消失（PDF 副本仍在 files/，未删），平板端的阅读进度与
// 监视文件夹设置也被桌面端的取值替换。
//
// 前提：平板已连 adb 且应用至少启动过一次（目录已建立）；
// 目标路径是应用专属外部目录（debug 包可被 adb 写入）：
//   /storage/emulated/0/Android/data/com.molly.solacemobile/files/SolaceLibrary
//
// 原子性（全量审查 P2-6 修正 + 第四轮审查加固）：--wipe 推到同卷临时目录
// .solace-incoming → 文件数校验 → 旧库挪 -old → 换入 → 成功才清 -old——
// 换入失败旧库仍在 -old 可手工恢复，中断时残留临时目录由下次运行自清。
// 合并模式推送后按「源相对路径集合」精确比对（旧实现拿平板全库计数与源数
// 比大小，合并下恒真形同虚设、adb 故障还打「校验通过」），缺文件提示重跑。
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { LIB_ROOT, ANDROID_PKG } from '../bridge/constants.mjs'

const SRC = join(homedir(), 'AppData/Roaming/solace/SolaceLibrary') // 桌面端默认资料库
const DST = `/storage/emulated/0/Android/data/${ANDROID_PKG}/files/${LIB_ROOT}`
const DST_PARENT = `/storage/emulated/0/Android/data/${ANDROID_PKG}/files`
const INCOMING = `${DST_PARENT}/.solace-incoming`
const DST_OLD = `${DST}-old`

function run (cmd, args) {
  const r = spawnSync(cmd, args, { stdio: 'inherit' })
  if (r.status !== 0) {
    console.error(`命令失败：${cmd} ${args.join(' ')}`)
    process.exit(r.status || 1)
  }
}

// 多设备时指定 --serial；其余情况保持原命令不变（单设备零行为差异）
const serialIdx = process.argv.indexOf('--serial')
const SERIAL = serialIdx < 0 ? '' : String(process.argv[serialIdx + 1] || '')
if (serialIdx >= 0 && (!SERIAL || SERIAL.startsWith('--'))) {
  console.error('--serial 需要一个设备序列号（adb devices 查看）')
  process.exit(1)
}
function adb (args) { return SERIAL ? ['-s', SERIAL, ...args] : args }

// 行列表版（计数与集合校验都用行级）；失败返回 null。注意不能用「剥掉非数字
// 拼计数」的旧解法——find 输出是路径，files/<uuid>.pdf 的 UUID 数字会被拼进
// 计数（第四轮真机验证实测：2 文件被数成 4e19，wipe 校验必假）
function shellList (args) {
  const r = spawnSync('adb', adb(args), { encoding: 'utf8' })
  if (r.status !== 0) return null
  return String(r.stdout || '').split('\n').map(s => s.replace(/\r$/, '')).filter(Boolean)
}

// 源库全部文件的相对路径（POSIX 分隔，与 adb shell find 的输出可比）
function listLocal (dir, prefix = '') {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const rel = prefix ? `${prefix}/${name}` : name
    if (statSync(p).isDirectory()) out.push(...listLocal(p, rel))
    else out.push(rel)
  }
  return out
}

if (!existsSync(join(SRC, 'library.json'))) {
  console.error(`桌面端资料库不存在：${SRC}\n（桌面端资料库若迁移过位置，请手动 adb push）`)
  process.exit(1)
}

const WIPE = process.argv.includes('--wipe')

// --wipe 不可恢复地移除平板端专有数据：交互终端先确认，非交互（管道/CI/
// 嵌在别的脚本里）必须显式 --yes。确认放在停止应用之前——拒绝时平板上的
// 应用不受打扰，目标目录零改动
function confirmWipe () {
  process.stdout.write('输入 yes 继续，其它任意输入取消：')
  const buf = Buffer.alloc(64)
  let n = 0
  try { n = readSync(0, buf, 0, 64) } catch { return false }
  return /^y(es)?\s*$/i.test(buf.toString('utf8', 0, n).trim())
}

if (WIPE && !process.argv.includes('--yes')) {
  console.log('注意：--wipe 将永久删除平板端现有的手写标注（annotations/）、摘录链接锚点（links/）与空白画板/草稿（boards/）。桌面端均无此数据，删除后不可恢复。')
  if (!(process.stdin && process.stdin.isTTY)) {
    console.error('非交互运行：请加 --yes 确认执行 --wipe')
    process.exit(1)
  }
  if (!confirmWipe()) {
    console.log('已取消，平板端未做任何修改。')
    process.exit(1)
  }
}

// 先停止应用，防止旧内存的进度/封面/监视写入覆盖正在推送的资料库。
// run 会在停止失败时结束脚本，目标目录尚未发生任何修改。
console.log('停止平板端 Solace…')
run('adb', adb(['shell', 'am', 'force-stop', ANDROID_PKG]))

const srcRel = listLocal(SRC)
const srcFiles = srcRel.length

if (WIPE) {
  console.log(`整库替换模式（源 ${srcFiles} 个文件）：先推临时目录并校验，通过后才替换旧库——中断不会破坏旧库`)
  console.log('注意：旧库中的手写标注（annotations/）、摘录链接锚点（links/）与空白画板/草稿（boards/）将随替换移除，桌面端均无此数据，不可恢复（如需保留请改用默认合并模式）')
  run('adb', adb(['shell', 'rm', '-rf', INCOMING])) // 清理上次中断的残留
  run('adb', adb(['push', SRC, INCOMING]))
  const gotLines = shellList(['shell', `find ${INCOMING} -type f`])
  if (!gotLines) {
    console.error('推送后无法统计平板端文件数（adb 故障？）——为保护旧库不做替换；可重跑本命令')
    process.exit(1)
  }
  if (gotLines.length !== srcFiles) {
    console.error(`文件数校验不符：源 ${srcFiles}、平板 ${gotLines.length}（推送中断/部分失败）——旧库未动，请重跑本命令`)
    process.exit(1)
  }
  // 换入（第四轮审查 + R5-20 加固）：先判断 DST 是否存在，存在则清旧 -old 并
  // mv 到 -old（全部用 && 短路，防止首段 mv 失败时次段把 INCOMING 嵌套移进
  // DST/.solace-incoming 却返回 0 并删掉 -old）；换入成功才清 -old
  const swapCmd = `if [ -e "${DST}" ]; then rm -rf "${DST_OLD}" && mv "${DST}" "${DST_OLD}"; fi && mv "${INCOMING}" "${DST}" && rm -rf "${DST_OLD}"`
  const swap = spawnSync('adb', adb(['shell', swapCmd]), { stdio: 'inherit' })
  if (swap.status !== 0) {
    console.error(`\n换入失败：旧库（若存在）已挪至 ${DST_OLD}、新库在 ${INCOMING}，两者均完整——排除故障后重跑本命令`)
    process.exit(swap.status || 1)
  }
  console.log(`\n完成（${srcFiles} 个文件校验通过，旧库已替换并清理）。重新打开平板端 Solace 即生效。`)
} else {
  console.log(`合并模式（源 ${srcFiles} 个文件）：${SRC}\n  → ${DST}`)
  console.log('注意：library.json 会被桌面端的整份覆盖——平板端此后新增的书会从书目里消失（PDF 副本仍在 files/），平板端的阅读进度与监视文件夹设置也被桌面端的取值替换；annotations/、links/、boards/ 不受影响')
  run('adb', adb(['push', SRC, DST_PARENT + '/.']))
  // 校验（第四轮审查）：按源相对路径精确比对平板库文件集合——旧实现拿全库
  // 计数与源数比大小（合并下恒真）且 adb 故障也打「校验通过」
  const dstLines = shellList(['shell', `find ${DST} -type f`])
  if (!dstLines) {
    console.error('\n推送后无法枚举平板端文件（adb 故障？）——合并结果未验证，可重跑本命令确认（覆盖推送幂等）')
    process.exit(1)
  }
  const dstSet = new Set(dstLines.map(p => p.slice(DST.length + 1)))
  const missing = srcRel.filter(p => !dstSet.has(p))
  if (missing.length) {
    console.error(`\n警告：${missing.length} 个文件未到达平板（推送疑似中断），如 ${missing.slice(0, 3).join('、')}——覆盖推送幂等，请重跑本命令`)
    process.exit(1)
  }
  console.log(`\n完成（源 ${srcFiles} 个文件全部就位，校验通过）。重新打开平板端 Solace 即生效。`)
}
