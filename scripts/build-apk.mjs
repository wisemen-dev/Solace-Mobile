// 调试 APK 构建入口：把 Gradle 需要的本机环境（JDK 21、E 盘 GradleHome、
// Android SDK）显式钉住，保证任何终端里跑都是同一套环境，且所有缓存与
// 下载都落在 E 盘、不写 C 盘用户目录。
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const JAVA_HOME = process.env.JAVA_HOME || 'E:/Android/Studio/jbr' // 默认作者本机 JDK 21
const DEFAULT_GRADLE_HOME = 'E:/Android/GradleHome'
// 仅在显式配置环境变量或作者本机 E 盘缓存目录存在时覆写 GRADLE_USER_HOME（R5-51），
// 其他机器/非 Windows 环境回退 Gradle 默认目录，不再因盘符不存在失败
const GRADLE_USER_HOME = process.env.GRADLE_USER_HOME || (existsSync(DEFAULT_GRADLE_HOME) ? DEFAULT_GRADLE_HOME : '')
const ANDROID_HOME = process.env.ANDROID_HOME || 'E:/Android/Sdk'

for (const [name, p] of [['JAVA_HOME', JAVA_HOME], ['ANDROID_HOME', ANDROID_HOME]]) {
  if (!existsSync(p)) {
    console.error(`${name} 不存在：${p}\n请设置同名环境变量指向本机 JDK / Android SDK`)
    process.exit(1)
  }
}

const task = process.argv.includes('--release') ? 'assembleRelease' : 'assembleDebug'
const isWin = process.platform === 'win32'
const cmd = isWin ? 'cmd' : './gradlew'
const args = isWin ? ['/c', 'gradlew.bat', task, '--stacktrace'] : [task, '--stacktrace']

const env = {
  ...process.env,
  JAVA_HOME,
  ANDROID_HOME,
  ANDROID_SDK_ROOT: ANDROID_HOME
}
if (GRADLE_USER_HOME) env.GRADLE_USER_HOME = GRADLE_USER_HOME

const r = spawnSync(cmd, args, {
  cwd: join(root, 'android'),
  stdio: 'inherit',
  env
})

if (r.error) {
  console.error(`Gradle 启动失败：${r.error.message}`)
  process.exit(1)
}
if (r.status !== 0) process.exit(r.status || 1)
const outDir = join(root, 'android/app/build/outputs/apk', task === 'assembleRelease' ? 'release' : 'debug')
if (task === 'assembleRelease') {
  const signed = join(outDir, 'app-release.apk')
  const unsigned = join(outDir, 'app-release-unsigned.apk')
  if (!existsSync(signed)) {
    console.warn('\n⚠️ 未生成已签名 app-release.apk（通常缺 android/keystore.properties）。')
    if (existsSync(unsigned)) console.warn(`当前产物是未签名包：${unsigned}\n发布前请先配置 keystore.properties，否则无法覆盖升级。`)
  }
}
console.log(`\nAPK 输出：android/app/build/outputs/apk/${task === 'assembleRelease' ? 'release' : 'debug'}/`)
