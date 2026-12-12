// 书写态下拉临时草稿（F2）：仅在阅读手写标注模式（window.inkActive）下可用。
// 顶栏下方悬挂玻璃把手 #scratchTab，轻点或下拉呼出顶部覆盖草稿抽屉，
// 支持 40%/60%/90% 三档吸附、一键清空（5s 可撤销）与保存为独立画板。
import { createSketchSurface } from './sketch-surface.js'
import {
  BG_PATTERNS, BG_PATTERN_LABELS, BG_PAPER_IDS, BG_PAPERS,
  normalizeBg, paperPalette, adaptPenColorForPaper
} from './sketch-bg.mjs'
import {
  DEFAULT_RATIO, OPEN_DRAG_THRESHOLD_PX,
  shouldOpenFromPull, snapScratchRatio, scratchSheetSize,
  defaultScratchPaper, formatScratchTitle
} from './scratch-core.mjs'

const BG_KEY = 'solace.scratch.bg'
const TOOL_KEY = 'solace.scratch.tools'
const PEN_WIDTHS = [1.5, 2.5, 4.0]
const ERASER_SIZES = [4, 8, 14, 22]

const overlay = document.getElementById('previewOverlay')
const icon = paths => `<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`

function currentTheme () {
  return document.documentElement?.dataset?.theme || 'ink'
}

function readSavedBg () {
  try {
    const raw = JSON.parse(localStorage.getItem(BG_KEY) || 'null')
    if (raw) return normalizeBg(raw)
  } catch { /* 忽略 */ }
  return { pattern: 'dot', paper: defaultScratchPaper(currentTheme()), spacing: 24 }
}

function saveBg (bg) {
  try { localStorage.setItem(BG_KEY, JSON.stringify(bg)) } catch { /* 忽略 */ }
}

const toolMemo = {
  tool: 'pen',
  pen: { color: '#212529', width: 2.5 },
  eraser: { r: 14 }
}
try {
  const raw = JSON.parse(localStorage.getItem(TOOL_KEY) || '{}')
  if (raw.tool === 'pen' || raw.tool === 'eraser') toolMemo.tool = raw.tool
  if (raw.pen && typeof raw.pen.color === 'string' && PEN_WIDTHS.includes(raw.pen.width)) {
    toolMemo.pen = { color: raw.pen.color, width: raw.pen.width }
  }
  if (raw.eraser && ERASER_SIZES.includes(raw.eraser.r)) toolMemo.eraser = { r: raw.eraser.r }
} catch { /* 忽略 */ }

function saveToolState () {
  try { localStorage.setItem(TOOL_KEY, JSON.stringify(toolMemo)) } catch { /* 忽略 */ }
}

if (overlay) {
  initScratch()
}

function initScratch () {
  let tab = null
  let panel = null
  let stageHost = null
  let undoPill = null
  let surface = null

  let open = false
  let curRatio = DEFAULT_RATIO
  let curBg = readSavedBg()
  let curSize = scratchSheetSize(window.innerWidth, window.innerHeight)

  let loaded = false
  let loadingPromise = null
  let dirty = false
  let saveTimer = 0
  let undoTimer = 0
  let failToastAt = 0
  let tabDrag = null
  let gripDrag = null
  let curDocId = null
  let curPage = 1

  function ensureDom () {
    if (panel) return
    tab = document.createElement('button')
    tab.id = 'scratchTab'
    tab.className = 'scratch-tab'
    tab.type = 'button'
    tab.hidden = true
    tab.title = '下拉临时草稿'
    tab.setAttribute('aria-label', '下拉临时草稿')
    tab.innerHTML = '<span class="scratch-tab-pill" aria-hidden="true"></span><span class="scratch-tab-chev" aria-hidden="true">⌄</span>'

    panel = document.createElement('section')
    panel.id = 'scratchPanel'
    panel.className = 'scratch-panel'
    panel.hidden = true
    panel.setAttribute('aria-label', '临时草稿')
    panel.innerHTML = `
      <div class="scratch-stage-host"></div>
      <div class="scratch-undo-pill" id="scratchUndoPill" hidden>
        <span>已清空草稿</span>
        <button type="button" id="btnScratchQuickUndo" class="btn-ghost">撤销</button>
      </div>
      <div class="scratch-toolbar">
        <button class="ink-btn scratch-tool" data-tool="pen" title="画笔" aria-label="画笔">${icon('<path d="M13.2 3.4l3.4 3.4L7.4 16H4v-3.4z"/><path d="M11.4 5.2l3.4 3.4"/>')}</button>
        <button class="ink-btn scratch-tool" data-tool="eraser" title="橡皮" aria-label="橡皮">${icon('<rect x="5.6" y="6.9" width="8.8" height="6.2" rx="1.5" transform="rotate(-45 9.3 9.3)"/><path d="M7.1 6.9v6.2" transform="rotate(-45 9.3 9.3)"/><path d="M3.4 16.6h13.2"/>')}</button>
        <span class="ink-sep"></span>
        <button class="ink-btn" id="btnScratchUndo" title="撤销" aria-label="撤销">${icon('<path d="M7.6 4L4 7.6l3.6 3.6"/><path d="M4 7.6h7.6a4.4 4.4 0 0 1 0 8.8H9.6"/>')}</button>
        <button class="ink-btn" id="btnScratchRedo" title="重做" aria-label="重做">${icon('<path d="M12.4 4L16 7.6l-3.6 3.6"/><path d="M16 7.6H8.4a4.4 4.4 0 0 0 0 8.8h2"/>')}</button>
        <div class="ink-pop-wrap">
          <button class="ink-btn" id="btnScratchColor" title="颜色" aria-label="颜色"><span class="ink-dot"></span></button>
          <div class="ink-pop ink-pop-pal scratch-pop" id="scratchPalette" hidden></div>
        </div>
        <div class="ink-pop-wrap">
          <button class="ink-btn" id="btnScratchWidth" title="粗细 / 大小" aria-label="粗细"><span class="ink-wl"></span></button>
          <div class="ink-pop ink-pop-widths scratch-pop" id="scratchWidths" hidden></div>
        </div>
        <span class="ink-sep"></span>
        <div class="ink-pop-wrap">
          <button class="btn-ghost scratch-act-btn" id="btnScratchBg" type="button" title="草稿背景">背景</button>
          <div class="board-pop scratch-bg-pop" id="scratchBgPop" hidden></div>
        </div>
        <button class="btn-ghost scratch-act-btn scratch-danger" id="btnScratchClear" type="button" title="一键清空">清空</button>
        <button class="btn-primary scratch-act-btn" id="btnScratchSave" type="button" title="保存为独立画板">存为画板</button>
        <button class="btn-ghost scratch-act-btn" id="btnScratchHide" type="button" title="收起草稿" aria-label="收起">⌃</button>
      </div>
      <div class="scratch-grip" title="拖动调节高度，上推收起" aria-hidden="true"><span></span></div>`

    overlay.appendChild(tab)
    overlay.appendChild(panel)
    stageHost = panel.querySelector('.scratch-stage-host')
    undoPill = panel.querySelector('#scratchUndoPill')

    // 隔离草稿抽屉内的所有指针与触摸事件，防止落到底层的 PDF 翻页或墨迹层
    for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'touchstart', 'touchend']) {
      panel.addEventListener(ev, (e) => e.stopPropagation(), { passive: false })
    }

    wireTabGestures()
    wireGripGestures()
    wireToolbar()
  }

  function syncTabVisibility () {
    if (!tab) return
    const zooming = document.body.classList.contains('ink-zooming')
    tab.hidden = !(window.inkActive && !open && !tabDrag?.dragging && !zooming)
  }

  function closePops () {
    if (!panel) return
    panel.querySelector('#scratchPalette').hidden = true
    panel.querySelector('#scratchWidths').hidden = true
    panel.querySelector('#scratchBgPop').hidden = true
  }

  function syncToolbarUI () {
    if (!panel) return
    panel.querySelectorAll('.scratch-tool').forEach(b => b.classList.toggle('active', b.dataset.tool === toolMemo.tool))
    const btnColor = panel.querySelector('#btnScratchColor')
    const dot = btnColor.querySelector('.ink-dot')
    if (toolMemo.tool === 'eraser') {
      btnColor.disabled = true
      dot.style.background = 'transparent'
    } else {
      btnColor.disabled = false
      dot.style.background = toolMemo.pen.color
    }
    const wl = panel.querySelector('#btnScratchWidth .ink-wl')
    if (toolMemo.tool === 'eraser') {
      wl.className = 'ink-wl ink-erase-dot'
      const d = [6, 9, 12, 15][ERASER_SIZES.indexOf(toolMemo.eraser.r)] || 9
      wl.style.width = wl.style.height = d + 'px'
    } else {
      wl.className = 'ink-wl'
      wl.style.width = ''
      wl.style.height = ([2, 3.5, 5][PEN_WIDTHS.indexOf(toolMemo.pen.width)] || 3) + 'px'
    }

    const hasStrokes = !!(surface && surface.getPage().length)
    panel.querySelector('#btnScratchUndo').disabled = !(surface && surface.canUndo())
    panel.querySelector('#btnScratchRedo').disabled = !(surface && surface.canRedo())
    panel.querySelector('#btnScratchSave').disabled = !hasStrokes
    panel.querySelector('#btnScratchClear').disabled = !hasStrokes
  }

  function buildColorPop () {
    const pal = panel.querySelector('#scratchPalette')
    pal.innerHTML = ''
    for (const c of paperPalette(curBg.paper)) {
      const b = document.createElement('button')
      b.className = 'ink-color' + (c === toolMemo.pen.color ? ' on' : '')
      b.style.background = c
      b.addEventListener('click', () => {
        toolMemo.pen.color = c
        saveToolState()
        closePops()
        syncToolbarUI()
      })
      pal.appendChild(b)
    }
  }

  function buildWidthPop () {
    const ws = panel.querySelector('#scratchWidths')
    ws.innerHTML = ''
    const isEraser = toolMemo.tool === 'eraser'
    const list = isEraser ? ERASER_SIZES : PEN_WIDTHS
    const cur = isEraser ? toolMemo.eraser.r : toolMemo.pen.width
    list.forEach((w, i) => {
      const b = document.createElement('button')
      b.className = 'ink-width' + (w === cur ? ' on' : '')
      b.innerHTML = isEraser
        ? `<i class="ink-erase-dot" style="width:${[6, 10, 15, 21][i] || 12}px;height:${[6, 10, 15, 21][i] || 12}px"></i>`
        : `<i style="height:${[4, 6, 9][i] || 5}px"></i>`
      b.addEventListener('click', () => {
        if (isEraser) toolMemo.eraser.r = w
        else toolMemo.pen.width = w
        saveToolState()
        closePops()
        syncToolbarUI()
      })
      ws.appendChild(b)
    })
  }

  function buildBgPop () {
    const pop = panel.querySelector('#scratchBgPop')
    pop.innerHTML = `
      <div class="board-bg-sec">
        <div class="board-bg-lbl">纹样</div>
        <div class="board-bg-chips" data-kind="pattern">
          ${BG_PATTERNS.map(p => `<button type="button" class="board-chip${p === curBg.pattern ? ' on' : ''}" data-val="${p}">${BG_PATTERN_LABELS[p]}</button>`).join('')}
        </div>
      </div>
      <div class="board-bg-sec">
        <div class="board-bg-lbl">纸色</div>
        <div class="board-bg-papers" data-kind="paper">
          ${BG_PAPER_IDS.map(id => `<button type="button" class="board-paper-btn${id === curBg.paper ? ' on' : ''}" data-val="${id}" title="${BG_PAPERS[id].label}" style="background:${BG_PAPERS[id].fill}"></button>`).join('')}
        </div>
      </div>`
    pop.querySelectorAll('button[data-val]').forEach(btn => {
      btn.addEventListener('click', () => {
        const kind = btn.parentElement.dataset.kind
        const prevPaper = curBg.paper
        curBg = normalizeBg({ ...curBg, [kind]: btn.dataset.val })
        saveBg(curBg)
        if (kind === 'paper' && prevPaper !== curBg.paper) {
          toolMemo.pen.color = adaptPenColorForPaper(toolMemo.pen.color, curBg.paper)
          saveToolState()
          syncToolbarUI()
        }
        surface?.setBg(curBg)
        markDirty()
        buildBgPop()
      })
    })
  }

  function hideUndoPill () {
    clearTimeout(undoTimer)
    undoTimer = 0
    if (undoPill) undoPill.hidden = true
  }

  function showUndoPill () {
    if (!undoPill) return
    clearTimeout(undoTimer)
    undoPill.hidden = false
    undoTimer = setTimeout(() => { undoPill.hidden = true }, 5000)
  }

  function wireToolbar () {
    panel.querySelectorAll('.scratch-tool').forEach(b => {
      b.addEventListener('click', () => {
        toolMemo.tool = b.dataset.tool
        saveToolState()
        closePops()
        syncToolbarUI()
      })
    })
    panel.querySelector('#btnScratchUndo').addEventListener('click', () => {
      closePops()
      hideUndoPill()
      surface?.undo()
    })
    panel.querySelector('#btnScratchRedo').addEventListener('click', () => {
      closePops()
      surface?.redo()
    })
    panel.querySelector('#btnScratchColor').addEventListener('click', () => {
      if (toolMemo.tool === 'eraser') return
      const el = panel.querySelector('#scratchPalette')
      const willOpen = el.hidden
      closePops()
      if (willOpen) { buildColorPop(); el.hidden = false }
    })
    panel.querySelector('#btnScratchWidth').addEventListener('click', () => {
      const el = panel.querySelector('#scratchWidths')
      const willOpen = el.hidden
      closePops()
      if (willOpen) { buildWidthPop(); el.hidden = false }
    })
    panel.querySelector('#btnScratchBg').addEventListener('click', () => {
      const el = panel.querySelector('#scratchBgPop')
      const willOpen = el.hidden
      closePops()
      if (willOpen) { buildBgPop(); el.hidden = false }
    })
    panel.querySelector('#btnScratchClear').addEventListener('click', () => {
      closePops()
      if (!surface || !surface.getPage().length) return
      if (surface.clear()) {
        showUndoPill()
        flushSave()
      }
    })
    panel.querySelector('#btnScratchQuickUndo').addEventListener('click', () => {
      hideUndoPill()
      surface?.undo()
    })
    panel.querySelector('#btnScratchSave').addEventListener('click', () => saveAsBoard())
    panel.querySelector('#btnScratchHide').addEventListener('click', () => closeScratch())

    panel.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.ink-pop-wrap')) closePops()
    }, true)
  }

  function ensureSurface () {
    if (surface || !stageHost) return
    curSize = scratchSheetSize(window.innerWidth, window.innerHeight)
    surface = createSketchSurface({
      host: stageHost,
      size: curSize,
      bg: curBg,
      getTool: () => (toolMemo.tool === 'eraser'
        ? { tool: 'eraser', r: toolMemo.eraser.r }
        : { tool: 'pen', ...toolMemo.pen }),
      onChange: () => {
        hideUndoPill()
        markDirty()
        syncToolbarUI()
      },
      onHistoryChange: () => syncToolbarUI(),
      onDrawStateChange: () => {},
      allowSwipePage: false,
      fixedViewport: true
    })
  }

  async function ensureLoaded () {
    if (loaded) return
    if (loadingPromise) return loadingPromise
    loadingPromise = (async () => {
      try {
        const data = await window.solace.readScratch()
        if (data?.notice) window.toast?.(data.notice, 5000)
        if (data && Array.isArray(data.strokes) && data.strokes.length) {
          if (data.bg) {
            curBg = normalizeBg(data.bg)
            surface?.setBg(curBg)
          }
          if (data.size) {
            curSize = data.size
            surface?.setSize(curSize)
          }
          // 仅在用户尚未抢先落笔时回灌盘上草稿，避免覆盖新写的内容
          if (!dirty && surface && !surface.getPage().length) {
            surface.setPage(data.strokes, { resetHistory: true })
          }
        }
        loaded = true
      } catch (err) {
        window.toast?.(`读取草稿失败：${err?.message || err}`)
      } finally {
        loadingPromise = null
        syncToolbarUI()
      }
    })()
    return loadingPromise
  }

  function applyHeightRatio (ratio) {
    if (!panel) return
    const px = Math.max(120, Math.round((window.innerHeight || 800) * ratio))
    panel.style.height = px + 'px'
    surface?.resize()
  }

  function openScratch (ratio = DEFAULT_RATIO) {
    ensureDom()
    panel.classList.remove('scratch-dragging')
    panel.hidden = false
    open = true
    curRatio = ratio
    document.body.classList.add('scratch-open')
    syncTabVisibility()

    // 打开时沿用当前手写标注钢笔色与粗细，并适配当前草稿纸明暗
    const inkPen = window.__inkPenState?.()
    if (inkPen) {
      toolMemo.pen.color = adaptPenColorForPaper(inkPen.color, curBg.paper)
      toolMemo.pen.width = PEN_WIDTHS.includes(inkPen.width) ? inkPen.width : toolMemo.pen.width
      saveToolState()
    }

    ensureSurface()
    applyHeightRatio(curRatio)
    syncToolbarUI()
    ensureLoaded()
  }

  function closeScratch ({ skipFlush = false } = {}) {
    if (!panel) return
    closePops()
    hideUndoPill()
    panel.classList.remove('scratch-dragging')
    panel.hidden = true
    open = false
    document.body.classList.remove('scratch-open')
    syncTabVisibility()
    if (!skipFlush) flushSave()
  }

  function markDirty () {
    dirty = true
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => flushSave(), 1500)
  }

  async function flushSave () {
    clearTimeout(saveTimer)
    saveTimer = 0
    if (!dirty || !surface) return
    const strokes = surface.getPage()
    dirty = false
    try {
      if (!strokes.length) {
        await window.solace.clearScratch()
      } else {
        await window.solace.writeScratch({ bg: curBg, size: curSize, strokes })
      }
    } catch (err) {
      dirty = true
      const now = Date.now()
      if (now - failToastAt > 4000) {
        failToastAt = now
        window.toast?.(`草稿保存失败：${err?.message || err}`)
      }
    }
  }

  async function saveAsBoard () {
    if (!surface) return
    const strokes = surface.getPage()
    if (!strokes.length) return
    const docTitle = document.getElementById('previewTitle')?.textContent || ''
    const page = curPage || Number(document.getElementById('pageJump')?.value) || 1
    const docId = curDocId || window.currentPreviewId || ''
    const title = formatScratchTitle(docTitle, page)
    const origin = docId ? { docId, docTitle, page } : undefined
    try {
      const created = await window.solace.createBoard({
        title,
        bg: curBg,
        size: curSize,
        origin,
        pages: [{ strokes }]
      })
      try {
        const thumbUrl = surface.renderThumbnail(320)
        await window.solace.setBoardThumb(created.id, thumbUrl)
      } catch { /* 缩略图失败不影响保存 */ }
      await window.solace.clearScratch()
      dirty = false
      clearTimeout(saveTimer)
      saveTimer = 0
      surface.setPage([], { resetHistory: true })
      window.dispatchEvent(new CustomEvent('solace-boards-changed', { detail: { id: created.id } }))
      window.toast?.(`已存为画板《${created.title}》`)
      closeScratch({ skipFlush: true })
    } catch (err) {
      window.toast?.(`保存画板失败：${err?.message || err}`)
    }
  }

  /* ---- 把手下拉与轻点 ---- */
  function wireTabGestures () {
    tab.addEventListener('pointerdown', (e) => {
      if (!window.inkActive || open || document.body.classList.contains('ink-zooming')) return
      if (tabDrag) return
      e.preventDefault()
      e.stopPropagation()
      try { tab.setPointerCapture?.(e.pointerId) } catch { /* 忽略 */ }
      tabDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now(), dragging: false, lastY: e.clientY, lastT: performance.now() }
    })

    tab.addEventListener('pointermove', (e) => {
      if (!tabDrag || e.pointerId !== tabDrag.id) return
      const dy = e.clientY - tabDrag.y
      if (!tabDrag.dragging && dy >= OPEN_DRAG_THRESHOLD_PX) {
        tabDrag.dragging = true
        ensureSurface()
        panel.classList.add('scratch-dragging')
        panel.hidden = false
        syncTabVisibility()
        ensureLoaded()
      }
      if (tabDrag.dragging) {
        panel.style.height = Math.max(80, Math.round(e.clientY)) + 'px'
        surface?.resize()
        tabDrag.velY = (e.clientY - tabDrag.lastY) / Math.max(16, performance.now() - tabDrag.lastT)
        tabDrag.lastY = e.clientY
        tabDrag.lastT = performance.now()
      }
    })

    const endTab = (e, canceled) => {
      if (!tabDrag || e.pointerId !== tabDrag.id) return
      const d = tabDrag
      tabDrag = null
      panel.classList.remove('scratch-dragging')
      const dy = e.clientY - d.y
      const dist = Math.hypot(e.clientX - d.x, dy)
      if (!d.dragging) {
        if (!canceled && Date.now() - d.t < 320 && dist < 12) openScratch(DEFAULT_RATIO)
        syncTabVisibility()
        return
      }
      const ratio = (e.clientY || 0) / Math.max(1, window.innerHeight || 800)
      if (!canceled && shouldOpenFromPull(dy, ratio)) {
        const snapped = snapScratchRatio(ratio, d.velY || 0)
        openScratch(snapped > 0 ? snapped : 0.4)
      } else {
        panel.hidden = true
        syncTabVisibility()
      }
    }

    tab.addEventListener('pointerup', (e) => endTab(e, false))
    tab.addEventListener('pointercancel', (e) => endTab(e, true))
    tab.addEventListener('lostpointercapture', (e) => endTab(e, true))
  }

  /* ---- 抽屉底缘拖条调整停靠档 ---- */
  function wireGripGestures () {
    const grip = panel.querySelector('.scratch-grip')
    grip.addEventListener('pointerdown', (e) => {
      if (!open) return
      e.preventDefault()
      e.stopPropagation()
      try { grip.setPointerCapture?.(e.pointerId) } catch { /* 忽略 */ }
      gripDrag = { id: e.pointerId, lastY: e.clientY, lastT: performance.now(), velY: 0 }
      panel.classList.add('scratch-dragging')
    })

    grip.addEventListener('pointermove', (e) => {
      if (!gripDrag || e.pointerId !== gripDrag.id) return
      e.preventDefault()
      const vh = Math.max(1, window.innerHeight || 800)
      const h = Math.max(60, Math.min(Math.round(vh * 0.94), Math.round(e.clientY)))
      panel.style.height = h + 'px'
      surface?.resize()
      const now = performance.now()
      gripDrag.velY = (e.clientY - gripDrag.lastY) / Math.max(16, now - gripDrag.lastT)
      gripDrag.lastY = e.clientY
      gripDrag.lastT = now
    })

    const endGrip = (e) => {
      if (!gripDrag || e.pointerId !== gripDrag.id) return
      const g = gripDrag
      gripDrag = null
      panel.classList.remove('scratch-dragging')
      const vh = Math.max(1, window.innerHeight || 800)
      const ratio = (e.clientY || 0) / vh
      const snapped = snapScratchRatio(ratio, g.velY)
      if (snapped === 0) closeScratch()
      else {
        curRatio = snapped
        applyHeightRatio(curRatio)
      }
    }

    grip.addEventListener('pointerup', endGrip)
    grip.addEventListener('pointercancel', endGrip)
    grip.addEventListener('lostpointercapture', endGrip)
  }

  /* ---- 生命周期与跨模块仲裁 ---- */
  window.__scratchClose = () => {
    if (!open) return false
    closeScratch()
    return true
  }

  window.addEventListener('solace-ink-layout', (e) => {
    const d = e.detail
    if (!d) return
    if (d.docId) curDocId = d.docId
    if (d.page != null) curPage = Number(d.page) || 1
  })

  window.addEventListener('solace-ink-close', () => {
    if (open) closeScratch()
    else syncTabVisibility()
  })

  const onFlush = () => flushSave()
  window.addEventListener('solace-board-flush', onFlush)
  window.addEventListener('solace-ink-flush', onFlush)
  const syncViewportLayout = () => {
    if (!open) return
    if (surface && !surface.getPage().length) {
      const nextSize = scratchSheetSize(window.innerWidth, window.innerHeight)
      if (nextSize.w !== curSize.w || nextSize.h !== curSize.h) {
        curSize = nextSize
        surface.setSize(curSize)
      }
    }
    applyHeightRatio(curRatio)
  }
  const handleViewportChange = () => {
    if (!open) return
    syncViewportLayout()
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => syncViewportLayout())
    }
  }
  window.addEventListener('resize', handleViewportChange)
  window.addEventListener('orientationchange', handleViewportChange)

  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(() => {
      if (window.inkActive) ensureDom()
      if (!window.inkActive && open) closeScratch()
      syncTabVisibility()
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] })
  }

  if (window.inkActive) {
    ensureDom()
    syncTabVisibility()
  }
}
