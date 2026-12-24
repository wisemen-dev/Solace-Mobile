// 阅读页长按圆环交互盘纯函数几何内核（radial-core.mjs）
// 无 DOM 依赖，负责视口安全钳制、起滑防误触门槛、中心死区取消与四扇区滞回判定。

export const RADIAL_OUTER_RADIUS = 92
export const RADIAL_TRACK_RADIUS = 84
export const RADIAL_INNER_RADIUS = 32
export const RADIAL_ICON_RADIUS = 58
export const RADIAL_EDGE_MARGIN = 12
export const RADIAL_ARM_SLOP_PX = 12
export const RADIAL_EDGE_MOVE_MIN = 20
export const RADIAL_HYSTERESIS_DEG = 6
export const RADIAL_LONG_PRESS_MS = 320
export const RADIAL_PRESS_SLOP_PX = 14

export const RADIAL_SECTORS = Object.freeze(['top', 'right', 'bottom', 'left'])

const SECTOR_CENTER_DEG = Object.freeze({
  top: -90,
  right: 0,
  bottom: 90,
  left: 180
})

function angularDistanceDeg (a, b) {
  const diff = (((a - b) % 360) + 540) % 360 - 180
  return Math.abs(diff)
}

/**
 * 将长按落点 (px, py) 钳制为不超出视口与安全区的完整圆盘圆心 (cx, cy)。
 * 极端窄屏/分屏下若容不下完整圆盘直径 + 边距，则自动退化为视口居中。
 */
export function clampRadialCenter (px, py, vw, vh, safe = {}) {
  const w = Number.isFinite(vw) && vw > 0 ? vw : 800
  const h = Number.isFinite(vh) && vh > 0 ? vh : 600
  const safeL = Number.isFinite(safe.left) && safe.left > 0 ? safe.left : 0
  const safeR = Number.isFinite(safe.right) && safe.right > 0 ? safe.right : 0
  const safeT = Number.isFinite(safe.top) && safe.top > 0 ? safe.top : 0
  const safeB = Number.isFinite(safe.bottom) && safe.bottom > 0 ? safe.bottom : 0
  const r = Number.isFinite(safe.radius) && safe.radius > 0 ? safe.radius : RADIAL_OUTER_RADIUS
  const margin = Number.isFinite(safe.margin) && safe.margin >= 0 ? safe.margin : RADIAL_EDGE_MARGIN

  const minX = margin + safeL + r
  const maxX = w - margin - safeR - r
  const minY = margin + safeT + r
  const maxY = h - margin - safeB - r

  const cx = minX <= maxX ? Math.max(minX, Math.min(maxX, px)) : (safeL + (w - safeL - safeR) / 2)
  const cy = minY <= maxY ? Math.max(minY, Math.min(maxY, py)) : (safeT + (h - safeT - safeB) / 2)
  const shifted = Math.hypot(cx - px, cy - py) > 2
  return { cx, cy, shifted }
}

/**
 * 将相对圆心的向量 (dx, dy) 映射为四象限扇区（带 ±6° 跨界滞回防抖）。
 */
export function angleToSector (dx, dy, prevSector = null, hysteresisDeg = RADIAL_HYSTERESIS_DEG) {
  if (!(Math.hypot(dx, dy) > 0)) return prevSector || null
  const deg = Math.atan2(dy, dx) * 180 / Math.PI
  if (prevSector && Object.prototype.hasOwnProperty.call(SECTOR_CENTER_DEG, prevSector)) {
    const h = Number.isFinite(hysteresisDeg) && hysteresisDeg >= 0 ? hysteresisDeg : RADIAL_HYSTERESIS_DEG
    if (angularDistanceDeg(deg, SECTOR_CENTER_DEG[prevSector]) <= 45 + h) {
      return prevSector
    }
  }
  if (deg >= -135 && deg < -45) return 'top'
  if (deg >= -45 && deg < 45) return 'right'
  if (deg >= 45 && deg < 135) return 'bottom'
  return 'left'
}

/**
 * 边缘自适应 + 所见即所得混合命中判定：
 * - 起滑前（手指相对初始落点 P 位移 < 12px）绝不预选扇区，防止贴边圆心内移后松手误触；
 * - 起滑后（armed=true）以视觉圆盘圆心 C 计算极坐标：落回中心死区（r < 32px）即取消，
 *   滑入任一扇区（含外圈延展方向）即锁定对应功能并带 ±6° 滞回；
 * - 贴边长按时 P 离 C 很远（最远约 119px），手指一落就在死区之外——要求离 P 至少
 *   滑出 20px（RADIAL_EDGE_MOVE_MIN）才预选，既防 12–19px 微漂误触，又保证最左缘
 *   P=(20,y) 直接滑到可见左图标中心 (46,y)（26px）时准确高亮（居中长按仍受 r < 32px 约束）。
 */
export function resolveRadialSector ({
  x,
  y,
  px,
  py,
  cx,
  cy,
  armed = false,
  prevSector = null,
  innerRadius = RADIAL_INNER_RADIUS,
  armSlop = RADIAL_ARM_SLOP_PX,
  edgeMoveMin = RADIAL_EDGE_MOVE_MIN,
  hysteresisDeg = RADIAL_HYSTERESIS_DEG
}) {
  const moveDist = Math.hypot(x - px, y - py)
  const nextArmed = Boolean(armed) || moveDist >= armSlop
  const dx = x - cx
  const dy = y - cy
  const distFromCenter = Math.hypot(dx, dy)

  if (!nextArmed) {
    return { armed: false, sector: null, distFromCenter }
  }
  if (distFromCenter < innerRadius || moveDist < edgeMoveMin) {
    return { armed: true, sector: null, distFromCenter }
  }
  const sector = angleToSector(dx, dy, prevSector, hysteresisDeg)
  return { armed: true, sector, distFromCenter }
}
