// 手写标注层：预览页面上的矢量墨迹（双 canvas 叠层——静态已提交墨迹 +
// 活动笔画）。数据经 window.solace.read/writeAnnotations 落
// annotations/<docId>.json；坐标一律 PDF scale=1 视口空间（左上原点，
// 单位 = 页面单位），渲染时统一乘 kx（设备像素/页面单位）——与 dpr、
// fitWidth、设备无关，任意倍率重绘不失真。
//
// P3：工具栏（笔/荧光笔/橡皮/撤销重做/色板/粗细/清页）、荧光笔「不叠深不
// 盖字」（离屏并集 + multiply）、会话级撤销栈、双指滚动、返回键退出。
//
// 活动笔画（INK-V2 §4）：只覆盖笔画包围盒的小画布 + 增量折线，画的是原始
// 采样（零滞后）；收笔后换成 perfect-freehand 的轮廓进静态层，折线的线宽
// 规则与库逐点对齐，收笔瞬间看不出变化。线宽模型、抽稀门限、盒子运算在
// ink-live.mjs（可单测）。
//
// 双指导航（INK-V2 §6/§7）：第二根手指落下进入导航——先按纯平移直接改滚动，
// 两指间距一变即切到 CSS 变换（PDF 画布、墨迹层、摘录文本层同一条规则）；
// 抬指后抓快照、按比例重渲染、按锚点恢复滚动、首次渲染完成淡出。静态层只画
// 「可见区域 + 余量」（整页在预算内时仍是整页），导航期间换成整页低分辨率
// 手势画布。纯函数在 ink-zoom.mjs（可单测）。
//
// 生命周期：preview.js 每次页面布局完成 dispatch 'solace-ink-layout'
// （detail 携带 docId/页码/尺寸/变换系数），关闭预览 dispatch
// 'solace-ink-close'。本模块惰性建 DOM：首次进入标注模式才挂墨迹层。
import { getStroke } from '../../vendor/perfect-freehand.js'
import { askConfirm } from '../dialog.js'
import { jumpPage } from './page-jump.mjs'
import { splitStroke } from './ink-erase.mjs'
import { eraserRadiusForScale, boxFor, boxContains, clipBox, growBox } from './ink-live.mjs'
import { eventToPagePoint, beginStrokeState, collectMoveSamples, evictTouchPointers, getLiveCanvasContext, restorePredictionPatch, paintLivePen, paintLiveHighlighter, appendReleasePoint, consumeAutoPenHint, recordPenSeen, canPointerWrite, clampToolWidth, isValidToolWidth, toolbarWidthBarPx } from './stroke-input.mjs'
import { buildWritingWidthPanel, placeWritingPanel } from './writing-panel.mjs'
import { encodeStroke, createInkRenderer } from './ink-render.mjs'
import { pinchFrame, clampFrame, settleScroll, computeRegion, needShift, gestureK, smoothPinchSample, MARGIN_RATIO } from './ink-zoom.mjs'

// 工具配置：色板与粗细按工具独立（荧光笔 5 色、笔 5 色、粗细三档；
// 橡皮无色板（colors 恒空——各弹层/按钮逻辑按「有无色板」统一判定，不特判
// 工具名）、尺寸四档（拍板 2026-10-07：最小 4 = 屏上 ≈14px，恰为最粗笔画
// 宽的「笔尖级」精确档；调研锚点 GoodNotes 6 Precision Eraser / Notability
// 滑杆——用户普遍嫌最小档太大，见 ANNOTATION-DESIGN §13 增补））
const TOOLS = {
  pen: { colors: ['#212529', '#e03131', '#1971c2', '#2f9e44', '#868e96'], widths: [1.8, 2.8, 4.2] },
  hl: { colors: ['#fff00a', '#ff6b6b', '#51cf66', '#4dabf7', '#b197fc'], widths: [8, 12, 18] },
  eraser: { colors: [], sizes: [4, 8, 14, 22] }
}
const LEGACY_PEN_WIDTH_MAP = { 1.5: 1.8, 2.5: 2.8, 4: 4.2 }
const TOOL_STATE_KEY = 'solace.ink.tools'
// 工具/颜色/粗细记忆：各工具一套，跨会话保留（localStorage，不进 library.json）
const toolMemo = { tool: 'pen', pen: { color: '#e03131', width: 2.8 }, hl: { color: '#fff00a', width: 12 }, eraser: { r: 14 } }
{
  try {
    const raw = JSON.parse(localStorage.getItem(TOOL_STATE_KEY) || '{}')
    const legacyWidths = !(raw.v >= 2)
    if (TOOLS[raw.tool]) toolMemo.tool = raw.tool
    for (const t of ['pen', 'hl']) {
      const m = raw[t]
      const w = m && t === 'pen' && legacyWidths ? (LEGACY_PEN_WIDTH_MAP[m.width] ?? m.width) : m?.width
      if (m && TOOLS[t].colors.includes(m.color) && isValidToolWidth(t, w)) toolMemo[t] = { color: m.color, width: clampToolWidth(t, w) }
    }
    const em = raw.eraser
    if (em && TOOLS.eraser.sizes.includes(em.r)) toolMemo.eraser = { r: em.r }
  } catch { /* 存值损坏回默认 */ }
}
let tool = toolMemo.tool
function saveToolState () {
  try { localStorage.setItem(TOOL_STATE_KEY, JSON.stringify({ v: 2, ...toolMemo })) } catch { /* 存不进则仅本次会话生效 */ }
}
function curTool () { return toolMemo[tool] }

let host = null          // #previewBody（滚动容器，已 position:relative）
let pdfCanvas = null     // #previewCanvas（定位锚，尺寸锚）
let layer = null         // 墨迹容器（absolute 对齐 pdfCanvas）
let staticCv = null      // 已提交墨迹：提交/翻页/布局变化时重绘；只覆盖「可见区域 + 余量」（见 ensureRegion）
let liveCv = null        // 正在画的这一笔：只覆盖笔画包围盒的小画布，每 rAF 补画新采样
let scratchCv = null     // 活动画布重铺时暂存旧位图（不进 DOM），抬笔即释放
let predCv = null        // 预测线头局部像素备份画布（不进 DOM），下一帧 O(1) 贴回擦除预测尾段
let gestureCv = null     // 导航期间的整页低分辨率墨迹（缩小会露出区域之外的内容，不能让笔迹消失）
let pinchCv = null       // 双指捏合原子预合成画布（PDF + 墨迹合一单层 GPU 变换，彻底根治缩放时字与笔迹错步抖动）
let toolbar = null
let toolbarFab = null    // 收折后的右下角小圆钮（#btnInkFab）
let toolbarCollapsed = false
let fadeTimer = 0        // 抬笔后短暂延迟恢复工具栏透明度，防连笔闪烁

let active = false
// mobile.js 的翻页/点按手势在标注模式下让位给绘制；getter 只读视图，单一状态源
Object.defineProperty(window, 'inkActive', { get: () => active })
// 供 F2 下拉草稿同步当前钢笔色与粗细
window.__inkPenState = () => ({ color: toolMemo.pen.color, width: toolMemo.pen.width, eraserR: toolMemo.eraser.r })

let lastLayout = null    // 最近一次 layout 事件 detail（含 docId/page/尺寸）
// lastLayout 是否属于当前预览会话：layout 事件置真，关预览同步置假。关预览
// 的冲刷收尾要用 lastLayout 的对象身份判断「冲刷期间用户已重开」，所以不能
// 把它置空——但重开另一本书、首帧布局到达前它是上一本书的残留，进标注不得
// 按它归位书模型（第六轮审查 P1：残留布局会把新笔画写进上一本书的侧车）
let layoutLive = false
const emptyBook = () => ({ version: 1, pages: {} }) // 空墨迹模型工厂
let book = emptyBook()   // 整本书内存模型；防抖写盘
let loadedDoc = null     // book 当前归属的 docId（null = 空置，等 layout 对账）
let loadSeq = 0          // 内存模型代数：每次归位/关闭 +1，作废旧的在途读取
let loadState = 'empty'  // loading / ready / error：读成功前不允许绘制或覆盖写
let dirty = false
let saveTimer = 0
let pendingWrite = null  // 在途写盘；loadBook 前须等它完成，防旧盘态覆盖新内存
const retryWrites = []   // 换书时写失败的旧书快照（docId 已换不能走 dirty 重试；
                         // 重进该书时回灌内存，见 loadBook）
// 换书旧书写盘的结算链（含失败入快照）：loadBook 读前必须等完——不等的话
// 读取可能赶在「写失败入队」之前结算，把快照当成盘上旧态丢弃
let switchFlush = Promise.resolve()
let failToastAt = 0      // 写失败 toast 节流（持续失败时不刷屏）

let drawing = null       // 活动笔画 { ptr, docId, page, pts:[{x,y,p}], tool, color, width, …见 startStroke }
let rafPending = false
let penDown = false      // 手写笔在屏期间忽略 touch：防手掌误触（已确认用笔）
let touchPan = null      // M5 仅笔书写生效时的单指平滑滚屏状态 { ptr, x0, y0, scrollL, scrollT }
let erasing = null       // 橡皮手势 { ptr, page, docId, origins:Map<原笔,首切下标>, segOrigin:Map<段,原笔> }
let cursorEl = null      // 橡皮光圈（尺寸预览，随指针移动）
const pointers = new Map() // 活动指针（双指导航仲裁）：pointerId → { x, y, touch }
let region = null        // 静态层当前覆盖的区域（设备像素，页面局部；整页时 {0,0,W,H}，见 ensureRegion）
let nav = null           // 双指导航会话 { ids, mode: 'pan' | 'transform', …见 startNav }
let settling = false     // 等目标页布局与首次渲染
const deferredPens = []   // 缩放后的坐标系未就绪前，短暂保留实体笔事件
let settle = null        // 落定上下文 { anchor, target, r, scroll, awaitRender, timer }
let snapCv = null        // 落定快照（盖住滚动窗口）
let scrollRaf = 0
const undoStack = []     // 会话级操作栈（关预览/换书清空）；op：add / remove
const redoStack = []
let hlOff = null         // 荧光笔离屏并集层（重绘时用）

/* ================= DOM（惰性） ================= */

function ensureDom () {
  if (layer) return
  host = document.getElementById('previewBody')
  pdfCanvas = document.getElementById('previewCanvas')
  if (!host || !pdfCanvas) return

  layer = document.createElement('div')
  layer.className = 'ink-layer'
  layer.hidden = true
  staticCv = document.createElement('canvas')
  staticCv.className = 'ink-canvas'
  liveCv = document.createElement('canvas')
  liveCv.className = 'ink-canvas'
  gestureCv = document.createElement('canvas')
  gestureCv.className = 'ink-canvas ink-gesture'
  cursorEl = document.createElement('div')
  cursorEl.className = 'ink-cursor'
  layer.append(staticCv, liveCv, gestureCv, cursorEl)
  host.appendChild(layer)
  layer.addEventListener('pointerdown', onDown)
  layer.addEventListener('pointermove', onMove)
  layer.addEventListener('pointerrawupdate', onRawPenMove)
  layer.addEventListener('pointerup', onUp)
  layer.addEventListener('pointercancel', onUp)
  // 捕获被系统静默释放（掌根/系统手势/笔离开）时没有 pointerup：
  // 复用 onUp 收尾，避免 pointers 残留一枚幽灵指
  layer.addEventListener('lostpointercapture', onUp)
  layer.addEventListener('pointerleave', () => { if (cursorEl) cursorEl.style.display = 'none' })
  // 静态层视口化后，滚动让可见区域走出余量的外半区时重算区域（rAF 节流）
  host.addEventListener('scroll', onScroll, { passive: true })
  // 落定快照 pointer-events: none 且 .ink-layer 此时保持旧尺寸区域：放大落定时新扩出的
  // 页面区落在 .ink-layer 之外，由宿主滚动容器兜底承接并按 snapRect.client 精准过滤。
  host.addEventListener('pointerdown', onHostSettleDown)
  host.addEventListener('pointermove', onHostSettleMove)
  host.addEventListener('pointerrawupdate', onHostSettleMove)
  host.addEventListener('pointerup', onHostSettleUp)
  host.addEventListener('pointercancel', onHostSettleUp)
  host.addEventListener('lostpointercapture', onHostSettleUp)

  toolbar = document.createElement('div')
  toolbar.className = 'ink-toolbar'
  toolbar.hidden = true
  // 纯图标（INK-V2 §5）：与阅读工具簇同一套线性 SVG（viewBox 20、描边 1.7）。
  // 九个入口的 ID / data-tool 不变，绑定与状态逻辑照旧；文字说明进 title 与 aria-label
  const icon = paths => `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
  const TOOL_ICONS = {
    pen: icon('<path d="M13.2 3.4l3.4 3.4L7.4 16H4v-3.4z"/><path d="M11.4 5.2l3.4 3.4"/>'),
    hl: icon('<path d="M12.3 2.8l4.9 4.9-6 6-4.9-4.9z"/><path d="M6.3 8.8l-1.9 3.9 2.9 2.9 3.9-1.9"/><path d="M3.6 17.6h8.8"/>'),
    eraser: icon('<rect x="5.6" y="6.9" width="8.8" height="6.2" rx="1.5" transform="rotate(-45 9.3 9.3)"/><path d="M7.1 6.9v6.2" transform="rotate(-45 9.3 9.3)"/><path d="M3.4 16.6h13.2"/>')
  }
  toolbar.innerHTML = `
    <button class="ink-btn ink-tool" data-tool="pen" title="画笔" aria-label="画笔">${TOOL_ICONS.pen}</button>
    <button class="ink-btn ink-tool" data-tool="hl" title="荧光笔" aria-label="荧光笔">${TOOL_ICONS.hl}</button>
    <button class="ink-btn ink-tool" data-tool="eraser" title="橡皮（按大小局部擦拭）" aria-label="橡皮">${TOOL_ICONS.eraser}</button>
    <span class="ink-sep"></span>
    <button class="ink-btn" id="btnInkUndo" title="撤销" aria-label="撤销">${icon('<path d="M7.6 4L4 7.6l3.6 3.6"/><path d="M4 7.6h7.6a4.4 4.4 0 0 1 0 8.8H9.6"/>')}</button>
    <button class="ink-btn" id="btnInkRedo" title="重做" aria-label="重做">${icon('<path d="M12.4 4L16 7.6l-3.6 3.6"/><path d="M16 7.6H8.4a4.4 4.4 0 0 0 0 8.8h2"/>')}</button>
    <span class="ink-sep"></span>
    <button class="ink-btn" id="btnInkPalette" title="颜色" aria-label="颜色"><i class="ink-dot" id="inkDot"></i></button>
    <button class="ink-btn" id="btnInkWidth" title="粗细" aria-label="粗细"><i class="ink-wl" id="inkWl"></i></button>
    <span class="ink-sep"></span>
    <button class="ink-btn" id="btnInkClear" title="清空本页" aria-label="清空本页">${icon('<path d="M3.6 5.8h12.8"/><path d="M7.8 5.8V4.2a1.1 1.1 0 0 1 1.1-1.1h2.2a1.1 1.1 0 0 1 1.1 1.1v1.6"/><path d="M5.2 5.8l.7 10a1.4 1.4 0 0 0 1.4 1.3h5.4a1.4 1.4 0 0 0 1.4-1.3l.7-10"/><path d="M8.3 9v4.6M11.7 9v4.6"/>')}</button>
    <button class="ink-btn" id="btnInkDone" title="退出标注并保存" aria-label="完成">${icon('<path d="M4 10.6l4 4L16 5.6"/>')}</button>
    <button class="ink-btn" id="btnInkCollapse" title="收起工具栏" aria-label="收起工具栏">${icon('<path d="M5.5 7.5L10 12l4.5-4.5"/><path d="M5.5 13.5h9"/>')}</button>
    <div class="ink-pop" id="inkPalette" hidden></div>
    <div class="ink-pop" id="inkWidths" hidden></div>`
  document.getElementById('previewOverlay')?.appendChild(toolbar)

  // 收折后的右下角轻量圆钮：页底书写时可一键把整条工具栏收进右下角，
  // 含当前工具图标与颜色点，点一下立刻展开
  toolbarFab = document.createElement('button')
  toolbarFab.id = 'btnInkFab'
  toolbarFab.className = 'ink-fab'
  toolbarFab.hidden = true
  toolbarFab.title = '展开标注工具栏'
  toolbarFab.setAttribute('aria-label', '展开标注工具栏')
  toolbarFab.innerHTML = `<span class="ink-fab-ico" id="inkFabIco">${TOOL_ICONS.pen}</span><i class="ink-fab-dot" id="inkFabDot"></i>`
  toolbarFab._icons = TOOL_ICONS
  document.getElementById('previewOverlay')?.appendChild(toolbarFab)

  toolbar.querySelectorAll('.ink-tool').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)))
  toolbar.querySelector('#btnInkDone')?.addEventListener('click', () => setActive(false))
  toolbar.querySelector('#btnInkCollapse')?.addEventListener('click', () => setToolbarCollapsed(true))
  toolbarFab.addEventListener('click', () => setToolbarCollapsed(false))
  toolbar.querySelector('#btnInkUndo')?.addEventListener('click', () => doUndo())
  toolbar.querySelector('#btnInkRedo')?.addEventListener('click', () => doRedo())
  toolbar.querySelector('#btnInkClear')?.addEventListener('click', () => clearPage())
  toolbar.querySelector('#btnInkPalette')?.addEventListener('click', () => togglePop('inkPalette'))
  toolbar.querySelector('#btnInkWidth')?.addEventListener('click', () => togglePop('inkWidths'))
  // 弹层外点按收起（toolbar 内点击不关）
  document.addEventListener('pointerdown', (e) => {
    if (popOpen && !toolbar.contains(e.target)) closePops()
  })
  syncToolbarUI()
}

/* ---- 工具栏状态与弹层（色板 / 粗细） ---- */

let popOpen = null
function togglePop (id) {
  if (popOpen === id) closePops()
  else openPop(id)
}
function openPop (id) {
  if (!TOOLS[tool].colors.length && id === 'inkPalette') return // 无色板的工具（橡皮）不弹色板
  closePops()
  buildPops()
  popOpen = id
  const panel = document.getElementById(id)
  panel.hidden = false
  placeWritingPanel(panel, window)
}
window.addEventListener('resize', closePops)
window.visualViewport?.addEventListener?.('resize', closePops)

function closePops () {
  popOpen = null
  const a = document.getElementById('inkPalette')
  const b = document.getElementById('inkWidths')
  if (a) a.hidden = true
  if (b) b.hidden = true
}
function buildPops () {
  const pal = document.getElementById('inkPalette')
  pal.innerHTML = ''
  // 无色板的工具（橡皮）：弹层清空即止——不留上一工具的残留色钮
  if (TOOLS[tool].colors.length) {
    for (const c of TOOLS[tool].colors) {
      const b = document.createElement('button')
      b.className = 'ink-color' + (c === curTool().color ? ' on' : '')
      b.dataset.color = c
      b.style.background = c
      b.title = c
      b.addEventListener('click', () => {
        curTool().color = c
        saveToolState()
        closePops()
        syncToolbarUI()
      })
      pal.appendChild(b)
    }
  }
  const ws = document.getElementById('inkWidths')
  // 带尺寸档的工具（橡皮）：擦拭半径（页面单位），展示为圆点而非横条
  const hasSizes = !!TOOLS[tool].sizes
  const sizes = hasSizes ? TOOLS[tool].sizes : TOOLS[tool].widths
  const curSize = hasSizes ? curTool().r : curTool().width
  buildWritingWidthPanel(ws, document, {
    tool,
    color: curTool().color,
    presets: sizes,
    current: curSize,
    isEraser: hasSizes,
    storage: typeof localStorage !== 'undefined' ? localStorage : null,
    onPresetSelect (w) {
      if (hasSizes) curTool().r = w
      else curTool().width = w
      saveToolState()
      closePops()
      syncToolbarUI()
      syncCursorSize()
    },
    onWidthInput (nextW) {
      curTool().width = nextW
      saveToolState()
      syncToolbarUI()
    }
  })
}
function setTool (t) {
  if (t === tool) return
  if (!TOOLS[t]) return
  deferredPens.length = 0
  tool = t
  toolMemo.tool = t
  saveToolState()
  closePops()
  syncToolbarUI()
  syncCursorSize()
}
function syncToolbarUI () {
  if (!toolbar) return
  toolbar.querySelectorAll('.ink-tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool))
  const dot = document.getElementById('inkDot')
  if (dot) dot.style.background = tool === 'eraser' ? 'transparent' : curTool().color
  const fabDot = document.getElementById('inkFabDot')
  if (fabDot) {
    fabDot.hidden = tool === 'eraser'
    if (tool !== 'eraser') fabDot.style.background = curTool().color
  }
  const fabIco = document.getElementById('inkFabIco')
  if (fabIco && toolbarFab?._icons?.[tool]) fabIco.innerHTML = toolbarFab._icons[tool]
  // 粗细钮随当前工具：橡皮是与档位等比的圆点，笔与荧光笔是与档位等比的横线
  const wl = document.getElementById('inkWl')
  if (wl) {
    if (TOOLS[tool].sizes) {
      wl.className = 'ink-wl ink-erase-dot'
      const d = [6, 9, 12, 15][TOOLS[tool].sizes.indexOf(curTool().r)] || 9
      wl.style.width = wl.style.height = d + 'px'
    } else {
      wl.className = 'ink-wl'
      wl.style.width = ''
      wl.style.height = toolbarWidthBarPx(tool, curTool().width) + 'px'
    }
  }
  const palBtn = document.getElementById('btnInkPalette')
  if (palBtn) palBtn.disabled = !TOOLS[tool].colors.length // 橡皮无颜色；尺寸走粗细弹层
  syncCursorSize()
  const undo = document.getElementById('btnInkUndo')
  const redo = document.getElementById('btnInkRedo')
  if (undo) undo.disabled = !undoStack.length
  if (redo) redo.disabled = !redoStack.length
}

// 工具栏收折（左下/右下角单圆钮）与落笔淡隐：解决页底书写被工具栏遮挡的问题
function syncToolbarVisibility () {
  if (toolbar) toolbar.hidden = !active || toolbarCollapsed
  if (toolbarFab) toolbarFab.hidden = !active || !toolbarCollapsed
}
function setToolbarCollapsed (on) {
  toolbarCollapsed = !!on
  if (toolbarCollapsed) closePops()
  syncToolbarVisibility()
}
function setToolbarFaded (on, immediate = false) {
  clearTimeout(fadeTimer)
  fadeTimer = 0
  const apply = (v) => {
    toolbar?.classList.toggle('ink-faded', v)
    toolbarFab?.classList.toggle('ink-faded', v)
  }
  if (on || immediate) {
    apply(!!on)
  } else {
    fadeTimer = setTimeout(() => { fadeTimer = 0; apply(false) }, 100)
  }
}

// 手势状态统一收口：活动指针/滚动中点/手掌标记/未提交笔画都不能跨模式
// 或跨会话残留（否则单指落笔会被幽灵指判成双指滚动）
function resetGestures () {
  deferredPens.length = 0
  pointers.clear()
  penDown = false
  touchPan = null
  drawing = null
  if (erasing) {
    const settled = settleErase(erasing)
    erasing = null
    if (settled) updateLayerVisibility()
  }
  if (cursorEl) cursorEl.style.display = 'none'
  cancelNav()
  clearLive()
  closePops() // 色板/粗细弹层不跨模式残留
  setToolbarFaded(false, true)
}

function setActive (on) {
  ensureDom()
  if (!layer) return
  resetGestures()
  active = on
  if (!on) toolbarCollapsed = false
  document.body.classList.toggle('ink-active', on) // 工具簇光环的观察源（tools.js）
  syncToolbarVisibility()
  // 进出标注时 #previewBody 的底部内距有 280ms 过渡（mobile.css），页面居中时画布
  // 随之移动：applyLayout 读到的是过渡初值，不起跟随的话墨迹层会停在旧位（第七轮
  // 审查 P2）。先起跟随再铺权威位置——末位的 applyLayout 不被跟随的同步一帧盖掉。
  // 同一条内距规则的选词侧由 link.js 自己派发
  if (lastLayout && layoutLive) window.dispatchEvent(new CustomEvent('solace-preview-follow'))
  if (on) {
    // 进标注先收表盘（表盘 z7 会压住 ink 工具栏；两者不同时工作）
    if (document.body.classList.contains('dial-open')) window.__dialClose?.()
    // 仅当布局属于当前预览会话才归位：关预览后 lastLayout 是上一本书的残留，
    // 重开新书而首帧未到时不得按它 syncBookToDoc（见 layoutLive 注释）
    if (lastLayout && layoutLive) {
      applyLayout(lastLayout)
      syncBookToDoc(lastLayout.docId)
      // applyLayout 在尺寸变化时会清空位图；统一重画一次（syncBookToDoc
      // 同书路径不再自行重绘）。残留布局上什么都不铺：静态层已在关预览时
      // 清零，新书首帧布局到达时由 layout 处理器重画
      redrawStatic()
    }
  } else {
    flushSave() // 退出标注立即冲刷（不等 1.5s 防抖）
    if (settling) finishSettle()
    // 退出画笔编辑后自动恢复当前屏幕方向的适应比例（防止残留在标注期的高倍率缩放）
    window.__mobileAutoFit?.('ink-exit')
  }
  // 退出不隐藏墨迹层：批注在阅读模式持续可见（passive = 手势穿透）
  updateLayerVisibility()
}

document.getElementById('btnInk')?.addEventListener('click', () => {
  // 选词中进标注：先取消选词（清空选集退出），两种模式不并存
  if (!active && window.linkSelecting) window.dispatchEvent(new CustomEvent('solace-link-cancel-request'))
  setActive(!active)
})

/* ================= layout / close 事件（preview.js 补丁派发） ================= */

window.addEventListener('solace-ink-layout', (e) => {
  const d = e.detail
  if (!d || !d.docId) return
  ensureDom()
  if (!layer) return
  lastLayout = d
  layoutLive = true
  if (settling && settle) {
    // 落定中：新布局已定下画布在滚动内容里的位置，先按锚点恢复滚动——静态层
    // 区域跟着滚动位置算，必须排在 applyLayout 之前。落定期间翻了页的除外：
    // 旧页的帧既不恢复滚动（滚动由翻页链路定），也不算「渲染完成」——快照
    // 继续盖着，等目标页自己的帧
    const own = d.page === settle.page && d.docId === settle.docId // 缩放触发的那一帧
    const gone = own && currentPage() !== settle.page // 但用户已经翻走了
    if (own && !gone) {
      restoreSettleScroll()
      settle.acceptPen = true
    }
    if (!gone) settle.awaitRender = true
  }
  // 变换模式的手势进行中来了新布局（在途的渲染这时才开始、旋转）：画布此刻
  // 带着手势变换，按它的矩形算出来的区域是错的。只记下新布局，图层留给收尾
  //（teardownTransform → applyLayout）按它铺
  if (nav && nav.mode === 'transform') return
  // 先按新尺寸铺画布，再归位书模型；同书路径由这里唯一一次 redraw 收尾
  // （syncBookToDoc 不再自行重绘，避免旧尺寸上多画一遍）
  applyLayout(d)
  // 新布局已给权威位置，跟随循环退场（见 follow 注释）——跟随窗口还没走完时除外：
  // 内距过渡还在进行，画布盒子还在变，循环得继续把墨迹层贴上去（见 probeLayoutSettle）
  if (Date.now() >= followUntil) stopFollow()
  syncBookToDoc(d.docId)
  redrawStatic()
  updateLayerVisibility()
  resumeDeferredPens(d)
  probeLayoutSettle()
})

// 目标页：页码指示由翻页链路（preview.js 的 jumpTo）同步更新，比最近一帧布局
// 的页码更及时。读不到（测试替身）时退回最近一帧布局的页码
function currentPage () {
  const v = Number(document.getElementById('pageJump')?.value)
  return Number.isFinite(v) && v >= 1 ? v : lastLayout && lastLayout.page
}

// 布局事件落在过渡窗口里（进出沉浸、进出标注：#previewBody 内距走 CSS 过渡，
// immersive.js / link.js / setActive 起逐帧跟随 solace-preview-follow）时，事件那一刻
// 读到的画布盒子还在变——按它算出来的区域是错的。真机坐实（2026-12-10）：从沉浸
// 的阅读态点进标注、300ms 后放大，画布矩形还是旧尺寸旧位置，静态层被截窄 30px，
// 到下一次滚动才补上。补救：布局 400ms 后（各过渡都已结束）再比对一次画布盒子，
// 变过就按终态重铺；没变什么都不做
let layoutBox = ''
let layoutProbe = 0

function probeLayoutSettle () {
  const box = () => {
    const c = pdfCanvas.getBoundingClientRect()
    return c.left + ',' + c.top + ',' + c.width + ',' + c.height
  }
  layoutBox = box()
  clearTimeout(layoutProbe)
  layoutProbe = setTimeout(() => {
    layoutProbe = 0
    if (!lastLayout || !layer || (nav && nav.mode === 'transform') || settling) return
    if (box() === layoutBox) return
    applyLayout(lastLayout)
    redrawStatic()
  }, 400)
}

window.addEventListener('solace-ink-close', async () => {
  if (!layer) return
  // 同步置假：此刻起到下一帧布局之前，lastLayout 属于已关闭的会话（见 layoutLive）
  layoutLive = false
  // 先同步收手势状态，再 await 冲刷：活动笔画未提交，直接丢弃活层；
  // 冲刷只负责已提交模型的落盘/重试。这样关预览/重开不会带幽灵指。
  // 落定中的缩放已经提交，快照直接撤（预览即将隐藏，留着会盖住下一本）
  resetGestures()
  if (settling) finishSettle()
  clearTimeout(layoutProbe) // 迟到的布局复查不在关掉的预览上铺画布
  layoutProbe = 0
  active = false
  toolbarCollapsed = false
  document.body.classList.remove('ink-active') // setActive 之外的直排复位，光环类不能漏同步
  layer.hidden = true
  layer.classList.remove('ink-passive')
  // R5-36：关预览同步释放离屏静态层、捏合预合成层与荧光合成层位图（可省 ~80 MB 显存/RAM）
  if (staticCv) { staticCv.width = 0; staticCv.height = 0; region = null }
  if (hlOff) { hlOff.width = 0; hlOff.height = 0 }
  releasePinchComposite()
  syncToolbarVisibility()
  // 先冲刷再决定是否弃模型：flushSave 可能先补写重试队列（含 await），
  // 若提前同步重置 loadedDoc，守卫会把当前脏书拦下——笔迹静默丢失。
  // 冲刷失败（dirty 被置回）则保留模型不弃：重开同书直接复用（内存 ⊇ 盘），
  // 换书走 syncBookToDoc 的既有重试队列；成功才作废在途读取并弃模型
  const layoutAtClose = lastLayout
  await flushSave()
  if (pendingWrite) await pendingWrite.catch(() => {})
  if (dirty) return
  // 冲刷期间用户已重开（新 layout 已到）：模型归新会话，不得再清
  if (lastLayout !== layoutAtClose) return
  loadSeq++
  loadedDoc = null
  loadState = 'empty'
  book = emptyBook()
  clearHistory() // 关预览即会话结束：重开从零开始
})

// Android 返回键：标注模式激活时优先退出标注（boot.mjs 返回键链派发）。
// 退出即冲刷保存、无需确认；写失败有 toast + 重试 + 保留模型兜底
window.addEventListener('solace-ink-exit-request', () => { if (active) setActive(false) })

// 回后台冲刷（boot.mjs 的 appStateChange 派发）：进程可能被系统直接杀掉，
// 防抖窗口内的笔画必须立刻落盘。不设 active 守卫——阅读模式下模型仍可能带脏
// （写失败的快照队列），flushSave 内部自有 dirty 与归属校验
window.addEventListener('solace-ink-flush', () => { flushSave() })

// 失焦/切后台兜底（第六轮审查，与 sketch-surface、mobile.js 对齐）：系统切后台
// 或窗口失焦时未必派发 pointercancel / lostpointercapture，pointers / penDown /
// drawing 残留会让恢复后的首次触摸被当成第二指（或被 penDown 吞）
window.addEventListener('blur', resetGestures)
document.addEventListener?.('visibilitychange', () => { if (document.hidden) resetGestures() })

/* ================= 数据加载与保存 ================= */

// 墨迹层可见性：标注模式必显；阅读模式仅当当前页有墨迹时显示（passive：
// pointer-events 关闭，滚动/翻页手势穿透到 previewBody）
function updateLayerVisibility () {
  if (!layer || !lastLayout) return
  const pageObj = book.pages[String(lastLayout.page)]
  const hasInk = !!(pageObj && pageObj.strokes.length)
  layer.hidden = !(active || hasInk)
  layer.classList.toggle('ink-passive', !active)
}

// book 与当前 docId 的对账：换书/关后重开/激活早于首次 layout 都经此归位。
// 旧书有未落盘内容或有在途写：先挂入结算链落盘再换——在途写的结算结果
// 未知（可能失败），必须等它结算后再补写一次旧书（引用最新、幂等），失败
// 入快照队列；loadBook 读前等链结算。快照已脱离引用，不污染新书的 dirty
function syncBookToDoc (docId) {
  if (loadedDoc === docId) {
    if (loadState === 'error') startLoad(docId)
    // 重绘由调用方统一做（layout handler / setActive）：这里再画一次会与
    // 随后的 applyLayout/redraw 重复，且在 applyLayout 之前画布还是旧尺寸。
    updateLayerVisibility()
    return
  }
  clearHistory() // 会话边界：操作栈不跨书（条目只对当前书的页数组有效）
  if (loadedDoc && (dirty || pendingWrite)) {
    const oldDoc = loadedDoc
    const oldBook = book
    const inflight = pendingWrite
    switchFlush = switchFlush.then(async () => {
      if (inflight) await inflight.catch(() => {})
      const ok = await doWrite(oldDoc, oldBook)
      if (!ok) retryWrites.push({ docId: oldDoc, data: oldBook })
    })
  }
  loadedDoc = docId
  dirty = false
  clearTimeout(saveTimer)
  saveTimer = 0
  book = emptyBook()
  startLoad(docId)
}

function startLoad (docId) {
  loadState = 'loading'
  const seq = ++loadSeq
  loadBook(docId, seq).catch(err => {
    if (seq !== loadSeq || loadedDoc !== docId) return
    loadState = 'error'
    window.toast?.(`标注加载失败：${err.message || err}`, 6000)
  })
}

async function loadBook (docId, seq) {
  // 在途写盘先等完（退出标注→立刻重进的窗口：不等会读回旧盘态覆盖内存）；
  // 换书写盘链同样等完——它的失败入队要在下面查快照之前结算
  await switchFlush.catch(() => {})
  if (pendingWrite) await pendingWrite.catch(() => {})
  // 过期 load 先拦：防止下面的快照回灌被已作废的会话取走
  if (seq !== loadSeq) return
  // 该书存在换书写失败的快照：直接作内存基准并置脏补写（2026-10-03 复核：
  // 含删改仍成立——写从未成功过，快照即内存最新态，其中的「删」是用户意图，
  // 覆盖盘上旧态正是目的；反之读盘会读回缺笔迹的旧态，之后任何以内存为准
  // 的成功写都会把快照里的笔迹覆盖丢）
  const wi = retryWrites.findIndex(w => w.docId === docId)
  if (wi >= 0) {
    book = retryWrites.splice(wi, 1)[0].data
    dirty = true
    loadState = 'ready'
    scheduleSave()
    redrawStatic()
    updateLayerVisibility()
    return
  }
  let res = null
  try {
    res = await window.solace.readAnnotations(docId)
  } catch (err) {
    if (seq === loadSeq && loadedDoc === docId) {
      loadState = 'error'
      window.toast?.(`标注读取失败：${err.message || err}；重新进入标注可重试`, 6000)
    }
    return // 读故障绝不能放行空模型覆盖旧墨迹
  }
  // 代数作废：期间发生过归位/关闭（换书、关后重开——同书快速关开会有
  // 两个在途读取，仅比对 docId 区分不开，旧结果合并会把同一批笔迹翻倍）
  if (seq !== loadSeq) return
  if (loadedDoc !== docId) return
  loadState = 'ready'
  if (res) {
    if (res.notice) window.toast?.(res.notice)
    // loading 期间不允许修改模型，完整盘态直接成为本会话基准。
    book = { version: 1, pages: res.pages || {} }
  } else {
    book = emptyBook()
  }
  redrawStatic()
  updateLayerVisibility()
}

function scheduleSave () {
  dirty = true
  clearTimeout(saveTimer)
  saveTimer = setTimeout(flushSave, 1500)
}

async function doWrite (docId, data) {
  try {
    await window.solace.writeAnnotations(docId, data)
    return true
  } catch (err) {
    if (Date.now() - failToastAt > 8000) {
      failToastAt = Date.now()
      window.toast?.(`标注保存失败：${err.message || err}`)
    }
    return false
  }
}

async function flushSave () {
  clearTimeout(saveTimer)
  saveTimer = 0
  // 先补写换书时失败的旧书快照（与当前书无关；仍失败则留在队列）。
  // 按身份移除而非 shift：写盘在途时条目可能已被 loadBook 的回灌取走，
  // 位置 shift 会误删排在后面的别的书快照
  while (retryWrites.length) {
    const w = retryWrites[0]
    if (await doWrite(w.docId, w.data)) {
      const i = retryWrites.indexOf(w)
      if (i >= 0) retryWrites.splice(i, 1)
    } else break
  }
  if (!dirty || !lastLayout || loadedDoc !== lastLayout.docId || loadState !== 'ready') return
  const docId = loadedDoc
  const data = book
  dirty = false
  // book 传引用：写盘在途的落笔会原样进入本次写（数据层串行化+同步
  // stringify 保证不撕裂）；失败仅在仍属同一本书时置回 dirty（R5-33，防污染新书）
  const p = (async () => {
    const ok = await doWrite(docId, data)
    if (!ok && loadedDoc === docId) dirty = true
  })()
  pendingWrite = p
  p.finally(() => { if (pendingWrite === p) pendingWrite = null })
  await p
  if (dirty && loadedDoc === docId) scheduleSave()
}

/* ================= 撤销/重做（会话级操作栈） ================= */

// op：{ type:'add', page, index, stroke }
//   | { type:'remove', page, removed:[{index, stroke}] }
//   | { type:'modify', page, mods:[{before, after:[stroke], index}] }（局部擦除切割）
// remove/modify 的下标是「操作当时」的数组下标——重放按引用优先定位，
// 下标兜底（后续操作可能移动位置）；撤销按记录反序处理即可精确还原

function pushOp (op) {
  undoStack.push(op)
  redoStack.length = 0
  syncToolbarUI()
}

function applyOp (op, inverse) {
  const pageObj = book.pages[op.page]
  if (!pageObj) return
  if (op.type === 'add') {
    if (inverse) {
      const i = pageObj.strokes[op.index] === op.stroke ? op.index : pageObj.strokes.indexOf(op.stroke)
      if (i >= 0) pageObj.strokes.splice(i, 1)
    } else {
      pageObj.strokes.splice(Math.min(op.index, pageObj.strokes.length), 0, op.stroke)
    }
  } else if (op.type === 'modify') {
    if (inverse) {
      // 撤销切割：幸存段列（同源段在页内连续）换回原笔
      for (let m = op.mods.length - 1; m >= 0; m--) {
        const mod = op.mods[m]
        const i = mod.after.length ? pageObj.strokes.indexOf(mod.after[0]) : Math.min(mod.index, pageObj.strokes.length)
        if (i < 0) continue
        pageObj.strokes.splice(i, mod.after.length, mod.before)
      }
    } else {
      for (const mod of op.mods) {
        // 引用优先定位；异常序列下未命中时按下标兜底插入（与 add 分支同宽恕度）
        let i = pageObj.strokes.indexOf(mod.before)
        if (i < 0) { pageObj.strokes.splice(Math.min(mod.index, pageObj.strokes.length), 0, ...mod.after); continue }
        pageObj.strokes.splice(i, 1, ...mod.after)
      }
    }
  } else if (inverse) {
    for (let i = op.removed.length - 1; i >= 0; i--) pageObj.strokes.splice(op.removed[i].index, 0, op.removed[i].stroke)
  } else {
    for (const r of op.removed) {
      const i = pageObj.strokes.indexOf(r.stroke)
      if (i >= 0) pageObj.strokes.splice(i, 1)
    }
  }
}

// 撤销目标页非当前页时跳过去（借页码输入框回车跳转）：改了哪能看见
function ensurePageVisible (page) {
  if (!lastLayout || String(lastLayout.page) === String(page)) return
  jumpPage(page)
}

function afterHistoryChange (op) {
  ensurePageVisible(op.page)
  redrawStatic()
  updateLayerVisibility()
  scheduleSave()
  syncToolbarUI()
}

function doUndo () {
  const op = undoStack.pop()
  if (!op) return
  applyOp(op, true)
  redoStack.push(op)
  afterHistoryChange(op)
}

function doRedo () {
  const op = redoStack.pop()
  if (!op) return
  applyOp(op, false)
  undoStack.push(op)
  afterHistoryChange(op)
}

function clearHistory () {
  undoStack.length = 0
  redoStack.length = 0
  syncToolbarUI()
}

async function clearPage () {
  if (!active || !lastLayout) return
  const pageKey = String(lastLayout.page)
  const pageObj = book.pages[pageKey]
  if (!pageObj || !pageObj.strokes.length) return
  const r = await askConfirm({ title: '清空本页', text: `清空第 ${pageKey} 页的全部手写标注？（可用「撤销」恢复）`, okText: '清空' })
  if (!r) return
  // 对话框期间可能翻页/换书：对账后才动手
  if (!active || !lastLayout || String(lastLayout.page) !== pageKey || loadedDoc !== lastLayout.docId) return
  const cur = book.pages[pageKey]
  if (!cur || !cur.strokes.length) return
  const removed = cur.strokes.map((s, i) => ({ index: i, stroke: s }))
  cur.strokes.length = 0
  pushOp({ type: 'remove', page: pageKey, removed })
  redrawStatic()
  updateLayerVisibility()
  scheduleSave()
}

/* ================= 指针绘制 / 擦除 / 双指导航 ================= */

// rect 是 pdfCanvas 的显示矩形（实际渲染盒，天然兼容 css 尺寸与滚动）。
// 一次 pointermove 的全部子采样共用同一个（见 onMove），不必逐采样读
function toPageXY (e, t = tool, r = pdfCanvas.getBoundingClientRect()) {
  return eventToPagePoint(e, r, lastLayout.baseW, lastLayout.baseH, t, false)
}

// 面板（目录/笔记）或对话框打开期间不起笔（关闭后恢复）
function suspendDrawing () {
  return !!document.querySelector('dialog[open], .toc-panel:not([hidden])')
}

// 手写笔落下时清场（第六轮审查 P2）：掌先落、笔后落时，先落屏的掌根已被
// 登记成普通触摸、甚至起了一笔。不清场的话掌指针会把笔的按下顶成「第二指」
// ——走下方 size >= 2 分支被吞，且掌不离屏则此后每一笔都写不出。笔一落即
// 由笔接管：移出全部触摸指针，作废它们未提交的笔画；擦除已切下的部分按
// 既有语义结算（屏幕已切，须补记录并落盘）
function dropTouches (penId) {
  evictTouchPointers(pointers)
  touchPan = null
  if (drawing && drawing.ptr !== penId) { drawing = null; clearLive() }
  if (erasing && erasing.ptr !== penId) {
    const settled = settleErase(erasing)
    erasing = null
    if (cursorEl) cursorEl.style.display = 'none'
    if (settled) updateLayerVisibility()
  }
}

function deferPen (e, captureEl = layer) {
  const c = settle?.snapRect?.client
  if (c && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
    if (e.clientX < c.left || e.clientX > c.right || e.clientY < c.top || e.clientY > c.bottom) return
  }
  e.preventDefault()
  try { captureEl?.setPointerCapture?.(e.pointerId) } catch { /* 合成事件 */ }
  // 前一暂存笔尚未收到 up 时先合上合成 cancel，避免重放时双笔叠入 pointers 造成锁死
  const prev = deferredPens.at(-1)
  if (prev && !prev.up) {
    prev.up = { type: 'pointercancel', pointerId: prev.down.pointerId, pointerType: 'pen' }
  }
  if (deferredPens.length < 8) deferredPens.push({ down: e, moves: [], up: null, captureEl })
}

function onHostSettleDown (e) {
  if (!settling || !settle || settle.acceptPen || !active || !lastLayout || !layoutLive) return
  if (loadState !== 'ready' || suspendDrawing() || tool !== 'pen') return
  if (e.pointerType !== 'pen' || (e.button !== undefined && e.button !== 0)) return
  if (e.target === layer || layer?.contains?.(e.target) || pendingPen(e)) return
  deferPen(e, host)
}

function onHostSettleMove (e) {
  const waiting = pendingPen(e)
  if (!waiting || waiting.captureEl !== host) return
  waiting.moves[Math.min(waiting.moves.length, 511)] = e
}

function onHostSettleUp (e) {
  const waiting = pendingPen(e)
  if (!waiting || waiting.captureEl !== host) return
  waiting.up = e
}

function pendingPen (e) {
  for (let i = deferredPens.length - 1; i >= 0; i--) {
    const pen = deferredPens[i]
    if (!pen.up && pen.down.pointerId === e.pointerId) return pen
  }
  return null
}

function resumeDeferredPens (d) {
  if (!settle?.acceptPen || d.docId !== settle.docId ||
      d.page !== settle.page || currentPage() !== settle.page || !deferredPens.length) return
  if (!active || suspendDrawing() || tool !== 'pen') {
    deferredPens.length = 0
    return
  }
  const ready = deferredPens.splice(0)
  finishSettle(true)
  for (let i = 0; i < ready.length; i++) {
    const pen = ready[i]
    if (pen.captureEl === host && !pen.up) {
      try { host?.releasePointerCapture?.(pen.down.pointerId) } catch { /* 合成事件 */ }
    }
    onDown(pen.down)
    for (const move of pen.moves) onMove(move)
    if (pen.up) onUp(pen.up)
    else if (i < ready.length - 1) onUp({ type: 'pointercancel', pointerId: pen.down.pointerId, pointerType: 'pen' })
  }
}

function onDown (e) {
  if (!active || !lastLayout || !layoutLive) return // 残留布局（已关闭的会话）上不起笔
  if (loadState !== 'ready') {
    if (loadState === 'error') startLoad(lastLayout.docId)
    window.toast?.('正在读取标注，请稍候再落笔', 1600)
    return
  }
  if (e.button !== undefined && e.button !== 0) return
  if (suspendDrawing()) return
  if (settling) {
    if (!settle || e.pointerType !== 'pen' || tool !== 'pen') return
    if (!settle.acceptPen) { deferPen(e); return }
    finishSettle(true)
  }
  const touch = e.pointerType === 'touch'
  const storage = typeof localStorage !== 'undefined' ? localStorage : null
  if (e.pointerType === 'pen') {
    if (nav) endNav(true) // 手写笔落下：导航立即结束并提交（抬笔后捏合恢复可用）
    if (settling) { if (tool === 'pen') deferPen(e); return }
    recordPenSeen(storage)
    dropTouches(e.pointerId)
    penDown = true
  } else if (touch && penDown) return // 手掌：笔在屏，绘制与导航都让位
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, touch })
  // R5-09：所有入账指针（含第二指/手写笔）均先建指针捕获，保证层外抬起能经 onUp/lostpointercapture 清理
  try { layer.setPointerCapture?.(e.pointerId) } catch { /* 合成事件无真实指针，可忽略 */ }
  if (pointers.size >= 2) {
    // 第二指落下：进行中的笔画作废、擦除结算、单指滚屏升级为双指导航
    touchPan = null
    if (drawing) { drawing = null; clearLive() }
    settleErase(erasing)
    erasing = null
    if (cursorEl) cursorEl.style.display = 'none'
    e.preventDefault()
    const ids = [...pointers].filter(([, p]) => p.touch).map(([id]) => id)
    if (pointers.size === 2 && ids.length === 2) {
      setToolbarFaded(true)
      startNav(ids)
    }
    return
  }
  // M5 仅笔书写生效时：手指不起笔、不擦除，改为单指平滑滚动阅读（第二指落下可无缝切双指缩放）
  if (touch && !canPointerWrite('touch', storage)) {
    if (consumeAutoPenHint(storage)) window.toast?.('已自动切换为仅笔书写，手指可滑动阅读', 2600)
    e.preventDefault()
    touchPan = {
      ptr: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      scrollL: host.scrollLeft,
      scrollT: host.scrollTop
    }
    return
  }
  e.preventDefault()
  setToolbarFaded(true)
  if (tool === 'eraser') {
    erasing = { ptr: e.pointerId, page: String(lastLayout.page), docId: lastLayout.docId, origins: new Map(), segOrigin: new Map() }
    eraseAt(toPageXY(e))
    return
  }
  drawing = startStroke(e, pdfCanvas.getBoundingClientRect())
  if (e.pointerType === 'pen' && tool === 'pen') drawLive()
  else scheduleLive()
}

// 起笔。pts 就是收笔后喂给 perfect-freehand 的那串点：之后不足 minD（屏上
// 半个 CSS 像素）的移动不采。钢笔笔宽按当前缩放折算（GoodNotes 风格：放大后
// 落笔屏幕视觉粗细恒定，缩回后随页面文字等比变细）；荧光笔维持页面单位
function startStroke (e, r) {
  const pt = toPageXY(e, tool, r)
  const cssPerUnit = lastLayout.cssW / lastLayout.baseW
  return beginStrokeState({
    ptr: e.pointerId,
    pt,
    tool,
    color: curTool().color,
    baseWidth: curTool().width,
    cssPerUnit,
    pointerType: e.pointerType,
    storage: typeof localStorage !== 'undefined' ? localStorage : null,
    extra: {
      docId: lastLayout.docId, // 提交时对账：画到一半换书则这笔作废（坐标系已变）
      page: String(lastLayout.page) // 同理翻页作废（与橡皮的中途放弃同款对账）
    }
  })
}

function onRawPenMove (e) {
  if (e.pointerType === 'pen' &&
      (pendingPen(e) || (drawing?.tool === 'pen' && drawing.ptr === e.pointerId))) onMove(e)
}

function onMove (e) {
  const waiting = pendingPen(e)
  if (waiting) {
    // 目标布局通常在下一帧到达。长等待时限住内存，同时保留最后一个位置。
    waiting.moves[Math.min(waiting.moves.length, 511)] = e
    return
  }
  const p = pointers.get(e.pointerId)
  if (p) { p.x = e.clientX; p.y = e.clientY }
  if (nav) {
    if (nav.ids.includes(e.pointerId)) onNavMove()
    return
  }
  if (touchPan && e.pointerId === touchPan.ptr) {
    host.scrollLeft = touchPan.scrollL - (e.clientX - touchPan.x0)
    host.scrollTop = touchPan.scrollT - (e.clientY - touchPan.y0)
    return
  }
  if (active && !settling && pointers.size <= 1) moveCursor(e)
  if (erasing) {
    if (e.pointerId !== erasing.ptr) return
    // 退出/暂挂复查（第四轮审查，同下方 drawing 分支）：退出后模型已随退出
    // 处置（settleErase 自带换书对账，origins 空即 no-op）；面板打开则结算
    // 已切部分再停
    if (!active || suspendDrawing()) {
      const g = erasing
      erasing = null
      if (settleErase(g)) updateLayerVisibility()
      return
    }
    eraseAt(toPageXY(e))
    return
  }
  if (!drawing || e.pointerId !== drawing.ptr) return
  // 退出/暂挂复查（第四轮审查）：另一指点「✕ 完成」退出标注后，pointer
  // capture 仍会把事件派发到本层——不复查会把笔画继续采点并经 commitStroke
  // 提交（退出后语义应为穿透）
  if (!active || suspendDrawing()) { drawing = null; clearLive(); return }
  if (loadedDoc !== drawing.docId || String(lastLayout.page) !== drawing.page) {
    // 翻页/换书后 rect 与坐标系已换新页，继续采点会把新页坐标混进旧页笔画
    drawing = null
    clearLive()
    return
  }
  // 合并采样：一次 pointermove 带回这一帧内的全部子采样，逐个进笔画——
  // 快笔不丢拐点（stroke-input.mjs 统一展开与抽稀）
  collectMoveSamples(drawing, e, pdfCanvas.getBoundingClientRect(), lastLayout.baseW, lastLayout.baseH, false)
  scheduleLive()
}

function onUp (e) {
  const waiting = pendingPen(e)
  if (waiting) { waiting.up = e; return }
  if (e.pointerType === 'pen') penDown = false
  const tracked = pointers.get(e.pointerId)
  if (tracked && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
    tracked.x = e.clientX
    tracked.y = e.clientY
  }
  // 任一导航指抬起 / pointercancel / capture 丢失：先用完整双指终态结算导航，再移除该指
  if (nav) {
    if (nav.ids.includes(e.pointerId)) endNav(true)
    pointers.delete(e.pointerId)
    if (!pointers.size) setToolbarFaded(false)
    return
  }
  pointers.delete(e.pointerId)
  if (touchPan && e.pointerId === touchPan.ptr) {
    touchPan = null
    if (!pointers.size) setToolbarFaded(false)
    return
  }
  if (erasing) {
    if (e.pointerId !== erasing.ptr) return
    const g = erasing
    erasing = null
    setToolbarFaded(false)
    if (settleErase(g)) updateLayerVisibility()
    return
  }
  if (!drawing || e.pointerId !== drawing.ptr) {
    if (!pointers.size) setToolbarFaded(false)
    return
  }
  setToolbarFaded(false)
  if (!active || suspendDrawing()) { drawing = null; clearLive(); return } // 见 onMove 的同款复查
  commitStroke(e)
}

/* ---- 橡皮（局部擦拭：矢量切割，ink-erase.mjs） ---- */

// 擦除手势被中止（第二指落下转滚动 / 中途翻页）：已切的保持切割，但必须
// 补齐记录与落盘——否则屏幕已切、盘未切，且撤销栈缺条（§12.5 一次手势 = 一条记录）
function settleErase (g) {
  if (!g || !g.origins.size || loadedDoc !== g.docId) return false // 书已换：旧模型已弃，无从补写
  const pageObj = book.pages[g.page]
  const mods = []
  if (pageObj) {
    for (const [origin, firstIdx] of g.origins) {
      // 该原笔的全部幸存段（同手势多刀只记一条：原笔 → 最终段集）
      const after = pageObj.strokes.filter(s => g.segOrigin.get(s) === origin)
      mods.push({ before: origin, after, index: after.length ? pageObj.strokes.indexOf(after[0]) : firstIdx })
    }
  }
  if (mods.length) pushOp({ type: 'modify', page: g.page, mods })
  scheduleSave()
  return true
}

function eraseAt (pt) {
  if (!erasing) return
  // 手势中途翻页/换书：放弃后续擦除；已切的保持切割并补齐记录与落盘（同书），
  // 书已换则旧模型已弃，无从补写（操作栈随换书清空）
  if (loadedDoc !== erasing.docId || String(lastLayout.page) !== erasing.page) {
    const g = erasing
    erasing = null
    settleErase(g)
    redrawStatic()
    updateLayerVisibility()
    return
  }
  const pageObj = book.pages[erasing.page]
  if (!pageObj) return
  const cssPerUnit = lastLayout ? (lastLayout.cssW / lastLayout.baseW) : 1
  const r = eraserRadiusForScale(curTool().r, cssPerUnit)
  let hit = false
  for (let i = pageObj.strokes.length - 1; i >= 0; i--) {
    const s = pageObj.strokes[i]
    const segs = splitStroke(s, pt.x, pt.y, r)
    if (!segs) continue
    // 段的原始归属：同手势对同一笔多刀切割只更新归属与最终段集
    const origin = erasing.segOrigin.get(s) ?? s
    if (!erasing.origins.has(origin)) erasing.origins.set(origin, i)
    pageObj.strokes.splice(i, 1, ...segs)
    for (const seg of segs) erasing.segOrigin.set(seg, origin)
    hit = true
  }
  if (hit) {
    redrawStatic()
    updateLayerVisibility()
  }
}

/* ---- 橡皮光圈：尺寸随指针实时可见（拍板 2026-10-07） ---- */

function syncCursorSize () {
  if (!cursorEl || !lastLayout) return
  if (!TOOLS[tool].sizes) { cursorEl.style.display = 'none'; return } // 光圈是带尺寸档工具（橡皮）专属
  // 直径 = 2r 页面单位 × 每单位 CSS 像素（与 eraseAt 同口径按缩放折算）
  const cssPerUnit = lastLayout.cssW / lastLayout.baseW
  const r = eraserRadiusForScale(curTool().r, cssPerUnit)
  const d = Math.max(6, Math.round(2 * r * cssPerUnit))
  cursorEl.style.width = d + 'px'
  cursorEl.style.height = d + 'px'
}

function moveCursor (e) {
  if (!cursorEl) return
  if (!TOOLS[tool].sizes) return
  const rect = layer.getBoundingClientRect()
  if (!rect.width) return
  cursorEl.style.display = 'block'
  cursorEl.style.left = (e.clientX - rect.left) + 'px'
  cursorEl.style.top = (e.clientY - rect.top) + 'px'
}

function commitStroke (e) {
  const d = drawing
  drawing = null
  clearLive()
  if (!d || !d.pts.length || !lastLayout) return
  if (loadedDoc !== d.docId || loadedDoc !== lastLayout.docId) return
  if (String(lastLayout.page) !== d.page) return // 翻页后抬手：旧页坐标不得进新页
  appendReleasePoint(d, e, pdfCanvas.getBoundingClientRect(), lastLayout.baseW, lastLayout.baseH)
  const key = String(lastLayout.page)
  let pageObj = book.pages[key]
  if (!pageObj) pageObj = book.pages[key] = { w: lastLayout.baseW, h: lastLayout.baseH, strokes: [] }
  const stroke = encodeStroke(d)
  pageObj.strokes.push(stroke)
  pushOp({ type: 'add', page: key, index: pageObj.strokes.length - 1, stroke })
  // 笔迹增量落 canvas：页内无荧光笔时静态层就是普通叠加，直接把新笔迹
  // 补画上去即可，不必重绘整页。有荧光笔（multiply 合成层）或橡皮/撤销
  // 路径仍走全量重绘，保证叠色与层级正确；新笔迹伸出当前区域时也走全量
  // （区域随视口，重绘会按新可见区域重算）
  const hasHl = pageObj.strokes.some(s => s.tool === 'hl')
  if (d.tool === 'pen' && !hasHl && staticCv && staticCv.width && staticCv.height && regionHas(d.bb, d.hw)) {
    const ctx = staticCv.getContext('2d')
    const m = inkMetrics()
    ctx.setTransform(m.k, 0, 0, m.ky, -region.x, -region.y)
    paintStroke(ctx, stroke, m.k)
  } else {
    redrawStatic()
  }
  scheduleSave()
}

/* ================= 渲染 ================= */

// 墨迹层的分辨率跟随显示尺寸，而不是 PDF 栅格——栅格在像素上限之后不再增长，
// 墨迹在上限之后仍应清晰（INK-V2 §7.1）。W/H 是整页的墨迹栅格尺寸，k 是每
// 页面单位的设备像素数，u 是每设备像素的 CSS 尺寸（三者自洽：k × u = cssW / baseW）
function inkMetrics () {
  const dpr = window.devicePixelRatio || 1
  const W = Math.max(1, Math.round(lastLayout.cssW * dpr))
  const H = Math.max(1, Math.round(lastLayout.cssH * dpr))
  return {
    dpr, W, H,
    k: W / lastLayout.baseW,
    ky: H / lastLayout.baseH,
    u: lastLayout.cssW / W,
    uy: lastLayout.cssH / H
  }
}

// 页面画布在滚动内容里的位置（布局值：不含变换、不含滚动）。取「容器内距 +
// 画布外边距」：页面比滚动窗口窄时靠 auto 外边距居中（mobile.css 的
// #previewBody），计算值是浏览器解析后的像素。offsetLeft 是取整的——页面落在
// 半像素上时（实测 140.51 对 141）墨迹层按它定位会偏出半个 CSS 像素，落定
// 折算也会差出同样的量。读不到计算样式（替身环境）退回 offsetLeft
function pageOffset (axis) {
  try {
    const pad = parseFloat(getComputedStyle(host)[axis === 'x' ? 'paddingLeft' : 'paddingTop'])
    const margin = parseFloat(getComputedStyle(pdfCanvas)[axis === 'x' ? 'marginLeft' : 'marginTop'])
    if (Number.isFinite(pad) && Number.isFinite(margin)) return pad + margin
  } catch { /* 替身环境 */ }
  const o = axis === 'x' ? pdfCanvas.offsetLeft : pdfCanvas.offsetTop
  return Number.isFinite(o) ? o : 0
}
function pageLeft () { return pageOffset('x') }
function pageTop () { return pageOffset('y') }

// 滚动窗口（host 的可视区，client 坐标）
function portRect () {
  const hr = host.getBoundingClientRect()
  return {
    left: hr.left + (host.clientLeft || 0),
    top: hr.top + (host.clientTop || 0),
    width: host.clientWidth || hr.width,
    height: host.clientHeight || hr.height
  }
}

// 滚动窗口里可见的页面矩形（页面局部的设备像素；可能伸到页外，由 computeRegion 裁）
function viewRect (m) {
  const p = portRect()
  const c = pdfCanvas.getBoundingClientRect()
  const s = 1 / m.u
  const x0 = (p.left - c.left) * s
  const y0 = (p.top - c.top) * s
  return { x0, y0, x1: x0 + p.width * s, y1: y0 + p.height * s }
}

// 可见区域四周的余量（设备像素）：滚动窗口宽高的 25%
function marginOf (m) {
  const p = portRect()
  return { x: p.width / m.u * MARGIN_RATIO, y: p.height / m.u * MARGIN_RATIO }
}

// 滚动窗口的内距读不到计算样式时（测试替身）的兜底值，与 .preview-body 常态一致
const PORT_PAD_FALLBACK = 18

// 滚动窗口尺寸与内距（CSS px），手势平移的约束按它算
function portMetrics () {
  let padL = PORT_PAD_FALLBACK
  let padR = PORT_PAD_FALLBACK
  let padT = PORT_PAD_FALLBACK
  let padB = PORT_PAD_FALLBACK
  try {
    const cs = getComputedStyle(host)
    const v = (k) => { const n = parseFloat(cs[k]); return Number.isFinite(n) ? n : PORT_PAD_FALLBACK }
    padL = v('paddingLeft')
    padR = v('paddingRight')
    padT = v('paddingTop')
    padB = v('paddingBottom')
  } catch { /* 替身环境 */ }
  const p = portRect()
  return { w: p.width, h: p.height, padL, padR, padT, padB }
}

// 静态层区域（INK-V2 §7.1）：整页在预算内就是整页（永不重算）；否则 =
// 可见区域 + 余量。区域变了才重设画布（设 width/height 会清空位图——同页
// 重复 layout 不该擦掉墨迹），重画由调用方负责
function ensureRegion (m) {
  const next = computeRegion({ pageW: m.W, pageH: m.H, view: viewRect(m), margin: marginOf(m) })
  if (region && region.x === next.x && region.y === next.y && region.w === next.w && region.h === next.h) return
  region = next
  staticCv.width = next.w
  staticCv.height = next.h
  staticCv.style.width = next.w * m.u + 'px'
  staticCv.style.height = next.h * (m.uy || m.u) + 'px'
  placeLayer(m)
}

// 墨迹层盒子 = 页面盒子 + 区域原点，随内容一起滚动
function placeLayer (m) {
  const u = m.u
  const uy = m.uy || u
  layer.style.left = (pageLeft() + region.x * u) + 'px'
  layer.style.top = (pageTop() + region.y * uy) + 'px'
  layer.style.width = region.w * u + 'px'
  layer.style.height = region.h * uy + 'px'
  if (drawing?.liveBox) placeLiveCanvas(drawing.liveBox, m)
}

// 采样的包围盒（页面单位，不含线宽；这里外扩半线宽 hw）是否整体落在当前区域内
function regionHas (bb, hw) {
  if (!region || !lastLayout) return false
  const m = inkMetrics()
  return (bb.x0 - hw) * m.k >= region.x && (bb.x1 + hw) * m.k <= region.x + region.w &&
    (bb.y0 - hw) * m.ky >= region.y && (bb.y1 + hw) * m.ky <= region.y + region.h
}

function applyLayout (d) {
  if (!d || !layer) return
  const m = inkMetrics()
  ensureRegion(m)
  placeLayer(m) // 区域没变时 ensureRegion 不摆；而变换模式的手势把盒子撑成过整页，必须摆回
  // 画到一半换布局（转屏/沉浸后的重渲染）：页面单位与设备像素的换算可能
  // 变了，活动画布作废重铺（尺寸由 ensureLiveBox 按笔画包围盒定）
  if (drawing) {
    drawing.liveBox = drawing.predPatch = null
    scheduleLive()
  }
  syncCursorSize() // 布局尺寸变了，光圈直径跟随重算
}

// 滚动让可见区域走进余量的内半区：区域重新铺满（rAF 节流）。整页区域的
// 位置不随滚动变；变换模式导航与落定期间区域由会话接管——都不重算
function onScroll () {
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    if (!lastLayout || !region || settling) return
    if (nav && nav.mode === 'transform') return
    const m = inkMetrics()
    if (region.w >= m.W && region.h >= m.H) return
    if (needShift(region, viewRect(m), marginOf(m), m.W, m.H)) redrawStatic()
  })
}

/* ---- 过渡期跟随（2026-11-13 bug1） ----
   进出沉浸 / 进出标注时 #previewBody 的内距走 CSS 过渡（时长见 mobile.css），
   期间画布位置每帧都在动，而本层是静态绝对定位、applyLayout 只在重渲染后的
   layout 事件或 setActive 里同步一次（重渲染是异步的）——中间数百毫秒墨迹会
   漂离落笔位置。solace-preview-follow 窗口内每帧按画布视觉盒重设层 left/top
   （笔迹坐标存页面单位、画布尺寸未变，层贴住画布即全部对齐）；窗口走完或权威
   布局落地即停 */
let followRaf = 0
let followUntil = 0
let inFollowStep = false
function syncLayerToCanvas () {
  if (!layer || !pdfCanvas || !host) return
  // 变换模式导航期间图层盒子是整页且带手势变换，不跟（新 layout 落地会归位）
  if (nav && nav.mode === 'transform') return
  const hr = host.getBoundingClientRect()
  const cr = pdfCanvas.getBoundingClientRect()
  // 区域原点（图层盒子 = 页面盒子 + 区域原点）
  const m = region && lastLayout ? inkMetrics() : null
  const rx = m ? region.x * m.u : 0
  const ry = m ? region.y * m.u : 0
  layer.style.left = (cr.left - hr.left + host.scrollLeft + rx) + 'px'
  layer.style.top = (cr.top - hr.top + host.scrollTop + ry) + 'px'
}
function followStep () {
  // rAF 回调不会重入；同步执行的替身 rAF 会让「排下一帧」变成递归，重入即让路
  if (inFollowStep) return
  inFollowStep = true
  followRaf = 0
  syncLayerToCanvas()
  if (Date.now() < followUntil) followRaf = requestAnimationFrame(followStep)
  inFollowStep = false
}
window.addEventListener('solace-preview-follow', () => {
  syncLayerToCanvas()
  followUntil = Date.now() + 700
  if (!followRaf) followRaf = requestAnimationFrame(followStep)
})
function stopFollow () {
  followUntil = 0
  if (followRaf) { cancelAnimationFrame(followRaf); followRaf = 0 }
}

const { paintStroke, paintStrokes: paintStrokesCore } = createInkRenderer(getStroke)

// 画布复位：清位图并归还单位变换（页面坐标变换由调用方再设）
function resetCanvas (cv) {
  const ctx = cv.getContext('2d')
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, cv.width, cv.height)
  return ctx
}

function getHlOff (w, h) {
  if (!hlOff) hlOff = document.createElement('canvas')
  if (hlOff.width !== w) hlOff.width = w
  if (hlOff.height !== h) hlOff.height = h
  return hlOff
}

function pageStrokes () {
  const pageObj = lastLayout && book.pages[String(lastLayout.page)]
  return (pageObj && pageObj.strokes) || []
}

function paintStrokes (ctx, k, rg, strokes, whole, ky = k) {
  paintStrokesCore(ctx, k, rg, strokes, whole, getHlOff, ky)
}

function redrawStatic () {
  if (!staticCv || !lastLayout) return
  const m = inkMetrics()
  ensureRegion(m) // 滚动/缩放后可见区域变了，先按它定区域（变了会重设画布）
  paintStrokes(resetCanvas(staticCv), m.k, region, pageStrokes(), region.w >= m.W && region.h >= m.H, m.ky)
}

/* ================= 双指导航：平移 + 捏合缩放（INK-V2 §6） ================= */

// 第二根触摸指落下：进入导航会话。先按「纯平移」直接改滚动（横竖都能走，仍是
// 手动调滚动、无惯性）；两指间距一变就切到「变换」模式（见 beginTransform /
// pinchCheck）
function startNav (ids) {
  const [a, b] = ids.map(id => pointers.get(id))
  nav = {
    ids,
    mode: 'pan',
    scroll0: { left: host.scrollLeft, top: host.scrollTop }, // 手势前的滚动（取消时还原）
    mid0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    dist0: Math.hypot(a.x - b.x, a.y - b.y),
    r: 1, dx: 0, dy: 0, scale: 1,
    raf: 0, // 帧末捏合检查的句柄（见 pinchCheck）
    moveRaf: 0, // 变换期 vsync 合帧句柄（杜绝两指事件异步到达造成帧内单指半步抖动）
    smooth: null,
    unified: false
  }
}

function onNavMove () {
  const [a, b] = nav.ids.map(id => pointers.get(id))
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  if (nav.mode === 'pan') {
    host.scrollLeft = nav.scroll0.left - (mid.x - nav.mid0.x) // 内容跟着手指走（自然方向）
    host.scrollTop = nav.scroll0.top - (mid.y - nav.mid0.y)
    // 是不是捏合推到本帧末尾判（pinchCheck）：两指的指针事件逐个到达，一指先动、
    // 另一指的事件还没到时，间距会瞬时变化（差一指的一步）。逐事件判定的话，
    // 沿两指连线方向的快速平移每帧超过阈值就会被误判成捏合，而且基线记在失真
    // 的那一刻、抬指时按错误的倍率提交缩放（真机实测 190%）
    if (!nav.raf) nav.raf = requestAnimationFrame(() => pinchCheck(nav))
    return
  }
  if (!nav.moveRaf) nav.moveRaf = requestAnimationFrame(() => flushTransformFrame(nav))
}

function flushTransformFrame (n) {
  if (nav !== n) return
  n.moveRaf = 0
  if (n.mode !== 'transform') return
  applyTransformStep(n)
}

function applyTransformStep (n) {
  const [a, b] = n.ids.map(id => pointers.get(id))
  if (!a || !b) return
  const raw = {
    mx: (a.x + b.x) * 0.5,
    my: (a.y + b.y) * 0.5,
    dist: Math.hypot(a.x - b.x, a.y - b.y)
  }
  const sm = smoothPinchSample(n.smooth, raw)
  n.smooth = sm
  const half = sm.dist * 0.5
  const p1 = { x: sm.mx - half, y: sm.my }
  const p2 = { x: sm.mx + half, y: sm.my }
  const f = pinchFrame(n.s0, n.dist1, n.mid1, p1, p2)
  // 平移约束使用 beginTransform 缓存的 port/box，避免帧内调 getComputedStyle /
  // getBoundingClientRect 触发强制回流
  const c = clampFrame({
    dx: f.dx,
    dy: f.dy,
    r: f.r,
    box: n.box || { x: pageLeft() - n.scroll1.left, y: pageTop() - n.scroll1.top },
    origin: n.anchor,
    pageW: lastLayout.cssW,
    pageH: lastLayout.cssH,
    port: n.port || portMetrics()
  })
  n.r = f.r
  n.dx = c.dx
  n.dy = c.dy
  n.scale = f.scale
  if (n.unified && pinchCv) {
    pinchCv.style.transform = `translate3d(${c.dx.toFixed(2)}px, ${c.dy.toFixed(2)}px, 0) scale(${f.r.toFixed(5)})`
  } else {
    const st = document.body.style
    st.setProperty('--pz-r', String(f.r))
    st.setProperty('--pz-dx', c.dx + 'px')
    st.setProperty('--pz-dy', c.dy + 'px')
  }
}

// 帧末的捏合检查：此时本帧两指的事件都已派发，两指位置都是最新的。间距变化
// 超过 16px 或 5% 才算捏合——刻意的捏合很快越过阈值，切换前那几像素按平移
// 处理，切换瞬间变换是恒等、画面不动
function pinchCheck (n) {
  if (nav !== n) return // 这一帧里手势已经结束（或换了一个）
  n.raf = 0
  if (n.mode !== 'pan') return
  const [a, b] = n.ids.map(id => pointers.get(id))
  const dist = Math.hypot(a.x - b.x, a.y - b.y)
  if (Math.abs(dist - n.dist0) > Math.max(16, n.dist0 * 0.05)) beginTransform({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, Math.max(dist, 1))
}

// 切到变换模式：从此不再动滚动条。具备真实画布位图时启用单画布原子预合成（pinchCv）：
// 将 PDF 页面与整页墨迹一次性烘焙到同一张 GPU 纹理上单独做 translate3d+scale，
// 避免双层独立合成 + mix-blend-mode:multiply 像素错步与 document.body 全树样式失效，
// 从数学上保证缩放过程中文字与笔迹 0.000px 相对漂移。
function beginTransform (mid, dist) {
  const m = inkMetrics()
  nav.mode = 'transform'
  nav.mid1 = mid
  nav.dist1 = dist
  nav.smooth = { mx: mid.x, my: mid.y, dist }
  nav.scroll1 = { left: host.scrollLeft, top: host.scrollTop }
  nav.s0 = lastLayout.cssW / lastLayout.baseW // 当前绝对比例（CSS px / 页面单位）
  showGesture(m) // 图层盒子先变成整页，再按盒子量 origin
  nav.port = portMetrics()
  nav.box = { x: pageLeft() - nav.scroll1.left, y: pageTop() - nav.scroll1.top }
  // 切换时中点下的页面内容点（页面局部 CSS px）：落定时按它恢复滚动
  const c = pdfCanvas.getBoundingClientRect()
  nav.anchor = { x: mid.x - c.left, y: mid.y - c.top }
  nav.unified = showPinchComposite(m, nav.anchor)
  if (nav.unified) {
    document.body.classList.add('ink-pinch-unified')
  } else {
    // 无位图的纯 DOM 替身回落路径：各图层的 transform-origin = 中点相对本图层盒子的位置
    for (const el of [pdfCanvas, layer, textLayer()]) {
      if (!el) continue
      const r = el.getBoundingClientRect()
      el.style.transformOrigin = `${mid.x - r.left}px ${mid.y - r.top}px`
    }
    const st = document.body.style
    st.setProperty('--pz-r', '1')
    st.setProperty('--pz-dx', '0px')
    st.setProperty('--pz-dy', '0px')
  }
  document.body.classList.add('ink-zooming')
}

// 摘录文本层（link.js 惰性创建；可能不存在）
function textLayer () {
  return document.querySelector('#previewBody > .ink-text-layer')
}

// 结束导航。commit 为假（退出标注 / 关预览）：还原到手势前；为真：纯平移与
// 比例没变的变换直接折算成滚动，其余落定（按新比例重渲染）
function endNav (commit) {
  const n = nav
  if (!n) return
  if (n.raf) { cancelAnimationFrame(n.raf); n.raf = 0 } // 没等到帧末就抬指：不必再判
  if (n.moveRaf) {
    cancelAnimationFrame(n.moveRaf)
    n.moveRaf = 0
    if (commit && n.mode === 'transform') applyTransformStep(n)
  }
  if (!commit) return cancelNav()
  if (n.mode === 'pan') { nav = null; return }
  const left = n.scroll1.left - n.dx
  const top = n.scroll1.top - n.dy
  if (Math.abs(n.r - 1) < 0.01 && inScrollRange(left, top)) {
    host.scrollLeft = left
    host.scrollTop = top
    teardownTransform()
    nav = null
    return
  }
  beginSettle()
}

function cancelNav () {
  const n = nav
  if (!n) return
  if (n.raf) { cancelAnimationFrame(n.raf); n.raf = 0 }
  if (n.moveRaf) { cancelAnimationFrame(n.moveRaf); n.moveRaf = 0 }
  nav = null
  if (n.mode === 'transform') teardownTransform()
  host.scrollLeft = n.scroll0.left
  host.scrollTop = n.scroll0.top
}

// 目标滚动位置在可滚范围内（留 1px 亚像素尾差）。出了界会被浏览器钳住、
// 画面会跳，所以只有不出界才走「免重渲染」的折算
function inScrollRange (left, top) {
  return left >= -1 && top >= -1 &&
    left <= host.scrollWidth - host.clientWidth + 1 && top <= host.scrollHeight - host.clientHeight + 1
}

// 结束手势变换：摘类、清变量与 transform-origin，释放预合成与手势画布，图层盒子回到区域
function teardownTransform () {
  document.body.classList.remove('ink-zooming', 'ink-pinch-unified')
  const st = document.body.style
  st.removeProperty('--pz-r')
  st.removeProperty('--pz-dx')
  st.removeProperty('--pz-dy')
  for (const el of [pdfCanvas, layer, textLayer()]) if (el) el.style.transformOrigin = ''
  releasePinchComposite()
  releaseGesture()
  if (!lastLayout) return
  applyLayout(lastLayout)
  // 平移阶段可能已把可见区域带到别处（变换模式期间滚动重算不跑）：区域一换，
  // 画布就被重设（位图清空）。这里不补画的话，视口化的静态层会整层空白，直到
  // 下一次落笔或翻页。落定路径上多画的这一遍在快照底下，看不见
  redrawStatic()
}

/* ---- 手势画布与单画布原子预合成（INK-V2 §7.2） ---- */

// 导航期间墨迹改画在整页低分辨率画布上：缩小会露出区域画布之外的内容，
// 不能出现「笔迹消失」。双轴独立计算 gkx / gky，消除宽高分别取整导致的纵横比微漂
function showGesture (m) {
  clearLive()
  staticCv.style.visibility = 'hidden'
  layer.style.left = pageLeft() + 'px'
  layer.style.top = pageTop() + 'px'
  layer.style.width = lastLayout.cssW + 'px'
  layer.style.height = lastLayout.cssH + 'px'
  const strokes = pageStrokes()
  if (!strokes.length) return
  const f = gestureK(m.W, m.H)
  gestureCv.width = Math.max(1, Math.round(m.W * f))
  gestureCv.height = Math.max(1, Math.round(m.H * f))
  gestureCv.style.width = lastLayout.cssW + 'px'
  gestureCv.style.height = lastLayout.cssH + 'px'
  const gkx = gestureCv.width / lastLayout.baseW
  const gky = gestureCv.height / lastLayout.baseH
  paintStrokes(gestureCv.getContext('2d'), gkx, { x: 0, y: 0, w: gestureCv.width, h: gestureCv.height }, strokes, true, gky)
}

function showPinchComposite (m, anchor) {
  if (!host || !pdfCanvas || !(pdfCanvas.width > 0) || !(pdfCanvas.height > 0)) return false
  if (!pinchCv) {
    pinchCv = document.createElement('canvas')
    pinchCv.className = 'ink-pinch-cv'
    host.appendChild(pinchCv)
  }
  const f = gestureK(m.W, m.H)
  const pw = Math.max(1, Math.round(m.W * f))
  const ph = Math.max(1, Math.round(m.H * f))
  pinchCv.width = pw
  pinchCv.height = ph
  pinchCv.hidden = false
  pinchCv.style.left = pageLeft() + 'px'
  pinchCv.style.top = pageTop() + 'px'
  pinchCv.style.width = lastLayout.cssW + 'px'
  pinchCv.style.height = lastLayout.cssH + 'px'
  pinchCv.style.transformOrigin = `${anchor.x}px ${anchor.y}px`
  pinchCv.style.transform = 'translate3d(0px, 0px, 0) scale(1)'
  const ctx = pinchCv.getContext('2d')
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, pw, ph)
  if ('imageSmoothingEnabled' in ctx) {
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
  }
  ctx.drawImage(pdfCanvas, 0, 0, pw, ph)
  if (gestureCv && gestureCv.width > 0) {
    ctx.save()
    ctx.globalCompositeOperation = 'multiply'
    ctx.drawImage(gestureCv, 0, 0, pw, ph)
    ctx.restore()
  }
  return true
}

function releasePinchComposite () {
  if (!pinchCv) return
  pinchCv.hidden = true
  pinchCv.width = 0
  pinchCv.height = 0
  pinchCv.style.transform = ''
  pinchCv.style.transformOrigin = ''
}

function releaseGesture () {
  gestureCv.width = 0 // 释放位图
  gestureCv.height = 0
  gestureCv.style.width = gestureCv.style.height = ''
  staticCv.style.visibility = ''
}

/* ---- 落定（INK-V2 §6.4） ---- */

// 抬指且比例变了：快照盖住滚动窗口 → 清变换（页面回到手势前布局，被快照
// 遮住）→ 按比例重渲染 → 新布局到达时按锚点恢复滚动 → 首次渲染完成（或
// 1.5s 超时）后 160ms 淡出快照。实体笔可在新布局就绪后提前撤快照并书写。
function beginSettle () {
  const n = nav
  // 锚点此刻在滚动窗口里的位置 = 页面盒子（不含变换）+ 锚点 + 中点位移
  const target = {
    x: pageLeft() - n.scroll1.left + n.anchor.x + n.dx,
    y: pageTop() - n.scroll1.top + n.anchor.y + n.dy
  }
  const snapRect = takeSnapshot(inkMetrics(), n)
  teardownTransform()
  nav = null
  settling = true
  settle = { anchor: n.anchor, target, r: n.r, scroll0: n.scroll0, scroll: null, awaitRender: false, acceptPen: false, timer: 0, page: lastLayout.page, docId: lastLayout.docId, snapRect }
  if (!window.__previewZoomTo?.(n.scale)) {
    // 钩子缺席（上游未同步）：没有重渲染可等，按取消处理——撤快照、滚回手势前
    finishSettle()
    host.scrollLeft = n.scroll0.left
    host.scrollTop = n.scroll0.top
    return
  }
  settle.timer = setTimeout(finishSettle, 1500)
}

// 新布局到达（solace-ink-layout）：画布在滚动内容里的位置已换新，按锚点算出
// 滚动位置并落下去。必须排在重算静态层区域之前——区域跟着滚动位置走
function restoreSettleScroll () {
  settle.scroll = settleScroll({
    anchor: settle.anchor,
    target: settle.target,
    r: settle.r,
    canvasOffset: { x: pageLeft(), y: pageTop() }
  })
  host.scrollLeft = settle.scroll.left
  host.scrollTop = settle.scroll.top
  // 快照留在滚动窗口左上。按「想要」的滚动位置摆而不是实际值：锚点靠页边时
  // 滚动会被浏览器钳住，内容相对理想位置偏移多少，快照就跟着偏多少
  if (snapCv) {
    snapCv.style.left = settle.scroll.left + 'px'
    snapCv.style.top = settle.scroll.top + 'px'
  }
}

// 新内容上屏（preview.js 的 solace-page-rendered）或超时：160ms 淡出快照后移除。
// 立即解除 settling——快照不接收指针，落笔与新导航不必等淡出
function finishSettle (immediate = false) {
  if (!settling) return
  clearTimeout(settle.timer)
  settling = false
  settle = null
  deferredPens.length = 0
  const el = snapCv
  snapCv = null
  if (!el) return
  if (immediate) { el.remove?.(); return }
  el.classList.add('ink-snap-out')
  setTimeout(() => el.remove?.(), 240)
}

window.addEventListener('solace-page-rendered', () => {
  if (settling && settle && settle.awaitRender) finishSettle()
})

// 快照：滚动窗口大小的一张画布，内容 = 此刻变换后的 PDF 画布与手势画布。
// 摘录文本层不进快照（落定期间不可见，新布局后由 link.js 重建）
function takeSnapshot (m, n) {
  if (!snapCv) {
    snapCv = document.createElement('canvas')
    snapCv.className = 'ink-snap'
    host.appendChild(snapCv)
  }
  snapCv.classList.remove('ink-snap-out')
  const p = portRect()
  snapCv.width = Math.max(1, Math.round(p.width * m.dpr))
  snapCv.height = Math.max(1, Math.round(p.height * m.dpr))
  snapCv.style.left = host.scrollLeft + 'px'
  snapCv.style.top = host.scrollTop + 'px'
  snapCv.style.width = p.width + 'px'
  snapCv.style.height = p.height + 'px'
  const ctx = snapCv.getContext('2d')
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, snapCv.width, snapCv.height)
  // 图层局部 (0,0) 经「origin + d + r × (p − origin)」变换后，相对滚动窗口的位置
  const boxX = (n.box ? n.box.x : pageLeft() - n.scroll1.left)
  const boxY = (n.box ? n.box.y : pageTop() - n.scroll1.top)
  const x = boxX + n.dx + (1 - n.r) * n.anchor.x
  const y = boxY + n.dy + (1 - n.r) * n.anchor.y
  const w = lastLayout.cssW * n.r
  const h = lastLayout.cssH * n.r
  const put = (src) => {
    ctx.setTransform(m.dpr, 0, 0, m.dpr, x * m.dpr, y * m.dpr)
    ctx.drawImage(src, 0, 0, w, h)
  }
  if ('imageSmoothingEnabled' in ctx) {
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
  }
  if (n.unified && pinchCv && pinchCv.width > 0) {
    put(pinchCv)
  } else {
    put(pdfCanvas)
    if (gestureCv.width) {
      ctx.save()
      ctx.globalCompositeOperation = 'multiply'
      put(gestureCv)
      ctx.restore()
    }
  }
  return {
    left: host.scrollLeft + x,
    top: host.scrollTop + y,
    width: w,
    height: h,
    client: { left: p.left + x, top: p.top + y, right: p.left + x + w, bottom: p.top + y + h }
  }
}

/* ---- 活动笔画：小画布 + 增量折线 ---- */

function scheduleLive () {
  if (rafPending) return
  rafPending = true
  requestAnimationFrame(() => {
    rafPending = false
    drawLive()
  })
}

// 活动画布只覆盖笔画包围盒外扩半线宽的区域（整页画布每帧清空重画是长笔画
// 掉帧的根源）。盒子装得下就不动；装不下就按笔画此刻的包围盒重铺（余量见
// growBox），旧位图原样搬进新盒子——重铺的代价与点数无关。只有起笔阶段
// 压感链还会整条改写（model.dirty）时才从头补画，那时只有十几个点
function ensureLiveBox (d, m) {
  // 采样包围盒是页面单位，盒子是设备像素：先乘 k 再取整；若有预测尾段一并纳入临时盒需求（不污染 d.bb）
  const k = m.k
  const ky = m.ky || m.k
  const page = { w: m.W, h: m.H }
  let bx0 = d.bb.x0, by0 = d.bb.y0, bx1 = d.bb.x1, by1 = d.bb.y1
  const tips = d.realTip ? [d.realTip, ...d.predPts] : d.predPts
  for (const p of tips) {
    if (p.x < bx0) bx0 = p.x
    if (p.x > bx1) bx1 = p.x
    if (p.y < by0) by0 = p.y
    if (p.y > by1) by1 = p.y
  }
  const need = clipBox(boxFor(
    { x0: bx0 * k, y0: by0 * ky, x1: bx1 * k, y1: by1 * ky },
    Math.ceil(d.hw * Math.max(k, ky)) + 2
  ), page)
  if (d.liveBox && boxContains(d.liveBox, need)) return
  const old = d.liveBox
  const carry = !!old && d.drawn > 0 && !d.geometryDirty && !d.model?.dirty
  if (carry) {
    // 画布一改尺寸位图就清空：先挪到暂存画布上
    scratchCv ||= document.createElement('canvas')
    if (scratchCv.width < old.w || scratchCv.height < old.h) {
      scratchCv.width = old.w
      scratchCv.height = old.h
    }
    const sc = scratchCv.getContext('2d')
    sc.setTransform(1, 0, 0, 1, 0, 0)
    sc.clearRect(0, 0, old.w, old.h)
    sc.drawImage(liveCv, 0, 0)
  }
  const box = d.liveBox = growBox(need, page)
  liveCv.hidden = false
  liveCv.width = box.w
  liveCv.height = box.h
  placeLiveCanvas(box, m)
  if (!carry) {
    d.drawn = 0
    return
  }
  // 旧位图按两个盒子的原点差平移搬进来（不缩放：同一 k、同一像素网格）
  const ctx = getLiveCanvasContext(liveCv)
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.drawImage(scratchCv, 0, 0, old.w, old.h, old.x - box.x, old.y - box.y, old.w, old.h)
}

function placeLiveCanvas (box, m) {
  const uy = m.uy || m.u
  liveCv.style.left = (box.x - (region?.x || 0)) * m.u + 'px'
  liveCv.style.top = (box.y - (region?.y || 0)) * uy + 'px'
  liveCv.style.width = box.w * m.u + 'px'
  liveCv.style.height = box.h * uy + 'px'
}

function drawLive () {
  const d = drawing
  if (!d || !liveCv || !lastLayout) return
  const ctx = getLiveCanvasContext(liveCv)
  // 先抹回上一帧的临时预测线头，再做盒子扩充与增量真实段补画
  if (d.predPatch && liveCv.width && liveCv.height) restorePredictionPatch(ctx, d)
  const m = inkMetrics()
  ensureLiveBox(d, m)
  const isHl = d.tool === 'hl'
  const from = d.geometryDirty || d.model?.dirty ? 0 : d.drawn
  d.geometryDirty = false
  if (d.model) d.model.dirty = false
  const ky = m.ky || m.k
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  if (from === 0) ctx.clearRect(0, 0, liveCv.width, liveCv.height)
  ctx.setTransform(m.k, 0, 0, ky, -d.liveBox.x, -d.liveBox.y)
  ctx.fillStyle = ctx.strokeStyle = d.color
  ctx.lineCap = ctx.lineJoin = 'round'
  if (isHl) {
    // PDF 写字图层自身负责乘色，活动荧光笔与成稿均画一层不透明墨色。
    paintLiveHighlighter(ctx, d, false, from)
  } else {
    paintLivePen(ctx, d, from, liveCv, () => (predCv ||= document.createElement('canvas')), m.k, ky, d.liveBox.x, d.liveBox.y)
  }
  d.drawn = d.pts.length
}

function clearLive () {
  if (!liveCv) return
  if (liveCv.width && liveCv.height) {
    const c2 = liveCv.getContext('2d')
    if (c2) { c2.setTransform(1, 0, 0, 1, 0, 0); c2.clearRect(0, 0, liveCv.width, liveCv.height) }
  }
  liveCv.hidden = true
  liveCv.width = 0 // 释放位图
  liveCv.height = 0
  liveCv.style.left = liveCv.style.top = liveCv.style.width = liveCv.style.height = ''
  if (scratchCv) { scratchCv.width = 0; scratchCv.height = 0 } // 暂存位图一并释放
  if (predCv) { predCv.width = 0; predCv.height = 0 }
}
