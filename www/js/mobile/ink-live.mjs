// 活动笔画的纯函数（INK-V2 §4），node 可单测。
//
// 落笔过程用原始采样画增量折线——不做任何平滑，线头恒贴最新采样（零滞后）；
// 收笔后的最终轮廓才由 perfect-freehand 生成。这里定义活动折线的线宽规则
// （liveWidth）与「有效采样 + 人造压感」状态机（newModel/feed，与库同款）。
//
// 成稿与活动折线自 v0.14.0 起不再逐项对齐：笔的最终轮廓在 ink-render.mjs 的
// strokeOpts 里另有取值（压感先过 easePenPressure、thinning 0.46、streamline
// 0.24/0.28、出锋），以成稿平滑为先；活动折线仍是「原始采样 + 原始压感」，
// 收笔瞬间会有轻微收拢。荧光笔两端一致（恒为笔宽）。

// streamline 取值表。现状只有 other（0.15）在用：荧光笔成稿（ink-render
// strokeOpts → streamlineFor），以及手指/鼠标画笔时人造压感链的插值系数
// （ink.js / sketch-surface.js 建模型）。笔的成稿不用本表（见文件头）。
// 取 0.15 的来由：轮廓中心线相对原始采样的滞后不超过最细笔宽（1.5 页面
// 单位）——每采样前进 10 单位时 0.1 → 0.93、0.15 → 1.46；0.3 是 3.42，超限不取
export const STREAMLINE = Object.freeze({ pen: 0.1, other: 0.15 })

// 按笔迹自身的标记判定输入类型（渲染可由数据重放）：有真压感的笔迹来自
// 手写笔，取 pen；荧光笔与手指/鼠标画的笔取 other
export function streamlineFor (s) {
  return s.tool === 'pen' && s.pressure ? STREAMLINE.pen : STREAMLINE.other
}

/* ---- 线宽模型（perfect-freehand getStrokePoints / getStrokeOutlinePoints 的同款规则） ----
   轮廓半径 = 笔宽 × (0.5 − thinning × (0.5 − 压感))，线宽是其两倍：
   荧光笔 thinning 0 → 恒为笔宽；笔 thinning 0.5 → 线宽 = 笔宽 × (0.5 + 压感)。
   压感三种来源，活动折线按此逐一取值（liveWidth；成稿端的取值差异见文件头）：

   1. 手写笔：采样自带的真压感（pt.p）——不需要模型
   2. 荧光笔：不使用压感——不需要模型
   3. 手指 / 鼠标：perfect-freehand 的人造压感——随速度变化。库的两条规则：
      · 哪些采样进轮廓（「有效采样」）、每个有效采样到上一个有效采样的距离，
        由 getStrokePoints 的状态机决定（含一条起笔跳过规则）
      · 有效采样的压感是一条链：第 0 个 = 首批平均压感 vp（前 10 个有效采样
        滚动平均），之后每个 = simPressure(上一个压感, 本段距离, 笔宽)
      newModel / feed 原样移植，只算线宽，不产出几何（活动折线始终画全部
      原始采样；被跳过的采样沿用最近有效采样的压感 pt.sp） */

// perfect-freehand 的插值系数：下一个轮廓点 = 上一个有效点 + (采样 − 上一个有效点) × k
function lerpK (streamline) {
  return 0.15 + (1 - streamline) * 0.85
}

// 人造压感（库内同款）：e = 上一个压感，t = 到上一个有效采样的距离，n = 笔宽
function simPressure (e, t, n) {
  const r = Math.min(1, t / n)
  return Math.min(1, e + (Math.min(1, 1 - r) - e) * (r * 0.275))
}

// 首批平均压感变了：起笔阶段（有效采样不足 10 个）的压感链整条重算，
// 并标记 dirty——之前采样的线宽可能跟着变，调用方下一帧要从头重画
function rechain (m, pts) {
  let p = m.vp
  for (const q of pts) {
    if (q.d !== undefined) p = simPressure(p, q.d, m.size)
    q.sp = p
  }
  m.p = p
  m.dirty = true
}

// 起笔：建线宽模型。pts[0] 是首点（即有效采样 0，压感 = vp 的初值 = 首点压感）
export function newModel (pts, size, streamline) {
  const p = pts[0].p ?? 0.5
  pts[0].sp = p
  return { k: lerpK(streamline), size, x: pts[0].x, y: pts[0].y, run: 0, started: false, kept: 1, vp: p, p, dirty: false }
}

// 喂一个采样（pts 的最后一个元素；pts 必须与收笔后喂给 getStroke 的是同一串
// 点，逐点同步）。喂完：pt.sp 是它的活动压感，m.kept 是有效采样数。起笔阶段
// 每采下一个有效采样都会重算整条压感链（m.dirty 置真，调用方下一帧从头重画）
export function feed (m, pts) {
  const pt = pts[pts.length - 1]
  const tx = m.x + (pt.x - m.x) * m.k
  const ty = m.y + (pt.y - m.y) * m.k
  if (tx === m.x && ty === m.y) { pt.sp = m.p; return } // 插值点与上一有效点重合：不采
  const d = Math.hypot(tx - m.x, ty - m.y)
  m.run += d
  if (!m.started) {
    // 起笔跳过：行进不足一个笔宽之前不采。参考点这期间不动，所以 run 累加的
    // 是各插值点到起点的距离（库的实际行为，照搬）
    if (m.run < m.size) { pt.sp = m.p; return }
    m.started = true
  }
  m.x = tx
  m.y = ty
  m.dist = d // 最新有效采样的段长（调试与对拍用）
  m.kept++
  if (m.kept <= 10) {
    m.vp = (m.vp + simPressure(m.vp, d, m.size)) / 2
    pt.d = d // 起笔阶段的有效采样带上段长，供重算
    rechain(m, pts)
  } else {
    m.p = simPressure(m.p, d, m.size)
    pt.sp = m.p
  }
}

// 活动折线在采样 pt 处的线宽（页面单位）。s 是进行中的笔画
// { tool, width, simPressure, vp }：人造压感的笔用 pt.sp（模型给的压感），
// 真压感的笔用采样自带的压感，荧光笔恒为笔宽
export function liveWidth (s, pt) {
  if (s.tool === 'hl') return s.width
  const p = s.simPressure ? (pt.sp ?? s.vp ?? 0.5) : (pt.p ?? 0.5)
  return s.width * (0.5 + p)
}

/* ---- 采样 ---- */

// 采样抽稀门限：相邻采样在屏幕上不足 0.5 CSS px 的不采。按屏幕像素而非
// 固定页面单位——放大后一个页面单位变粗，固定门限会让慢速笔画出现折线
export const SAMPLE_MIN_CSS_PX = 0.5
export function sampleMinDist (cssPerUnit) {
  return cssPerUnit > 0 ? SAMPLE_MIN_CSS_PX / cssPerUnit : 1
}

/* ---- 缩放折算（落笔粗细与橡皮半径） ---- */

// 缩放折算下限：25% 极小倍率下不把笔宽放大 4 倍失控；>=0.5x 时严格按屏幕等宽折算
export const WIDTH_SCALE_MIN = 0.5

// 落笔粗细换算（页面单位）：
// - 钢笔（pen）：按当前缩放 cssPerUnit (= cssW / baseW) 折算，使落笔时屏幕上的
//   视觉粗细恒等于所选档位（放大 300% 写小字批注精细不臃肿，缩回 100% 随文字等比变细）
// - 荧光笔（hl）：保持页面单位（文字放大 3 倍时荧光笔需等比覆盖整行高度）
export function strokeWidthForScale (tool, baseWidth, cssPerUnit) {
  if (tool !== 'pen' || !(cssPerUnit > 0)) return baseWidth
  const s = Math.max(WIDTH_SCALE_MIN, cssPerUnit)
  return Math.round((baseWidth / s) * 1000) / 1000
}

// 橡皮有效半径换算（页面单位）：放大精擦时屏幕光圈与擦除范围保持稳定，不随放大膨胀
export function eraserRadiusForScale (baseR, cssPerUnit) {
  if (!(cssPerUnit > 0)) return baseR
  const s = Math.max(WIDTH_SCALE_MIN, cssPerUnit)
  return Math.round((baseR / s) * 1000) / 1000
}

/* ---- 活动画布盒子（设备像素，原点 = 页面左上角） ---- */

// 采样包围盒外扩 pad 后对齐到整像素。bb = { x0, y0, x1, y1 }
export function boxFor (bb, pad) {
  const x = Math.floor(bb.x0 - pad)
  const y = Math.floor(bb.y0 - pad)
  return { x, y, w: Math.ceil(bb.x1 + pad) - x, h: Math.ceil(bb.y1 + pad) - y }
}

export function boxContains (box, need) {
  return box.x <= need.x && box.y <= need.y &&
    box.x + box.w >= need.x + need.w && box.y + box.h >= need.y + need.h
}

// 裁到页面栅格内。需求盒在页边处会探出半个线宽，墨迹不画到页外（静态层
// 同样只到页边），探出的部分裁掉——不裁的话页边的笔画永远装不进任何盒子
export function clipBox (box, page) {
  const x = Math.max(0, box.x)
  const y = Math.max(0, box.y)
  return {
    x, y,
    w: Math.max(0, Math.min(page.w, box.x + box.w) - x),
    h: Math.max(0, Math.min(page.h, box.y + box.h) - y)
  }
}

// 余量下限（设备像素）：起笔后的短笔画不至于隔几个采样就重铺一次
export const BOX_SLACK_MIN = 96

// 盒子装不下时按笔画此刻的需求盒重铺：各边外扩「边长的 25% 与下限取大」，
// 再裁到页内。余量按需求盒自己算，不按旧盒子算——旧盒子已含上一轮余量，
// 在它上面再放大只会越滚越大（真机实测：一条只往下长的长笔画把画布撑到
// 页宽的十倍）。新盒子必含 need，已画出的墨迹都在 need 里，旧位图原样
// 搬进新盒子即可，不必从头补画
export function growBox (need, page) {
  const sx = Math.max(need.w * 0.25, BOX_SLACK_MIN)
  const sy = Math.max(need.h * 0.25, BOX_SLACK_MIN)
  return clipBox(boxFor(
    { x0: need.x - sx, y0: need.y - sy, x1: need.x + need.w + sx, y1: need.y + need.h + sy },
    0
  ), page)
}
