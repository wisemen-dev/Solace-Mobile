// 侧边翻页表冠滚轮 · 纯函数层（node 可单测；DOM/SVG/手势在 dial.js）。
//
// 从底部半圆表盘重构为贴右缘的「圆柱机械表冠滚轮」：
// - 相对滚动 + 水平拉远三档变速齿轮（贴边 1× 逐页精调 / 稍内拉 5×~10× 快翻 /
//   再内拉 15×~40× 飞跃），彻底解决旧半圆弧长过短、无法精调的问题；
// - 圆柱透视刻度投影（sin/cos 压缩），模拟实体机械表冠在玻璃槽内滚动；
// - 惯性甩动指数衰减，撞首末页即停、低速吸附整数页；
// - 章节首刻度高亮与跨章判定，配机械棘轮音效。

export const PX_PER_STEP = 14 // 基准步距：每滑动 14 CSS px 走 1 格

// 水平拉远距离 pullX（手指往左离开起点/右缘的 CSS px）→ 当前变速齿轮档位。
// 增量积分（每帧 dy 按当前 gear.step 累加），切档瞬间页码绝不跳变。
// 短书自动裁剪倍率上限，避免小册子一拉就飞掉
export function gearForPull (pullX, total) {
  const n = Math.max(1, Math.floor(Number(total) || 1))
  const px = Number.isFinite(pullX) ? Math.max(0, pullX) : 0
  const maxStep = Math.max(1, Math.ceil(n / 6))
  if (px < 52 || n <= 12) {
    return { level: 0, step: 1, label: '1×', name: '精调' }
  }
  if (px < 118 || n <= 40) {
    const raw = Math.max(5, Math.min(10, Math.round(n / 80)))
    const step = Math.max(2, Math.min(raw, maxStep))
    return { level: 1, step, label: `${step}×`, name: '快翻' }
  }
  const raw = Math.max(15, Math.min(40, Math.round(n / 20)))
  const step = Math.max(5, Math.min(raw, maxStep))
  return { level: 2, step, label: `${step}×`, name: '飞跃' }
}

// 相对滑动增量：dy = prevY - curY（向上拨 dy > 0 → 页码增大）。
// 返回新的连续浮点页码，钳在 [1, total]
export function applyCrownDelta (floatPage, dy, gearStep, total, pxPerStep = PX_PER_STEP) {
  if (total <= 1) return 1
  if (!Number.isFinite(dy) || dy === 0) return Math.max(1, Math.min(total, floatPage))
  const step = Math.max(1, Number(gearStep) || 1)
  const next = floatPage + (dy / pxPerStep) * step
  return Math.max(1, Math.min(total, next))
}

// 滚轮刻度显示分度：精调 1× 时每 1 页一齿；加速档时拉大齿距防过密挤成黑块
export function tickUnitForGear (gearStep) {
  const s = Math.max(1, Number(gearStep) || 1)
  if (s <= 1) return 1
  if (s <= 10) return 5
  return 10
}

// 圆柱透视刻度投影：以连续页码 floatPage 为中心（yNorm = 0），生成滚轮窗口内的
// 可见刻度列表。u ∈ (-1, 1) 映射到滚轮圆柱角 θ = u × π/2：
// - yNorm = sin(θ)（中心最疏，上下两端自然压缩变密）
// - persp = cos(θ)（中心 = 1 最长最亮，两端趋近 0 淡隐进玻璃槽）
// 注意：向上拨 = 往后翻（更大页码从下方滚上来），故 p > floatPage 位于下方（yNorm > 0）
export function visibleTicks (floatPage, total, gearStep, chapterPages = [], halfSpan = 8) {
  if (total <= 1) return []
  const unit = tickUnitForGear(gearStep)
  const span = unit * halfSpan
  const chSet = chapterPages instanceof Set ? chapterPages : new Set(chapterPages)
  const minP = Math.max(1, Math.floor((floatPage - span) / unit) * unit)
  const maxP = Math.min(total, Math.ceil((floatPage + span) / unit) * unit)

  // 收集候选页：按 unit 步进的页 ∪ 首页 ∪ 末页 ∪ 窗口内全部章首页（章首绝不漏画）
  const pages = new Set()
  if (1 >= floatPage - span && 1 <= floatPage + span) pages.add(1)
  if (total >= floatPage - span && total <= floatPage + span) pages.add(total)
  for (let p = Math.max(unit, minP); p <= maxP; p += unit) {
    if (p >= 1 && p <= total) pages.add(p)
  }
  for (const cp of chSet) {
    if (cp >= 1 && cp <= total && Math.abs(cp - floatPage) <= span) pages.add(cp)
  }

  const majorStep = unit === 1 ? 10 : unit === 5 ? 25 : 50
  const midStep = unit === 1 ? 5 : majorStep
  const out = []
  for (const p of [...pages].sort((a, b) => a - b)) {
    const u = (p - floatPage) / span
    if (Math.abs(u) >= 0.995) continue
    const theta = u * (Math.PI / 2)
    const yNorm = Math.sin(theta)
    const persp = Math.cos(theta)
    const isChapter = chSet.has(p)
    const isEnd = p === 1 || p === total
    const isMajor = isEnd || p % majorStep === 0
    const isMid = !isMajor && p % midStep === 0
    out.push({
      page: p,
      u,
      yNorm,
      persp,
      isChapter,
      isMajor,
      isMid,
      isEnd
    })
  }
  return out
}

// 惯性滑行一步（rAF 驱动）：指数摩擦衰减，撞到首页或末页立即停稳；
// 低速（|v| < 0.8 页/秒）直接吸附到最近整数页并结束滑行
export function stepMomentum (floatPage, velocity, dtSec, total) {
  if (total <= 1 || !Number.isFinite(velocity) || Math.abs(velocity) < 0.8) {
    return { page: Math.max(1, Math.min(total, Math.round(floatPage))), velocity: 0, done: true }
  }
  const dt = Math.max(0, Math.min(0.064, dtSec))
  const nextRaw = floatPage + velocity * dt
  if (nextRaw <= 1) return { page: 1, velocity: 0, done: true }
  if (nextRaw >= total) return { page: total, velocity: 0, done: true }
  const nextV = velocity * Math.exp(-5.8 * dt)
  if (Math.abs(nextV) < 0.8) {
    return { page: Math.max(1, Math.min(total, Math.round(nextRaw))), velocity: 0, done: true }
  }
  return { page: nextRaw, velocity: nextV, done: false }
}

// 跨章检测（双向）：从 from 翻到 to 期间是否跨过任意章首页（用于重一档棘轮反馈）
export function crossedChapter (from, to, chapters) {
  if (!Array.isArray(chapters) || !chapters.length || from === to) return false
  const lo = Math.min(from, to)
  const hi = Math.max(from, to)
  for (const ch of chapters) {
    if (ch && ch.page > lo && ch.page <= hi) return true
  }
  return false
}

// 跨次/主刻度的 tick 判定（音效）：从 from 页到 to 页跨过的刻度数与是否含主刻度
export function tickCrossed (from, to, minor, major) {
  if (from === to) return { crossed: 0, major: false }
  const a = Math.min(from, to), b = Math.max(from, to)
  let crossed = 0, hitMajor = false
  for (let p = a + 1; p <= b; p++) {
    if (p % minor === 0) { crossed++; if (p % major === 0) hitMajor = true }
  }
  return { crossed, major: hitMajor }
}
