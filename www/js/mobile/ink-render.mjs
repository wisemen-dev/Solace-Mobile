// 笔迹纯渲染与编解码（自 ink.js 抽出，ink.js 与 sketch-surface.js 共用）。
// 不直接 import perfect-freehand（由调用方注入 getStroke），确保纯 Node 单测可直接导入。
//
// 真实纸笔触感增强（方案 3A）：
// 1. 保角三抽头去抖 + 自然非线性压感缓动曲线，滤除数字化仪微颤与压感台阶；
// 2. 按笔画弧长与收笔速度自适应起收笔微出锋（短点保持饱满圆点，撇捺提勾自然收锋）；
// 3. 中点二次贝塞尔（quadraticCurveTo）闭合平滑轮廓，彻底消除多边形折角；
// 4. 主墨体（alpha 0.95）+ 恒定物理像素微浸润柔边（~0.8px, alpha 0.22），无 shadowBlur 掉帧。
import { streamlineFor } from './ink-live.mjs'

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

// 压感省空间：点的压力全为 0.5（手指/鼠标）时扁平存 [x,y]，否则存 [x,y,p]
export function encodeStroke ({ tool, color, width, pts }) {
  const uniform = pts.every(pt => pt.p === 0.5)
  const flat = []
  for (const pt of pts) {
    flat.push(pt.x, pt.y)
    if (!uniform) flat.push(pt.p)
  }
  return { tool, color, width, pressure: uniform ? 0 : 1, pts: flat }
}

// 保角微去抖：首尾端点绝对保留，大折角（> ~69°，如横折、竖钩）自动减弱平滑保住笔锋，
// 平缓弧线滤除手部/触控高频锯齿微颤，且单点偏移不超过 0.42×笔宽
export function denoiseStrokePoints (pts, width = 2.5) {
  if (!Array.isArray(pts) || pts.length <= 2) return pts
  const maxShift = Math.max(0.15, (Number(width) || 2.5) * 0.42)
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

// 真压感非线性曲线 + 三点时域柔化：轻落笔纤细不断墨，重按饱满无突兀竹节纹
export function easePenPressure (pts, hasTruePressure) {
  if (!hasTruePressure || !Array.isArray(pts) || !pts.length) return pts
  const mapped = pts.map((pt) => {
    const raw = Math.min(1, Math.max(0.02, Number.isFinite(pt.p) ? pt.p : 0.5))
    return 0.12 + 0.88 * Math.pow(raw, 0.78)
  })
  if (pts.length <= 2) {
    return pts.map((pt, i) => ({ x: pt.x, y: pt.y, p: mapped[i] }))
  }
  return pts.map((pt, i) => {
    const p = (i === 0 || i === pts.length - 1)
      ? mapped[i]
      : (0.22 * mapped[i - 1] + 0.56 * mapped[i] + 0.22 * mapped[i + 1])
    return { x: pt.x, y: pt.y, p }
  })
}

// 依据笔画弧长与收尾速度自适应计算起收笔出锋：
// 短点（L < 1.85×笔宽，如汉字「点」与标点）零削尖保圆润饱满；长笔画与快挑自然收锋
export function computeStrokeTaper (pts, width = 2.5) {
  const w = Math.max(0.2, Number(width) || 2.5)
  if (!Array.isArray(pts) || pts.length <= 2) return { startTaper: 0, endTaper: 0 }
  let total = 0
  const segs = []
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    total += d
    segs.push(d)
  }
  if (total < w * 1.85) return { startTaper: 0, endTaper: 0 }
  const avg = total / segs.length
  const tailN = Math.min(3, segs.length)
  let tailSum = 0
  for (let i = segs.length - tailN; i < segs.length; i++) tailSum += segs[i]
  const tailAvg = tailSum / tailN
  const flickBoost = avg > 1e-4 ? Math.min(1.8, Math.max(0.85, tailAvg / avg)) : 1
  return {
    startTaper: Math.min(w * 1.35, total * 0.12),
    endTaper: Math.min(w * 3.1 * flickBoost, total * 0.30)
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
  const { startTaper, endTaper } = pts ? computeStrokeTaper(pts, s.width) : { startTaper: 0, endTaper: 0 }
  return {
    size: s.width,
    thinning: 0.46,
    smoothing: 0.66,
    streamline: s.pressure ? 0.24 : 0.28,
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

// 渲染器工厂：按注入的 getStroke 缓存平滑二次贝塞尔轮廓 Path2D（或坐标多边形）并绘制笔迹。
export function createInkRenderer (getStroke) {
  const outlineCache = new WeakMap()

  function strokeOutline (s) {
    if (outlineCache.has(s)) return outlineCache.get(s)
    let pts = decodePts(s)
    if (pts.length && s.tool !== 'hl') {
      pts = denoiseStrokePoints(pts, s.width)
      pts = easePenPressure(pts, !!s.pressure)
    }
    const rawPoly = pts.length ? getStroke(pts.map(p => [p.x, p.y, p.p]), strokeOpts(s, pts)) : []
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
    // 真实纸笔双层墨韵：饱满主墨核（0.95）+ 恒定约 0.8 物理像素微浸润柔边（0.22），
    // 在任意缩放倍率下保持细腻柔和的纸面笔触边缘，零 shadowBlur GPU 负担
    const prevAlpha = Number.isFinite(ctx.globalAlpha) ? ctx.globalAlpha : 1
    ctx.fillStyle = s.color
    ctx.globalAlpha = prevAlpha * 0.95
    if (Array.isArray(outline)) fillPoly(ctx, outline)
    else ctx.fill(outline)

    if (typeof ctx.stroke === 'function') {
      const k = Number.isFinite(pixelScale) && pixelScale > 0 ? pixelScale : 1
      const featherW = Math.min(s.width * 0.32, 0.82 / Math.max(0.25, k))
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
