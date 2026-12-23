// 平板端触屏适配层：与桌面渲染代码并存，不改其结构。
// 1. 侧栏抽屉（窄屏） 2. 预览滑动/边缘点按翻页 3. 内置笔记编辑器
// 4. 抽屉内选择后自动收起 5. Android 返回键语义（桥负责，这里只兜底）
// 手写标注层（ink.js）独立成模块，在此挂载
import { askConfirm } from '../dialog.js'
import './ink.js'
import './link.js'
import './tools.js'
import './chapter-prompt.js'
import './doc-info.js'
import './spine-group.js'
import './immersive.js'
import './dialog-motion.js'
import './dial.js'
import './board-library.js'
import './board-editor.js'
import './scratch-pad.js'
import './radial-menu.js'

const $ = (sel) => document.querySelector(sel)

/* ========== 模态内的 toast（dialog top layer 会盖住页面级 #toastBox） ========== */
// 笔记/摘录编辑器保存失败时调 window.toast；此时 dialog 在 top layer，
// 页面级 toast（z-index 99）在 backdrop 后面，用户看不到失败原因。
// 有 dialog 打开时把 toast 挂进最上层 dialog，随它一起位于 top layer。
const toastDialogStack = []
if (typeof HTMLDialogElement !== 'undefined') {
  const origShowModal = HTMLDialogElement.prototype.showModal
  HTMLDialogElement.prototype.showModal = function (...args) {
    origShowModal.apply(this, args)
    if (!toastDialogStack.includes(this)) toastDialogStack.push(this)
  }
  document.addEventListener('close', (e) => {
    const i = toastDialogStack.indexOf(e.target)
    if (i >= 0) toastDialogStack.splice(i, 1)
  }, true)
}

function dialogToastBox (dlg) {
  let box = dlg.querySelector(':scope > .dialog-toast-box')
  if (!box) {
    box = document.createElement('div')
    box.className = 'toast-box dialog-toast-box'
    dlg.appendChild(box)
  }
  return box
}

function toastInDialog (dlg, text, ms) {
  const box = dialogToastBox(dlg)
  const el = document.createElement('div')
  el.className = 'toast'
  el.textContent = text
  box.appendChild(el)
  setTimeout(() => el.classList.add('out'), ms)
  setTimeout(() => el.remove(), ms + 500)
}

// app.js 在 mobile.js 之后求值；等 window.toast 就位后包一层（只包一次）
function installToastBridge () {
  const orig = window.toast
  if (typeof orig !== 'function') return false // app.js 尚未求值，继续轮询
  if (orig.__mobileToast) return true // 已包装
  const wrapped = function (text, ms = 2200) {
    let dlg = null
    for (let i = toastDialogStack.length - 1; i >= 0; i--) {
      const d = toastDialogStack[i]
      // 跳过正在 120ms 退场动画中的 dialog（R5-12）：挂进退场弹窗的 toast 会随其消失
      if (d && d.open && d.isConnected && d.dataset?.leaving !== '1') { dlg = d; break }
    }
    if (!dlg) {
      const open = typeof document.querySelectorAll === 'function'
        ? [...document.querySelectorAll('dialog[open]')].filter(d => d.dataset?.leaving !== '1')
        : []
      dlg = open.pop() || null
    }
    if (dlg) { toastInDialog(dlg, text, ms); return }
    return orig(text, ms)
  }
  wrapped.__mobileToast = true
  window.toast = wrapped
  return true
}
if (!installToastBridge()) {
  let toastTries = 0
  const timer = setInterval(() => {
    if (installToastBridge() || ++toastTries > 50) clearInterval(timer)
  }, 100)
}

/* ================= 侧栏抽屉 ================= */

const sidebar = $('.sidebar')
const backdrop = $('#drawerBackdrop')
const drawerMq = window.matchMedia('(max-width: 899.98px)')

function drawerOpen () {
  return sidebar.classList.contains('open')
}
function openDrawer () {
  if (!drawerMq.matches) return
  sidebar.classList.add('open')
  backdrop.hidden = false
}
function closeDrawer () {
  sidebar.classList.remove('open')
  backdrop.hidden = true
}

$('#btnDrawer')?.addEventListener('click', () => (drawerOpen() ? closeDrawer() : openDrawer()))
backdrop?.addEventListener('click', closeDrawer)
drawerMq.addEventListener?.('change', (e) => { if (!e.matches) closeDrawer() })

// 抽屉内点了分类/标签/收藏夹：轻微延迟后收起，让激活态先被看见
document.body.addEventListener('click', (e) => {
  if (!e.target.closest('#catList li, #tagList li, #shelfList li')) return
  setTimeout(closeDrawer, 140)
})

/* ========== 桌面专属设置行与平板端精简功能隐藏 ========== */

// 原以 .settings-row:has(#setRootPath) 等选择器隐藏；:has() 需要较新的
// WebView，改为运行时等价隐藏（元素随设置面板静态存在，加载时即可处理）
for (const id of ['setRootPath', 'setPdfReader', 'setTool']) {
  document.getElementById(id)?.closest('.settings-row')?.style.setProperty('display', 'none')
}

// 平板端去掉侧栏「收藏夹」（保留 DOM 节点与 library.json smartShelves 数据以兼容桌面端，零补丁隐藏）
document.getElementById('shelfList')?.closest('.side-section')?.style.setProperty('display', 'none')

// 平板端去掉「命令面板」：CSS 已隐藏 #btnPalette，此处捕获相拦截外接键盘 Ctrl/Cmd+K 呼出
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && String(e.key || '').toLowerCase() === 'k') {
    e.preventDefault()
    e.stopImmediatePropagation?.()
  }
}, true)

// 方案 1A：命令面板移除后，在「设置 → 资料库 → 下载工具（Olib）」行旁补齐「打开」直达按钮
{
  const detectBtn = document.getElementById('btnDetectOlib')
  const olibRow = document.getElementById('setOlibPackage')?.closest?.('.settings-row')
  if (olibRow) {
    const hint = olibRow.querySelector?.('.hint')
    if (hint) {
      hint.textContent = '点右侧「打开」可直接启动该平板下载应用；把 Olib 的保存目录设到上方监视文件夹，下载完成切回即自动入库。留空自动检测，检测不到或有多个时在此指定'
    }
  }
  if (detectBtn && detectBtn.parentElement && !document.getElementById('btnLaunchOlib')) {
    const launchBtn = document.createElement('button')
    launchBtn.id = 'btnLaunchOlib'
    launchBtn.type = 'button'
    launchBtn.className = 'btn-ghost'
    launchBtn.textContent = '打开'
    launchBtn.title = '启动下载工具（Olib）'
    launchBtn.addEventListener('click', () => {
      window.solace?.launchTool?.().catch((err) => {
        window.toast?.(`启动失败：${err?.message || err}`)
      })
    })
    detectBtn.parentElement.appendChild(launchBtn)
  }
}

// ⑤ 主题切换入口改到左上角软件名（.brand）：复用 #btnTheme 原有循环/落库/提示逻辑，零桌面补丁
{
  const brand = $('.brand')
  const themeBtn = $('#btnTheme')
  if (brand && themeBtn) {
    brand.setAttribute?.('role', 'button')
    brand.setAttribute?.('tabindex', '0')
    brand.setAttribute?.('aria-label', '切换主题')
    brand.title = '点击切换主题'
    let spinTimer = 0
    const triggerTheme = () => {
      themeBtn.click()
      brand.classList.remove('theme-spin')
      clearTimeout(spinTimer)
      // 触发一次柔和旋转反馈
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => brand.classList.add('theme-spin'))
      } else {
        brand.classList.add('theme-spin')
      }
      spinTimer = setTimeout(() => { spinTimer = 0; brand.classList.remove('theme-spin') }, 360)
    }
    brand.addEventListener('click', triggerTheme)
    brand.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        triggerTheme()
      }
    })
  }
}

/* ================= 预览手势：滑动翻页 + 边缘点按翻页 ================= */

// 用 Pointer Events 而非 Touch Events：previewBody 是 overflow:auto 的
// 滚动容器，横向滑动会被原生滚动手势接管并派发 pointercancel，
// touchend 往往收不到；pointerup 不受影响
const previewBody = $('#previewBody')
const btnNext = $('#btnNextPage')
const btnPrev = $('#btnPrevPage')

// 活跃指针集合：第二根手指落下即放弃本轮手势并复位——双指轻点/搭屏
// （横屏双手持机时很常见）不应被当成单指点按或滑动误翻页。
// 标注模式（window.inkActive）单指让位给绘制；选词模式（window.linkSelecting）
// 彻底禁用单指翻页（跨页走托盘 ‹/› 或目录），杜绝划词/拖手柄误触翻页
const activePtrs = new Set()
let ptr = null // 单指手势起点 { id, x, y, t, fromLink }
const isLinkTarget = (t) => !!(t && t.closest && t.closest('.lnk, .lnk-band-lnk, .lnk-handle'))

previewBody.addEventListener('pointerdown', (e) => {
  if (window.inkActive) return
  activePtrs.add(e.pointerId)
  if (window.linkSelecting || activePtrs.size > 1) {
    ptr = null
    return
  }
  ptr = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now(), fromLink: isLinkTarget(e.target) }
}, { passive: true })

previewBody.addEventListener('pointerup', (e) => {
  activePtrs.delete(e.pointerId)
  if (window.inkActive) return
  if (window.linkSelecting || window.linkDragging || window.radialOpen) { ptr = null; return }
  // link.js 拖选/滚动或 radial-menu.js 圆环盘消费掉的抬手：清手势状态并让位（不翻页不点按）。
  // 不能靠它 stopPropagation——那样这里的 activePtrs 永远收不到 delete，
  // 残留一枚指针后单指手势判定永久失效（真机实测横滑翻页失灵）
  if (e.__consumedByLink || e.__consumedByRadial) { ptr = null; return }
  if (!ptr || e.pointerId !== ptr.id) return
  const p = ptr
  ptr = null
  // 起点或落点在已存摘录标记/手柄上：让位给摘录查看器，既不点按翻页也不微滑翻页
  if (p.fromLink || isLinkTarget(e.target)) return
  const dx = e.clientX - p.x
  const dy = e.clientY - p.y
  const dt = Date.now() - p.t
  const dist = Math.hypot(dx, dy)

  // 快速点按（非滑动）：左右 20% 是翻页热区，中央留给原生点击行为
  // （收起目录/笔记面板）
  if (dt < 300 && dist < 12) {
    const rect = previewBody.getBoundingClientRect()
    const rel = (e.clientX - rect.left) / rect.width
    if (rel < 0.2) btnPrev?.click()
    else if (rel > 0.8) btnNext?.click()
    return
  }
  // 水平滑动翻页：横向位移明显大于纵向（纵向是滚动）
  if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
    if (dx < 0) btnNext?.click()
    else btnPrev?.click()
  }
}, { passive: true })

previewBody.addEventListener('pointercancel', (e) => {
  activePtrs.delete(e.pointerId)
  if (ptr && e.pointerId === ptr.id) ptr = null
  // D4：浏览器接管手势的标记（touch 通道据此判断是否接棒翻页，见下）
  if (panTouch) panTouch.cancelled = true
}, { passive: true })

/* 横向溢出平移（2026-11-13 bug5）：放大（−/＋）或「适应高度」后画布宽于
   视口时放开 pan-x——浏览器原生接管横向滚动（带惯性），溢出内容终于可
   左右滑动查看；已滚到边界后的继续横滑浏览器不再消费、回落给上面 JS 的
   滑动判定翻页（翻页链路零改动）。触摸手势归属在落指瞬间按 touch-action
   定，逐页渲染后（含缩放/沉浸/转屏）重新核算即可 */
function updatePanX () {
  // 阈值 48px：fit-width 下画布与可用盒有 dpr 取整的几像素残差（真机实测
  // 1116 vs 1111），不足半根手指宽的溢出平移无意义、还会让首个横滑被浏览器
  // 吃掉 5px 而不翻页——只有真放大产生的溢出才交出翻页权
  previewBody.classList.toggle('pan-x', (previewBody.scrollWidth - previewBody.clientWidth) > 48)
}
window.addEventListener('solace-ink-layout', updatePanX)
window.addEventListener('resize', updatePanX)

/* ========== 阅读页自动适应（进出沉浸 / 退出画笔编辑 / 横竖屏切换 / 首开适应） ========== */
const previewOverlay = $('#previewOverlay')
const zoomFitBtn = $('#btnZoomFit')
const zoomInBtn = $('#btnZoomIn')
const zoomOutBtn = $('#btnZoomOut')
let lastPreviewLayout = null
let autoFitSessionDoc = null
let lastIsPortrait = (window.innerWidth || 0) <= (window.innerHeight || 0)
let orientFitTimer = 0
let userManualZoom = false
let programmaticZoom = false

zoomInBtn?.addEventListener('click', () => { userManualZoom = true })
zoomOutBtn?.addEventListener('click', () => { userManualZoom = true })
zoomFitBtn?.addEventListener('click', () => {
  if (!programmaticZoom) userManualZoom = false
})

function previewAvailBox () {
  const r = previewBody?.getBoundingClientRect?.()
  const w = (r && r.width) || previewBody?.clientWidth || window.innerWidth || 300
  const h = (r && r.height) || previewBody?.clientHeight || window.innerHeight || 400
  let padL = 0
  let padR = 0
  let padT = 0
  let padB = 0
  try {
    const cs = getComputedStyle(previewBody)
    const num = (v, fb = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : fb }
    padL = num(cs.paddingLeft, 0)
    padR = num(cs.paddingRight, padL)
    padT = num(cs.paddingTop, padL)
    padB = num(cs.paddingBottom, padT)
  } catch { /* 测试桩 */ }
  // #previewBody 上下内距启用了平滑过渡：刚切进/出沉浸时 getComputedStyle 返回的是过渡初值而非终值，
  // 按目标沉浸态校正上下内距，保证竖屏退出沉浸瞬间按顶底栏间最终可视高度精确适应
  const isImmersive = document.body.classList.contains('preview-immersive')
  const isPortrait = (window.innerWidth || 0) <= (window.innerHeight || 0)
  if (isImmersive) {
    const targetPad = isPortrait ? 0 : 4
    padT = Math.min(padT, targetPad)
    padB = Math.min(padB, targetPad)
  } else {
    const headH = document.querySelector?.('.preview-head')?.offsetHeight || 54
    const footHidden = document.body.classList.contains('ink-active') || document.body.classList.contains('link-selecting')
    const footH = footHidden ? 0 : (document.querySelector?.('.preview-foot')?.offsetHeight || 58)
    padT = Math.max(padT, headH + 8)
    if (!footHidden) padB = Math.max(padB, footH + 8)
  }
  return {
    w: Math.max(120, w - padL - padR),
    h: Math.max(120, h - padT - padB)
  }
}

// 点 #btnZoomFit 的状态迁移（preview.js）：手动 → width；自动(fit/height/width) → 手动。
// 其 .on 类在异步渲染完成后才更新，故首次点击后不能再读 .on 判断——
// 自动态下第二次点击必须无条件发出（点击处理读的是同步的 zoomMode）。
// fitSettling 期间（点击后到下一次页面布局落定）不重复适应，避免读到过期 .on 反向误切
let fitSettling = false
function clickFitWidth (cssW, availW) {
  if (!zoomFitBtn || fitSettling) return false
  programmaticZoom = true
  try {
    if (zoomFitBtn.classList.contains('on')) {
      zoomFitBtn.click()
      fitSettling = true
    } else if (Math.abs(cssW - availW) > 6) {
      // 此前停在 fit/height（非 width）：借 #btnZoomFit 两连切进 width
      zoomFitBtn.click()
      zoomFitBtn.click()
      fitSettling = true
    } else {
      return false
    }
  } finally {
    programmaticZoom = false
  }
  previewBody.scrollLeft = 0
  if (fitSettling) setTimeout(() => { fitSettling = false }, 800) // 兜底：点击未触发重渲染时不致永久锁住
  return true
}

function applyMobileAutoFit (reason = '') {
  if (!previewOverlay || previewOverlay.hidden || !lastPreviewLayout || !previewBody) return false
  if (document.body.classList.contains('ink-zooming')) return false
  if (reason === 'ink-exit' || reason === 'orientation' || reason === 'open') userManualZoom = false
  if ((reason === 'immersive-enter' || reason === 'immersive-exit') && userManualZoom) return false
  const { baseW, baseH, cssW, cssH } = lastPreviewLayout
  if (!(baseW > 0) || !(baseH > 0)) return false
  const isPortrait = (window.innerWidth || 0) <= (window.innerHeight || 0)
  const isImmersive = document.body.classList.contains('preview-immersive')
  const avail = previewAvailBox()
  const byW = avail.w / baseW
  const byH = avail.h / baseH

  // 横屏默认按宽铺满（恢复原约 180% 宽幅阅读比例）；
  // 竖屏沉浸态满宽铺满（零左右留白），竖屏非沉浸态若按宽铺满不超高也直接走 width
  if (!isPortrait || isImmersive || byW <= byH) {
    return clickFitWidth(cssW, avail.w)
  }

  // 竖屏非沉浸态（顶底栏弹出时）：整页完整适应顶底栏之间的可视区域，不被遮挡
  const fitScale = Math.min(byW, byH)
  const targetW = baseW * fitScale
  const targetH = baseH * fitScale
  if (Math.abs(cssW - targetW) <= 6 && Math.abs(cssH - targetH) <= 6) return false
  if (typeof window.__previewZoomTo === 'function') {
    const ok = window.__previewZoomTo(fitScale)
    if (ok) {
      previewBody.scrollLeft = 0
      previewBody.scrollTop = 0
    }
    return ok
  }
  return false
}
window.__mobileAutoFit = applyMobileAutoFit

window.addEventListener('solace-immersive-change', (e) => {
  if (!previewOverlay || previewOverlay.hidden) return
  if (window.inkActive || window.linkSelecting) return
  applyMobileAutoFit(e.detail?.immersive ? 'immersive-enter' : 'immersive-exit')
})

window.addEventListener('solace-ink-layout', (e) => {
  const d = e.detail
  if (!d) return
  lastPreviewLayout = d
  // 本事件在 preview.js 的 updateZoomUI() 之前同步派发；延后一拍再解除，确保 .on 已更新
  if (fitSettling) setTimeout(() => { fitSettling = false }, 0)
  if (d.docId && d.docId !== autoFitSessionDoc) {
    autoFitSessionDoc = d.docId
    userManualZoom = false
    setTimeout(() => applyMobileAutoFit('open'), 0)
  }
})
window.addEventListener('solace-ink-close', () => {
  lastPreviewLayout = null
  autoFitSessionDoc = null
  userManualZoom = false
  clearTimeout(orientFitTimer)
  orientFitTimer = 0
})

function onOrientationCheck () {
  const curIsPortrait = (window.innerWidth || 0) <= (window.innerHeight || 0)
  if (curIsPortrait === lastIsPortrait) return
  lastIsPortrait = curIsPortrait
  if (!previewOverlay || previewOverlay.hidden) return
  clearTimeout(orientFitTimer)
  orientFitTimer = setTimeout(() => {
    orientFitTimer = 0
    applyMobileAutoFit('orientation')
  }, 150)
}
window.addEventListener('resize', onOrientationCheck)
window.addEventListener('orientationchange', () => {
  clearTimeout(orientFitTimer)
  orientFitTimer = setTimeout(() => {
    orientFitTimer = 0
    lastIsPortrait = (window.innerWidth || 0) <= (window.innerHeight || 0)
    if (previewOverlay && !previewOverlay.hidden) applyMobileAutoFit('orientation')
  }, 160)
})

/* ========== 封面页长按修复（禁用原生拖拽卡灰）+ 长按进批量多选 ========== */
const docGrid = $('#docGrid')
let lpTimer = 0
let lpPtr = null
let suppressCardClickUntil = 0
// 长按进批量后，吞掉「本次长按手势」抬手合成的 click：以抬手为起点计时（而非 450ms 触发点），
// 且任何新的 pointerdown 都清零——长按触发时 #docGrid 已重建，原卡片不会收到抬手 click，
// 若按时间窗口硬扛会误吞随后立刻点选第二本书的真实点击
let suppressNextCardClick = false

function cancelCardLongPress () {
  clearTimeout(lpTimer)
  lpTimer = 0
  lpPtr = null
}

if (docGrid) {
  // 捕获相彻底拦截桌面 HTML5 拖拽（draggable="true" 在 Android WebView 长按会触发拖影且偶发漏派 dragend 致卡片卡灰）
  docGrid.addEventListener('dragstart', (e) => {
    e.preventDefault()
    e.stopPropagation()
  }, true)

  // 屏蔽封面/书脊卡原生右键/长按图片菜单
  docGrid.addEventListener('contextmenu', (e) => {
    if (e.target?.closest?.('.doc-card')) e.preventDefault()
  }, true)

  docGrid.addEventListener('pointerdown', (e) => {
    if (e.button && e.button !== 0) return
    if (lpPtr) { cancelCardLongPress(); return }
    if (docGrid.classList.contains('batch-mode') ||
        docGrid.classList.contains('spine-mode') ||
        docGrid.classList.contains('shelf-mode')) return
    const card = e.target?.closest?.('.doc-card')
    if (!card || card.classList.contains('pile-card')) return
    const cardId = card.dataset?.id
    if (!cardId) return
    lpPtr = { id: e.pointerId, x: e.clientX, y: e.clientY, cardId }
    clearTimeout(lpTimer)
    lpTimer = setTimeout(() => {
      const cur = lpPtr
      lpTimer = 0
      lpPtr = null
      if (!cur || docGrid.classList.contains('batch-mode')) return
      const btnBatch = $('#btnBatch')
      if (!btnBatch) return
      try { navigator.vibrate?.(12) } catch { /* 忽略 */ }
      btnBatch.click()
      const cover = docGrid.querySelector(`.doc-card[data-id="${cur.cardId}"] .doc-cover`)
      if (cover) cover.click()
      // 吞掉长按松手后浏览器合成的 click，防止刚勾选就被反选或误开简介卡
      suppressNextCardClick = true
    }, 450)
  }, { passive: true })

  docGrid.addEventListener('pointermove', (e) => {
    if (!lpPtr || e.pointerId !== lpPtr.id) return
    if (Math.hypot(e.clientX - lpPtr.x, e.clientY - lpPtr.y) > 10) cancelCardLongPress()
  }, { passive: true })

  const endCardLongPress = (e) => {
    if (lpPtr && (e.pointerId === undefined || e.pointerId === lpPtr.id)) cancelCardLongPress()
  }
  docGrid.addEventListener('pointerup', endCardLongPress, { passive: true })
  docGrid.addEventListener('pointercancel', endCardLongPress, { passive: true })
  docGrid.addEventListener('scroll', cancelCardLongPress, { passive: true })
  window.addEventListener('blur', cancelCardLongPress)

  // document 捕获相早于 doc-info.js 在 docGrid 上的捕获相，确保松手合成 click 被干净吞掉
  const armCardClickSuppress = () => {
    if (!suppressNextCardClick) return
    suppressNextCardClick = false
    suppressCardClickUntil = Date.now() + 400 // 抬手后合成 click 紧随而至
  }
  document.addEventListener('pointerup', armCardClickSuppress, true)
  document.addEventListener('pointercancel', armCardClickSuppress, true)
  document.addEventListener('pointerdown', () => {
    suppressNextCardClick = false
    suppressCardClickUntil = 0
  }, true)
  document.addEventListener('click', (e) => {
    if ((suppressNextCardClick || Date.now() < suppressCardClickUntil) && e.target?.closest?.('#docGrid .doc-card')) {
      suppressNextCardClick = false
      suppressCardClickUntil = 0
      e.preventDefault()
      e.stopPropagation()
    }
  }, true)
}

/* 边界横滑翻页接棒（D4，报告 FIX-VERIFY-2026-11-13 拍板方向①）：pan-x 态下
   Chromium 越 touch-slop 即派 pointercancel 接管滚动——pointerup 永不派发，
   放大态滚到边界后横滑翻不了页。touch 流不受 pointer 取消影响（touchend 恒
   派发），作第二触通道。互斥判据 = 本次手势是否收到过 pointercancel：
   没收到（选词/标注层的 touch-action:none 挡住原生接管）说明 pointerup 链路
   自己会处理，touchend 让位防双翻；收到过 = pointer 流已被浏览器吃掉，仅在
   「手势朝向的滚动边界」上接棒（未到边界的横滑是平移，不翻页） */
let panTouch = null // pan-x 态的活动触点 { id, x, y, scrollL, cancelled }
previewBody.addEventListener('touchstart', (e) => {
  // 标注/选词/表盘打开或起点在摘录标记上：彻底禁用 touch 翻页接棒，避免放大态误翻页（R5-44）
  if (window.inkActive || window.linkSelecting || window.linkDragging ||
      document.body.classList.contains('dial-open') || isLinkTarget(e.target) ||
      !previewBody.classList.contains('pan-x') || e.touches.length !== 1) {
    panTouch = null
    return
  }
  const t = e.touches[0]
  panTouch = { id: t.identifier, x: t.clientX, y: t.clientY, scrollL: previewBody.scrollLeft, cancelled: false }
}, { passive: true })
previewBody.addEventListener('touchend', (e) => {
  const p = panTouch
  panTouch = null
  if (!p || !p.cancelled || window.inkActive || window.linkSelecting || window.linkDragging ||
      !previewBody.classList.contains('pan-x')) return
  const t = e.changedTouches && e.changedTouches[0]
  if (!t || t.identifier !== p.id) return
  const dx = t.clientX - p.x
  const dy = t.clientY - p.y
  if (!(Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4)) return
  // 真机复验补丁（2026-11-21）：中段横滑会被原生 pan 吃掉大部分行程、终点
  // 恰在墙上——只按 dx 与边界判会把「滚到位」误判成「推过界翻页」，一次
  // 手势既滚又翻。扣除本次手势实际滚掉的距离后仍超出步进阈值，才视为
  // 「推到墙后继续压着」的翻页意图
  const consumed = Math.abs(previewBody.scrollLeft - p.scrollL)
  if (Math.abs(dx) - consumed <= 48) return
  const atLeft = previewBody.scrollLeft <= 0
  const atRight = previewBody.scrollLeft >= previewBody.scrollWidth - previewBody.clientWidth - 1
  if (dx < 0 && atRight) btnNext?.click()
  else if (dx > 0 && atLeft) btnPrev?.click()
}, { passive: true })
previewBody.addEventListener('touchcancel', () => { panTouch = null }, { passive: true })

// 预览关闭/指针捕获丢失：清掉全部手势状态。activePtrs 残留一枚会让
// activePtrs.size>1，之后边缘点按/横滑翻页判定持续失效到重载
function resetPreviewGesture () {
  activePtrs.clear()
  ptr = null
  panTouch = null
}
window.addEventListener('solace-ink-close', resetPreviewGesture)
previewBody.addEventListener('lostpointercapture', (e) => {
  activePtrs.delete(e.pointerId)
  if (ptr && ptr.id === e.pointerId) ptr = null
})
// 兜底回收（R5-14）：手写笔无隐式捕获，划到顶/底栏或弹窗外抬起时 previewBody
// 收不到 pointerup/cancel，冒泡到 window 回收残留指针，防止 activePtrs.size > 1 锁死翻页
const cleanupWindowPtr = (e) => {
  if (!activePtrs.has(e.pointerId)) return
  activePtrs.delete(e.pointerId)
  if (ptr && ptr.id === e.pointerId) ptr = null
}
window.addEventListener('pointerup', cleanupWindowPtr, { passive: true })
window.addEventListener('pointercancel', cleanupWindowPtr, { passive: true })
window.addEventListener('blur', resetPreviewGesture)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) resetPreviewGesture()
})

/* 翻页反馈（A2，2026-10-08 引入、2026-11-08 重做）：旧的 .page-fx 整层
   淡入已移除——它从 opacity 0 起步且 previewBody 背景透明，翻页瞬间把
   半透明页面叠在半透明 overlay 遮罩上，透出底下的封面墙（用户体感：
   「稍暗一下 + 闪现模糊封面」），且动画播完时双缓冲的新页多半还没上屏，
   「淡入的是旧页」后再突变，三段观感即频闪主诉。现由 preview.js 在双
   缓冲 drawImage 上屏后挂 .page-in 轻脉冲（120ms、opacity 0.88 起，
   见 mobile.css），样式与时机都贴着内容就绪点 */

/* ================= 内置笔记编辑器（桌面端经 Typora 打开的等价物） ===== */

const editorHost = document.createElement('div')
editorHost.innerHTML = `
  <dialog id="noteEditorDialog" class="dialog note-editor-dialog" data-cancel-guard>
    <div class="stats-head">
      <h3 id="noteEditorTitle">笔记</h3>
      <button id="btnNoteEdClose" class="btn-ghost" title="关闭">✕</button>
    </div>
    <textarea id="noteEditorText" class="note-editor-text" spellcheck="false"></textarea>
    <div class="dialog-foot">
      <button id="btnNoteEdCancel" class="btn-ghost">取消</button>
      <button id="btnNoteEdSave" class="btn-primary">保存</button>
    </div>
  </dialog>`
document.body.appendChild(editorHost)

const editorDlg = editorHost.querySelector('#noteEditorDialog')
const editorTitle = editorHost.querySelector('#noteEditorTitle')
const editorText = editorHost.querySelector('#noteEditorText')
let editorCtx = null // { docId, file }：保存时绑定，防止编辑期间切书串写
let editorDirty = false // 有未保存修改时不允许静默关闭（含返回键）
let editorSaving = false

editorText.addEventListener('input', () => { editorDirty = true })

// notespanel.openOne 的移动端分支调用；content 是 .md 全文
window.openNoteEditor = function (docId, file, title, content) {
  // R5-45：保存中或编辑器已打开（非退场动画期）防重入，避免连点覆写并抛 InvalidStateError
  if (editorSaving || (editorDlg.open && editorDlg.dataset?.leaving !== '1')) return
  // 迟到打开防御：notespanel 的移动分支在 await openNote 后不复核会话，
  // 期间换书/关预览时旧书正文不能在这里弹出（保存会写回旧书）
  if (!window.currentPreviewId || docId !== window.currentPreviewId) return
  // 摘录记录：不打开笔记编辑器，跳回原文定位（link.js 的钩子）
  if (window.__linkRecordTap?.(docId, file)) return
  editorCtx = { docId, file }
  editorTitle.textContent = `《${title || '笔记'}》 · ${String(file || '').replace(/\.md$/i, '')}`
  editorText.value = content ?? ''
  editorDirty = false
  editorDlg.showModal()
  setTimeout(() => editorText.focus(), 60)
}

// 有未保存修改时先确认再关；确认放弃才真正关闭
async function requestEditorClose () {
  if (editorSaving) return
  if (editorDirty) {
    const res = await askConfirm({
      title: '放弃未保存的修改？',
      text: '笔记内容自上次保存后已修改，关闭后将丢失这些修改。',
      okText: '放弃修改'
    })
    if (!res) return
  }
  editorDirty = false
  editorDlg.close()
}

// 返回键（桥的 backButton 对话框分支）：拦截关闭请求，走未保存确认
editorDlg.addEventListener('solace-close-request', (e) => {
  if (!editorSaving && !editorDirty) return
  e.preventDefault()
  requestEditorClose()
})
editorDlg.addEventListener('cancel', (e) => { e.preventDefault(); requestEditorClose() })

async function saveEditor () {
  if (editorSaving || !editorCtx) return
  editorSaving = true
  editorDlg.querySelectorAll('textarea, button').forEach(el => { el.disabled = true })
  const { docId, file } = editorCtx
  try {
    await window.solace.writeNote(docId, file, editorText.value)
    editorDirty = false
    editorCtx = null // 已保存，后续关闭不再触发确认
    editorDlg.close()
    window.toast?.('笔记已保存')
    // 笔记面板若开着则刷新列表的修改时间（notespanel 的移动端补丁监听）
    window.dispatchEvent(new CustomEvent('solace-note-saved', { detail: { docId } }))
  } catch (err) {
    window.toast?.(`保存失败：${err.message || err}`)
  } finally {
    editorSaving = false
    editorDlg.querySelectorAll('textarea, button').forEach(el => { el.disabled = false })
  }
}

editorHost.querySelector('#btnNoteEdSave').addEventListener('click', saveEditor)
editorHost.querySelector('#btnNoteEdCancel').addEventListener('click', requestEditorClose)
editorHost.querySelector('#btnNoteEdClose').addEventListener('click', requestEditorClose)
editorDlg.addEventListener('click', (e) => { if (e.target === editorDlg) requestEditorClose() })

/* ================= Android 返回键 ================= */

// 返回键语义（关浮层 → 退出）由桥接层统一处理（需 @capacitor/app 原生
// 插件），见 bridge/boot.mjs；本模块只负责收抽屉的兜底同步
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && drawerOpen()) closeDrawer()
})
