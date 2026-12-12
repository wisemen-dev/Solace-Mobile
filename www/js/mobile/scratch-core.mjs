// 下拉临时草稿纯函数内核（零 DOM，可单测）。

export const SNAP_RATIOS = Object.freeze([0.4, 0.6, 0.9])
export const DEFAULT_RATIO = 0.6
export const OPEN_DRAG_THRESHOLD_PX = 24
export const OPEN_RELEASE_RATIO = 0.30
export const CLOSE_RELEASE_RATIO = 0.15

export function shouldOpenFromPull (dragDy, ratio) {
  return dragDy >= OPEN_DRAG_THRESHOLD_PX && ratio >= OPEN_RELEASE_RATIO
}

// 停靠吸附与上推收起判定；velocityY > 0 表示向下甩，< 0 表示向上推
export function snapScratchRatio (ratio, velocityY = 0) {
  if (!Number.isFinite(ratio) || ratio < CLOSE_RELEASE_RATIO) return 0
  if (velocityY < -0.6 && ratio < 0.45) return 0
  const bias = Math.max(-0.18, Math.min(0.18, velocityY * 0.12))
  const target = ratio + bias
  let best = SNAP_RATIOS[0]
  let bestDist = Infinity
  for (const r of SNAP_RATIOS) {
    const d = Math.abs(target - r)
    if (d < bestDist) {
      bestDist = d
      best = r
    }
  }
  return best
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
