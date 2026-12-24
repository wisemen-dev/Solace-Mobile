// 空白画板编辑器（F1）：全屏 <dialog>，复用 createSketchSurface，支持多页、
// 换背景、横竖版（空白单页）、自动保存与缩略图生成。
import { askChoice, askConfirm, askText } from '../dialog.js'
import { createSketchSurface } from './sketch-surface.js'
import { mountTouchModeControl, clampToolWidth, isValidToolWidth, toolbarWidthBarPx, mountStrokeSliders, placeWritingPanel } from './stroke-input.mjs'
import { promptBoardRename } from './board-title.mjs'
import { isPointNearRect } from './sketch-zoom.mjs'
import {
  BG_PATTERNS, BG_PATTERN_LABELS, BG_PAPER_IDS, BG_PAPERS, BG_SPACINGS,
  normalizeBg, paperPalette, adaptPenColorForPaper
} from './sketch-bg.mjs'

const TOOL_STATE_KEY = 'solace.board.tools'
const HL_COLORS = ['#fff00a', '#ff6b6b', '#51cf66', '#4dabf7', '#b197fc']
const TOOL_CFG = {
  pen: { widths: [1.8, 2.8, 4.2] },
  hl: { colors: HL_COLORS, widths: [8, 12, 18] },
  eraser: { colors: [], sizes: [4, 8, 14, 22] }
}
const LEGACY_PEN_WIDTH_MAP = { 1.5: 1.8, 2.5: 2.8, 4: 4.2 }

const toolMemo = {
  tool: 'pen',
  pen: { color: '#212529', width: 2.8 },
  hl: { color: '#fff00a', width: 12 },
  eraser: { r: 14 }
}
try {
  const raw = JSON.parse(localStorage.getItem(TOOL_STATE_KEY) || '{}')
  if (TOOL_CFG[raw.tool]) toolMemo.tool = raw.tool
  if (raw.pen && typeof raw.pen.color === 'string') {
    const w = LEGACY_PEN_WIDTH_MAP[raw.pen.width] ?? raw.pen.width
    if (isValidToolWidth('pen', w)) toolMemo.pen = { color: raw.pen.color, width: clampToolWidth('pen', w) }
  }
  if (raw.hl && HL_COLORS.includes(raw.hl.color) && isValidToolWidth('hl', raw.hl.width)) {
    toolMemo.hl = { color: raw.hl.color, width: clampToolWidth('hl', raw.hl.width) }
  }
  if (raw.eraser && TOOL_CFG.eraser.sizes.includes(raw.eraser.r)) {
    toolMemo.eraser = { r: raw.eraser.r }
  }
} catch { /* 存值损坏回默认 */ }

function saveToolState () {
  try { localStorage.setItem(TOOL_STATE_KEY, JSON.stringify(toolMemo)) } catch { /* 忽略 */ }
}

const TOOLBAR_RESTORE_DELAY_MS = 950

let dlg = null
let surface = null
let board = null
let pageIdx = 0
let histories = [] // 每页独立的撤销/重做栈 [{ undo, redo }]
let dirty = false
let thumbDirty = false
let actionModalOpen = false
let saveTimer = 0
let saveFailCount = 0
let pendingWrite = null
let failToastAt = 0
let fadeTimer = 0
let toolbarCollapsed = false
let toolbarFaded = false
let activeBarRect = null
let resizeRaf = 0
let orientTimer = 0
let stageResizeObs = null
let lastZoomLabel = ''
let lastViewState = null
let opening = false
let closing = false
let onClosedCb = null

const icon = paths => `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
const TOOL_ICONS = {
  pen: icon('<path d="M13.2 3.4l3.4 3.4L7.4 16H4v-3.4z"/><path d="M11.4 5.2l3.4 3.4"/>'),
  hl: icon('<path d="M12.3 2.8l4.9 4.9-6 6-4.9-4.9z"/><path d="M6.3 8.8l-1.9 3.9 2.9 2.9 3.9-1.9"/><path d="M3.6 17.6h8.8"/>'),
  eraser: icon('<rect x="5.6" y="6.9" width="8.8" height="6.2" rx="1.5" transform="rotate(-45 9.3 9.3)"/><path d="M7.1 6.9v6.2" transform="rotate(-45 9.3 9.3)"/><path d="M3.4 16.6h13.2"/>')
}

function ensureDlg () {
  if (dlg) return
  const wrap = document.createElement('div')
  wrap.innerHTML = `
    <dialog id="boardEditorDialog" class="dialog board-editor-dialog" data-cancel-guard>
      <header class="board-head">
        <button id="btnBoardBack" class="btn-ghost" title="返回画板库" aria-label="返回">←</button>
        <button id="boardEdTitle" class="board-title-btn" title="点按重命名"></button>
        <span class="board-head-spacer"></span>
        <button id="btnBoardZoom" class="btn-ghost board-zoom-btn" title="双指缩放或拖拽，点按恢复适应屏幕">100%</button>
        <div class="board-pop-anchor">
          <button id="btnBoardBg" class="btn-ghost" title="画板背景">背景</button>
          <div id="boardBgPop" class="board-pop board-bg-pop" hidden></div>
        </div>
        <div class="board-page-nav">
          <button id="btnBoardPrevPage" class="btn-ghost" title="上一页" aria-label="上一页">‹</button>
          <span id="boardPageInd" class="board-page-ind">1 / 1</span>
          <button id="btnBoardNextPage" class="btn-ghost" title="下一页" aria-label="下一页">›</button>
        </div>
        <button id="btnBoardAddPage" class="btn-ghost" title="新建一页">＋页</button>
        <div class="board-pop-anchor">
          <button id="btnBoardMore" class="btn-ghost" title="页面管理" aria-label="更多">⋯</button>
          <div id="boardMorePop" class="board-pop board-more-pop" hidden>
            <button id="btnBoardDelPage" class="btn-ghost" type="button">删除本页</button>
            <button id="btnBoardMoveUp" class="btn-ghost" type="button">前移本页</button>
            <button id="btnBoardMoveDown" class="btn-ghost" type="button">后移本页</button>
            <button id="btnBoardFlipSize" class="btn-ghost" type="button">切换横竖版</button>
          </div>
        </div>
      </header>
      <div id="boardStageHost" class="board-stage-host"></div>
      <div id="boardToolbar" class="ink-toolbar board-toolbar">
        <button class="ink-btn ink-tool" data-tool="pen" title="画笔" aria-label="画笔">${icon('<path d="M13.2 3.4l3.4 3.4L7.4 16H4v-3.4z"/><path d="M11.4 5.2l3.4 3.4"/>')}</button>
        <button class="ink-btn ink-tool" data-tool="hl" title="荧光笔" aria-label="荧光笔">${icon('<path d="M12.3 2.8l4.9 4.9-6 6-4.9-4.9z"/><path d="M6.3 8.8l-1.9 3.9 2.9 2.9 3.9-1.9"/><path d="M3.6 17.6h8.8"/>')}</button>
        <button class="ink-btn ink-tool" data-tool="eraser" title="橡皮" aria-label="橡皮">${icon('<rect x="5.6" y="6.9" width="8.8" height="6.2" rx="1.5" transform="rotate(-45 9.3 9.3)"/><path d="M7.1 6.9v6.2" transform="rotate(-45 9.3 9.3)"/><path d="M3.4 16.6h13.2"/>')}</button>
        <span class="ink-sep"></span>
        <button class="ink-btn" id="btnBoardUndo" title="撤销" aria-label="撤销">${icon('<path d="M7.6 4L4 7.6l3.6 3.6"/><path d="M4 7.6h7.6a4.4 4.4 0 0 1 0 8.8H9.6"/>')}</button>
        <button class="ink-btn" id="btnBoardRedo" title="重做" aria-label="重做">${icon('<path d="M12.4 4L16 7.6l-3.6 3.6"/><path d="M16 7.6H8.4a4.4 4.4 0 0 0 0 8.8h2"/>')}</button>
        <span class="ink-sep"></span>
        <div class="ink-pop-wrap">
          <button class="ink-btn" id="btnBoardColor" title="颜色" aria-label="颜色"><span class="ink-dot"></span></button>
          <div class="ink-pop ink-pop-pal" id="boardPalette" hidden></div>
        </div>
        <div class="ink-pop-wrap">
          <button class="ink-btn" id="btnBoardWidth" title="粗细 / 大小" aria-label="粗细"><span class="ink-wl"></span></button>
          <div class="ink-pop ink-pop-widths" id="boardWidths" hidden></div>
        </div>
        <span class="ink-sep"></span>
        <button class="ink-btn ink-danger" id="btnBoardClear" title="清空本页" aria-label="清空本页">${icon('<path d="M4 6h12"/><path d="M8 6V4h4v2"/><path d="M6.5 6l.7 10a1 1 0 0 0 1 .9h3.6a1 1 0 0 0 1-.9L13.5 6"/>')}</button>
        <button class="ink-btn" id="btnBoardCollapse" title="收起工具栏" aria-label="收起工具栏">${icon('<path d="M5.5 7.5L10 12l4.5-4.5"/><path d="M5.5 13.5h9"/>')}</button>
      </div>
      <button id="btnBoardFab" class="ink-fab board-fab" hidden title="展开画板工具栏" aria-label="展开画板工具栏">
        <span class="ink-fab-ico" id="boardFabIco">${TOOL_ICONS.pen}</span>
        <i class="ink-fab-dot" id="boardFabDot"></i>
      </button>
    </dialog>`
  document.body.appendChild(wrap.firstElementChild)
  dlg = document.getElementById('boardEditorDialog')

  dlg.querySelectorAll('.ink-tool').forEach(btn => {
    btn.addEventListener('click', () => {
      toolMemo.tool = btn.dataset.tool
      saveToolState()
      closeToolPops()
      setToolbarFaded(false, true)
      syncToolbarUI()
    })
  })
  dlg.querySelector('#btnBoardUndo').addEventListener('click', () => { closeToolPops(); setToolbarFaded(false, true); surface?.undo() })
  dlg.querySelector('#btnBoardRedo').addEventListener('click', () => { closeToolPops(); setToolbarFaded(false, true); surface?.redo() })
  dlg.querySelector('#btnBoardColor').addEventListener('click', () => { setToolbarFaded(false, true); toggleToolPop('boardPalette') })
  dlg.querySelector('#btnBoardWidth').addEventListener('click', () => { setToolbarFaded(false, true); toggleToolPop('boardWidths') })
  dlg.querySelector('#btnBoardClear').addEventListener('click', async () => {
    closeToolPops()
    setToolbarFaded(false, true)
    if (actionModalOpen || !surface || !surface.getPage().length) return
    actionModalOpen = true
    try {
      const res = await askConfirm({
        title: '清空当前画板页？',
        text: '将清空本页所有笔迹，清空后仍可在本次会话内点击撤销找回。',
        okText: '清空'
      })
      if (res) surface.clear()
    } finally {
      actionModalOpen = false
    }
  })
  dlg.querySelector('#btnBoardCollapse').addEventListener('click', () => setToolbarCollapsed(true))
  dlg.querySelector('#btnBoardFab').addEventListener('click', () => setToolbarCollapsed(false))

  dlg.querySelector('#btnBoardBack').addEventListener('click', () => requestClose())
  dlg.querySelector('#boardEdTitle').addEventListener('click', async () => {
    if (actionModalOpen || !board) return
    actionModalOpen = true
    try {
      const res = await promptBoardRename({
        currentTitle: board.title,
        excludeId: board.id,
        askText,
        askChoice,
        listBoards: () => window.solace.listBoards(),
        toast: window.toast
      })
      if (!res) return
      board.title = res.title
      dlg.querySelector('#boardEdTitle').textContent = res.title
      markDirty()
      await flushSave()
      if (res.autoSuffixed) window.toast?.(`已重命名为《${res.title}》`)
    } finally {
      actionModalOpen = false
    }
  })

  dlg.querySelector('#btnBoardZoom').addEventListener('click', () => {
    closeHeaderPops()
    if (!surface) return
    if (lastViewState && !lastViewState.isDefault) {
      surface.resetView()
      return
    }
    if (surface.getFitMode?.() === 'contain') {
      surface.setFitMode('fill-width')
    } else if (lastViewState?.overflowsY) {
      surface.setFitMode('contain')
    } else {
      surface.resetView()
    }
  })
  dlg.querySelector('#btnBoardBg').addEventListener('click', (e) => {
    e.stopPropagation()
    const pop = dlg.querySelector('#boardBgPop')
    const willOpen = pop.hidden
    closeHeaderPops()
    if (willOpen) { buildBgPop(); pop.hidden = false }
  })
  dlg.querySelector('#btnBoardPrevPage').addEventListener('click', () => goPage(pageIdx - 1))
  dlg.querySelector('#btnBoardNextPage').addEventListener('click', () => goPage(pageIdx + 1))
  dlg.querySelector('#btnBoardAddPage').addEventListener('click', () => addPage())
  dlg.querySelector('#btnBoardMore').addEventListener('click', (e) => {
    e.stopPropagation()
    const pop = dlg.querySelector('#boardMorePop')
    const willOpen = pop.hidden
    closeHeaderPops()
    if (willOpen) { syncMoreMenu(); pop.hidden = false }
  })

  dlg.querySelector('#btnBoardDelPage').addEventListener('click', () => { closeHeaderPops(); deletePage() })
  dlg.querySelector('#btnBoardMoveUp').addEventListener('click', () => { closeHeaderPops(); movePage(-1) })
  dlg.querySelector('#btnBoardMoveDown').addEventListener('click', () => { closeHeaderPops(); movePage(1) })
  dlg.querySelector('#btnBoardFlipSize').addEventListener('click', () => { closeHeaderPops(); flipOrientation() })

  dlg.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.board-pop-anchor')) closeHeaderPops()
    if (!e.target.closest('.ink-pop-wrap')) closeToolPops()
  }, true)

  dlg.addEventListener('solace-close-request', (e) => {
    e.preventDefault()
    requestClose()
  })
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault()
    requestClose()
  })
}

function closeHeaderPops () {
  if (!dlg) return
  dlg.querySelector('#boardBgPop').hidden = true
  dlg.querySelector('#boardMorePop').hidden = true
}

function closeToolPops () {
  if (!dlg) return
  dlg.querySelector('#boardPalette').hidden = true
  dlg.querySelector('#boardWidths').hidden = true
}

function toggleToolPop (id) {
  const el = dlg.querySelector('#' + id)
  if (!el) return
  if (id === 'boardPalette' && toolMemo.tool === 'eraser') return
  const willOpen = el.hidden
  closeToolPops()
  if (willOpen) {
    buildToolPops()
    el.hidden = false
    placeWritingPanel(el, window)
  }
}

function buildToolPops () {
  const pal = dlg.querySelector('#boardPalette')
  pal.innerHTML = ''
  const colors = toolMemo.tool === 'pen'
    ? paperPalette(board?.bg?.paper)
    : (TOOL_CFG[toolMemo.tool].colors || [])
  for (const c of colors) {
    const b = document.createElement('button')
    b.className = 'ink-color' + (c === toolMemo[toolMemo.tool].color ? ' on' : '')
    b.style.background = c
    b.addEventListener('click', () => {
      toolMemo[toolMemo.tool].color = c
      saveToolState()
      closeToolPops()
      syncToolbarUI()
    })
    pal.appendChild(b)
  }

  const ws = dlg.querySelector('#boardWidths')
  ws.innerHTML = ''
  ws.classList.add('ink-pop-panel')
  const presetRow = document.createElement('div')
  presetRow.className = 'ink-width-presets'
  const isEraser = toolMemo.tool === 'eraser'
  const list = isEraser ? TOOL_CFG.eraser.sizes : TOOL_CFG[toolMemo.tool].widths
  const cur = isEraser ? toolMemo.eraser.r : toolMemo[toolMemo.tool].width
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
      else toolMemo[toolMemo.tool].width = w
      saveToolState()
      closeToolPops()
      syncToolbarUI()
    })
    presetBtns.push(b)
    presetRow.appendChild(b)
  })
  ws.appendChild(presetRow)
  const storage = typeof localStorage !== 'undefined' ? localStorage : null
  if (!isEraser) {
    mountStrokeSliders(ws, document, {
      tool: toolMemo.tool,
      color: toolMemo[toolMemo.tool].color,
      width: toolMemo[toolMemo.tool].width,
      presetButtons: presetBtns,
      storage,
      onWidthInput (nextW) {
        toolMemo[toolMemo.tool].width = nextW
        saveToolState()
        syncToolbarUI()
      }
    })
  }
  mountTouchModeControl(ws, document, storage)
}

function syncToolbarUI () {
  if (!dlg) return
  dlg.querySelectorAll('.ink-tool').forEach(b => b.classList.toggle('active', b.dataset.tool === toolMemo.tool))
  const btnColor = dlg.querySelector('#btnBoardColor')
  const dot = btnColor.querySelector('.ink-dot')
  if (toolMemo.tool === 'eraser') {
    btnColor.disabled = true
    dot.style.background = 'transparent'
  } else {
    btnColor.disabled = false
    dot.style.background = toolMemo[toolMemo.tool].color
  }
  const wl = dlg.querySelector('#btnBoardWidth .ink-wl')
  if (TOOL_CFG[toolMemo.tool].sizes) {
    wl.className = 'ink-wl ink-erase-dot'
    const d = [6, 9, 12, 15][TOOL_CFG.eraser.sizes.indexOf(toolMemo.eraser.r)] || 9
    wl.style.width = wl.style.height = d + 'px'
  } else {
    wl.className = 'ink-wl'
    wl.style.width = ''
    wl.style.height = toolbarWidthBarPx(toolMemo.tool, toolMemo[toolMemo.tool].width) + 'px'
  }
  dlg.querySelector('#btnBoardUndo').disabled = !(surface && surface.canUndo())
  dlg.querySelector('#btnBoardRedo').disabled = !(surface && surface.canRedo())
  const fabIco = dlg.querySelector('#boardFabIco')
  if (fabIco && TOOL_ICONS[toolMemo.tool]) fabIco.innerHTML = TOOL_ICONS[toolMemo.tool]
  const fabDot = dlg.querySelector('#boardFabDot')
  if (fabDot) {
    fabDot.hidden = toolMemo.tool === 'eraser'
    if (toolMemo.tool !== 'eraser') fabDot.style.background = toolMemo[toolMemo.tool].color
  }
  syncToolbarVisibility()
}

function syncToolbarVisibility () {
  if (!dlg) return
  const tb = dlg.querySelector('#boardToolbar')
  const fab = dlg.querySelector('#btnBoardFab')
  if (tb) tb.hidden = toolbarCollapsed
  if (fab) fab.hidden = !toolbarCollapsed
}

function setToolbarCollapsed (on) {
  toolbarCollapsed = !!on
  if (toolbarCollapsed) closeToolPops()
  setToolbarFaded(false, true)
  syncToolbarVisibility()
}

function buildBgPop () {
  const pop = dlg.querySelector('#boardBgPop')
  if (!board) return
  const bg = normalizeBg(board.bg)
  pop.innerHTML = `
    <div class="board-bg-sec">
      <div class="board-bg-lbl">纹样</div>
      <div class="board-bg-chips" data-kind="pattern">
        ${BG_PATTERNS.map(p => `<button type="button" class="board-chip${p === bg.pattern ? ' on' : ''}" data-val="${p}">${BG_PATTERN_LABELS[p]}</button>`).join('')}
      </div>
    </div>
    <div class="board-bg-sec">
      <div class="board-bg-lbl">纸色</div>
      <div class="board-bg-papers" data-kind="paper">
        ${BG_PAPER_IDS.map(id => `<button type="button" class="board-paper-btn${id === bg.paper ? ' on' : ''}" data-val="${id}" title="${BG_PAPERS[id].label}" style="background:${BG_PAPERS[id].fill}"></button>`).join('')}
      </div>
    </div>
    <div class="board-bg-sec">
      <div class="board-bg-lbl">间距</div>
      <div class="board-bg-chips" data-kind="spacing">
        ${BG_SPACINGS.map(s => `<button type="button" class="board-chip${s === bg.spacing ? ' on' : ''}" data-val="${s}">${s === 18 ? '紧凑' : s === 24 ? '标准' : '宽松'}</button>`).join('')}
      </div>
    </div>`

  pop.querySelectorAll('button[data-val]').forEach(btn => {
    btn.addEventListener('click', () => {
      const kind = btn.parentElement.dataset.kind
      const val = kind === 'spacing' ? Number(btn.dataset.val) : btn.dataset.val
      const prevPaper = board.bg.paper
      board.bg = normalizeBg({ ...board.bg, [kind]: val })
      if (kind === 'paper' && prevPaper !== board.bg.paper) {
        toolMemo.pen.color = adaptPenColorForPaper(toolMemo.pen.color, board.bg.paper)
        saveToolState()
        syncToolbarUI()
      }
      surface?.setBg(board.bg)
      markDirty()
      buildBgPop()
    })
  })
}

function syncHeader () {
  if (!dlg || !board) return
  dlg.querySelector('#boardEdTitle').textContent = board.title
  dlg.querySelector('#boardPageInd').textContent = `${pageIdx + 1} / ${board.pages.length}`
  dlg.querySelector('#btnBoardPrevPage').disabled = pageIdx <= 0
  dlg.querySelector('#btnBoardNextPage').disabled = pageIdx >= board.pages.length - 1
}

function syncMoreMenu () {
  if (!dlg || !board) return
  dlg.querySelector('#btnBoardDelPage').disabled = board.pages.length <= 1
  dlg.querySelector('#btnBoardMoveUp').disabled = pageIdx <= 0
  dlg.querySelector('#btnBoardMoveDown').disabled = pageIdx >= board.pages.length - 1
  const canFlip = board.pages.length === 1 && !surface?.getPage().length
  dlg.querySelector('#btnBoardFlipSize').disabled = !canFlip
}

function saveCurrentPageToBoard () {
  if (!board || !surface) return
  board.pages[pageIdx] = { strokes: surface.getPage() }
  histories[pageIdx] = surface.getHistory()
}

function syncZoomUI (v) {
  lastViewState = v
  const btn = dlg?.querySelector('#btnBoardZoom')
  if (!btn || !v) return
  const label = v.isDefault && v.fitMode === 'contain'
    ? '整页'
    : `${Math.round(v.zoom * 100)}%`
  if (label !== lastZoomLabel) {
    lastZoomLabel = label
    btn.textContent = label
  }
  btn.classList.toggle('on', !v.isDefault || v.fitMode === 'contain')
}

function loadPageIntoSurface (idx) {
  pageIdx = Math.max(0, Math.min(board.pages.length - 1, idx))
  surface.setPage(board.pages[pageIdx]?.strokes || [], { resetHistory: false })
  surface.setHistory(histories[pageIdx] || { undo: [], redo: [] })
  syncHeader()
  syncToolbarUI()
}

function goPage (nextIdx) {
  if (!board || !surface) return
  if (nextIdx < 0 || nextIdx >= board.pages.length || nextIdx === pageIdx) return
  saveCurrentPageToBoard()
  surface.resetView()
  loadPageIntoSurface(nextIdx)
  flushSave()
}

function addPage () {
  if (!board || !surface) return
  if (board.pages.length >= 200) { window.toast?.('已达单画板 200 页上限'); return }
  saveCurrentPageToBoard()
  board.pages.splice(pageIdx + 1, 0, { strokes: [] })
  histories.splice(pageIdx + 1, 0, { undo: [], redo: [] })
  surface.resetView()
  loadPageIntoSurface(pageIdx + 1)
  markDirty()
  flushSave()
}

async function deletePage () {
  if (actionModalOpen || !board || !surface || board.pages.length <= 1) return
  if (surface.getPage().length) {
    actionModalOpen = true
    let ok = false
    try {
      ok = await askConfirm({
        title: `删除第 ${pageIdx + 1} 页？`,
        text: '该页包含手写内容，删除后不可恢复。',
        okText: '删除'
      })
    } finally {
      actionModalOpen = false
    }
    if (!ok) return
  }
  board.pages.splice(pageIdx, 1)
  histories.splice(pageIdx, 1)
  const target = Math.min(pageIdx, board.pages.length - 1)
  surface.resetView()
  loadPageIntoSurface(target)
  markDirty()
  flushSave()
}

function movePage (delta) {
  if (!board || !surface) return
  const target = pageIdx + delta
  if (target < 0 || target >= board.pages.length) return
  saveCurrentPageToBoard()
  ;[board.pages[pageIdx], board.pages[target]] = [board.pages[target], board.pages[pageIdx]]
  ;[histories[pageIdx], histories[target]] = [histories[target], histories[pageIdx]]
  loadPageIntoSurface(target)
  markDirty()
  flushSave()
}

function flipOrientation () {
  if (!board || !surface) return
  if (board.pages.length !== 1 || surface.getPage().length) return
  // A4 纸张（1000×1414 ↔ 1414×1000）直接互换；全屏画幅翻转宽高比时保持逻辑宽度 1000，
  // 避免 fill-width 铺满下网格间距与笔宽因逻辑宽骤缩而被异常放大
  const isA4 = (board.size.w === 1000 && board.size.h === 1414) ||
    (board.size.w === 1414 && board.size.h === 1000)
  board.size = isA4
    ? { w: board.size.h, h: board.size.w }
    : { w: 1000, h: Math.max(400, Math.min(2400, Math.round(1000 * (board.size.w / Math.max(1, board.size.h))))) }
  surface.setSize(board.size)
  surface.resetView()
  markDirty()
  flushSave()
}

function applyBarFaded (on) {
  toolbarFaded = !!on
  dlg?.querySelector('#boardToolbar')?.classList.toggle('ink-faded', toolbarFaded)
  dlg?.querySelector('#btnBoardFab')?.classList.toggle('ink-faded', toolbarFaded)
}

function setToolbarFaded (on, immediate = false) {
  clearTimeout(fadeTimer)
  fadeTimer = 0
  if (on || immediate) {
    applyBarFaded(!!on)
  } else {
    fadeTimer = setTimeout(() => { fadeTimer = 0; applyBarFaded(false) }, TOOLBAR_RESTORE_DELAY_MS)
  }
}

function handleDrawStateChange (active, pt) {
  if (active) {
    const barEl = toolbarCollapsed ? dlg?.querySelector('#btnBoardFab') : dlg?.querySelector('#boardToolbar')
    activeBarRect = barEl?.getBoundingClientRect?.() || null
    if (pt && activeBarRect && isPointNearRect(pt.clientX, pt.clientY, activeBarRect)) {
      setToolbarFaded(true)
    }
    return
  }
  activeBarRect = null
  if (toolbarFaded) setToolbarFaded(false)
}

function handleDrawMove (pt) {
  if (!pt || !activeBarRect) return
  if (isPointNearRect(pt.clientX, pt.clientY, activeBarRect)) {
    setToolbarFaded(true)
  }
}

function scheduleSave (delay = 1500) {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = 0
    flushSave()
  }, delay)
}

function markDirty () {
  dirty = true
  thumbDirty = true
  saveFailCount = 0
  scheduleSave(1500)
}

async function updateBoardThumb () {
  if (!board || !surface || !thumbDirty) return
  const b = board
  thumbDirty = false
  try {
    const thumbUrl = surface.renderThumbnail(320, {
      strokes: b.pages[0]?.strokes || [],
      size: b.size,
      bg: b.bg
    })
    await window.solace.setBoardThumb(b.id, thumbUrl)
    window.dispatchEvent(new CustomEvent('solace-boards-changed', { detail: { id: b.id } }))
  } catch { /* 缩略图失败不阻断流程 */ }
}

async function flushSave () {
  clearTimeout(saveTimer)
  saveTimer = 0
  if (!board) return true
  if (!dirty) {
    if (pendingWrite) await pendingWrite
    return !dirty
  }
  saveCurrentPageToBoard()
  const snap = JSON.parse(JSON.stringify(board))
  dirty = false
  const run = async () => {
    try {
      await window.solace.writeBoard(snap.id, snap)
      saveFailCount = 0
      window.dispatchEvent(new CustomEvent('solace-boards-changed', { detail: { id: snap.id } }))
    } catch (err) {
      saveFailCount++
      if (board && board.id === snap.id) dirty = true
      const now = Date.now()
      if (now - failToastAt > 4000) {
        failToastAt = now
        window.toast?.(`画板保存失败：${err?.message || err}`)
      }
    }
  }
  const next = (pendingWrite || Promise.resolve()).then(run)
  pendingWrite = next
  try { await next } finally { if (pendingWrite === next) pendingWrite = null }
  if (dirty && board && board.id === snap.id && dlg?.open && !closing) {
    const delay = saveFailCount > 0
      ? Math.min(15000, 3000 * (2 ** Math.min(saveFailCount - 1, 3)))
      : 1500
    scheduleSave(delay)
  }
  return !dirty
}

function scheduleResize () {
  if (!surface || !dlg?.open) return
  if (typeof requestAnimationFrame !== 'function') {
    surface.resize()
    return
  }
  if (resizeRaf) return
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0
    if (dlg?.open) surface?.resize()
  })
}

const onResize = () => {
  closeToolPops()
  scheduleResize()
}
const onOrientChange = () => {
  onResize()
  clearTimeout(orientTimer)
  orientTimer = setTimeout(() => {
    orientTimer = 0
    scheduleResize()
  }, 150)
}
const onBgFlush = () => {
  if (!dlg?.open || !board) return
  flushSave().then((ok) => { if (ok && thumbDirty) updateBoardThumb() })
}
window.addEventListener('solace-board-flush', onBgFlush)
window.addEventListener('solace-ink-flush', onBgFlush)

async function requestClose () {
  if (closing || !dlg || !dlg.open) return
  closing = true
  try {
    closeHeaderPops()
    closeToolPops()
    setToolbarFaded(false, true)
    saveCurrentPageToBoard()
    let saved = await flushSave()
    if (dirty && saveFailCount === 0) saved = await flushSave()
    if (!saved || dirty) {
      const discard = await askConfirm({
        title: '画板保存失败',
        text: '当前修改未能保存到本地，退出将丢失未保存的笔迹。是否仍要退出？',
        okText: '放弃并退出'
      })
      if (!discard) {
        if (dirty && board && dlg?.open) scheduleSave(3000)
        return
      }
    }
    clearTimeout(saveTimer)
    saveTimer = 0
    if (saved && board && surface && thumbDirty) {
      await updateBoardThumb()
    }
    window.removeEventListener('resize', onResize)
    window.removeEventListener('orientationchange', onOrientChange)
    window.visualViewport?.removeEventListener?.('resize', onResize)
    if (typeof cancelAnimationFrame === 'function' && resizeRaf) cancelAnimationFrame(resizeRaf)
    resizeRaf = 0
    clearTimeout(orientTimer)
    orientTimer = 0
    stageResizeObs?.disconnect?.()
    stageResizeObs = null
    surface?.destroy()
    surface = null
    board = null
    histories = []
    dirty = false
    thumbDirty = false
    saveFailCount = 0
    lastZoomLabel = ''
    lastViewState = null
    dlg.close()
    onClosedCb?.()
    onClosedCb = null
  } finally {
    closing = false
  }
}

export async function openBoardEditor (boardId, { onClosed } = {}) {
  ensureDlg()
  if (opening || closing || (dlg.open && dlg.dataset?.leaving !== '1')) return
  opening = true
  try {
    let loaded
    try {
      loaded = await window.solace.readBoard(boardId)
    } catch (err) {
      window.toast?.(`无法打开画板：${err?.message || err}`)
      return
    }
    if (closing || (dlg.open && dlg.dataset?.leaving !== '1')) return
    if (loaded.notice) window.toast?.(loaded.notice, 5000)
    board = loaded
    board.bg = normalizeBg(board.bg)
    if (!Array.isArray(board.pages) || !board.pages.length) board.pages = [{ strokes: [] }]
    histories = board.pages.map(() => ({ undo: [], redo: [] }))
    pageIdx = 0
    dirty = false
    thumbDirty = false
    saveFailCount = 0
    lastZoomLabel = ''
    lastViewState = null
    clearTimeout(saveTimer)
    saveTimer = 0
    setToolbarFaded(false, true)
    onClosedCb = onClosed || null

    // 打开画板时自动保证默认笔色与纸张明暗适配
    toolMemo.pen.color = adaptPenColorForPaper(toolMemo.pen.color, board.bg.paper)
    saveToolState()

    if (surface) {
      surface.destroy()
      surface = null
    }
    const host = dlg.querySelector('#boardStageHost')
    host.innerHTML = ''
    dlg.showModal()

    surface = createSketchSurface({
      host,
      size: board.size,
      bg: board.bg,
      stagePad: 0,
      fitMode: 'fill-width',
      getTool: () => {
        const t = toolMemo.tool
        return t === 'eraser' ? { tool: 'eraser', r: toolMemo.eraser.r } : { tool: t, ...toolMemo[t] }
      },
      onChange: () => markDirty(),
      onHistoryChange: () => syncToolbarUI(),
      onDrawStateChange: handleDrawStateChange,
      onDrawMove: handleDrawMove,
      onViewChange: (v) => syncZoomUI(v),
      allowZoom: true,
      allowSwipePage: false
    })
    loadPageIntoSurface(0)
    window.addEventListener('resize', onResize)
    window.addEventListener('orientationchange', onOrientChange)
    window.visualViewport?.addEventListener?.('resize', onResize)
    if (typeof ResizeObserver !== 'undefined') {
      stageResizeObs?.disconnect?.()
      stageResizeObs = new ResizeObserver(() => scheduleResize())
      stageResizeObs.observe(host)
    }
  } finally {
    opening = false
  }
}
