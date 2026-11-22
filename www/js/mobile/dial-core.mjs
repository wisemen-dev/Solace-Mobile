// 翻页表盘 · 纯函数层（可单测；DOM/SVG/手势在 dial.js）。
// 几何约定：表盘中心为原点，极角 180°=左端=第 1 页 → 0°=右端=末页，
// 上半圆扫过全书页数。规格与拍板过程见 docs/prototype/page-dial-prototype.html
//（丢弃式原型）与 CHANGELOG 0.10.0。

// 页码 → 极角（deg）。total=1 时恒 90（单页书贴顶）
export function pageToDeg (page, total) {
  if (total <= 1) return 90
  return 180 - ((page - 1) / (total - 1)) * 180
}

// 极角 → 页码（角度与页码双向钳位取整）
export function degToPage (deg, total) {
  if (total <= 1) return 1
  deg = Math.max(0, Math.min(180, deg))
  const p = Math.round(1 + (180 - deg) / 180 * (total - 1))
  return Math.max(1, Math.min(total, p))
}

// 四等分内部分点（25%/50%/75%，按总页数计算；端点天然由首末页承担）
export function quartilePages (total) {
  return [1, 2, 3].map((k) => Math.round((total * k) / 4))
    .filter((p) => p > 1 && p < total)
}

// 刻度密度：>200 页密集方案（微 5 / 次 10 / 主 50），短书稀疏（微 2 / 主 25）
export function tickSteps (total) {
  return total > 200 ? { micro: 5, mid: 10, major: 50 } : { micro: 2, mid: 10, major: 25 }
}

// 第一层级大刻度段（第二层级的展开区间）：[k×major, k×major+major]（含
// 两端、相邻段共享边界）——两边界页恰为大刻度线所在页，第二层级段界线
// 与第一层级大刻度径向贯通对齐。注意不是 k×major+1 起段（那样左边界恒
// 差 1 页，原型 v5.3 坐实过）
export function majorSeg (page, total) {
  const major = tickSteps(total).major
  const k = Math.floor(page / major)
  // b 基于未钳的段基（k×major+major）——首段 a 被钳到 1 时右界仍是
  // 第一条 major 刻度（1–50），不是 1+50=51
  const b = Math.min(total, k * major + major)
  const a = Math.max(1, k * major)
  return { a, b }
}

// 基础刻度页集合：微刻度序列 ∪ 四等分页 ∪ 末页（升序去重）。
// 四等分点通常不在微刻度步进序列上（445 页的 223/334 都不是 5 的倍数、
// 160 页的 40/80/120 都不在 1+2k 奇数序列），必须显式并入——原型 v5.1
// 坐实：只按步进循环时四等分标注从未渲染
export function tickPages (total) {
  const { micro } = tickSteps(total)
  const set = new Set()
  for (let p = 1; p <= total; p += micro) set.add(p)
  for (const q of quartilePages(total)) set.add(q)
  set.add(total)
  return [...set].sort((x, y) => x - y)
}

// 渐隐系数（第二层级梳刻度）：焦点处=1，按归一化距离二次衰减，下限 .06
// （近隐没）。焦点=当前指针位置（动态，刻度随针流动）
export function fadeOf (dist, half) {
  const d = Math.abs(dist) / Math.max(1, half)
  return Math.max(.06, 1 - d * d * .94)
}

// 跨次/主刻度的 tick 判定（音效）：从 from 页到 to 页跨过的刻度数与是否
// 含主刻度。返回 { crossed, major }——crossed=0 不响
export function tickCrossed (from, to, minor, major) {
  const a = Math.min(from, to), b = Math.max(from, to)
  let crossed = 0, hitMajor = false
  for (let p = a + 1; p <= b; p++) {
    if (p % minor === 0) { crossed++; if (p % major === 0) hitMajor = true }
  }
  return { crossed, major: hitMajor }
}
