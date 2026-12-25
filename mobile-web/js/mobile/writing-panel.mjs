// 书写参数弹层 DOM 装配与视口定位（从 stroke-input.mjs 拆出，隔离纯输入算法与 UI 视图）：
// 统一 PDF 标注（ink.js）、空白画板（board-editor.js）与下拉草稿（scratch-pad.js）的粗细弹层，
// 包含预设快捷档、连续笔宽滑杆、稳定器滑杆与手指书写三态开关。
import {
  TOUCH_MODES,
  TOUCH_MODE_LABELS,
  getTouchWriteMode,
  setTouchWriteMode,
  WIDTH_LIMITS,
  clampToolWidth,
  getStabilizerLevel,
  setStabilizerLevel
} from './stroke-input.mjs'

const ERASER_DOT_PX = [6, 10, 15, 21]
const WIDTH_BAR_PX = [4, 6, 9]

// 复合弹层优先置于工具栏上方，空间不足时沿可见视口向下翻转并限制滚动高度。
export function placeWritingPanel (panel, viewport) {
  if (!panel?.classList?.contains('ink-pop-panel') || !panel.parentElement?.getBoundingClientRect) return
  const visible = viewport.visualViewport
  const left = (visible?.offsetLeft || 0) + 8
  const top = (visible?.offsetTop || 0) + 8
  const right = left + (visible?.width || viewport.innerWidth) - 16
  const bottom = top + (visible?.height || viewport.innerHeight) - 16
  const anchor = panel.parentElement.getBoundingClientRect()
  panel.style.setProperty('--ink-pop-max-width', Math.max(0, right - left) + 'px')
  panel.style.setProperty('--ink-pop-max-height', 'none')
  panel.style.setProperty('--ink-pop-shift', '0px')
  const rect = panel.getBoundingClientRect()
  const above = Math.max(0, anchor.top - top - 10)
  // 草稿窄屏工具栏会换行。向下展开时避开整张草稿的按钮和拖条。
  const sheet = panel.closest?.('.scratch-panel')?.getBoundingClientRect()
  const belowGap = Math.max(10, sheet ? sheet.bottom - anchor.bottom + 8 : 10)
  const below = Math.max(0, bottom - anchor.bottom - belowGap)
  const flip = above < rect.height && below > above
  const x = Math.max(left, Math.min(rect.left, right - rect.width))
  panel.classList.toggle('ink-pop-below', flip)
  panel.style.setProperty('--ink-pop-below-gap', belowGap + 'px')
  panel.style.setProperty('--ink-pop-max-height', (flip ? below : above) + 'px')
  panel.style.setProperty('--ink-pop-shift', (x - rect.left) + 'px')
}

// 在粗细设置弹层底部挂载紧凑的「手指书写：自动 | 允许 | 仅笔」三段开关（不增加顶层按钮）
export function mountTouchModeControl (container, doc, storage, onChange) {
  if (!container || !doc || typeof doc.createElement !== 'function') return
  const row = doc.createElement('div')
  row.className = 'ink-setting-row ink-touch-row'
  const lbl = doc.createElement('span')
  lbl.className = 'ink-setting-lbl'
  lbl.textContent = '手指书写'
  const grp = doc.createElement('div')
  grp.className = 'ink-seg-group'
  const cur = getTouchWriteMode(storage)
  const btns = []
  for (const m of TOUCH_MODES) {
    const btn = doc.createElement('button')
    btn.type = 'button'
    btn.className = 'ink-seg-btn' + (m === cur ? ' on' : '')
    btn.dataset.touchMode = m
    btn.textContent = TOUCH_MODE_LABELS[m]
    btn.addEventListener('click', (e) => {
      e?.stopPropagation?.()
      const next = setTouchWriteMode(m, storage)
      for (const b of btns) b.className = 'ink-seg-btn' + (b.dataset.touchMode === next ? ' on' : '')
      onChange?.(next)
    })
    btns.push(btn)
    grp.appendChild(btn)
  }
  row.appendChild(lbl)
  row.appendChild(grp)
  container.appendChild(row)
}

function formatWidthText (tool, w) {
  return tool === 'pen' ? Number(w).toFixed(1) : String(Math.round(w))
}

// 在粗细设置弹层挂载连续笔宽滑杆（带实时视觉粗细预览条）与稳定器滑杆（0~100%）
export function mountStrokeSliders (container, doc, {
  tool = 'pen',
  color = '#212529',
  width = 2.8,
  presetButtons = [],
  storage = null,
  onWidthInput
}) {
  if (!container || !doc || typeof doc.createElement !== 'function') return
  const cfg = WIDTH_LIMITS[tool]
  if (!cfg) return

  // 1. 笔宽连续滑杆 + 实时笔触预览点/条
  const wRow = doc.createElement('div')
  wRow.className = 'ink-setting-row ink-width-slider-row'
  const wLbl = doc.createElement('span')
  wLbl.className = 'ink-setting-lbl'
  wLbl.textContent = '笔宽'
  const wWrap = doc.createElement('div')
  wWrap.className = 'ink-slider-wrap'
  const preview = doc.createElement('span')
  preview.className = 'ink-width-live'
  const previewBar = doc.createElement('i')
  preview.appendChild(previewBar)
  const wInput = doc.createElement('input')
  wInput.type = 'range'
  wInput.className = 'ink-range ink-width-range'
  wInput.min = String(cfg.min)
  wInput.max = String(cfg.max)
  wInput.step = String(cfg.step)
  const initW = clampToolWidth(tool, width)
  wInput.value = String(initW)
  const wVal = doc.createElement('span')
  wVal.className = 'ink-setting-val'

  const syncPreview = (w) => {
    wVal.textContent = formatWidthText(tool, w)
    const px = tool === 'hl' ? Math.max(4, Math.round(w * 0.65)) : Math.max(1.5, Math.round(w * 1.6 * 10) / 10)
    previewBar.style.height = px + 'px'
    previewBar.style.background = color || 'var(--on-dark)'
    previewBar.style.opacity = tool === 'hl' ? '0.7' : '1'
    for (const btn of presetButtons) {
      const pw = Number(btn.dataset?.width)
      const match = Number.isFinite(pw) && Math.abs(pw - w) < (cfg.step * 0.45)
      if (btn.classList?.toggle) btn.classList.toggle('on', match)
      else btn.className = 'ink-width' + (match ? ' on' : '')
    }
  }
  syncPreview(initW)

  wInput.addEventListener('input', (e) => {
    e?.stopPropagation?.()
    const nextW = clampToolWidth(tool, wInput.value)
    syncPreview(nextW)
    onWidthInput?.(nextW)
  })
  wWrap.appendChild(preview)
  wWrap.appendChild(wInput)
  wWrap.appendChild(wVal)
  wRow.appendChild(wLbl)
  wRow.appendChild(wWrap)
  container.appendChild(wRow)

  // 2. 稳定器强度滑杆（钢笔专属，0%~100%，默认 35%）
  if (tool === 'pen') {
    const sRow = doc.createElement('div')
    sRow.className = 'ink-setting-row ink-stab-slider-row'
    const sLbl = doc.createElement('span')
    sLbl.className = 'ink-setting-lbl'
    sLbl.textContent = '稳定'
    const sWrap = doc.createElement('div')
    sWrap.className = 'ink-slider-wrap'
    const sInput = doc.createElement('input')
    sInput.type = 'range'
    sInput.className = 'ink-range ink-stab-range'
    sInput.min = '0'
    sInput.max = '100'
    sInput.step = '5'
    const curStab = getStabilizerLevel(storage)
    sInput.value = String(curStab)
    const sVal = doc.createElement('span')
    sVal.className = 'ink-setting-val'
    sVal.textContent = curStab + '%'
    sInput.addEventListener('input', (e) => {
      e?.stopPropagation?.()
      const nextS = setStabilizerLevel(sInput.value, storage)
      sVal.textContent = nextS + '%'
    })
    sWrap.appendChild(sInput)
    sWrap.appendChild(sVal)
    sRow.appendChild(sLbl)
    sRow.appendChild(sWrap)
    container.appendChild(sRow)
  }
}

// 三处书写面共用的粗细/尺寸复合弹层装配（预设快捷档 + 连续笔宽与稳定器滑杆 + 手指书写三态）
export function buildWritingWidthPanel (container, doc, {
  tool = 'pen',
  color = '#212529',
  presets = [],
  current = 2.8,
  isEraser = false,
  storage = null,
  onPresetSelect,
  onWidthInput,
  onTouchModeChange
}) {
  if (!container || !doc || typeof doc.createElement !== 'function') return
  container.innerHTML = ''
  container.classList?.add?.('ink-pop-panel')
  const presetRow = doc.createElement('div')
  presetRow.className = 'ink-width-presets'
  const presetBtns = []
  presets.forEach((w, i) => {
    const b = doc.createElement('button')
    b.className = 'ink-width' + (Math.abs(w - current) < 0.05 ? ' on' : '')
    b.dataset.width = String(w)
    b.title = String(w)
    b.innerHTML = isEraser
      ? `<i class="ink-erase-dot" style="width:${ERASER_DOT_PX[i] || 12}px;height:${ERASER_DOT_PX[i] || 12}px"></i>`
      : `<i style="height:${WIDTH_BAR_PX[i] || 5}px"></i>`
    b.addEventListener('click', () => onPresetSelect?.(w))
    presetBtns.push(b)
    presetRow.appendChild(b)
  })
  container.appendChild(presetRow)
  if (!isEraser) {
    mountStrokeSliders(container, doc, {
      tool,
      color,
      width: current,
      presetButtons: presetBtns,
      storage,
      onWidthInput
    })
  }
  mountTouchModeControl(container, doc, storage, onTouchModeChange)
}
