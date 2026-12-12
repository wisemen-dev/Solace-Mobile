// 安装到已连接的设备并启动：
//   npm run install:device [-- --rebuild] [--serial <设备序列号>]
// --rebuild 重建桥与资产；--serial 多设备时指定目标（adb devices 查看）
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ANDROID_PKG } from '../bridge/constants.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const ADB = 'adb'
const apk = join(root, 'android/app/build/outputs/apk/debug/app-debug.apk')
const PKG = ANDROID_PKG

function run (cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts })
  if (r.status !== 0) {
    console.error(`命令失败：${cmd} ${args.join(' ')}`)
    process.exit(r.status || 1)
  }
}

const serialIdx = process.argv.indexOf('--serial')
const SERIAL = serialIdx < 0 ? '' : String(process.argv[serialIdx + 1] || '')
if (serialIdx >= 0 && (!SERIAL || SERIAL.startsWith('--'))) {
  console.error('--serial 需要一个设备序列号（adb devices 查看）')
  process.exit(1)
}
function adb (args) { return SERIAL ? ['-s', SERIAL, ...args] : args }

if (process.argv.includes('--rebuild')) {
  // 与 npm run apk 同链：重建桥 → 资产同步进 Android 工程 → 出包。
  // 只跑 gradle 会拿旧 assets 出包，静默装出陈旧版本
  run(process.execPath, [join(root, 'scripts/build-bridge.mjs')])
  // npx 在 Windows 上是 .cmd，Node 18+ 直接 spawn 会 EINVAL，须走 cmd /c
  if (process.platform === 'win32') run('cmd', ['/c', 'npx', 'cap', 'sync', 'android'], { cwd: root })
  else run('npx', ['cap', 'sync', 'android'], { cwd: root })
  run(process.execPath, [join(root, 'scripts/build-apk.mjs')])
}

if (!existsSync(apk)) {
  console.error('找不到 debug APK，先跑 npm run apk')
  process.exit(1)
}

run(ADB, adb(['install', '-r', apk]))
run(ADB, adb(['shell', 'am', 'start', '-n', `${PKG}/.MainActivity`]))
console.log('\n已安装并启动 Solace')
