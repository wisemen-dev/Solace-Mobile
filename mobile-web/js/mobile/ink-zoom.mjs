// 双指平移与捏合缩放、墨迹静态层视口化的纯函数（INK-V2 §6/§7），node 可单测。
// DOM 与手势编排在 ink.js。

// 缩放范围（绝对比例，CSS px / 页面单位）：与 preview.js 的 ＋/− 按钮同一组
// 常量，捏合后即「手动百分比」。哨兵测试读 preview.js 源码锁定同值
export const ZOOM_MIN = 0.25
export const ZOOM_MAX = 6

// 比例钳制在缩放范围内。lo 给「起始比例已经低于下限」的场合留口子（超大的
// 页面在窄窗口里，适应模式算出来的比例可能不到 25%）：向内捏到起始比例为止，
// 否则「捏小」会被下限顶成放大
export const clampScale = (s, lo = ZOOM_MIN) => Math.min(ZOOM_MAX, Math.max(lo, s))

/* ---- 手势 ---- */

// 一帧手势的变换。s0 是切到变换模式时的绝对比例，d0 / mid0 是当时的两指
// 间距与中点，p1 / p2 是当前两指位置（client 坐标）。返回：
//   scale —— 目标绝对比例（已按缩放范围钳制）
//   r     —— 相对切换时的倍率 = scale / s0
//   dx/dy —— 中点相对切换时的位移
// 图层按「origin + d + r × (p − origin)」变换（origin 取切换时的中点），所以
// 切换时中点下的页面内容跟着两指中点走（再经 clampFrame 约束，见下）
export function pinchFrame (s0, d0, mid0, p1, p2) {
  const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }
  if (!(d0 > 0)) return { scale: s0, r: 1, dx: mid.x - mid0.x, dy: mid.y - mid0.y }
  const scale = clampScale(s0 * Math.hypot(p1.x - p2.x, p1.y - p2.y) / d0, Math.min(ZOOM_MIN, s0))
  return { scale, r: scale / s0, dx: mid.x - mid0.x, dy: mid.y - mid0.y }
}

// 把一帧的平移约束在「落定后布局能给的位置」内：页面此刻摆哪儿、落定后就
// 停在哪儿，不会跳。页面某一边长于滚动窗口的可用区时，它的前缘可在
// [窗口长 − 后内距 − 边长, 前内距] 之间（正是滚动范围）；短于可用区时落定后
// 会被摆放成 align（横向与纵向均居中，与 mobile.css 的 margin: auto 对齐），
// 手势期间就照这个位置摆。
// box 是页面盒子（不含变换）相对滚动窗口的位置，origin 是变换原点（页面局部
// CSS px）：页面局部点 p 经变换落在 box + d + r × (p − origin)。
// port = { w, h, padL, padR, padT, padB }
export function clampFrame ({ dx, dy, r, box, origin, pageW, pageH, port, centerY = true }) {
  const axis = (d, b, o, size, padA, padB, win, center) => {
    const avail = win - padA - padB
    const fits = size <= avail
    const lo = fits ? (center ? padA + (avail - size) / 2 : padA) : win - padB - size
    const hi = fits ? lo : padA
    const edge = b + d + (1 - r) * o // 页面前缘此刻的位置
    return Math.min(hi, Math.max(lo, edge)) - b - (1 - r) * o
  }
  return {
    dx: axis(dx, box.x, origin.x, pageW * r, port.padL, port.padR, port.w, true),
    dy: axis(dy, box.y, origin.y, pageH * r, port.padT, port.padB, port.h, centerY)
  }
}

// 双指采样速度自适应低通滤波：静止持握进入死区彻底滤除电容屏微颤，
// 慢速微捏平滑抑抖（α=0.42），常规与快速捏合线性放开至 1.0 零滞后
export function smoothPinchSample (prev, raw) {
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

// 落定后的滚动位置（CSS px）。anchor 是手势结束时落在视口 target 处的页面
// 内容点（旧布局的页面局部坐标）；新布局下它放大 r 倍、画布位于滚动内容的
// canvasOffset 处——让它仍落在 target。target / canvasOffset 都以滚动窗口的
// 左上角为原点。结果可能越出滚动范围（锚点靠近页边时），由浏览器钳制
export function settleScroll ({ anchor, target, r, canvasOffset }) {
  return {
    left: canvasOffset.x + anchor.x * r - target.x,
    top: canvasOffset.y + anchor.y * r - target.y
  }
}

/* ---- 静态层区域（设备像素，页面局部） ---- */

// 静态层上限：1000 万设备像素（§7.3）
export const REGION_BUDGET = 10e6
// 手势画布上限：800 万设备像素（§7.3）
export const GESTURE_BUDGET = 8e6
// 可见区域四周的余量：滚动窗口宽高的 25%
export const MARGIN_RATIO = 0.25

// 当前静态层区域。pageW/pageH 是整页的墨迹栅格尺寸，view 是滚动窗口里的
// 可见页面矩形 { x0, y0, x1, y1 }，margin 是四周余量 { x, y }。
// 整页在预算内 → 整页（适应宽度下的现状，永不重算）；否则可见区域外扩余量、
// 裁到页面边界，超预算时按比例收缩余量——可见区域本身不裁：滚动窗口比
// 预算还大时（视口超 1000 万设备像素）区域会超预算，可见的墨迹不能没有
export function computeRegion ({ pageW, pageH, view, margin, budget = REGION_BUDGET }) {
  const W = Math.max(1, Math.round(pageW))
  const H = Math.max(1, Math.round(pageH))
  if (W * H <= budget) return { x: 0, y: 0, w: W, h: H }
  const clip = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
  // 页面整体不在窗口内（可见矩形为空）时退化成一点，按余量框出区域
  const cx = clip(Math.round((view.x0 + view.x1) / 2), 0, W)
  const cy = clip(Math.round((view.y0 + view.y1) / 2), 0, H)
  const vx0 = clip(Math.floor(view.x0), 0, W)
  const vy0 = clip(Math.floor(view.y0), 0, H)
  const vx1 = clip(Math.ceil(view.x1), 0, W)
  const vy1 = clip(Math.ceil(view.y1), 0, H)
  const bx0 = Math.min(vx0, vx1, cx)
  const by0 = Math.min(vy0, vy1, cy)
  const bx1 = Math.max(vx0, vx1, cx)
  const by1 = Math.max(vy0, vy1, cy)
  const box = (f) => ({
    x0: Math.max(0, bx0 - margin.x * f),
    y0: Math.max(0, by0 - margin.y * f),
    x1: Math.min(W, bx1 + margin.x * f),
    y1: Math.min(H, by1 + margin.y * f)
  })
  // 对齐整像素后的盒子（面积随余量系数单调不减）。余量系数取 [0, 1] 内面积
  // 不超预算的最大者，二分即可；按对齐后的面积算，免得取整后又冒出预算
  const final = (f) => {
    const b = box(f)
    const x = Math.floor(b.x0)
    const y = Math.floor(b.y0)
    return { x, y, w: Math.max(1, Math.ceil(b.x1) - x), h: Math.max(1, Math.ceil(b.y1) - y) }
  }
  const area = (b) => b.w * b.h
  let lo = 0
  let hi = 1
  if (area(final(1)) > budget) {
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2
      if (area(final(mid)) > budget) hi = mid
      else lo = mid
    }
  } else lo = 1
  return final(lo)
}

// 可见区域是否进到了余量的内半区（某一侧距区域边不足一半余量，且该侧还没到
// 页边）：是则该重算区域，把余量重新铺满
export function needShift (region, view, margin, pageW, pageH) {
  if (region.x > 0 && view.x0 - region.x < margin.x / 2) return true
  if (region.y > 0 && view.y0 - region.y < margin.y / 2) return true
  if (region.x + region.w < pageW && region.x + region.w - view.x1 < margin.x / 2) return true
  if (region.y + region.h < pageH && region.y + region.h - view.y1 < margin.y / 2) return true
  return false
}

// 手势画布的栅格系数：整页在预算内用 1（即原分辨率），否则按面积缩到预算内
export function gestureK (pageW, pageH, budget = GESTURE_BUDGET) {
  const area = Math.max(1, pageW) * Math.max(1, pageH)
  return area > budget ? Math.sqrt(budget / area) : 1
}
