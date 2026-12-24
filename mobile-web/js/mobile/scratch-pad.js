// 阅读态下拉临时草稿（F2）：与 PDF 手写标注解耦，阅读预览打开期间（含沉浸式阅读与标注态）均可随时呼出。
// 支持双指下滑直呼（阅读态）及顶栏/顶部安全区微光把手 #scratchTab 轻点/下拉/快甩，
// 抽屉高度 22%~94% 自由拖拽（40%/60%/90% 三档轻磁吸，上推收起）、一键清空（5s 可撤销）与保存为独立画板。
import { createSketchSurface } from './sketch-surface.js'
import { mountTouchModeControl, clampToolWidth, isValidToolWidth, toolbarWidthBarPx, mountStrokeSliders, placeWritingPanel } from './stroke-input.mjs'
import {
  BG_PATTERNS, BG_PATTERN_LABELS, BG_PAPER_IDS, BG_PAPERS,
  normalizeBg, paperPalette, adaptPenColorForPaper
} from './sketch-bg.mjs'
import {
  DEFAULT_RATIO, MIN_OPEN_RATIO, OPEN_DRAG_THRESHOLD_PX,
  clampScratchRatio, magneticSnapRatio, isMagnetHit, shouldOpenFromPull, shouldOpenFromTwoFingerSwipe, snapScratchRatio, scratchSheetSize,
  defaultScratchPaper, formatScratchTitle
} from './scratch-core.mjs'

const BG_KEY = 'solace.scratch.bg'
const TOOL_KEY = 'solace.scratch.tools'
const RATIO_KEY_PREFIX = 'solace.scratch.ratio.'
const PEN_WIDTHS = [1.8, 2.8, 4.2]
const ERASER_SIZES = [4, 8, 14, 22]

function ratioKey () {
  return RATIO_KEY_PREFIX + ((window.innerWidth || 0) <= (window.innerHeight || 0) ? 'portrait' : 'landscape')
}

function readSavedRatio () {
  try {
    const raw = Number(localStorage.getItem(ratioKey()))
    if (Number.isFinite(raw) && raw >= MIN_OPEN_RATIO) return clampScratchRatio(raw)
  } catch { /* 忽略 */ }
  return DEFAULT_RATIO
}

function saveRatio (r) {
  try { localStorage.setItem(ratioKey(), String(clampScratchRatio(r))) } catch { /* 忽略 */ }
}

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
  pen: { color: '#212529', width: 2.8 },
  eraser: { r: 14 }
}
const LEGACY_PEN_WIDTH_MAP = { 1.5: 1.8, 2.5: 2.8, 4: 4.2 }
try {
  const raw = JSON.parse(localStorage.getItem(TOOL_KEY) || '{}')
  if (raw.tool === 'pen' || raw.tool === 'eraser') toolMemo.tool = raw.tool
  if (raw.pen && typeof raw.pen.color === 'string') {
    const w = LEGACY_PEN_WIDTH_MAP[raw.pen.width] ?? raw.pen.width
    if (isValidToolWidth('pen', w)) toolMemo.pen = { color: raw.pen.color, width: clampToolWidth('pen', w) }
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
  let curRatio = readSavedRatio()
  let lastOrient = (window.innerWidth || 0) <= (window.innerHeight || 0)
  let curBg = readSavedBg()
  let curSize = scratchSheetSize(window.innerWidth, window.innerHeight)

  let loaded = false
  let loadingPromise = null
  let dirty = false
  let writing = 0 // 在途写盘数：期间 dirty 已清但数据尚未落盘，不得据此销毁书写面
  let surfaceSeq = 0 // 书写面实例代数：销毁 +1，在途读盘的结果只属于发起时的实例
  let releasePending = false // 仅退出阅读（solace-ink-close）后允许释放显存；阅读中收起保留书写面与撤销栈
  let editSeq = 0
  let savingBoard = false
  let saveTimer = 0
  let undoTimer = 0
  let failToastAt = 0
  let writeFailCount = 0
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
    tab.innerHTML = '<span class="scratch-tab-pill" aria-hidden="true"></span>'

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

    // 隔离草稿抽屉内的落指与移动事件，防止触发底层 PDF 翻页或墨迹层；
    // 抬手/取消保留向 window 冒泡，确保 sketch-surface/mobile/immersive 的 window 兜底指针回收必达
    for (const ev of ['pointerdown', 'pointermove', 'touchstart', 'touchmove']) {
      panel.addEventListener(ev, (e) => e.stopPropagation(), { passive: false })
    }

    wireTabGestures()
    wireGripGestures()
    wireToolbar()
  }

  function previewOpen () {
    return !!(overlay && !overlay.hidden)
  }

  function canShowTab () {
    if (!previewOpen() || open || tabDrag?.dragging) return false
    if (document.body.classList.contains('ink-zooming')) return false
    if (document.body.classList.contains('dial-open')) return false
    if (document.body.classList.contains('tools-open')) return false
    if (window.linkSelecting) return false
    const toc = document.getElementById('tocPanel')
    const notes = document.getElementById('notesPanel')
    if (toc && !toc.hidden) return false
    if (notes && !notes.hidden) return false
    return true
  }

  function syncTabVisibility () {
    if (!tab) return
    tab.hidden = !canShowTab()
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
      wl.style.height = toolbarWidthBarPx('pen', toolMemo.pen.width) + 'px'
    }

    const hasStrokes = !!(surface && surface.getPage().length)
    panel.querySelector('#btnScratchUndo').disabled = !(surface && surface.canUndo())
    panel.querySelector('#btnScratchRedo').disabled = !(surface && surface.canRedo())
    panel.querySelector('#btnScratchSave').disabled = savingBoard || !hasStrokes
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
    ws.classList.add('ink-pop-panel')
    const presetRow = document.createElement('div')
    presetRow.className = 'ink-width-presets'
    const isEraser = toolMemo.tool === 'eraser'
    const list = isEraser ? ERASER_SIZES : PEN_WIDTHS
    const cur = isEraser ? toolMemo.eraser.r : toolMemo.pen.width
    const presetBtns = []
    list.forEach((w, i) => {
      const b = document.createElement('button')
      b.className = 'ink-width' + (Math.abs(w - cur) < 0.05 ? ' on' : '')
      b.dataset.width = String(w)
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
      presetBtns.push(b)
      presetRow.appendChild(b)
    })
    ws.appendChild(presetRow)
    const storage = typeof localStorage !== 'undefined' ? localStorage : null
    if (!isEraser) {
      mountStrokeSliders(ws, document, {
        tool: 'pen',
        color: toolMemo.pen.color,
        width: toolMemo.pen.width,
        presetButtons: presetBtns,
        storage,
        onWidthInput (nextW) {
          toolMemo.pen.width = nextW
          saveToolState()
          syncToolbarUI()
        }
      })
    }
    mountTouchModeControl(ws, document, storage)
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
        editSeq++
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
      if (willOpen) {
        buildWidthPop()
        el.hidden = false
        placeWritingPanel(el, window)
      }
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
        editSeq++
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
    const seqAtStart = surfaceSeq
    const loadSeqAtStart = editSeq
    loadingPromise = (async () => {
      try {
        const data = await window.solace.readScratch()
        if (data?.notice) window.toast?.(data.notice, 5000)
        // 读盘期间书写面已被销毁（关预览）或重建（关后重开）：结果属于旧实例，
        // 丢弃且不得置 loaded——置了的话新面不再读盘，之后落笔会用「只有新笔」
        // 的内容覆盖盘上旧草稿（第六轮审查 P2）。已重建的新实例由 finally 补读
        if (seqAtStart !== surfaceSeq) return
        // 仅在用户尚未抢先落笔或修改背景时回灌盘上草稿（bg/size/strokes 整体保护）
        if (
          data && Array.isArray(data.strokes) && data.strokes.length &&
          !dirty && editSeq === loadSeqAtStart && surface && !surface.getPage().length
        ) {
          if (data.bg) {
            curBg = normalizeBg(data.bg)
            surface.setBg(curBg)
          }
          if (data.size) {
            curSize = data.size
            surface.setSize(curSize)
          }
          surface.setPage(data.strokes, { resetHistory: true })
        }
        loaded = true
      } catch (err) {
        if (seqAtStart === surfaceSeq) window.toast?.(`读取草稿失败：${err?.message || err}`)
      } finally {
        loadingPromise = null
        syncToolbarUI()
        // 过期结果作废后，若期间已重建新书写面，为它补一次读盘
        if (seqAtStart !== surfaceSeq && surface && !loaded) ensureLoaded()
      }
    })()
    return loadingPromise
  }

  function resyncEmptySheet () {
    if (!surface || surface.getPage().length) return
    const nextSize = scratchSheetSize(window.innerWidth, window.innerHeight)
    if (nextSize.w !== curSize.w || nextSize.h !== curSize.h) {
      curSize = nextSize
      surface.setSize(curSize)
    }
  }

  function applyHeightRatio (ratio) {
    if (!panel) return
    const px = Math.max(120, Math.round((window.innerHeight || 800) * ratio))
    panel.style.height = px + 'px'
    surface?.resize()
  }

  function openScratch (ratio = readSavedRatio()) {
    ensureDom()
    releasePending = false
    window.__toolsClose?.()
    window.__dialClose?.()
    panel.classList.remove('scratch-dragging')
    panel.hidden = false
    open = true
    curRatio = clampScratchRatio(ratio)
    saveRatio(curRatio)
    lastOrient = (window.innerWidth || 0) <= (window.innerHeight || 0)
    document.body.classList.add('scratch-open')
    syncTabVisibility()

    // 仅在处于 PDF 手写标注态时继承当前标注钢笔色与粗细；普通/沉浸阅读态沿用小画板自身记忆
    if (window.inkActive) {
      const inkPen = window.__inkPenState?.()
      if (inkPen) {
        toolMemo.pen.color = adaptPenColorForPaper(inkPen.color, curBg.paper)
        toolMemo.pen.width = PEN_WIDTHS.includes(inkPen.width) ? inkPen.width : toolMemo.pen.width
        saveToolState()
      }
    } else {
      const adapted = adaptPenColorForPaper(toolMemo.pen.color, curBg.paper)
      if (adapted !== toolMemo.pen.color) {
        toolMemo.pen.color = adapted
        saveToolState()
      }
    }

    ensureSurface()
    resyncEmptySheet() // 收起期间可能旋过屏：空白草稿按当前视口重算画幅，避免沿用旧方向的扁/窄画纸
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
    // 保存为画板进行中由 saveAsBoard 自己收尾（防止防抖写把刚归档清空的旧笔迹写回）
    if (savingBoard) return
    // 读盘完成前绝不写盘/清盘：慢读在途先等它结算；读失败（EIO / 未来版本文件）则保留磁盘原文件，
    // 否则会把未读出的旧草稿覆写或删除
    if (!loaded) {
      await ensureLoaded()
      if (!loaded) {
        const now = Date.now()
        if (now - failToastAt > 4000) {
          failToastAt = now
          window.toast?.('原草稿尚未成功读出，暂不保存以免覆盖旧草稿（再次打开将重试）')
        }
        return
      }
      if (!dirty || savingBoard) return
    }
    const strokes = surface.getPage()
    dirty = false
    // 写盘在途期间不得销毁书写面（第六轮审查 P2）：此刻 dirty 已清但数据尚未
    // 落盘，若关预览据 dirty=false 销毁实例，写失败后的退避重试会因 surface
    // 为空直接返回——草稿只存在于已销毁实例的闭包里，静默丢失
    writing++
    let saved = false
    try {
      if (!strokes.length) {
        await window.solace.clearScratch()
      } else {
        await window.solace.writeScratch({ bg: curBg, size: curSize, strokes })
      }
      writeFailCount = 0
      saved = true
    } catch (err) {
      dirty = true
      const now = Date.now()
      if (now - failToastAt > 4000) {
        failToastAt = now
        window.toast?.(`草稿保存失败：${err?.message || err}`)
      }
      // 写失败退避重试（3s→6s→12s→15s 封顶），避免 dirty 卡住而永不再落盘
      if (!saveTimer) {
        const delay = Math.min(15000, 3000 * 2 ** Math.min(writeFailCount, 3))
        writeFailCount++
        saveTimer = setTimeout(() => flushSave(), delay)
      }
    } finally {
      writing--
    }
    // 关预览时写失败被暂时跳过的显存释放，在重试成功这里补上
    if (saved) maybeReleaseSurface()
  }

  // 退出阅读后释放 3~4 张全屏高分画布显存（R5-36）。仅在 solace-ink-close 置位
  // releasePending 后才销毁，避免阅读中临时收起草稿时误销毁书写面、丢掉撤销栈。
  // 关预览那一刻与之后的写失败重试成功共用
  function maybeReleaseSurface () {
    if (!releasePending || dirty || writing || open || savingBoard || !surface) return
    releasePending = false
    surface.destroy?.()
    surface = null
    loaded = false
    surfaceSeq++
  }

  async function saveAsBoard () {
    if (savingBoard || !surface) return
    // 归档后会 clearScratch：原草稿未读出时不能清盘（会抹掉磁盘上未读出的旧草稿）
    if (!loaded) {
      await ensureLoaded()
      if (!loaded) { window.toast?.('原草稿尚未成功读出，暂不能存为画板'); return }
    }
    clearTimeout(saveTimer)
    saveTimer = 0
    const snapSeq = editSeq
    const strokes = surface.getPage()
    if (!strokes.length) return
    const saveBg = { ...curBg }
    const saveSize = { ...curSize }
    const docTitle = document.getElementById('previewTitle')?.textContent || ''
    const page = curPage || Number(document.getElementById('pageJump')?.value) || 1
    const docId = curDocId || window.currentPreviewId || ''
    const title = formatScratchTitle(docTitle, page)
    const origin = docId ? { docId, docTitle, page } : undefined
    savingBoard = true
    syncToolbarUI()
    try {
      const created = await window.solace.createBoard({
        title,
        bg: saveBg,
        size: saveSize,
        origin,
        pages: [{ strokes }]
      })
      try {
        const thumbUrl = surface.renderThumbnail(320, { strokes, size: saveSize, bg: saveBg })
        await window.solace.setBoardThumb(created.id, thumbUrl)
      } catch { /* 缩略图失败不影响保存 */ }
      window.dispatchEvent(new CustomEvent('solace-boards-changed', { detail: { id: created.id } }))

      if (editSeq === snapSeq) {
        await window.solace.clearScratch()
      }
      if (editSeq === snapSeq) {
        dirty = false
        clearTimeout(saveTimer)
        saveTimer = 0
        surface.setPage([], { resetHistory: true })
        window.toast?.(`已存为画板《${created.title}》`)
        closeScratch({ skipFlush: true })
      } else {
        // 保存或清盘期间用户继续书写或修改了草稿：绝不清空新增笔迹，也不强关抽屉
        const curStrokes = surface.getPage()
        if (curStrokes.length > strokes.length && strokes.every((s, i) => curStrokes[i] === s)) {
          surface.setPage(curStrokes.slice(strokes.length), { resetHistory: true })
        }
        markDirty()
        window.toast?.(`已存为画板《${created.title}》，保存期间的新笔迹已保留在草稿中`)
      }
    } catch (err) {
      window.toast?.(`保存画板失败：${err?.message || err}`)
    } finally {
      savingBoard = false
      syncToolbarUI()
      if (dirty) markDirty() // 保存期间被暂缓的防抖写补排
    }
  }

  /* ---- 把手下拉与轻点 ---- */
  function wireTabGestures () {
    tab.addEventListener('pointerdown', (e) => {
      if (!canShowTab()) return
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
        releasePending = false
        ensureSurface()
        resyncEmptySheet()
        panel.classList.add('scratch-dragging')
        panel.hidden = false
        syncTabVisibility()
        ensureLoaded()
      }
      if (tabDrag.dragging) {
        panel.style.height = Math.max(80, Math.round(e.clientY)) + 'px'
        surface?.resize()
      }
      // 速度每一步都记：没过 24px 跟手门槛的短甩（12–23px），松手时全凭它判定
      tabDrag.velY = (e.clientY - tabDrag.lastY) / Math.max(16, performance.now() - tabDrag.lastT)
      tabDrag.lastY = e.clientY
      tabDrag.lastT = performance.now()
    })

    const endTab = (e, canceled) => {
      if (!tabDrag || e.pointerId !== tabDrag.id) return
      const d = tabDrag
      tabDrag = null
      panel.classList.remove('scratch-dragging')
      const dy = e.clientY - d.y
      const dist = Math.hypot(e.clientX - d.x, dy)
      // 轻点（未曾进入 ≥24px 跟手拖动）：展开到上次的高度；拉出后又推回起点附近则视为反悔取消
      if (!d.dragging && !canceled && Date.now() - d.t < 320 && dist < 12) {
        openScratch()
        syncTabVisibility()
        return
      }
      const ratio = (e.clientY || 0) / Math.max(1, window.innerHeight || 800)
      // 甩得快慢只看松手前 100ms 内的末次移动：按住停顿后再抬手不算甩
      const velY = performance.now() - d.lastT <= 100 ? d.velY || 0 : 0
      // 跟手拉出 ≥24px，或没到门槛但甩得够快（≥12px）：按松手位置展开，否则收回
      if (!canceled && shouldOpenFromPull(dy, ratio, velY)) {
        const target = ratio < MIN_OPEN_RATIO ? MIN_OPEN_RATIO : magneticSnapRatio(ratio)
        if (isMagnetHit(ratio, target)) {
          try { navigator.vibrate?.(6) } catch { /* 忽略 */ }
        }
        openScratch(target)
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
      closePops()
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

    const endGrip = (e, canceled) => {
      if (!gripDrag || e.pointerId !== gripDrag.id) return
      const g = gripDrag
      gripDrag = null
      panel.classList.remove('scratch-dragging')
      // 被系统取消（来电、分屏、系统手势）或抓取丢失：不算松手，退回拖动前的高度。
      // 取消事件带的坐标不是用户停手的位置，照它停靠会在低处被误判成收起
      if (canceled) { applyHeightRatio(curRatio); return }
      const vh = Math.max(1, window.innerHeight || 800)
      const ratio = (e.clientY || 0) / vh
      // 与把手同口径：松手前停顿超过 100ms 不再沿用旧速度（避免快拖到低处停稳再松手被误判成上甩收起）
      const velY = performance.now() - g.lastT <= 100 ? g.velY || 0 : 0
      const snapped = snapScratchRatio(ratio, velY)
      if (snapped === 0) closeScratch()
      else {
        if (isMagnetHit(ratio, snapped)) {
          try { navigator.vibrate?.(6) } catch { /* 忽略 */ }
        }
        curRatio = snapped
        saveRatio(curRatio)
        applyHeightRatio(curRatio)
      }
    }

    grip.addEventListener('pointerup', (e) => endGrip(e, false))
    grip.addEventListener('pointercancel', (e) => endGrip(e, true))
    grip.addEventListener('lostpointercapture', (e) => endGrip(e, true))
  }

  /* ---- 沉浸/普通阅读态双指下滑直呼小画板（零冲突：画笔态仍归 PDF 缩放平移） ---- */
  const previewBody = document.getElementById('previewBody')
  let twoFinger = null
  if (previewBody) {
    const canTwoFingerOpen = () => {
      if (!canShowTab() || window.inkActive) return false
      if (document.querySelector?.('dialog[open]')) return false
      return true
    }
    previewBody.addEventListener('touchstart', (e) => {
      if (!e.touches || e.touches.length !== 2 || !canTwoFingerOpen()) {
        twoFinger = null
        return
      }
      // 阅读态双指无其它用途（捏合缩放仅标注态）：落指即拦下原生纵向滚动，
      // 否则 48px 判定前正文已被 pan-y 滚走，后续 touchmove 也变成不可取消
      if (e.cancelable) e.preventDefault()
      const a = e.touches[0], b = e.touches[1]
      twoFinger = {
        x0: (a.clientX + b.clientX) / 2,
        y0: (a.clientY + b.clientY) / 2,
        d0: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        triggered: false
      }
    }, { passive: false })
    previewBody.addEventListener('touchmove', (e) => {
      if (!twoFinger) return
      if (!e.touches || e.touches.length !== 2 || !canTwoFingerOpen()) {
        twoFinger = null
        return
      }
      const a = e.touches[0], b = e.touches[1]
      const mx = (a.clientX + b.clientX) / 2
      const my = (a.clientY + b.clientY) / 2
      const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
      const dy = my - twoFinger.y0
      const dx = mx - twoFinger.x0
      if (!twoFinger.triggered && shouldOpenFromTwoFingerSwipe(dy, dx, dist - twoFinger.d0)) {
        twoFinger.triggered = true
        if (e.cancelable) e.preventDefault()
        openScratch()
      }
    }, { passive: false })
    const clearTwoFinger = () => { twoFinger = null }
    previewBody.addEventListener('touchend', clearTwoFinger, { passive: true })
    previewBody.addEventListener('touchcancel', clearTwoFinger, { passive: true })
  }

  /* ---- 生命周期与跨模块仲裁 ---- */
  window.__scratchOpen = () => {
    if (!previewOpen() || open) return false
    // 从圆环盘唤出小画板时，主动让出目录/笔记侧栏，避免被侧栏挡住
    const toc = document.getElementById('tocPanel')
    if (toc && !toc.hidden) toc.hidden = true
    const notes = document.getElementById('notesPanel')
    if (notes && !notes.hidden) document.getElementById('btnNotes')?.click()
    openScratch()
    return true
  }
  window.__scratchClose = () => {
    if (!open) return false
    closeScratch()
    return true
  }

  window.addEventListener('solace-ink-layout', (e) => {
    const d = e.detail
    if (!d) return
    releasePending = false
    if (d.docId) curDocId = d.docId
    if (d.page != null) curPage = Number(d.page) || 1
    if (previewOpen()) {
      ensureDom()
      syncTabVisibility()
    }
  })

  window.addEventListener('solace-ink-close', () => {
    twoFinger = null
    releasePending = true
    // 把手半拉（panel 已显示但 open=false）时关预览：复位拖拽态与半截抽屉，防重开残留
    tabDrag = null
    gripDrag = null
    if (open) closeScratch()
    else {
      if (panel) {
        panel.classList.remove('scratch-dragging')
        panel.hidden = true
      }
      syncTabVisibility()
    }
    // 退出阅读后释放 3~4 张全屏高分画布显存（R5-36）：草稿落盘后销毁画面，下次打开重建并重新读盘。
    // 判据并入 maybeReleaseSurface——写盘在途时不得销毁（见 flushSave 注释）
    flushSave().then(() => maybeReleaseSurface())
  })

  const onFlush = () => flushSave()
  window.addEventListener('solace-board-flush', onFlush)
  window.addEventListener('solace-ink-flush', onFlush)
  const syncViewportLayout = () => {
    if (!open) return
    const orient = (window.innerWidth || 0) <= (window.innerHeight || 0)
    if (orient !== lastOrient) {
      lastOrient = orient
      curRatio = readSavedRatio()
    }
    resyncEmptySheet()
    applyHeightRatio(curRatio)
  }
  const handleViewportChange = () => {
    if (!open) return
    closePops()
    syncViewportLayout()
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => syncViewportLayout())
    }
  }
  window.addEventListener('resize', handleViewportChange)
  window.addEventListener('orientationchange', handleViewportChange)

  if (typeof MutationObserver !== 'undefined') {
    const onStateMut = () => {
      if (previewOpen()) ensureDom()
      else if (open) closeScratch()
      syncTabVisibility()
    }
    const obs = new MutationObserver(onStateMut)
    obs.observe(document.body, { attributes: true, attributeFilter: ['class'] })
    obs.observe(overlay, { attributes: true, attributeFilter: ['hidden'] })
    for (const id of ['tocPanel', 'notesPanel']) {
      const p = document.getElementById(id)
      if (p) obs.observe(p, { attributes: true, attributeFilter: ['hidden'] })
    }
  }

  if (previewOpen()) {
    ensureDom()
    syncTabVisibility()
  }
}
