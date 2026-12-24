// 书写输入共享纯函数层（M1 抽出，Node 可直接单测）：
// 统一 ink.js（PDF 手写标注）与 sketch-surface.js（空白画板 / 下拉草稿）的输入管线：
// 1. 指针事件坐标换算与原始压感归一（rawEventPressure / eventToPagePoint）
// 2. 合并采样展开与预测事件提取（coalescedSamples / predictedSamples）
// 3. 笔画状态建模与增量采样入列（beginStrokeState / appendStrokeSample / collectMoveSamples）
// 4. 手写笔优先与掌触清场辅助（evictTouchPointers）
//
// 纯函数无 DOM 依赖，后续预测笔迹（M2）、平滑对齐（M3）、自适应抽稀（M4）、
// 仅笔书写（M5）与稳定器（M6）统一在此收敛，彻底消除两套书写面逻辑漂移。
import {
  STREAMLINE,
  LIGHT_PRESSURE_CURVE,
  newModel,
  feed,
  trackPenPressure,
  liveWidth,
  sampleMinDist,
  strokeWidthForScale
} from './ink-live.mjs'
import { STABILIZER_DEFAULT, clampStabilizer, resolveStabilizerTuning, strokeScaleT } from './ink-render.mjs'

// 提取指针事件的原始压感：仅真手写笔在钢笔工具下采集硬件压感，其余统一记中性 0.5
export function rawEventPressure (e, tool = 'pen') {
  if (tool !== 'pen' || e?.pointerType !== 'pen') return 0.5
  const p = e.pressure
  if (!Number.isFinite(p) || p < 0) return 0.5
  return Math.min(1, p)
}

// 屏幕指针坐标 → 页面逻辑坐标（PDF scale=1 页面单位或画板逻辑尺寸）。
// clamp=true 时钳制到 [0..baseW] × [0..baseH]（画板/草稿防越界）；PDF 标注层已与画布对齐故默认不钳
export function eventToPagePoint (e, rect, baseW, baseH, tool = 'pen', clamp = false) {
  const rw = rect && rect.width > 0 ? rect.width : 1
  const rh = rect && rect.height > 0 ? rect.height : 1
  let x = ((e.clientX - (rect?.left || 0)) / rw) * baseW
  let y = ((e.clientY - (rect?.top || 0)) / rh) * baseH
  if (clamp) {
    x = Math.max(0, Math.min(baseW, x))
    y = Math.max(0, Math.min(baseH, y))
  }
  return { x, y, p: rawEventPressure(e, tool) }
}

// 展开一次 pointermove 的全部合并子采样；末尾补齐宿主事件自身以防部分环境
// getCoalescedEvents 不含末点（重合点由下游抽稀门限自然滤除）
export function coalescedSamples (e, includeTail = true) {
  const list = typeof e?.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null
  if (!list || !list.length) return [e]
  if (!includeTail) return list
  return list[list.length - 1] === e ? list : [...list, e]
}

// 提取浏览器预测采样（M2 预测笔迹：可由常量一键开关）
export const PREDICTION_CONFIG = Object.freeze({
  enabled: true,
  maxCount: 2,
  decay: [0.55, 0.30], // 逐点按最近真实速度衰减，防止线头过冲与回缩抖动
  maxStepFactor: 1.35, // 单步预测不超过最近真实步长的 1.35×
  minCos: 0.35         // 拐角 > ~70° 时立即停止外推，避免折角甩尾
})

export const LOW_LATENCY_CANVAS = false // Chrome 120 WebView 上 desynchronized 会残留被拉伸的幽灵笔画，已回退

export const WIDTH_MERGE_RATIO = 0.025
const POINT_EPSILON = 1e-4

function liveSmoothingK (d) {
  const streamline = d.tool === 'hl' ? STREAMLINE.other
    : resolveStabilizerTuning(d.stabilizer, !d.simPressure, strokeScaleT(d.length, d.width)).streamline
  return 1 - 0.85 * streamline
}

function smoothSample (pt, prev, k) {
  pt.sx = prev.sx + (pt.x - prev.sx) * k
  pt.sy = prev.sy + (pt.y - prev.sy) * k
}

// 获取活动画布的 2D 上下文：优先尝试 desynchronized 低延迟直通扫描，
// 不支持或异常时无感回退标准 2D 上下文（浏览器自身对同一 canvas 幂等复用实例）
export function getLiveCanvasContext (canvas, allowLowLatency = LOW_LATENCY_CANVAS) {
  if (!canvas || typeof canvas.getContext !== 'function') return null
  if (allowLowLatency) {
    try {
      const cand = canvas.getContext('2d', { desynchronized: true })
      if (cand) return cand
    } catch { /* 回退常规 2d */ }
  }
  return canvas.getContext('2d')
}

export function predictedSamples (e, maxCount = PREDICTION_CONFIG.maxCount) {
  if (!PREDICTION_CONFIG.enabled || !maxCount || maxCount <= 0) return []
  const list = typeof e?.getPredictedEvents === 'function' ? e.getPredictedEvents() : null
  if (!list || !list.length) return []
  return list.length <= maxCount ? list : list.slice(0, maxCount)
}

// 根据已入列的真实采样尾段与浏览器预测事件生成安全的临时线头延伸点（不入正式数据、不落盘）：
// - 静止/极慢速（末段 < minD）不预测，滤除悬停微颤
// - 急转弯（方向余弦 < minCos）立刻截断，杜绝折角飞刺
// - 步长按最近真实速度限幅并乘衰减系数（0.55 / 0.30）
export function buildPredictedTail (pts, e, rect, baseW, baseH, tool = 'pen', clamp = false, minD = 0, realTip) {
  if (tool !== 'pen' || !PREDICTION_CONFIG.enabled || pts.length < 2) return []
  const rawEvents = predictedSamples(e, PREDICTION_CONFIG.maxCount)
  if (!rawEvents.length) return []
  const last = pts[pts.length - 1]
  const pLast = realTip ?? last
  const pPrev = pLast === last ? pts[pts.length - 2] : last
  const { x: lx, y: ly } = pLast
  const { x: px, y: py } = pPrev
  let vx = lx - px
  let vy = ly - py
  const lastStep = Math.hypot(vx, vy)
  if (!(lastStep > Math.max(1e-4, minD * 0.8))) return []
  vx /= lastStep
  vy /= lastStep

  const out = []
  let anchor = { x: lx, y: ly }
  for (let i = 0; i < rawEvents.length && i < PREDICTION_CONFIG.decay.length; i++) {
    const cand = eventToPagePoint(rawEvents[i], rect, baseW, baseH, tool, clamp)
    const dx = cand.x - anchor.x
    const dy = cand.y - anchor.y
    const dist = Math.hypot(dx, dy)
    if (!(dist > Math.max(1e-4, minD * 0.5))) continue
    const nx = dx / dist
    const ny = dy / dist
    const cos = nx * vx + ny * vy
    if (cos < PREDICTION_CONFIG.minCos) break
    const stepCap = lastStep * PREDICTION_CONFIG.maxStepFactor
    const effDist = Math.min(dist, stepCap) * PREDICTION_CONFIG.decay[i]
    if (!(effDist > Math.max(1e-4, minD * 0.35))) break
    let tx = anchor.x + nx * effDist
    let ty = anchor.y + ny * effDist
    if (clamp) {
      tx = Math.max(0, Math.min(baseW, tx))
      ty = Math.max(0, Math.min(baseH, ty))
    }
    const pt = { x: tx, y: ty, p: pLast.p, f: pLast.f, sp: pLast.sp }
    out.push(pt)
    anchor = pt
    vx = nx
    vy = ny
  }
  return out
}

// 活动画布线头局部像素备份与恢复：在增量提交段之后临时补画「末半段 + 预测延伸点」，
// 下一帧绘制新真实段前以 O(1) 贴回原像素块，既零残影又免去整笔重绘
export function restorePredictionPatch (ctx, state) {
  const patch = state?.predPatch
  if (!patch || !ctx) return
  state.predPatch = null
  if (patch.w <= 0 || patch.h <= 0 || !patch.cv) return
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(patch.x, patch.y, patch.w, patch.h)
  ctx.drawImage(patch.cv, 0, 0, patch.w, patch.h, patch.x, patch.y, patch.w, patch.h)
  ctx.restore()
}

export function savePredictionPatch (ctx, liveCanvas, backupCanvas, tipPts, halfWidthPage, kx, ky, originX = 0, originY = 0) {
  if (!ctx || !liveCanvas || !backupCanvas || !tipPts || tipPts.length < 2) return null
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const p of tipPts) {
    if (p.x < x0) x0 = p.x
    if (p.x > x1) x1 = p.x
    if (p.y < y0) y0 = p.y
    if (p.y > y1) y1 = p.y
  }
  const padX = Math.ceil(halfWidthPage * kx) + 4
  const padY = Math.ceil(halfWidthPage * (ky || kx)) + 4
  const bx0 = Math.max(0, Math.floor(x0 * kx - originX - padX))
  const by0 = Math.max(0, Math.floor(y0 * (ky || kx) - originY - padY))
  const bx1 = Math.min(liveCanvas.width, Math.ceil(x1 * kx - originX + padX))
  const by1 = Math.min(liveCanvas.height, Math.ceil(y1 * (ky || kx) - originY + padY))
  const w = bx1 - bx0
  const h = by1 - by0
  if (w <= 0 || h <= 0) return null
  if (backupCanvas.width < w) backupCanvas.width = w
  if (backupCanvas.height < h) backupCanvas.height = h
  const bctx = backupCanvas.getContext('2d')
  bctx.setTransform(1, 0, 0, 1, 0, 0)
  bctx.clearRect(0, 0, w, h)
  bctx.drawImage(liveCanvas, bx0, by0, w, h, 0, 0, w, h)
  return { x: bx0, y: by0, w, h, cv: backupCanvas }
}

// 创建一笔的活动状态对象：统一维护采样串、模拟/真实压感链、抽稀门限、包围盒与最大半线宽
export function beginStrokeState ({
  ptr,
  pt,
  tool = 'pen',
  color = '#212529',
  baseWidth = 2.8,
  cssPerUnit = 1,
  pointerType = 'pen',
  stabilizer,
  storage = null,
  extra = null
}) {
  const isPen = pointerType === 'pen'
  const simPressure = tool === 'pen' && !isPen
  const stab = stabilizer !== undefined ? clampStabilizer(stabilizer) : getStabilizerLevel(storage)
  const width = strokeWidthForScale(tool, baseWidth, cssPerUnit)
  pt.sx = pt.x
  pt.sy = pt.y
  const pts = [pt]
  const minD = sampleMinDist(cssPerUnit, tool === 'pen' ? baseWidth : undefined)
  const state = {
    ...(extra || {}),
    ptr,
    pts,
    tool,
    color,
    width,
    stabilizer: stab,
    length: 0,
    geometryDirty: false,
    simPressure,
    pressureCurve: tool === 'pen' && isPen ? LIGHT_PRESSURE_CURVE : undefined,
    vp: pt.p,
    minD,
    bb: { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y },
    hw: 0,
    drawn: 0,
    liveBox: null,
    realTip: null,
    returnedTip: null,
    rawStamp: -Infinity,
    sampleStamp: -Infinity,
    predPts: [],
    predPatch: null,
    model: simPressure ? newModel(pts, width, STREAMLINE.other) : null
  }
  state.smoothK = liveSmoothingK(state)
  trackPenPressure(state, pt)
  state.hw = liveWidth(state, pt) / 2
  return state
}

// 尝试将单个采样点压入活动笔画：不足 minD 抽稀跳过并返回 false；
// 入列时同步推进线宽模型、真压感低通链、最大半线宽与页面包围盒
export function appendStrokeSample (d, pt, finish = false) {
  const last = d.pts[d.pts.length - 1]
  const dist = Math.hypot(pt.x - last.x, pt.y - last.y)
  if (dist < POINT_EPSILON || (!finish && dist < d.minD)) return false
  d.pts.push(pt)
  d.length += dist
  const k = liveSmoothingK(d)
  if (k === d.smoothK) {
    smoothSample(pt, last, k)
  } else {
    // 尺度只在笔画前 4–14 倍笔宽之间变化，之后保持增量绘制。
    d.smoothK = k
    for (let i = 1; i < d.pts.length; i++) smoothSample(d.pts[i], d.pts[i - 1], k)
    d.geometryDirty = true
  }
  if (d.model) feed(d.model, d.pts)
  trackPenPressure(d, pt)
  const hw = liveWidth(d, pt) / 2
  if (hw > d.hw) d.hw = hw
  const bb = d.bb
  if (bb) {
    if (pt.x < bb.x0) bb.x0 = pt.x
    else if (pt.x > bb.x1) bb.x1 = pt.x
    if (pt.y < bb.y0) bb.y0 = pt.y
    else if (pt.y > bb.y1) bb.y1 = pt.y
  }
  return true
}

// 批量处理一次 pointermove 的合并采样并压入笔画，同时更新临时预测线头（不入 d.pts），返回新增有效采样数
export function collectMoveSamples (d, e, rect, baseW, baseH, clamp = false) {
  let added = 0
  const isRaw = e.type === 'pointerrawupdate'
  const previousRawStamp = d.rawStamp
  for (const sample of coalescedSamples(e, true)) {
    const stamp = sample.timeStamp
    if (Number.isFinite(stamp)) {
      // pointermove 可能再次带来 rawupdate 已交付的一整批按时间排序的采样。
      if (stamp < d.sampleStamp || stamp <= previousRawStamp) continue
      d.sampleStamp = stamp
      if (isRaw) d.rawStamp = stamp
    }
    const pt = eventToPagePoint(sample, rect, baseW, baseH, d.tool, clamp)
    if (appendStrokeSample(d, pt)) {
      added++
      d.realTip = d.returnedTip = null
    } else if (d.pressureCurve !== undefined) {
      const last = d.pts[d.pts.length - 1]
      if (Math.hypot(pt.x - last.x, pt.y - last.y) < POINT_EPSILON) {
        if (d.realTip) d.returnedTip = d.realTip
        d.realTip = null
      } else {
        d.realTip = pt
      }
    }
  }
  if (d.tool === 'pen') {
    // rawupdate 优先提供现在的位置。只有常规、及时的 pointermove 延伸短预测线。
    d.predPts = isRaw || e.timeStamp < d.rawStamp ? []
      : buildPredictedTail(d.pts, e, rect, baseW, baseH, d.tool, clamp, d.minD, d.realTip)
  }
  return added
}

// pointerup 的压力通常已归零。保留最后一次有效压感，同时写入真实抬笔坐标。
export function appendReleasePoint (d, e, rect, baseW, baseH, clamp = false) {
  // 若真实笔晚段被抽稀，先保留该点。取消或丢失捕获时，浏览器没有可靠的抬笔坐标。
  const lastMotion = d.realTip ?? d.returnedTip
  d.realTip = d.returnedTip = null
  if (lastMotion) appendStrokeSample(d, lastMotion, true)
  if (e.type !== 'pointerup' || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return
  const pt = eventToPagePoint(e, rect, baseW, baseH, d.tool, clamp)
  pt.p = d.pts[d.pts.length - 1].p
  appendStrokeSample(d, pt, true)
}

// 手写笔落屏时从指针表移除全部触控指针（掌根清场），返回被移除的 pointerId 列表
export function evictTouchPointers (pointers) {
  const removed = []
  for (const [id, info] of [...pointers]) {
    if (info?.touch) {
      pointers.delete(id)
      removed.push(id)
    }
  }
  return removed
}

// M3 A4：钢笔增量平滑二次贝塞尔 + 相近线宽段合并绘制（减少逐段圆帽重叠台阶与 draw call）
export function paintLivePenSegments (ctx, d, fromIdx, hasQuad) {
  const pts = d.pts
  const n = pts.length
  const mergeEps = Math.max(0.035, d.width * WIDTH_MERGE_RATIO)
  let i = Math.max(fromIdx, 1)
  while (i < n) {
    const a0 = pts[i - 1], b0 = pts[i]
    const batchW = (liveWidth(d, a0) + liveWidth(d, b0)) * 0.5
    ctx.beginPath()
    ctx.lineWidth = batchW
    const a0x = a0.sx ?? a0.x, a0y = a0.sy ?? a0.y
    ctx.moveTo(d.lastMidX ?? a0x, d.lastMidY ?? a0y)
    while (i < n) {
      const a = pts[i - 1], b = pts[i]
      const segW = (liveWidth(d, a) + liveWidth(d, b)) * 0.5
      if (Math.abs(segW - batchW) > mergeEps) break
      const ax = a.sx ?? a.x, ay = a.sy ?? a.y
      const bx = b.sx ?? b.x, by = b.sy ?? b.y
      if (hasQuad) {
        const mx = (ax + bx) * 0.5
        const my = (ay + by) * 0.5
        ctx.quadraticCurveTo(ax, ay, mx, my)
        d.lastMidX = mx
        d.lastMidY = my
      } else {
        ctx.lineTo(bx, by)
        d.lastMidX = bx
        d.lastMidY = by
      }
      i++
    }
    ctx.stroke()
  }
}

// M3 A4：半透明荧光笔整笔单次描边（消除半透明逐段圆帽叠加造成的深色圆珠斑点）
export function paintLiveHighlighter (ctx, d, hasQuad, from = 0) {
  const pts = d.pts
  const n = pts.length
  if (from >= n) return
  const start = Math.max(0, from - 1)
  const p0 = pts[start]
  const x0 = p0.sx ?? p0.x, y0 = p0.sy ?? p0.y
  if (n === 1) {
    ctx.beginPath()
    ctx.arc(x0, y0, d.width / 2, 0, Math.PI * 2)
    ctx.fill()
    d.lastMidX = x0
    d.lastMidY = y0
    return
  }
  ctx.beginPath()
  ctx.lineWidth = d.width
  ctx.moveTo(x0, y0)
  if (hasQuad && n - start >= 3) {
    for (let i = start + 1; i < n - 1; i++) {
      const c = pts[i], nx = pts[i + 1]
      const cx = c.sx ?? c.x, cy = c.sy ?? c.y
      const nxx = nx.sx ?? nx.x, nxy = nx.sy ?? nx.y
      ctx.quadraticCurveTo(cx, cy, (cx + nxx) * 0.5, (cy + nxy) * 0.5)
    }
    const pe = pts[n - 1]
    ctx.lineTo(pe.sx ?? pe.x, pe.sy ?? pe.y)
  } else {
    for (let i = start + 1; i < n; i++) {
      const p = pts[i]
      ctx.lineTo(p.sx ?? p.x, p.sy ?? p.y)
    }
  }
  ctx.stroke()
  const pe = pts[n - 1]
  d.lastMidX = pe.sx ?? pe.x
  d.lastMidY = pe.sy ?? pe.y
}

// 增量段停在中点。每帧将剩余的真实末段补到笔尖，再接可选预测点。
// 保存这一小块，下一帧先恢复，避免旧末段或预测在拐弯时留影。
export function paintLivePenTip (ctx, d, liveCanvas, getBackupCanvas, kx, ky, originX = 0, originY = 0) {
  if (d.tool !== 'pen' || (d.pts.length < 2 && !d.realTip)) return
  const last = d.pts[d.pts.length - 1]
  const end = d.realTip ?? last
  const mid = { x: d.lastMidX, y: d.lastMidY }
  const control = { x: last.sx, y: last.sy }
  const chain = [mid, control, end, ...d.predPts]
  if (mid.x === end.x && mid.y === end.y && !d.predPts.length) return
  const width = liveWidth(d, last)
  d.predPatch = savePredictionPatch(ctx, liveCanvas, getBackupCanvas(), chain, width / 2, kx, ky, originX, originY)
  if (!d.predPatch) return
  ctx.lineWidth = width
  ctx.beginPath()
  ctx.moveTo(mid.x, mid.y)
  if (typeof ctx.quadraticCurveTo === 'function') ctx.quadraticCurveTo(control.x, control.y, end.x, end.y)
  else ctx.lineTo(end.x, end.y)
  for (const p of d.predPts) ctx.lineTo(p.x, p.y)
  ctx.stroke()
}

export function paintLivePen (ctx, d, from, canvas, getBackupCanvas, kx, ky, originX = 0, originY = 0) {
  if (from === 0) {
    const p = d.pts[0]
    ctx.beginPath()
    ctx.arc(p.x, p.y, liveWidth(d, p) / 2, 0, Math.PI * 2)
    ctx.fill()
    d.lastMidX = p.x
    d.lastMidY = p.y
  }
  paintLivePenSegments(ctx, d, from, typeof ctx.quadraticCurveTo === 'function')
  paintLivePenTip(ctx, d, canvas, getBackupCanvas, kx, ky, originX, originY)
}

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

/* ---- M5 仅笔书写（手指书写策略：自动 / 允许 / 仅笔） ---- */

export const TOUCH_MODE_KEY = 'solace.writing.touchMode'
const penActivity = new WeakMap()
const defaultPenSession = {}
export const PEN_AUTO_TTL_MS = 15 * 60 * 1000 // 笔超过 15 分钟未出现自动恢复手指可写
export const TOUCH_MODES = Object.freeze(['auto', 'allow', 'pen'])
export const TOUCH_MODE_LABELS = Object.freeze({
  auto: '自动',
  allow: '允许',
  pen: '仅笔'
})

export function getTouchWriteMode (storage) {
  try {
    const v = storage?.getItem?.(TOUCH_MODE_KEY)
    if (TOUCH_MODES.includes(v)) return v
  } catch { /* 忽略 */ }
  return 'auto'
}

export function setTouchWriteMode (mode, storage) {
  const next = TOUCH_MODES.includes(mode) ? mode : 'auto'
  try { storage?.setItem?.(TOUCH_MODE_KEY, next) } catch { /* 忽略 */ }
  return next
}

// 书写检测只在当前 WebView 会话内生效，落笔时无需读写磁盘。
export function recordPenSeen (storage, now = Date.now()) {
  const key = storage ?? defaultPenSession
  const state = penActivity.get(key)
  if (state) state.seenAt = now
  else penActivity.set(key, { seenAt: now, hinted: false })
}

export function clearPenSeen (storage) {
  penActivity.delete(storage ?? defaultPenSession)
}

export function isPenRecentlySeen (storage, now = Date.now()) {
  const age = now - penActivity.get(storage ?? defaultPenSession)?.seenAt
  return age >= 0 && age <= PEN_AUTO_TTL_MS
}

export function consumeAutoPenHint (storage) {
  const state = penActivity.get(storage ?? defaultPenSession)
  if (!state || state.hinted || getTouchWriteMode(storage) !== 'auto') return false
  state.hinted = true
  return true
}

// 固定画幅草稿没有单指导航，自动模式继续允许手指写。显式「仅笔」在三处均生效。
export function canPointerWrite (pointerType, storage, now = Date.now(), hasTouchNavigation = true) {
  if (pointerType !== 'touch') return true
  const mode = getTouchWriteMode(storage)
  if (mode === 'allow') return true
  if (mode === 'pen') return false
  return !hasTouchNavigation || !isPenRecentlySeen(storage, now)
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

/* ---- M6 笔宽连续范围、稳定器持久化与滑杆控件 ---- */

export const STABILIZER_KEY = 'solace.writing.stabilizer'
export const WIDTH_LIMITS = Object.freeze({
  pen: Object.freeze({ min: 1.2, max: 6.0, step: 0.1, fallback: 2.8 }),
  hl: Object.freeze({ min: 6, max: 24, step: 1, fallback: 12 })
})

export function clampToolWidth (tool, val) {
  const cfg = WIDTH_LIMITS[tool]
  if (!cfg) return Number(val) || 2.8
  const n = Number(val)
  if (!Number.isFinite(n)) return cfg.fallback
  const clamped = Math.max(cfg.min, Math.min(cfg.max, n))
  return cfg.step < 1 ? Math.round(clamped * 10) / 10 : Math.round(clamped)
}

export function isValidToolWidth (tool, val) {
  const cfg = WIDTH_LIMITS[tool]
  if (!cfg) return false
  const n = Number(val)
  return Number.isFinite(n) && n >= cfg.min - 1e-6 && n <= cfg.max + 1e-6
}

export function toolbarWidthBarPx (tool, width) {
  const cfg = WIDTH_LIMITS[tool] || WIDTH_LIMITS.pen
  const w = clampToolWidth(tool, width)
  const t = (w - cfg.min) / Math.max(0.1, cfg.max - cfg.min)
  return Math.round((1.8 + t * 4.2) * 10) / 10
}

export function getStabilizerLevel (storage) {
  try {
    const raw = storage?.getItem?.(STABILIZER_KEY)
    if (raw !== null && raw !== undefined && raw !== '') return clampStabilizer(Number(raw))
  } catch { /* 忽略 */ }
  return STABILIZER_DEFAULT
}

export function setStabilizerLevel (level, storage) {
  const next = clampStabilizer(level)
  try { storage?.setItem?.(STABILIZER_KEY, String(next)) } catch { /* 忽略 */ }
  return next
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
    previewBar.style.background = color || '#fff'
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
