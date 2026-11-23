// CDP 求值助手：连接平板 WebView 的 DevTools，执行一段 JS 并回显结果。
// 用法：node scripts/cdp-eval.mjs "<表达式>" [--serial <设备序列号>]
// 注意：Runtime.evaluate 不支持顶层 await，表达式请自带 async IIFE：
//   node scripts/cdp-eval.mjs "(async () => 1+1)()"
// WebView 的 DevTools socket 名带进程号，这里自动探测，避免每次手查。
// 多设备：不指定序列号时 adb 会因「more than one device」直接失败——挂两台
// 设备（手机 + 平板）调试时必须显式指定，或设环境变量 ANDROID_SERIAL
import { cdpBootstrap, cdpPage, stripSerialArgs } from './cdp-conn.mjs'

// 连接引导（serial/socket/forward/页面目标）抽到 cdp-conn.mjs 与 cdp-touch
// 共用（第四轮审查）：两脚本各持一份时修复只进一份，漂移即复发
const argv = process.argv.slice(2)
const { port, serialIdx } = cdpBootstrap({ argv })
// 表达式 = 第一个位置参数（--serial 及其值已剥；过滤逻辑在 cdp-conn 共享，
// 边界史见彼处注释：serialIdx=-1 曾滤掉 index 0 的表达式本身，恒回落 '1+1'）
const expr = stripSerialArgs(argv, serialIdx)[0] || '1+1'

const page = await cdpPage(port)

const ws = new WebSocket(page.webSocketDebuggerUrl)

ws.onopen = () => {
  ws.send(JSON.stringify({
    id: 1,
    method: 'Runtime.evaluate',
    params: { expression: expr, awaitPromise: true, returnByValue: true }
  }))
}
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id !== 1) return
  // 协议级错误（方法不存在/参数非法）与页面异常都按失败退出——CI/脚本
  // 只认退出码，旧实现打印异常后仍 exit 0，求值失败会被当成成功
  if (msg.error) {
    console.error('CDP 错误：', msg.error.message || JSON.stringify(msg.error))
    ws.close()
    process.exit(1)
  }
  if (msg.result?.exceptionDetails) {
    console.error('异常：', msg.result.exceptionDetails.exception?.description ||
      JSON.stringify(msg.result.exceptionDetails).slice(0, 2000))
    ws.close()
    process.exit(1)
  }
  const v = msg.result?.result?.value
  console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2))
  ws.close()
  process.exit(0)
}
ws.onerror = (e) => { console.error('WebSocket 错误', e.message || e); process.exit(1) }
ws.onclose = () => { console.error('WebSocket 已关闭（未收到求值结果）'); process.exit(1) }
setTimeout(() => { console.error('超时'); process.exit(1) }, 20000)
