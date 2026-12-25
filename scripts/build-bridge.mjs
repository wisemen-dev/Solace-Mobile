// esbuild 打包桥接层：bridge/boot.mjs（连同 @capacitor/core 与
// @capacitor/filesystem）→ www/vendor/solace-bridge.js（IIFE 经典脚本）。
// bundle 而非裸引 node_modules 的原因：插件的 ESM 构建里是
// '@capacitor/core' 裸说明符，WebView 的 file 内相对 URL 解析不了。
import { build } from 'esbuild'
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
mkdirSync(join(root, 'www/vendor'), { recursive: true })

// 顺带刷新移动端适配层副本：改 mobile-web 后直接 apk / install:device
// --rebuild 即拿新 UI，不必先跑依赖桌面仓库的 sync-www。
// 原子换目录（P3）：旧实现先 rm 再 cpSync，拷贝中途失败（文件被占用/磁盘满）
// 会留下半套移动层且进程非零退出；改为先在同级 .new 目录完整构建，再
// rename 换入，失败回滚旧目录。www/css 换入时保留 sync-www 放的桌面
// style.css（移动层没有这份文件）。
function replaceDir (src, dst, keep = []) {
  const tmp = `${dst}.new`
  const old = `${dst}.old`
  rmSync(tmp, { recursive: true, force: true })
  rmSync(old, { recursive: true, force: true })
  mkdirSync(tmp, { recursive: true })
  for (const k of keep) {
    if (existsSync(k)) cpSync(k, join(tmp, basename(k)))
  }
  for (const name of readdirSync(src)) {
    cpSync(join(src, name), join(tmp, name), { recursive: true })
  }
  const hadOld = existsSync(dst)
  try {
    if (hadOld) renameSync(dst, old)
    renameSync(tmp, dst)
  } catch (err) {
    if (hadOld && !existsSync(dst)) {
      try { renameSync(old, dst) } catch { /* 回滚失败：old 是完整副本 */ }
    }
    try { rmSync(tmp, { recursive: true, force: true }) } catch { /* 清理失败忽略 */ }
    console.error(`移动端资产换入失败（${dst}）：${err.message}`)
    process.exit(1)
  }
  rmSync(old, { recursive: true, force: true })
}

const outfile = join(root, 'www/vendor/solace-bridge.js')
await build({
  entryPoints: [join(root, 'bridge/boot.mjs')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  outfile,
  // 保留第三方 MIT 许可注释（Capacitor 等）；分发 APK 时不能只剩本仓库 LICENSE
  legalComments: 'inline',
  minify: false, // 保留可读性，便于平板上 remote debug
  sourcemap: false,
  logLevel: 'info'
})

// write:true（默认）时 esbuild 不返回 outputFiles，体积直接从产物读
console.log(`solace-bridge.js ${(statSync(outfile).size / 1024).toFixed(1)} KB`)

// perfect-freehand（MIT）单独打包成 ESM：ink.js 经相对路径 import，不进
// 桥 bundle（桥是 IIFE 经典脚本，全局 window.solace；墨迹库保持模块化）
const pfOut = join(root, 'www/vendor/perfect-freehand.js')
await build({
  entryPoints: [join(root, 'node_modules/perfect-freehand/dist/esm/index.mjs')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  outfile: pfOut,
  legalComments: 'inline', // perfect-freehand MIT 归属随产物分发
  minify: true,
  sourcemap: false,
  logLevel: 'info'
})
console.log(`perfect-freehand.js ${(statSync(pfOut).size / 1024).toFixed(1)} KB`)

// three（MIT）按需树摇单独打包成 ESM：spine-3d.js 经相对路径 import，离线自包含
const threeOut = join(root, 'www/vendor/three.js')
await build({
  entryPoints: [join(root, 'scripts/three-entry.mjs')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  outfile: threeOut,
  legalComments: 'inline', // Three.js MIT 归属随产物分发
  minify: true,
  sourcemap: false,
  logLevel: 'info'
})
console.log(`three.js ${(statSync(threeOut).size / 1024).toFixed(1)} KB`)

// 三个 bundle 都成功后才换移动层：esbuild 失败时 www 保持上一版完整可用
// （旧序先换移动层再打包，桥失败会留下新 UI + 旧桥的混合树）
replaceDir(join(root, 'mobile-web/js/mobile'), join(root, 'www/js/mobile'))
replaceDir(join(root, 'mobile-web/css'), join(root, 'www/css'), [join(root, 'www/css/style.css')])
