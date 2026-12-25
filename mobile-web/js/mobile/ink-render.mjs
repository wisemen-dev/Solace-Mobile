// 笔迹纯渲染与编解码（自 ink.js 抽出，ink.js 与 sketch-surface.js 共用）。
// 不直接 import perfect-freehand（由调用方注入 getStroke），确保纯 Node 单测可直接导入。
//
// 真实纸笔触感增强（方案 3A）：
// 1. 保角三抽头去抖 + 自然非线性压感缓动曲线，滤除数字化仪微颤与压感台阶；
// 2. 按笔画弧长与收笔速度自适应起收笔微出锋（短点保持饱满圆点，撇捺提勾自然收锋）；
// 3. 中点二次贝塞尔（quadraticCurveTo）闭合平滑轮廓，彻底消除多边形折角；
// 4. 主墨体（alpha 1.0，保小字对比度）+ 恒定物理像素微浸润柔边（~0.8px, alpha 0.22，
//    只叠在渲染宽 >5 设备像素的粗笔画上），无 shadowBlur 掉帧。
// 线宽（压感链与「压感 → 线宽」的换算）不在本文件定义：与落笔过程共用
// ink-live.mjs 的 PEN_PRESSURE / penPressureStep，抬笔时线宽不跳变。
import { streamlineFor, penPressureStep, PEN_PRESSURE, LIGHT_PRESSURE_CURVE } from './ink-live.mjs'

export function decodePts (s) {
  const step = s.pressure ? 3 : 2
  const out = []
  for (let i = 0; i + 1 < s.pts.length; i += step) {
    const x = s.pts[i], y = s.pts[i + 1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const p = s.pressure ? s.pts[i + 2] : 0.5
    out.push({ x, y, p: Number.isFinite(p) ? p : 0.5 })
  }
  return out
}

// 压感省空间：手指/鼠标且压力全为 0.5 时扁平存 [x,y]；实体笔（带 pressureCurve）
// 即使全程上报恒定 0.5 也保留 pressure: 1 与曲线版本，避免抬笔后退回人造压感导致线宽收缩
export function encodeStroke ({ tool, color, width, pts, stabilizer, pressureCurve }) {
  const uniform = !(tool === 'pen' && pressureCurve !== undefined) && pts.every(pt => pt.p === 0.5)
  const flat = []
  for (const pt of pts) {
    flat.push(pt.x, pt.y)
    if (!uniform) flat.push(pt.p)
  }
  const out = { tool, color, width, pressure: uniform ? 0 : 1, pts: flat }
  if (tool === 'pen' && !uniform && pressureCurve !== undefined) out.pressureCurve = pressureCurve
  const level = clampStabilizer(stabilizer)
  if (tool === 'pen' && level !== STABILIZER_DEFAULT) {
    out.stabilizer = level
    // 保存原笔的尺度，让橡皮切出的短段沿用原来的稳定程度。
    out.stabilizerScale = strokeScaleT(strokeArcLength(pts), width)
  }
  return out
}

// 真实纸笔与小字清晰度调优参数（参考 Saber 默认钢笔零削尖、Atrament 压感低通与下限）：
// 集中收敛于常量表，便于真机试写后微调。压感下限 / 低通系数 / thinning 三项是
// 落笔过程与成稿共用的线宽规则，定义在 ink-live.mjs 的 PEN_PRESSURE（活动折线
// 的 liveWidth 与这里的 easePenPressure、strokeOpts 引用同一组值）
export const PEN_TUNING = Object.freeze({
  lightCurveUntaperedFactor: 18, // 细字实体回放中，短钩保留圆尾以覆盖释压后的末点
  shortStrokeFactor: 6.0,    // 总长 < 6×笔宽（小字笔画/点/短横）零削尖
  denoiseSkipFactor: 8.0,    // 总长 < 8×笔宽跳过三点平滑，保住小字折角与圈结构
  taperStartMaxRatio: 0,     // M3：起笔不出锋（圆头与实时首点墨斑一致，消除抬笔缩头跳变）
  taperEndMaxRatio: 0.075,   // M3：长笔画收笔微出锋占总长上限（7.5%，更克制自然）
  pressureFloor: PEN_PRESSURE.floor,       // 轻压下限（结合 thinning 保证最轻落笔仍 ≥ ~0.82× 标称笔宽）
  pressureSmoothing: PEN_PRESSURE.smoothing, // 压感一阶低通系数（Atrament pressureSmoothing = 0.3）
  thinning: PEN_PRESSURE.thinning,         // 真压感适度粗细变化，兼顾笔锋与小字可读性
  fingerThinning: PEN_PRESSURE.fingerThinning, // M4 手指/鼠标人造压感减半（落笔与成稿共用）
  smoothingShort: 0.34,      // 短笔画低平滑保字形结构
  smoothingLong: 0.56,       // 长笔画自然顺滑
  streamlinePenShort: 0.12,  // 短笔画紧贴笔尖减少圆角吞噬
  streamlinePenLong: 0.22,
  streamlineSimShort: 0.16,
  streamlineSimLong: 0.26,
  featherMinDevicePx: 5.0    // 渲染设备像素宽 > 5px（2.5x 屏上 > 2 CSS px）才叠加外缘柔边，细字保持锐利黑度
})

// 没有稳定器字段的笔迹沿用历史参数。
export const STABILIZER_DEFAULT = 35

export function clampStabilizer (val) {
  if (val == null) return STABILIZER_DEFAULT
  const n = Number(val)
  if (!Number.isFinite(n)) return STABILIZER_DEFAULT
  return Math.max(0, Math.min(100, Math.round(n)))
}

export function strokeScaleT (length, width) {
  return Math.max(0, Math.min(1, (length / width - 4) / 10))
}

// 稳定器只控制中心线插值。smoothing 是轮廓采样参数，仍按笔画尺度选择。
export function resolveStabilizerTuning (level, hasTruePressure, scaleT = 1) {
  const lv = clampStabilizer(level)
  const smoothing = PEN_TUNING.smoothingShort + (PEN_TUNING.smoothingLong - PEN_TUNING.smoothingShort) * scaleT
  const slShort = hasTruePressure ? PEN_TUNING.streamlinePenShort : PEN_TUNING.streamlineSimShort
  const slLong = hasTruePressure ? PEN_TUNING.streamlinePenLong : PEN_TUNING.streamlineSimLong
  const base = slShort + (slLong - slShort) * scaleT
  const streamline = lv <= STABILIZER_DEFAULT
    ? 0.02 + (base - 0.02) * lv / STABILIZER_DEFAULT
    : base + (0.08 + 0.08 * scaleT) * (lv - STABILIZER_DEFAULT) / (100 - STABILIZER_DEFAULT)
  return { smoothing, streamline }
}

function strokeArcLength (pts) {
  if (!Array.isArray(pts) || pts.length < 2) return 0
  let total = 0
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  }
  return total
}

// 保角微去抖：短笔画（< 8×笔宽，常见小字笔画）直接跳过平滑保住小折角与闭合圈；
// 较长笔画首尾端点绝对保留，大折角零平滑，平缓弧线滤除高频锯齿微颤
export function denoiseStrokePoints (pts, width = 2.8) {
  if (!Array.isArray(pts) || pts.length <= 2) return pts
  const wRef = Math.max(0.2, Number(width) || 2.8)
  if (strokeArcLength(pts) < wRef * PEN_TUNING.denoiseSkipFactor) return pts
  const maxShift = Math.max(0.15, wRef * 0.42)
  const out = new Array(pts.length)
  out[0] = pts[0]
  out[pts.length - 1] = pts[pts.length - 1]
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1]
    const b = pts[i]
    const c = pts[i + 1]
    const v1x = b.x - a.x, v1y = b.y - a.y
    const v2x = c.x - b.x, v2y = c.y - b.y
    const l1 = Math.hypot(v1x, v1y)
    const l2 = Math.hypot(v2x, v2y)
    if (l1 < 1e-4 || l2 < 1e-4) {
      out[i] = b
      continue
    }
    const cosA = (v1x * v2x + v1y * v2y) / (l1 * l2)
    // cosA <= 0.15（折角 ≥ ~81°，如横折、竖钩）零平滑保锋芒；0.15..0.75 渐进过渡至 0.20
    const w = cosA <= 0.15
      ? 0
      : (cosA < 0.75 ? ((cosA - 0.15) / 0.60) * 0.20 : 0.20)
    if (w <= 1e-4) {
      out[i] = b
      continue
    }
    let nx = b.x * (1 - 2 * w) + (a.x + c.x) * w
    let ny = b.y * (1 - 2 * w) + (a.y + c.y) * w
    const dx = nx - b.x, dy = ny - b.y
    const shift = Math.hypot(dx, dy)
    if (shift > maxShift) {
      const k = maxShift / shift
      nx = b.x + dx * k
      ny = b.y + dy * k
    }
    out[i] = { x: nx, y: ny, p: b.p }
  }
  return out
}

// 真压感的成稿压感链：逐点过 penPressureStep（与落笔过程 trackPenPressure 同一条链）。
// 设压感下限防止小字轻落笔细成发丝，低通滤除硬件压感抖动避免忽粗忽细
export function easePenPressure (pts, hasTruePressure, pressureCurve) {
  if (!hasTruePressure || !Array.isArray(pts) || !pts.length) return pts
  const out = new Array(pts.length)
  let prev = null
  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i]
    prev = penPressureStep(prev, pt.p, pressureCurve)
    out[i] = { x: pt.x, y: pt.y, p: prev }
  }
  return out
}

// 按笔画尺度自适应计算起收笔出锋（参考 Saber 钢笔策略）：
// 小字/短笔画（总长 < 6×笔宽）完全不收尖，避免点、短横、小撇被削成细针；
// 较长笔画保留克制的出锋（起笔 ≤6%、收笔 ≤12% 总长）
export function computeStrokeTaper (pts, width = 2.8, pressureCurve) {
  const w = Math.max(0.2, Number(width) || 2.8)
  if (!Array.isArray(pts) || pts.length <= 2) return { startTaper: 0, endTaper: 0 }
  let total = 0
  const segs = []
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    total += d
    segs.push(d)
  }
  const untaperedFactor = pressureCurve === LIGHT_PRESSURE_CURVE
    ? PEN_TUNING.lightCurveUntaperedFactor
    : PEN_TUNING.shortStrokeFactor
  if (total < w * untaperedFactor) return { startTaper: 0, endTaper: 0 }
  const avg = total / segs.length
  const tailN = Math.min(3, segs.length)
  let tailSum = 0
  for (let i = segs.length - tailN; i < segs.length; i++) tailSum += segs[i]
  const tailAvg = tailSum / tailN
  const flickBoost = avg > 1e-4 ? Math.min(1.5, Math.max(0.85, tailAvg / avg)) : 1
  return {
    startTaper: PEN_TUNING.taperStartMaxRatio > 0
      ? Math.min(w * 0.9, total * PEN_TUNING.taperStartMaxRatio)
      : 0,
    endTaper: Math.min(w * 1.35 * flickBoost, total * PEN_TUNING.taperEndMaxRatio)
  }
}

export function strokeOpts (s, pts = null) {
  const hl = s.tool === 'hl'
  if (hl) {
    return {
      size: s.width,
      thinning: 0, // 荧光笔恒定宽度（不随速度/压感粗细）
      smoothing: 0.5,
      streamline: streamlineFor(s),
      simulatePressure: false,
      last: true
    }
  }
  const w = Math.max(0.2, Number(s.width) || 2.8)
  const len = pts ? strokeArcLength(pts) : w * 12
  // 笔画尺度因子 0（小字短笔）→ 1（常规长笔）：短笔画降低 smoothing/streamline 保小字细节
  const scaleT = Number.isFinite(s.stabilizerScale)
    ? Math.max(0, Math.min(1, s.stabilizerScale))
    : strokeScaleT(len, w)
  const { smoothing, streamline } = resolveStabilizerTuning(s.stabilizer, !!s.pressure, scaleT)
  const { startTaper, endTaper } = pts ? computeStrokeTaper(pts, w, s.pressureCurve) : { startTaper: 0, endTaper: 0 }
  return {
    size: s.width,
    thinning: s.pressure ? PEN_TUNING.thinning : PEN_TUNING.fingerThinning,
    smoothing,
    streamline,
    simulatePressure: !s.pressure,
    // 不传 easing：perfect-freehand 的 easing 作用于「半径/笔宽」比值（常态 0.5），
    // 套 sin 曲线会让成稿直径膨胀约 41%，与实时预览（ink-live 线性）不一致；
    // 压感曲线已由 easePenPressure 在输入端处理
    start: {
      cap: true,
      taper: startTaper,
      easing: (t) => t * (2 - t)
    },
    end: {
      cap: true,
      taper: endTaper,
      easing: (t) => 1 - Math.pow(1 - t, 3)
    },
    last: true
  }
}

// 笔迹包围盒缓存（页面坐标，已外扩半个笔宽与微柔边余量）：静态层视口化后剔除区域外的
// 笔迹。笔迹对象不可变（切割产生新对象），以对象为键
const bboxCache = new WeakMap()
export function strokeBox (s) {
  if (bboxCache.has(s)) return bboxCache.get(s)
  let b = null
  for (const pt of decodePts(s)) {
    if (!b) b = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y }
    else {
      if (pt.x < b.x0) b.x0 = pt.x
      if (pt.x > b.x1) b.x1 = pt.x
      if (pt.y < b.y0) b.y0 = pt.y
      if (pt.y > b.y1) b.y1 = pt.y
    }
  }
  if (b) {
    const h = s.tool === 'hl' ? (0.5 * s.width + 1) : (0.85 * s.width + 1.5)
    b.x0 -= h; b.y0 -= h; b.x1 += h; b.y1 += h
  }
  bboxCache.set(s, b)
  return b
}

// 中点二次贝塞尔闭合样条描绘：将轮廓控制点转为 C¹ 平滑曲线，彻底消除直线多边形棱角
export function traceSmoothPoly (target, poly) {
  const n = poly.length
  if (!n) return
  if (n < 4 || typeof target.quadraticCurveTo !== 'function') {
    target.moveTo(poly[0][0], poly[0][1])
    for (let i = 1; i < n; i++) target.lineTo(poly[i][0], poly[i][1])
    target.closePath()
    return
  }
  const last = poly[n - 1]
  const first = poly[0]
  target.moveTo((last[0] + first[0]) * 0.5, (last[1] + first[1]) * 0.5)
  for (let i = 0; i < n; i++) {
    const cur = poly[i]
    const next = poly[(i + 1) % n]
    target.quadraticCurveTo(cur[0], cur[1], (cur[0] + next[0]) * 0.5, (cur[1] + next[1]) * 0.5)
  }
  target.closePath()
}

export function fillPoly (ctx, poly) {
  ctx.beginPath()
  traceSmoothPoly(ctx, poly)
  ctx.fill()
}

export function strokePoly (ctx, poly) {
  ctx.beginPath()
  traceSmoothPoly(ctx, poly)
  ctx.stroke()
}

// perfect-freehand 内部有两处写死的像素级常量：getStrokeOutlinePoints 里 `F - b < 3`
// （整段弧长 < 3 单位会跳过全部非末点，使起笔圆帽以整笔长度为半径扫出 3~15 倍粗的半圆墨团），
// 以及单点补 `[1, 1]` 虚拟偏移。它们按屏幕像素标定，而在 PDF/画板页面坐标系下（尤其放大细笔
// width ≈ 0.5~2.8）3 单位远大于笔宽，橡皮切出的短残段会突然膨胀成墨团。
// 求解前将坐标与 size/taper 同步放大到 size ≥ 24 空间再等比缩回，其余比例参数严格不变。
const PERFECT_FREEHAND_REF_SIZE = 24

function computeStrokePoly (getStroke, s, pts) {
  const opts = strokeOpts(s, pts)
  // 2 点真压感残段（常见于橡皮切段）在 perfect-freehand 内补点时 vec.lrp 会丢弃压感回落 0.5；
  // 先补中点保留两端插值压感，避免轻压细笔切段变粗。
  let inPts = pts
  if (pts.length === 2 && s.tool !== 'hl' && s.pressure) {
    const [a, b] = pts
    inPts = [a, { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5, p: (a.p + b.p) * 0.5 }, b]
  }
  const size = Number(opts.size) || 0
  const scale = size > 0 && size < PERFECT_FREEHAND_REF_SIZE ? PERFECT_FREEHAND_REF_SIZE / size : 1
  if (scale === 1) return getStroke(inPts.map(p => [p.x, p.y, p.p]), opts)
  const scaledOpts = {
    ...opts,
    size: size * scale,
    start: opts.start ? { ...opts.start, taper: typeof opts.start.taper === 'number' ? opts.start.taper * scale : opts.start.taper } : opts.start,
    end: opts.end ? { ...opts.end, taper: typeof opts.end.taper === 'number' ? opts.end.taper * scale : opts.end.taper } : opts.end
  }
  const raw = getStroke(inPts.map(p => [p.x * scale, p.y * scale, p.p]), scaledOpts)
  return raw.map(([x, y]) => [x / scale, y / scale])
}

// 渲染器工厂：按注入的 getStroke 缓存平滑二次贝塞尔轮廓 Path2D（或坐标多边形）并绘制笔迹。
export function createInkRenderer (getStroke) {
  const outlineCache = new WeakMap()

  function strokeOutline (s) {
    if (outlineCache.has(s)) return outlineCache.get(s)
    let pts = decodePts(s)
    if (pts.length && s.tool !== 'hl') {
      pts = denoiseStrokePoints(pts, s.width)
      pts = easePenPressure(pts, !!s.pressure, s.pressureCurve)
    }
    const rawPoly = pts.length ? computeStrokePoly(getStroke, s, pts) : []
    let outline = null
    if (rawPoly.length) {
      if (typeof Path2D === 'function') {
        outline = new Path2D()
        traceSmoothPoly(outline, rawPoly)
      } else {
        outline = rawPoly
      }
    }
    outlineCache.set(s, outline)
    return outline
  }

  function paintStroke (ctx, s, pixelScale = 1) {
    const outline = strokeOutline(s)
    if (!outline) return
    if (s.tool === 'hl') {
      ctx.fillStyle = s.color
      if (Array.isArray(outline)) fillPoly(ctx, outline)
      else ctx.fill(outline)
      return
    }
    // 饱满主墨核（alpha 1.0 保小字对比度）+ 仅在粗笔画（渲染宽 > 5 设备像素）时叠加微浸润柔边，
    // 极细小字跳过柔边外圈防止发灰糊边，零 shadowBlur GPU 负担
    const prevAlpha = Number.isFinite(ctx.globalAlpha) ? ctx.globalAlpha : 1
    ctx.fillStyle = s.color
    ctx.globalAlpha = prevAlpha
    if (Array.isArray(outline)) fillPoly(ctx, outline)
    else ctx.fill(outline)

    if (typeof ctx.stroke === 'function') {
      const k = Number.isFinite(pixelScale) && pixelScale > 0 ? pixelScale : 1
      if (s.width * k > PEN_TUNING.featherMinDevicePx) {
        const featherW = Math.min(s.width * 0.28, 0.82 / Math.max(0.25, k))
        if (featherW > 1e-4) {
          ctx.strokeStyle = s.color
          ctx.lineWidth = featherW
          ctx.lineJoin = 'round'
          ctx.lineCap = 'round'
          ctx.globalAlpha = prevAlpha * 0.22
          if (Array.isArray(outline)) strokePoly(ctx, outline)
          else ctx.stroke(outline)
        }
      }
    }
    ctx.globalAlpha = prevAlpha
  }

  // 把一页笔迹画进「以 rg（设备像素，页面局部）为视口」的上下文，k / ky 是每页面
  // 单位的水平与垂直设备像素数（精确双轴对齐，杜绝宽高独立取整引起的纵向微漂）。
  // whole 为真（视口就是整页）不必剔除；否则区域外的笔迹跳过。
  function paintStrokes (ctx, k, rg, strokes, whole, getHlOff, ky = k) {
    const sy = Number.isFinite(ky) && ky > 0 ? ky : k
    ctx.setTransform(k, 0, 0, sy, -rg.x, -rg.y) // 之后一律页面坐标空间
    const visible = (s) => {
      if (whole) return true
      const b = strokeBox(s)
      return !!b && b.x1 * k >= rg.x && b.x0 * k <= rg.x + rg.w && b.y1 * sy >= rg.y && b.y0 * sy <= rg.y + rg.h
    }
    let hasHl = false
    for (const s of strokes) {
      if (s.tool === 'hl') { hasHl = true; continue }
      if (visible(s)) paintStroke(ctx, s, k)
    }
    if (!hasHl) return
    // 荧光笔「不叠深」：同页荧光先在不透明离屏层并集（重叠颜色恒定），再以
    // multiply 一次性合成（压在其下的笔迹透出）
    const off = getHlOff(rg.w, rg.h)
    const octx = off.getContext('2d')
    octx.setTransform(1, 0, 0, 1, 0, 0)
    octx.clearRect(0, 0, rg.w, rg.h)
    octx.setTransform(k, 0, 0, sy, -rg.x, -rg.y)
    for (const s of strokes) if (s.tool === 'hl' && visible(s)) paintStroke(octx, s, k)
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalCompositeOperation = 'multiply'
    ctx.drawImage(off, 0, 0)
    ctx.restore()
  }

  return { strokeOutline, paintStroke, paintStrokes }
}
