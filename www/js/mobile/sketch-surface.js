// 通用书写面引擎：F1 空白画板与 F2 下拉草稿共用。
// 三层画布（背景纹样层 + 静态已提交笔迹层 + 活动增量折线层）+ 橡皮光圈。
// 复用 ink-live.mjs（采样/线宽模型）、ink-erase.mjs（局部擦除）与 ink-render.mjs（轮廓与荧光合成）。
import { getStroke } from '../../vendor/perfect-freehand.js'
import { eraserRadiusForScale } from './ink-live.mjs'
import {
  eventToPagePoint, coalescedSamples, beginStrokeState,
  collectMoveSamples, evictTouchPointers,
  getLiveCanvasContext, restorePredictionPatch, appendReleasePoint,
  paintLivePen, paintLiveHighlighter,
  recordPenSeen, canPointerWrite, consumeAutoPenHint
} from './stroke-input.mjs'
import { splitStroke } from './ink-erase.mjs'
import { encodeStroke, createInkRenderer } from './ink-render.mjs'
import { drawBackground, normalizeBg } from './sketch-bg.mjs'
import {
  fitBoardRect, clampSketchPan, stepPinchPan, smoothSketchPinch,
  rasterDimensions, isNearDefaultView, remapViewOnResize
} from './sketch-zoom.mjs'

export function createSketchSurface ({
  host,
  size = { w: 1000, h: 1414 },
  bg,
  getTool,
  onChange,
  onHistoryChange,
  onSwipePage,
  onDrawStateChange,
  onDrawMove,
  onViewChange,
  stagePad = 16,
  fitMode = 'contain',
  allowSwipePage = false,
  allowZoom = false,
  fixedViewport = false
}) {
  let pageSize = { w: Math.max(1, Number(size?.w) || 1000), h: Math.max(1, Number(size?.h) || 1414) }
  let curFitMode = fitMode === 'fill-width' ? 'fill-width' : 'contain'
  let curBg = normalizeBg(bg)
  let strokes = []
  let undoStack = []
  let redoStack = []

  const stage = document.createElement('div')
  stage.className = 'sketch-stage'
  const bgCv = document.createElement('canvas')
  bgCv.className = 'sketch-canvas sketch-bg-canvas'
  const staticCv = document.createElement('canvas')
  staticCv.className = 'sketch-canvas'
  const liveCv = document.createElement('canvas')
  liveCv.className = 'sketch-canvas'
  const cursorEl = document.createElement('div')
  cursorEl.className = 'sketch-cursor'
  stage.append(bgCv, staticCv, liveCv, cursorEl)
  host.appendChild(stage)

  let hlOff = null
  let predCv = null
  const getHlOff = (w, h) => {
    if (!hlOff) hlOff = document.createElement('canvas')
    if (hlOff.width !== w) hlOff.width = w
    if (hlOff.height !== h) hlOff.height = h
    return hlOff
  }
  const { paintStroke, paintStrokes } = createInkRenderer(getStroke)

  let metrics = { cssW: 300, cssH: 400, W: 300, H: 400, k: 0.3, cssPerUnit: 0.3 }
  let fit = fitBoardRect(host.clientWidth || 300, host.clientHeight || 400, pageSize.w, pageSize.h, stagePad, curFitMode)
  let view = { zoom: 1, panX: fit.centerX, panY: fit.centerY }
  let settledZoom = 1
  let viewInitialized = false
  let pinchNav = null
  let pinchRaf = 0
  let suppressDrawUntilAllUp = false
  let drawing = null
  let erasing = null
  let rafPending = false
  let penDown = false
  let fixedPenHintShown = false
  let touchPan = null
  let swipeNav = null
  const pointers = new Map()
  let destroyed = false
  const eventTarget = allowZoom ? host : stage
  const getStorage = () => (typeof localStorage !== 'undefined' ? localStorage : null)

  function emitView () {
    if (!allowZoom || !onViewChange) return
    const hw = Math.max(1, fit.hostW || host.clientWidth || 300)
    const hh = Math.max(1, fit.hostH || host.clientHeight || 400)
    onViewChange({
      zoom: view.zoom,
      panX: view.panX,
      panY: view.panY,
      fitMode: curFitMode,
      overflowsY: fit.baseH > hh + 4,
      isDefault: isNearDefaultView({
        zoom: view.zoom,
        panX: view.panX,
        panY: view.panY,
        baseW: fit.baseW,
        baseH: fit.baseH,
        hostW: hw,
        hostH: hh,
        centerX: fit.centerX,
        centerY: fit.centerY
      })
    })
  }

  function applySettledView ({ forceRedraw = false } = {}) {
    if (destroyed) return
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1))
    const visW = Math.max(1, Math.round(fit.baseW * view.zoom))
    const visH = Math.max(1, Math.round(fit.baseH * view.zoom))
    stage.style.left = '0px'
    stage.style.top = '0px'
    stage.style.width = visW + 'px'
    stage.style.height = visH + 'px'
    stage.style.transform = `translate3d(${view.panX.toFixed(2)}px, ${view.panY.toFixed(2)}px, 0)`
    stage.classList?.toggle('sketch-stage-bleed', visW >= (fit.hostW || 0) - 2)
    settledZoom = view.zoom
    const { W, H } = rasterDimensions(visW, visH, dpr)
    const sizeChanged = bgCv.width !== W || bgCv.height !== H
    metrics = {
      cssW: visW,
      cssH: visH,
      W,
      H,
      k: W / pageSize.w,
      ky: H / pageSize.h,
      cssPerUnit: visW / pageSize.w
    }
    if (sizeChanged || forceRedraw) {
      for (const cv of [bgCv, staticCv, liveCv]) {
        cv.width = W
        cv.height = H
      }
      redrawBg()
      redrawStatic()
      restoreLiveAfterResize()
    }
    emitView()
  }

  function computeMetrics () {
    const hw = Math.max(1, host.clientWidth || 300)
    const hh = Math.max(1, host.clientHeight || 400)
    let cssW, cssH, left, top
    if (fixedViewport) {
      const vh = Math.max(hh, window.innerHeight || hh)
      const s = Math.min(hw / pageSize.w, vh / pageSize.h)
      cssW = Math.max(1, Math.round(pageSize.w * s))
      cssH = Math.max(1, Math.round(pageSize.h * s))
      left = Math.max(0, Math.round((hw - cssW) / 2))
      top = 0
    } else {
      const s = Math.min(hw / pageSize.w, hh / pageSize.h)
      cssW = Math.max(1, Math.round(pageSize.w * s))
      cssH = Math.max(1, Math.round(pageSize.h * s))
      left = Math.max(0, Math.round((hw - cssW) / 2))
      top = Math.max(0, Math.round((hh - cssH) / 2))
    }
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1))
    const W = Math.max(1, Math.round(cssW * dpr))
    const H = Math.max(1, Math.round(cssH * dpr))
    return {
      cssW,
      cssH,
      left,
      top,
      W,
      H,
      k: W / pageSize.w,
      ky: H / pageSize.h,
      cssPerUnit: cssW / pageSize.w
    }
  }

  function resize ({ forceRedraw = false } = {}) {
    if (destroyed) return
    if (allowZoom) {
      if (viewInitialized && (!host.clientWidth || !host.clientHeight)) return
      const hw = Math.max(1, host.clientWidth || 300)
      const hh = Math.max(1, host.clientHeight || 400)
      pinchNav = null
      const wasDefault = !viewInitialized || isNearDefaultView({
        zoom: view.zoom,
        panX: view.panX,
        panY: view.panY,
        baseW: fit.baseW,
        baseH: fit.baseH,
        hostW: fit.hostW,
        hostH: fit.hostH,
        centerX: fit.centerX,
        centerY: fit.centerY
      })
      const nextFit = fitBoardRect(hw, hh, pageSize.w, pageSize.h, stagePad, curFitMode)
      if (wasDefault) {
        view = { zoom: 1, panX: nextFit.centerX, panY: nextFit.centerY }
      } else {
        view = remapViewOnResize({ view, oldFit: fit, newFit: nextFit })
      }
      fit = nextFit
      viewInitialized = true
      applySettledView({ forceRedraw })
      return
    }
    const next = computeMetrics()
    metrics = next
    stage.style.left = next.left + 'px'
    stage.style.top = next.top + 'px'
    stage.style.width = next.cssW + 'px'
    stage.style.height = next.cssH + 'px'
    const resetLive = liveCv.width !== next.W || liveCv.height !== next.H
    for (const cv of [bgCv, staticCv, liveCv]) {
      if (cv.width !== next.W) cv.width = next.W
      if (cv.height !== next.H) cv.height = next.H
    }
    redrawBg()
    redrawStatic()
    if (resetLive) restoreLiveAfterResize()
  }

  function restoreLiveAfterResize () {
    if (!drawing) return
    drawing.drawn = 0
    drawing.predPatch = null
    scheduleLive()
  }

  function resetView () {
    if (!allowZoom || destroyed) return
    cancelPinchRaf()
    pinchNav = null
    const hw = Math.max(1, host.clientWidth || 300)
    const hh = Math.max(1, host.clientHeight || 400)
    fit = fitBoardRect(hw, hh, pageSize.w, pageSize.h, stagePad, curFitMode)
    view = { zoom: 1, panX: fit.centerX, panY: fit.centerY }
    viewInitialized = true
    applySettledView()
  }

  function cancelPinchRaf () {
    if (pinchRaf) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(pinchRaf)
      pinchRaf = 0
    }
  }

  function flushPinchFrame () {
    pinchRaf = 0
    if (!pinchNav || destroyed) return
    const a = pointers.get(pinchNav.ids[0])
    const b = pointers.get(pinchNav.ids[1])
    if (!a || !b) return
    const p1 = { x: a.x - pinchNav.hostLeft, y: a.y - pinchNav.hostTop }
    const p2 = { x: b.x - pinchNav.hostLeft, y: b.y - pinchNav.hostTop }
    const raw = {
      mx: (p1.x + p2.x) * 0.5,
      my: (p1.y + p2.y) * 0.5,
      dist: Math.hypot(p1.x - p2.x, p1.y - p2.y)
    }
    const sm = smoothSketchPinch(pinchNav.smooth, raw)
    if (sm === pinchNav.smooth) return
    pinchNav.smooth = sm
    const nextView = stepPinchPan({
      zoom0: pinchNav.zoom0,
      panX0: pinchNav.panX0,
      panY0: pinchNav.panY0,
      m0: pinchNav.m0,
      d0: pinchNav.d0,
      p1,
      p2,
      m: { x: sm.mx, y: sm.my },
      d: sm.dist,
      baseW: fit.baseW,
      baseH: fit.baseH,
      hostW: pinchNav.hostW,
      hostH: pinchNav.hostH
    })
    if (
      Math.abs(nextView.zoom - view.zoom) < 0.0012 &&
      Math.abs(nextView.panX - view.panX) < 0.25 &&
      Math.abs(nextView.panY - view.panY) < 0.25
    ) return
    view = nextView
    const relScale = view.zoom / Math.max(0.01, settledZoom)
    stage.style.transform = `translate3d(${view.panX.toFixed(2)}px, ${view.panY.toFixed(2)}px, 0) scale(${relScale.toFixed(5)})`
    emitView()
  }

  function redrawBg () {
    if (destroyed || !bgCv.width || !bgCv.height) return
    drawBackground(bgCv.getContext('2d'), curBg, pageSize, metrics.k)
  }

  function redrawStatic () {
    if (destroyed || !staticCv.width || !staticCv.height) return
    const ctx = staticCv.getContext('2d')
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, staticCv.width, staticCv.height)
    if (!strokes.length) return
    paintStrokes(ctx, metrics.k, { x: 0, y: 0, w: staticCv.width, h: staticCv.height }, strokes, true, getHlOff, metrics.ky || metrics.k)
  }

  function clearLive () {
    rafPending = false
    if (predCv) { predCv.width = 0; predCv.height = 0 }
    if (!liveCv.width || !liveCv.height) return
    const ctx = getLiveCanvasContext(liveCv)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, liveCv.width, liveCv.height)
  }

  function drawLive () {
    rafPending = false
    const d = drawing
    if (!d || !d.pts.length || !liveCv.width || !liveCv.height) return
    const ctx = getLiveCanvasContext(liveCv)
    if (d.predPatch) restorePredictionPatch(ctx, d)
    const isHl = d.tool === 'hl'
    const from = isHl || d.geometryDirty || d.model?.dirty ? 0 : d.drawn
    d.geometryDirty = false
    if (d.model) d.model.dirty = false
    if (from === 0) {
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, liveCv.width, liveCv.height)
    }
    ctx.save()
    const ky = metrics.ky || metrics.k
    ctx.setTransform(metrics.k, 0, 0, ky, 0, 0)
    ctx.globalAlpha = isHl ? 0.35 : 1
    ctx.fillStyle = ctx.strokeStyle = d.color
    ctx.lineCap = ctx.lineJoin = 'round'
    if (isHl) {
      paintLiveHighlighter(ctx, d, typeof ctx.quadraticCurveTo === 'function')
    } else {
      paintLivePen(ctx, d, from, liveCv, () => (predCv ||= document.createElement('canvas')), metrics.k, ky)
    }
    d.drawn = d.pts.length
    ctx.restore()
  }

  function scheduleLive () {
    if (rafPending) return
    rafPending = true
    requestAnimationFrame(drawLive)
  }

  function toPageXY (e, rect = stage.getBoundingClientRect(), toolName = 'pen') {
    return eventToPagePoint(e, rect, pageSize.w, pageSize.h, toolName, true)
  }

  function emitHistory () {
    onHistoryChange?.({ canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 })
  }

  function pushOp (op) {
    undoStack.push(op)
    if (undoStack.length > 80) undoStack.shift()
    redoStack.length = 0
    emitHistory()
  }

  function applyOp (op, inverse) {
    if (op.type === 'add') {
      if (inverse) strokes.pop()
      else strokes.push(op.stroke)
    } else if (op.type === 'erase') {
      strokes = (inverse ? op.before : op.after).slice()
    } else if (op.type === 'clear') {
      strokes = inverse ? op.prev.slice() : []
    }
    redrawStatic()
    onChange?.(strokes)
  }

  function undo () {
    const op = undoStack.pop()
    if (!op) return false
    redoStack.push(op)
    applyOp(op, true)
    emitHistory()
    return true
  }

  function redo () {
    const op = redoStack.pop()
    if (!op) return false
    undoStack.push(op)
    applyOp(op, false)
    emitHistory()
    return true
  }

  function clear () {
    if (!strokes.length) return false
    const prev = strokes.slice()
    strokes = []
    pushOp({ type: 'clear', prev })
    redrawStatic()
    onChange?.(strokes)
    return true
  }

  function moveCursor (e, toolState) {
    const r = stage.getBoundingClientRect()
    // 光圈直径与实际擦除半径对齐（cssPerUnit < 0.5 时按封顶比例同步收缩，与 ink.js 一致）
    const pageR = eraserRadiusForScale(toolState.r || 14, metrics.cssPerUnit)
    const d = Math.max(8, pageR * metrics.cssPerUnit * 2)
    cursorEl.style.width = d + 'px'
    cursorEl.style.height = d + 'px'
    cursorEl.style.left = (e.clientX - r.left) + 'px'
    cursorEl.style.top = (e.clientY - r.top) + 'px'
    cursorEl.style.display = 'block'
  }

  function eraseAt (pt, toolState) {
    const r = eraserRadiusForScale(toolState.r || 14, metrics.cssPerUnit)
    let changed = false
    const next = []
    for (const s of strokes) {
      const segs = splitStroke(s, pt.x, pt.y, r)
      if (segs === null) next.push(s)
      else {
        changed = true
        for (const seg of segs) next.push(seg)
      }
    }
    if (!changed) return
    strokes = next
    if (erasing) erasing.changed = true
    redrawStatic()
  }

  function cancelInFlight () {
    drawing = null
    erasing = null
    cursorEl.style.display = 'none'
    clearLive()
    onDrawStateChange?.(false)
  }

  function startSwipe (ids) {
    const [a, b] = ids.map(id => pointers.get(id))
    if (!a || !b) return
    const mx = (a.x + b.x) / 2
    const my = (a.y + b.y) / 2
    swipeNav = { ids, x0: mx, y0: my, lastX: mx, lastY: my }
  }

  // 手写笔落下时清场（与 ink.js 对齐）：掌先落屏、笔后落时，作废已登记的触控指针
  // 及其未提交笔画/半途擦除/双指缩放，立即由笔接管，不必等手掌抬起
  function dropTouches (penId) {
    evictTouchPointers(pointers)
    touchPan = null
    if (pinchNav) {
      cancelPinchRaf()
      pinchNav = null
      applySettledView()
    }
    swipeNav = null
    suppressDrawUntilAllUp = false
    if ((drawing && drawing.ptr !== penId) || (erasing && erasing.ptr !== penId)) {
      if (erasing && erasing.changed) {
        strokes = erasing.before.slice()
        redrawStatic()
      }
      cancelInFlight()
    }
  }

  function onDown (e) {
    if (destroyed) return
    if (e.button && e.button !== 0) return
    const storage = getStorage()
    if (e.pointerType === 'pen') {
      recordPenSeen(storage)
      dropTouches(e.pointerId)
      penDown = true
    } else if (e.pointerType === 'touch' && penDown) return

    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, touch: e.pointerType === 'touch' })

    if (pointers.size > 1) {
      touchPan = null
      // 多指分支一律捕获：否则该指移出画布（如工具栏/把手）抬起时 pointerup 无处派发，pointers 永久残留
      try { eventTarget.setPointerCapture?.(e.pointerId) } catch { /* 合成事件 */ }
      if (drawing || erasing) {
        if (erasing && erasing.changed) {
          // 若橡皮已擦动过先回滚至本笔前状态，防双指误触半擦态直接残留
          strokes = erasing.before.slice()
          redrawStatic()
        }
        cancelInFlight()
      }
      suppressDrawUntilAllUp = true
      if (allowZoom && pointers.size === 2 && !pinchNav) {
        const ids = [...pointers.keys()]
        const a = pointers.get(ids[0])
        const b = pointers.get(ids[1])
        const hr = host.getBoundingClientRect()
        const hostW = Math.max(1, host.clientWidth || hr.width || 300)
        const hostH = Math.max(1, host.clientHeight || hr.height || 400)
        const p1 = { x: a.x - hr.left, y: a.y - hr.top }
        const p2 = { x: b.x - hr.left, y: b.y - hr.top }
        const m0 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }
        const d0 = Math.hypot(p1.x - p2.x, p1.y - p2.y)
        pinchNav = {
          ids,
          zoom0: view.zoom,
          panX0: view.panX,
          panY0: view.panY,
          hostLeft: hr.left,
          hostTop: hr.top,
          hostW,
          hostH,
          m0,
          d0,
          smooth: { mx: m0.x, my: m0.y, dist: d0 }
        }
        e.preventDefault()
        try { eventTarget.setPointerCapture?.(e.pointerId) } catch { /* 合成事件 */ }
      } else if (allowSwipePage && !allowZoom && pointers.size === 2 && !swipeNav) {
        startSwipe([...pointers.keys()])
      }
      return
    }

    if (suppressDrawUntilAllUp) {
      try { eventTarget.setPointerCapture?.(e.pointerId) } catch { /* 合成事件 */ }
      return
    }

    if (e.pointerType === 'touch' && !canPointerWrite('touch', storage, Date.now(), allowZoom)) {
      e.preventDefault()
      try { eventTarget.setPointerCapture?.(e.pointerId) } catch { /* 合成事件 */ }
      if (allowZoom) {
        if (consumeAutoPenHint(storage)) window.toast?.('已自动切换为仅笔书写，手指可拖动画纸', 2600)
        const hr = host.getBoundingClientRect()
        touchPan = {
          ptr: e.pointerId,
          x0: e.clientX,
          y0: e.clientY,
          panX0: view.panX,
          panY0: view.panY,
          hostW: Math.max(1, host.clientWidth || hr.width || 300),
          hostH: Math.max(1, host.clientHeight || hr.height || 400)
        }
      } else if (!fixedPenHintShown) {
        fixedPenHintShown = true
        window.toast?.('草稿当前仅支持笔写，可在粗细设置中允许手指书写', 3200)
      }
      return
    }

    const rect = stage.getBoundingClientRect()
    if (allowZoom) {
      const pad = 4
      const onPaper = e.clientX >= rect.left - pad && e.clientX <= rect.right + pad &&
        e.clientY >= rect.top - pad && e.clientY <= rect.bottom + pad
      if (!onPaper) {
        // 落在页外留白区：仍捕获指针以便第二指落下时启动双指缩放/拖拽
        e.preventDefault()
        try { eventTarget.setPointerCapture?.(e.pointerId) } catch { /* 合成事件 */ }
        return
      }
    }

    const t = getTool()
    if (!t) return
    e.preventDefault()
    try { eventTarget.setPointerCapture?.(e.pointerId) } catch { /* 合成事件 */ }
    const pt = toPageXY(e, rect, t.tool)

    if (t.tool === 'eraser') {
      erasing = { ptr: e.pointerId, before: strokes.slice(), changed: false }
      moveCursor(e, t)
      eraseAt(pt, t)
      onDrawStateChange?.(true, { clientX: e.clientX, clientY: e.clientY })
      return
    }

    drawing = beginStrokeState({
      ptr: e.pointerId,
      pt,
      tool: t.tool,
      color: t.color,
      baseWidth: t.width || 2.5,
      cssPerUnit: metrics.cssPerUnit,
      pointerType: e.pointerType,
      storage
    })
    onDrawStateChange?.(true, { clientX: e.clientX, clientY: e.clientY })
    if (e.pointerType === 'pen' && t.tool === 'pen') drawLive()
    else scheduleLive()
  }

  function onRawPenMove (e) {
    if (e.pointerType === 'pen' && drawing?.tool === 'pen' && drawing.ptr === e.pointerId) onMove(e)
  }

  function onMove (e) {
    if (destroyed) return
    if (pointers.has(e.pointerId)) {
      const p = pointers.get(e.pointerId)
      p.x = e.clientX
      p.y = e.clientY
    }
    if (pinchNav && pinchNav.ids.includes(e.pointerId)) {
      e.preventDefault()
      // 两指事件异步到达：合帧到每 vsync 单次计算，杜绝帧内倍率与中点来回微跳
      if (typeof requestAnimationFrame === 'function') {
        if (!pinchRaf) pinchRaf = requestAnimationFrame(flushPinchFrame)
      } else {
        flushPinchFrame()
      }
      return
    }
    if (swipeNav && swipeNav.ids.includes(e.pointerId)) {
      const a = pointers.get(swipeNav.ids[0])
      const b = pointers.get(swipeNav.ids[1])
      if (a && b) {
        swipeNav.lastX = (a.x + b.x) / 2
        swipeNav.lastY = (a.y + b.y) / 2
      }
      return
    }
    if (touchPan && e.pointerId === touchPan.ptr) {
      e.preventDefault()
      const clamped = clampSketchPan({
        panX: touchPan.panX0 + (e.clientX - touchPan.x0),
        panY: touchPan.panY0 + (e.clientY - touchPan.y0),
        zoom: view.zoom,
        baseW: fit.baseW,
        baseH: fit.baseH,
        hostW: touchPan.hostW,
        hostH: touchPan.hostH
      })
      view = { zoom: view.zoom, panX: clamped.panX, panY: clamped.panY }
      const relScale = view.zoom / Math.max(0.01, settledZoom)
      stage.style.transform = `translate3d(${view.panX.toFixed(2)}px, ${view.panY.toFixed(2)}px, 0) scale(${relScale.toFixed(5)})`
      emitView()
      return
    }
    const t = getTool()
    if (erasing && e.pointerId === erasing.ptr) {
      e.preventDefault()
      moveCursor(e, t)
      onDrawMove?.({ clientX: e.clientX, clientY: e.clientY })
      const rect = stage.getBoundingClientRect()
      for (const ev of coalescedSamples(e, false)) eraseAt(toPageXY(ev, rect, 'eraser'), t)
      return
    }
    if (!drawing || e.pointerId !== drawing.ptr) return
    e.preventDefault()
    onDrawMove?.({ clientX: e.clientX, clientY: e.clientY })
    collectMoveSamples(drawing, e, stage.getBoundingClientRect(), pageSize.w, pageSize.h, true)
    scheduleLive()
  }

  function commitStroke () {
    const d = drawing
    drawing = null
    clearLive()
    onDrawStateChange?.(false)
    if (!d || !d.pts.length) return
    const stroke = encodeStroke(d)
    strokes.push(stroke)
    pushOp({ type: 'add', stroke })
    const hasHl = strokes.some(s => s.tool === 'hl')
    if (d.tool === 'pen' && !hasHl && staticCv.width && staticCv.height) {
      const ctx = staticCv.getContext('2d')
      ctx.setTransform(metrics.k, 0, 0, metrics.ky || metrics.k, 0, 0)
      paintStroke(ctx, stroke, metrics.k)
    } else {
      redrawStatic()
    }
    onChange?.(strokes)
  }

  function onUp (e) {
    if (destroyed) return
    const tracked = pointers.get(e.pointerId)
    if (tracked && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
      tracked.x = e.clientX
      tracked.y = e.clientY
    }
    if (e.pointerType === 'pen') penDown = false

    if (pinchNav && pinchNav.ids.includes(e.pointerId)) {
      if (pinchRaf) {
        cancelPinchRaf()
        flushPinchFrame()
      }
      pointers.delete(e.pointerId)
      pinchNav = null
      applySettledView()
      if (pointers.size === 0) suppressDrawUntilAllUp = false
      return
    }
    pointers.delete(e.pointerId)
    if (touchPan && e.pointerId === touchPan.ptr) {
      touchPan = null
      if (pointers.size === 0) suppressDrawUntilAllUp = false
      return
    }

    if (swipeNav && swipeNav.ids.includes(e.pointerId)) {
      const dx = swipeNav.lastX - swipeNav.x0
      const dy = swipeNav.lastY - swipeNav.y0
      if (pointers.size === 0) {
        swipeNav = null
        suppressDrawUntilAllUp = false
        if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          onSwipePage?.(dx < 0 ? 1 : -1)
        }
      }
      return
    }

    if (erasing && e.pointerId === erasing.ptr) {
      const er = erasing
      erasing = null
      cursorEl.style.display = 'none'
      onDrawStateChange?.(false)
      if (er.changed) {
        pushOp({ type: 'erase', before: er.before, after: strokes.slice() })
        onChange?.(strokes)
      }
      if (pointers.size === 0) suppressDrawUntilAllUp = false
      return
    }

    if (drawing && e.pointerId === drawing.ptr) {
      appendReleasePoint(drawing, e, stage.getBoundingClientRect(), pageSize.w, pageSize.h, true)
      commitStroke()
    }
    if (pointers.size === 0) suppressDrawUntilAllUp = false
  }

  const onWindowClean = (e) => {
    if (pointers.has(e.pointerId)) onUp(e)
    else if (e.pointerType === 'pen') penDown = false
  }
  const onBlurClean = () => {
    pointers.clear()
    penDown = false
    touchPan = null
    swipeNav = null
    if (pinchNav) {
      cancelPinchRaf()
      pinchNav = null
      applySettledView()
    }
    suppressDrawUntilAllUp = false
    cancelInFlight()
  }
  const onHiddenClean = () => { if (document.hidden) onBlurClean() }
  const onLeave = () => { cursorEl.style.display = 'none' }

  eventTarget.addEventListener('pointerdown', onDown)
  eventTarget.addEventListener('pointermove', onMove)
  eventTarget.addEventListener('pointerrawupdate', onRawPenMove)
  eventTarget.addEventListener('pointerup', onUp)
  eventTarget.addEventListener('pointercancel', onUp)
  eventTarget.addEventListener('lostpointercapture', onUp)
  eventTarget.addEventListener('pointerleave', onLeave)
  window.addEventListener('pointerup', onWindowClean, { passive: true })
  window.addEventListener('pointercancel', onWindowClean, { passive: true })
  window.addEventListener('blur', onBlurClean)
  // visibilitychange 在 document 上触发且不冒泡，直接绑 document 并兼容精简测试桩
  document.addEventListener?.('visibilitychange', onHiddenClean)

  resize()

  return {
    setPage (nextStrokes, { resetHistory = true } = {}) {
      cancelInFlight()
      strokes = Array.isArray(nextStrokes) ? nextStrokes.slice() : []
      if (resetHistory) {
        undoStack = []
        redoStack = []
        emitHistory()
      }
      redrawStatic()
    },
    getPage () {
      return strokes.slice()
    },
    setBg (nextBg) {
      curBg = normalizeBg(nextBg)
      redrawBg()
    },
    setSize (nextSize) {
      pageSize = {
        w: Math.max(1, Number(nextSize?.w) || 1000),
        h: Math.max(1, Number(nextSize?.h) || 1414)
      }
      viewInitialized = false
      resize({ forceRedraw: true })
    },
    getHistory () {
      return { undo: undoStack.slice(), redo: redoStack.slice() }
    },
    setHistory (h) {
      undoStack = Array.isArray(h?.undo) ? h.undo.slice() : []
      redoStack = Array.isArray(h?.redo) ? h.redo.slice() : []
      emitHistory()
    },
    undo,
    redo,
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    clear,
    resize,
    resetView,
    setFitMode (nextMode) {
      const m = nextMode === 'fill-width' ? 'fill-width' : 'contain'
      if (m === curFitMode) return
      curFitMode = m
      resetView()
    },
    getFitMode: () => curFitMode,
    getView: () => ({ ...view, fitMode: curFitMode }),
    renderThumbnail (maxWidth = 320, override = null) {
      const targetStrokes = override?.strokes ?? strokes
      const targetSize = override?.size ?? pageSize
      const targetBg = override?.bg ? normalizeBg(override.bg) : curBg
      const tw = Math.max(80, Math.round(maxWidth))
      const th = Math.max(80, Math.round(tw * (targetSize.h / Math.max(1, targetSize.w))))
      const cv = document.createElement('canvas')
      cv.width = tw
      cv.height = th
      const ctx = cv.getContext('2d')
      const k = tw / targetSize.w
      drawBackground(ctx, targetBg, targetSize, k)
      if (targetStrokes.length) {
        let localOff = null
        paintStrokes(ctx, k, { x: 0, y: 0, w: tw, h: th }, targetStrokes, true, (w, h) => {
          if (!localOff) localOff = document.createElement('canvas')
          localOff.width = w
          localOff.height = h
          return localOff
        })
        if (localOff) { localOff.width = 0; localOff.height = 0 }
      }
      const url = cv.toDataURL('image/jpeg', 0.78)
      cv.width = 0
      cv.height = 0
      return url
    },
    destroy () {
      if (destroyed) return
      destroyed = true
      cancelPinchRaf()
      cancelInFlight()
      pointers.clear()
      eventTarget.removeEventListener('pointerdown', onDown)
      eventTarget.removeEventListener('pointermove', onMove)
      eventTarget.removeEventListener('pointerrawupdate', onRawPenMove)
      eventTarget.removeEventListener('pointerup', onUp)
      eventTarget.removeEventListener('pointercancel', onUp)
      eventTarget.removeEventListener('lostpointercapture', onUp)
      eventTarget.removeEventListener('pointerleave', onLeave)
      window.removeEventListener('pointerup', onWindowClean)
      window.removeEventListener('pointercancel', onWindowClean)
      window.removeEventListener('blur', onBlurClean)
      document.removeEventListener?.('visibilitychange', onHiddenClean)
      for (const cv of [bgCv, staticCv, liveCv, hlOff, predCv]) {
        if (cv) { cv.width = 0; cv.height = 0 }
      }
      hlOff = predCv = null
      stage.remove()
    }
  }
}
