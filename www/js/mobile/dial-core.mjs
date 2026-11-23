// 翻页表盘 · 纯函数层（可单测；DOM/SVG/手势在 dial.js）。
// 几何约定：表盘中心为原点，极角 180°=左端=第 1 页 → 0°=右端=末页，
// 上半圆扫过全书页数。规格与拍板过程见 docs/prototype/page-dial-prototype.html
//（丢弃式原型）与 CHANGELOG 0.10.0。

// 页码 → 极角（deg）。total=1 时恒 90（单页书贴顶）
export function pageToDeg (page, total) {
  if (total <= 1) return 90
  return 180 - ((page - 1) / (total - 1)) * 180
}

// 指针落点 → 极角。表盘是上半圆（平底 = 中心水平线）：
// - 平底以下按左右半平面吸附到端点（左=180°/第1页，右=0°/末页）；
//   中心附近留窄死区——旧实现直接 atan2 再 clamp，落到左下会得负角被钳成
//   0°，「拖向起始页却反向跳到末页」（真机坐实）
// - 中心死区（半径 < deadR）返回 null：atan2 奇点附近微移会扫过整圈
// - 平底中心（|dx| < edgeDeadX）返回 null：左右半平面的 180°/0° 分界
//   不连续，留死区避免从底部中央横穿时瞬间跳满全书
// 调用方对 null 一律「不更新」，保持当前页/角度
export function degAtPoint (cx, cy, x, y, deadR = 26, edgeDeadX = 18) {
  const dx = x - cx
  const dy = cy - y
  if (dy < 0) {
    if (Math.abs(dx) < edgeDeadX) return null
    return dx < 0 ? 180 : 0
  }
  if (Math.hypot(dx, dy) < deadR) return null
  return Math.max(0, Math.min(180, Math.atan2(dy, dx) * 180 / Math.PI))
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

// 精调段内：落点角度 → 页码。把角度从段的两端角域
// [pageToDeg(wa), pageToDeg(wb)] 线性映射回 [wa, wb] 再钳位取整。
// 旧实现把整个 0–180° 拉伸到 [wa,wb]（180-deg 直接除以 180）——落指在
// 段中部时会瞬间跳到段首附近（445 页书长按 137 落指即跳 115；0.11.0
// 审查坐实），可视精调带也只对应其中约 20°。修法以段角域为分母。
export function refinePageAt (deg, wa, wb, total) {
  if (!Number.isFinite(deg) || !Number.isFinite(total) || total <= 0) return wa
  if (wa === wb) return wa
  const degA = pageToDeg(wa, total) // 段左界页的较大角
  const degB = pageToDeg(wb, total) // 段右界页的较小角
  const span = degA - degB
  if (!(span > 0)) return wa
  const p = wa + ((degA - deg) / span) * (wb - wa)
  return Math.max(wa, Math.min(wb, Math.round(p)))
}

// 精调会话内：把落点角度钳到段的角域 [pageToDeg(wb), pageToDeg(wa)]。
// 页码由 refinePageAt 钳位还不够——指针/读数弧/刻度点亮都以 needleDeg
// 为准，手指滑出带外时若不钳，指针会跑到整盘另一侧（真机坐实：137 段
// [100,150] 滑到 60° 时页码 150、指针却在 60°），带外刻度被误点亮。
// 带内仍返回原角度，连续跟手与焦点渐隐不受影响。
export function clampSegDeg (deg, wa, wb, total) {
  if (!Number.isFinite(deg)) return deg
  const degA = pageToDeg(wa, total)
  const degB = pageToDeg(wb, total)
  return Math.max(degB, Math.min(degA, deg))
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
// · 四等分点必须显式并入（原型 v5.1 坐实）：445 页的 223/334 不是 5 的
//   倍数、160 页的 40/80/120 不在 1+2k 奇数序列，只按步进循环会漏
// · 主刻度倍数（50k/25k 的偶数倍）**不并入**——0.10.2 审查轮曾试并入
//   （密集书主刻度从未渲染的预存缺陷 + 等角节奏），用户看过真机后拍板
//   否决：「大刻度不要那么多，按原来的就行」。勿再自作主张加回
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
