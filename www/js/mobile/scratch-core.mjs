// 下拉临时草稿纯函数内核（零 DOM，可单测）。

export const SNAP_RATIOS = Object.freeze([0.4, 0.6, 0.9])
export const DEFAULT_RATIO = 0.6
export const MIN_OPEN_RATIO = 0.22
export const MAX_OPEN_RATIO = 0.94
export const MAGNET_SNAP_EPS = 0.03
export const OPEN_DRAG_THRESHOLD_PX = 24
export const CLOSE_RELEASE_RATIO = 0.12
export const TWO_FINGER_OPEN_DY_PX = 48
export const TWO_FINGER_MAX_SPREAD_PX = 42

export function clampScratchRatio (ratio) {
  const r = Number(ratio)
  if (!Number.isFinite(r)) return DEFAULT_RATIO
  return Math.max(MIN_OPEN_RATIO, Math.min(MAX_OPEN_RATIO, r))
}

// 下拉把手展开判定：拉出 ≥24px（或快速下甩 ≥12px）即视为有意展开，不强求拉到某个高度。
// 速度是末次移动的纵向速度（px/ms）；短甩没过 24px 时全凭它区分「甩」与「慢慢拖了一点」
export function shouldOpenFromPull (dragDy, _ratio = 0, velocityY = 0) {
  if (!Number.isFinite(dragDy)) return false
  if (dragDy >= OPEN_DRAG_THRESHOLD_PX) return true
  return Number.isFinite(velocityY) && velocityY >= 0.45 && dragDy >= 12
}

// 沉浸/普通阅读态下的双指下滑直呼判定：纵向位移达标、明显向下且非捏合缩放
export function shouldOpenFromTwoFingerSwipe (dy, dx, spreadDelta = 0) {
  return Number.isFinite(dy) && Number.isFinite(dx) && Number.isFinite(spreadDelta) &&
    dy >= TWO_FINGER_OPEN_DY_PX &&
    dy > Math.abs(dx) * 1.35 &&
    Math.abs(spreadDelta) <= TWO_FINGER_MAX_SPREAD_PX
}

// 松手位置是否落在某个停靠档的磁吸范围内（±3%）。浮点尾差算在内：0.43 − 0.4 在
// 双精度里是 0.03000000000000003，不留余量的话恰在边界上会漏吸
export function isMagnetHit (ratio, target) {
  return SNAP_RATIOS.includes(target) && Math.abs(ratio - target) <= MAGNET_SNAP_EPS + 1e-9
}

// 仅在贴近 40%/60%/90% 常用档 ±3% 内轻微磁吸，其余位置保持用户自由拖拽高度
export function magneticSnapRatio (ratio) {
  const clamped = clampScratchRatio(ratio)
  for (const r of SNAP_RATIOS) {
    if (isMagnetHit(clamped, r)) return r
  }
  return Math.round(clamped * 1000) / 1000
}

// 自由高度停靠与上推收起判定；velocityY < 0 表示向上推
export function snapScratchRatio (ratio, velocityY = 0) {
  if (!Number.isFinite(ratio) || ratio < CLOSE_RELEASE_RATIO) return 0
  if (velocityY < -0.6 && ratio < 0.32) return 0
  return magneticSnapRatio(ratio)
}

// 草稿纸逻辑坐标尺寸：固定宽度 1000 单位，高度按 90% 档满屏比例定，
// 在 40%/60% 档时仅揭示上半区，保证字迹不随抽屉高度缩放变形
export function scratchSheetSize (viewW, viewH) {
  const w = Math.max(1, Number(viewW) || 1000)
  const h = Math.max(1, Number(viewH) || 1414)
  return {
    w: 1000,
    h: Math.max(600, Math.round(1000 * (h / w)))
  }
}

export function defaultScratchPaper (theme) {
  return theme === 'ink' ? 'slate' : 'ivory'
}

export function formatScratchTitle (docTitle, page, now = new Date()) {
  const p2 = n => String(n).padStart(2, '0')
  const stamp = `${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())}`
  const clean = String(docTitle || '').trim()
  const pg = Math.floor(Number(page))
  if (clean && Number.isFinite(pg) && pg >= 1) {
    return `《${clean}》P.${pg} 草稿 · ${stamp}`
  }
  return `草稿 · ${stamp}`
}
