// 笔迹纯渲染与编解码（自 ink.js 抽出，ink.js 与 sketch-surface.js 共用）。
// 不直接 import perfect-freehand（由调用方注入 getStroke），确保纯 Node 单测可直接导入。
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

export function strokeOpts (s) {
  const hl = s.tool === 'hl'
  return {
    size: s.width,
    thinning: hl ? 0 : 0.5, // 荧光笔恒定宽度（不随速度/压感粗细）
    smoothing: 0.5,
    // 只管收笔后的轮廓：中心线相对采样的滞后不超过最细笔宽（见 ink-live.mjs）
    streamline: streamlineFor(s),
    simulatePressure: hl ? false : !s.pressure, // 无真压感：按速度模拟（重绘结果一致）
    last: true // 末端落在真实终点
  }
}

// 笔迹包围盒缓存（页面坐标，已外扩半个笔宽）：静态层视口化后剔除区域外的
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
    const h = (s.tool === 'hl' ? 0.5 : 0.75) * s.width + 1
    b.x0 -= h; b.y0 -= h; b.x1 += h; b.y1 += h
  }
  bboxCache.set(s, b)
  return b
}

export function fillPoly (ctx, poly) {
  ctx.beginPath()
  ctx.moveTo(poly[0][0], poly[0][1])
  for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i][0], poly[i][1])
  ctx.closePath()
  ctx.fill()
}

// 渲染器工厂：按注入的 getStroke 缓存轮廓 Path2D（或坐标多边形）并绘制笔迹。
export function createInkRenderer (getStroke) {
  const outlineCache = new WeakMap()

  function strokeOutline (s) {
    if (outlineCache.has(s)) return outlineCache.get(s)
    const pts = decodePts(s)
    const poly = pts.length ? getStroke(pts, strokeOpts(s)) : []
    let outline = null
    if (poly.length) {
      if (typeof Path2D === 'function') {
        outline = new Path2D()
        outline.moveTo(poly[0][0], poly[0][1])
        for (let i = 1; i < poly.length; i++) outline.lineTo(poly[i][0], poly[i][1])
        outline.closePath()
      } else {
        outline = poly
      }
    }
    outlineCache.set(s, outline)
    return outline
  }

  function paintStroke (ctx, s) {
    const outline = strokeOutline(s)
    if (!outline) return
    ctx.fillStyle = s.color
    if (Array.isArray(outline)) fillPoly(ctx, outline)
    else ctx.fill(outline)
  }

  // 把一页笔迹画进「以 rg（设备像素，页面局部）为视口」的上下文，k 是每页面
  // 单位的设备像素数。whole 为真（视口就是整页）不必剔除；否则区域外的笔迹跳过。
  // getHlOff(w, h) 由调用方提供离屏荧光笔并集画布，避免跨实例共享画布位图。
  function paintStrokes (ctx, k, rg, strokes, whole, getHlOff) {
    ctx.setTransform(k, 0, 0, k, -rg.x, -rg.y) // 之后一律页面坐标空间
    const visible = (s) => {
      if (whole) return true
      const b = strokeBox(s)
      return !!b && b.x1 * k >= rg.x && b.x0 * k <= rg.x + rg.w && b.y1 * k >= rg.y && b.y0 * k <= rg.y + rg.h
    }
    let hasHl = false
    for (const s of strokes) {
      if (s.tool === 'hl') { hasHl = true; continue }
      if (visible(s)) paintStroke(ctx, s)
    }
    if (!hasHl) return
    // 荧光笔「不叠深」：同页荧光先在不透明离屏层并集（重叠颜色恒定），再以
    // multiply 一次性合成（压在其下的笔迹透出）
    const off = getHlOff(rg.w, rg.h)
    const octx = off.getContext('2d')
    octx.setTransform(1, 0, 0, 1, 0, 0)
    octx.clearRect(0, 0, rg.w, rg.h)
    octx.setTransform(k, 0, 0, k, -rg.x, -rg.y)
    for (const s of strokes) if (s.tool === 'hl' && visible(s)) paintStroke(octx, s)
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalCompositeOperation = 'multiply'
    ctx.drawImage(off, 0, 0)
    ctx.restore()
  }

  return { strokeOutline, paintStroke, paintStrokes }
}
