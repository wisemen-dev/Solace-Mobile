// 沉浸式阅读（UX 优化，2026-11-07 拍板）：预览打开 3 秒无操作自动隐藏
// 顶/底栏；点按正文中心区切换；翻页/滚动只重置计时、不唤出（唤出仅靠
// 点按与工作状态）。任何「工作状态」（标注/选词/工具簇/目录/笔记面板/
// 对话框）自动唤出并暂停自动沉浸，全部退出后恢复计时。
// 隐藏形态是**滑出 + 淡出**（translateY ±100% + opacity，见 mobile.css「覆盖式
// 毛玻璃顶/底栏」）：两栏是 position:absolute 的覆盖浮层，#previewBody 始终占满
// 整屏，进出沉浸只动栏本身——正文尺寸与位置零跳动、零重渲染。沉浸时贴底一条
// 2px 进度线保住位置感（翻页短暂增亮）。移动端专有资产（零补丁），桌面无此行为。
const body = document.body
const overlay = document.getElementById('previewOverlay')
const host = document.getElementById('previewBody')

const DELAY = 3000
let immersive = false
let timer = 0
let lastPage = 0
let bar = null
let litTimer = 0

// 需要顶/底栏配合的工作态：输入框聚焦、工具簇展开、常驻表盘、对话框、目录/笔记侧栏。
// 进入这些状态时会唤出顶/底栏（退出沉浸），全部退出后恢复 3s 自动沉浸计时
function barWakeWorking () {
  // 页码输入框聚焦（键盘开着）是工作态：否则 3s 后底栏收成 0 高，
  // 用户打字时看不到输入框。textarea/contenteditable 一并收口
  const ae = document.activeElement
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return true
  return !!(body.classList.contains('tools-open') ||
    (body.classList.contains('dial-open') && !body.classList.contains('dial-quick')) ||
    document.querySelector('dialog[open]') ||
    (document.getElementById('tocPanel') && !document.getElementById('tocPanel').hidden) ||
    (document.getElementById('notesPanel') && !document.getElementById('notesPanel').hidden))
}

// 兼容全屏沉浸的悬浮创作态（手写标注 / 摘录链接 / 下拉草稿 / 圆环交互盘）：
// 已在沉浸态时进入不强弹顶栏、不触发缩页重排，仅浮出底部画笔栏/选词托盘或草稿抽屉；
// 非沉浸态下进入仍暂停 3s 自动进沉浸，避免操作中途顶栏突然收起
function immersiveSafeWorking () {
  return !!(window.inkActive || window.linkSelecting ||
    body.classList.contains('scratch-open') ||
    body.classList.contains('radial-open'))
}

function working () {
  return immersiveSafeWorking() || barWakeWorking()
}

function previewOpen () {
  return !!(overlay && !overlay.hidden)
}

let followRaf = 0
let followUntil = 0
function startFollowGlide () {
  if (typeof requestAnimationFrame !== 'function' || typeof performance === 'undefined') return
  followUntil = performance.now() + 310
  if (followRaf) return
  const tick = (ts) => {
    followRaf = 0
    // 测试桩的同步 rAF 不传数字时间戳，直接退出免多派发事件
    if (typeof ts !== 'number' || !previewOpen()) return
    window.dispatchEvent(new CustomEvent('solace-preview-follow'))
    if (ts < followUntil) followRaf = requestAnimationFrame(tick)
  }
  followRaf = requestAnimationFrame(tick)
}

function setImmersive (on) {
  if (on === immersive) return
  immersive = on
  if (on) body.classList.add('preview-immersive')
  else body.classList.remove('preview-immersive')
  if (previewOpen()) {
    // 非沉浸态为顶/底覆盖栏留出安全内距，沉浸态切回满幅：立即通知墨迹/摘录层
    // 跟随画布（并在 280ms 内距平滑过渡期间逐帧对齐），并通知 mobile.js 重新适应页面比例
    window.dispatchEvent(new CustomEvent('solace-preview-follow'))
    window.dispatchEvent(new CustomEvent('solace-immersive-change', { detail: { immersive: on } }))
    startFollowGlide()
  }
}

// 3 秒无操作进入沉浸；到点复查（计时期间可能开了面板/对话框）。
// 沉浸中调用是无操作：翻页/滚动保持沉浸
function schedule () {
  clearTimeout(timer)
  if (immersive) return
  timer = setTimeout(() => {
    if (previewOpen() && !working()) setImmersive(true)
  }, DELAY)
}

// 唤出顶/底栏；工作状态全退出时重新起 3s 计时
function wake () {
  setImmersive(false)
  if (previewOpen() && !working()) schedule()
}

/* ---- 进度线：沉浸时贴底 2px，宽度 = 当前页/总页，翻页短暂增亮 ---- */

function ensureBar () {
  if (bar || !overlay) return
  bar = document.createElement('div')
  bar.className = 'imm-progress'
  overlay.appendChild(bar)
}

function updateBar () {
  ensureBar()
  if (!bar) return
  const total = Number((document.getElementById('pageTotal') || {}).textContent) || 0
  if (!total || !lastPage) return
  bar.style.width = (Math.min(100, lastPage / total * 100)).toFixed(2) + '%'
  bar.classList.add('lit')
  clearTimeout(litTimer)
  litTimer = setTimeout(() => bar.classList.remove('lit'), 700)
}

/* ---- 事件源 ---- */

// 预览布局（含首次打开与每次翻页）：更新进度线；未沉浸时重置计时
window.addEventListener('solace-ink-layout', (e) => {
  const d = e.detail
  if (!d || d.page == null) return
  lastPage = Number(d.page) || 0
  updateBar()
  if (!immersive) schedule()
})

window.addEventListener('solace-ink-close', () => {
  clearTimeout(timer)
  clearTimeout(litTimer)
  setImmersive(false)
  down = null
  activePointers.clear()
  multiTouch = false
  lastPage = 0
  if (bar) bar.style.width = '0%'
})

// 滚动是阅读操作：未沉浸时重置计时
host?.addEventListener('scroll', () => { if (!immersive) schedule() }, { passive: true })

// 系统窗口变化（转屏/分屏）同样有「画布先动、层后跟」窗口（preview.js 的
// resize 重渲染是异步的），同样触发覆盖层跟随
window.addEventListener('resize', () => {
  window.dispatchEvent(new CustomEvent('solace-preview-follow'))
})

// 点按正文中心区切换（短点 <300ms、位移 <12px，与 link.js 点按判定同风格）。
// 边缘不响应：左右 20% 是既有点按翻页热区，上下留出栏区域——沉浸切换
// 与既有手势零冲突。创作模式（标注/选词）点按有自己的语义，直接让位
let down = null
const activePointers = new Set()
let multiTouch = false
host?.addEventListener('pointerdown', (e) => {
  activePointers.add(e.pointerId)
  // 单指仲裁：第二指落下即判定为多指手势，立即作废待定轻点并锁止至全部抬起
  if (activePointers.size > 1 || down || multiTouch) {
    multiTouch = true
    down = null
    return
  }
  down = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now() }
}, { passive: true })
host?.addEventListener('pointercancel', (e) => {
  activePointers.delete(e.pointerId)
  if (down && e.pointerId === down.id) down = null
  if (activePointers.size === 0) multiTouch = false
}, { passive: true })
host?.addEventListener('pointerup', (e) => {
  activePointers.delete(e.pointerId)
  const wasMulti = multiTouch
  if (activePointers.size === 0) multiTouch = false
  if (wasMulti || !down || e.pointerId !== down.id) return
  const d = down
  down = null
  if (e.__consumedByRadial || Date.now() - d.t >= 300 || Math.hypot(e.clientX - d.x, e.clientY - d.y) >= 12) return
  // 点已存摘录是查看器语义（link.js 的 onLayerTap），不要再切沉浸；
  // 否则一次点按同时开 viewer + 进沉浸，关 viewer 后顶/底栏仍隐藏
  if (e.target && e.target.closest && e.target.closest('.lnk, .lnk-band-lnk, .lnk-handle')) return
  if (!previewOpen() || working()) return
  const r = host.getBoundingClientRect()
  const fx = (e.clientX - r.left) / r.width
  const fy = (e.clientY - r.top) / r.height
  if (fx < 0.2 || fx > 0.8 || fy < 0.15 || fy > 0.85) return
  if (immersive) wake() // 唤出并重新计时
  else { clearTimeout(timer); setImmersive(true) } // 手动进入：立即沉浸
})
// 兜底回收（R5-13）：手写笔无隐式捕获，拖离 #previewBody 抬起后在 window
// 冒泡阶段清空 down 与活动指针，避免后续中区点按切沉浸永久卡死
const clearWindowDown = (e) => {
  activePointers.delete(e.pointerId)
  if (down && e.pointerId === down.id) down = null
  if (activePointers.size === 0) multiTouch = false
}
window.addEventListener('pointerup', clearWindowDown, { passive: true })
window.addEventListener('pointercancel', clearWindowDown, { passive: true })
window.addEventListener('blur', () => {
  down = null
  activePointers.clear()
  multiTouch = false
})

// 工作状态出现/消退：body class（ink-active/link-selecting/tools-open/scratch-open/radial-open）
// 与面板 hidden 的变化驱动——仅 barWakeWorking 强弹顶/底栏，悬浮创作态保持当前沉浸态，
// 全部退出且未沉浸时恢复 3s 计时
function onStatesChanged () {
  if (working()) {
    clearTimeout(timer)
    if (barWakeWorking()) setImmersive(false)
  } else if (!immersive) {
    schedule()
  }
}
if (typeof MutationObserver !== 'undefined') {
  const obs = new MutationObserver(onStatesChanged)
  obs.observe(body, { attributes: true, attributeFilter: ['class'] })
  for (const id of ['tocPanel', 'notesPanel']) {
    const p = document.getElementById(id)
    if (p) obs.observe(p, { attributes: true, attributeFilter: ['hidden'] })
  }
}

// 对话框关闭与输入框失焦（showModal / #pageJump 聚焦期间不进沉浸，退出后恢复计时）
document.addEventListener('close', () => {
  if (!immersive && previewOpen() && !working()) schedule()
}, true)
document.addEventListener('focusout', () => {
  if (!immersive && previewOpen() && !working()) schedule()
})
