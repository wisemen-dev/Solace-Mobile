// 空白画板双指缩放与拖拽平移的纯函数内核（零 DOM，可单测）。
// 坐标系：以画板宿主容器（#boardStageHost）左上角为原点，单位 CSS px。

export const SKETCH_ZOOM_MIN = 0.5
export const SKETCH_ZOOM_MAX = 5.0
export const SKETCH_MAX_RASTER_PX = 6_000_000

export function clampSketchZoom (z) {
  const n = Number(z)
  if (!Number.isFinite(n) || n <= 0) return 1
  return Math.min(SKETCH_ZOOM_MAX, Math.max(SKETCH_ZOOM_MIN, n))
}

// 适应屏幕基准矩形（zoom = 1 时的宽高与起点）
// mode: 'contain'（整页完整居中） | 'fill-width'（按视口宽度铺满，无左右留白）
export function fitBoardRect (hostW, hostH, pageW, pageH, pad = 16, mode = 'contain') {
  const hw = Math.max(1, Number(hostW) || 1)
  const hh = Math.max(1, Number(hostH) || 1)
  const pw = Math.max(1, Number(pageW) || 1000)
  const ph = Math.max(1, Number(pageH) || 1414)
  const p = typeof pad === 'number'
    ? { top: pad, right: pad, bottom: pad, left: pad }
    : { top: 16, right: 16, bottom: 16, left: 16, ...pad }
  const availW = Math.max(1, hw - p.left - p.right)
  const availH = Math.max(1, hh - p.top - p.bottom)
  const fitScale = mode === 'fill-width'
    ? (availW / pw)
    : Math.min(availW / pw, availH / ph)
  const baseW = Math.max(1, Math.round(pw * fitScale))
  const baseH = Math.max(1, Math.round(ph * fitScale))
  const centerX = Math.round(p.left + (availW - baseW) / 2)
  const centerY = (mode === 'fill-width' && baseH > availH)
    ? p.top
    : Math.round(p.top + (availH - baseH) / 2)
  return { baseW, baseH, centerX, centerY, fitScale, hostW: hw, hostH: hh, mode }
}

// 按当前平板书写区实际比例生成全屏画板逻辑尺寸（w 固定 1000，h 贴合可用区高宽比）
export function screenBoardSize (viewW, viewH, headerH = 56) {
  const w = Math.max(300, Number(viewW) || 1000)
  const h = Math.max(300, (Number(viewH) || 1414) - Math.max(0, Number(headerH) || 0))
  return {
    w: 1000,
    h: Math.max(500, Math.min(2200, Math.round(1000 * (h / w))))
  }
}

// 平移边界约束：任何倍率下都允许把画纸拖到便于单手书写的舒适位置，同时保证
// 至少留出 keepX × keepY 的可见边角在视口内，防止画纸完全拖丢
export function clampSketchPan ({ panX, panY, zoom, baseW, baseH, hostW, hostH }) {
  const visW = baseW * zoom
  const visH = baseH * zoom
  const keepX = Math.min(visW, Math.max(80, Math.round(hostW * 0.25)))
  const keepY = Math.min(visH, Math.max(80, Math.round(hostH * 0.25)))
  const minX = keepX - visW
  const maxX = hostW - keepX
  const minY = keepY - visH
  const maxY = hostH - keepY
  return {
    panX: Math.min(maxX, Math.max(minX, panX)),
    panY: Math.min(maxY, Math.max(minY, panY))
  }
}

// 一帧双指捏合+拖拽：保持捏合启动瞬间中点 m0 下方的画纸点锚定在当前中点 m 下方
export function stepPinchPan ({ zoom0, panX0, panY0, m0, d0, p1, p2, m, d, baseW, baseH, hostW, hostH }) {
  const curM = m || { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }
  const curD = Number.isFinite(d) ? d : Math.hypot(p1.x - p2.x, p1.y - p2.y)
  const zoom = d0 > 8 ? clampSketchZoom(zoom0 * (curD / d0)) : zoom0
  const ax = (m0.x - panX0) / Math.max(0.01, zoom0)
  const ay = (m0.y - panY0) / Math.max(0.01, zoom0)
  const rawX = curM.x - ax * zoom
  const rawY = curM.y - ay * zoom
  return {
    zoom,
    ...clampSketchPan({ panX: rawX, panY: rawY, zoom, baseW, baseH, hostW, hostH })
  }
}

// 双指采样速度自适应低通滤波：静止死区滤除电容微颤，慢捏平滑，快捏零滞后
export function smoothSketchPinch (prev, raw) {
  if (!prev) return { mx: raw.mx, my: raw.my, dist: raw.dist }
  const dm = Math.hypot(raw.mx - prev.mx, raw.my - prev.my)
  const dd = Math.abs(raw.dist - prev.dist)
  if (dm < 0.35 && dd < 0.45) return prev
  const speed = Math.max(dm, dd)
  const alpha = speed >= 9 ? 1 : 0.42 + (speed / 9) * 0.58
  return {
    mx: prev.mx + (raw.mx - prev.mx) * alpha,
    my: prev.my + (raw.my - prev.my) * alpha,
    dist: prev.dist + (raw.dist - prev.dist) * alpha
  }
}

// 落定光栅分辨率：在 dpr 下保持清晰，同时按 SKETCH_MAX_RASTER_PX 封顶防爆显存
export function rasterDimensions (visW, visH, dpr, maxPixels = SKETCH_MAX_RASTER_PX) {
  const rawW = Math.max(1, Math.round(visW * dpr))
  const rawH = Math.max(1, Math.round(visH * dpr))
  const area = rawW * rawH
  if (area <= maxPixels) return { W: rawW, H: rawH }
  const f = Math.sqrt(maxPixels / area)
  return {
    W: Math.max(1, Math.round(rawW * f)),
    H: Math.max(1, Math.round(rawH * f))
  }
}

export function isNearDefaultView ({ zoom, panX, panY, baseW, baseH, hostW, hostH, centerX, centerY }) {
  const cx = Number.isFinite(centerX) ? centerX : (hostW - baseW) / 2
  const cy = Number.isFinite(centerY) ? centerY : (hostH - baseH) / 2
  return Math.abs(zoom - 1) < 0.01 &&
    Math.abs(panX - cx) <= 2 &&
    Math.abs(panY - cy) <= 2
}

// 旋屏/尺寸变化时若处于缩放或拖拽态，保留旧视口中心对应的归一化纸面坐标
export function remapViewOnResize ({ view, oldFit, newFit }) {
  const oldVisW = Math.max(1, oldFit.baseW * view.zoom)
  const oldVisH = Math.max(1, oldFit.baseH * view.zoom)
  const u = (oldFit.hostW / 2 - view.panX) / oldVisW
  const v = (oldFit.hostH / 2 - view.panY) / oldVisH
  const rawX = newFit.hostW / 2 - u * (newFit.baseW * view.zoom)
  const rawY = newFit.hostH / 2 - v * (newFit.baseH * view.zoom)
  return {
    zoom: view.zoom,
    ...clampSketchPan({
      panX: rawX,
      panY: rawY,
      zoom: view.zoom,
      baseW: newFit.baseW,
      baseH: newFit.baseH,
      hostW: newFit.hostW,
      hostH: newFit.hostH
    })
  }
}

// 邻近判定：判断落笔点是否落在目标矩形的遮挡邻近带内
export function isPointNearRect (x, y, rect, { padX = 24, padTop = 48, padBottom = 24 } = {}) {
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return false
  return x >= rect.left - padX && x <= rect.right + padX &&
    y >= rect.top - padTop && y <= rect.bottom + padBottom
}
