// 活动笔画的纯函数（INK-V2 §4），node 可单测。
//
// 活动笔迹增量描边，最终轮廓由 perfect-freehand 生成。这里定义两者共用的线宽规则
// （liveWidth）与「有效采样 + 人造压感」状态机（newModel/feed，与库同款）。
//
// 线宽两端一致（第七轮审查修复）：逐点的压感与「压感 → 线宽」的换算，成稿与
// 活动折线走同一条链、同一个公式（penPressureStep / trackPenPressure / liveWidth；
// 成稿端 ink-render.mjs 的 easePenPressure 与 strokeOpts 引用同一组常量），抬笔时
// 线宽不再跳变。两端仍不一致的只有两处，都是成稿的几何处理、不是线宽规则：
// · 出锋：长笔画的起收端收尖（ink-render computeStrokeTaper），落笔过程不出锋
// · 人造压感链的插值系数：活动折线固定 0.15（STREAMLINE.other），成稿按笔画
//   长短在 0.16–0.26 之间取（strokeOpts）——手指画的笔，链上有效采样略有出入

// streamline 取值表。现状只有 other（0.15）在用：荧光笔成稿（ink-render
// strokeOpts → streamlineFor），以及手指/鼠标画笔时人造压感链的插值系数
// （ink.js / sketch-surface.js 建模型）。笔的成稿不用本表（见文件头）。
// 取 0.15 的来由：轮廓中心线相对原始采样的滞后不超过最细笔宽（1.5 页面
// 单位）——每采样前进 10 单位时 0.1 → 0.93、0.15 → 1.46；0.3 是 3.42，超限不取
export const STREAMLINE = Object.freeze({ pen: 0.1, other: 0.15 })

/* ---- 真压感笔的压感链（落笔过程与成稿共用） ---- */

// 压感下限 / 一阶低通系数 / 压感→线宽的幅度。成稿端的 PEN_TUNING（ink-render）
// 引用这同一组值，两端只此一处定义
export const PEN_PRESSURE = Object.freeze({
  floor: 0.24, // 轻压下限：最轻落笔（0.02）的线宽仍有标称的约 0.82 倍，不细成发丝
  smoothing: 0.30, // 压感一阶低通系数（Atrament pressureSmoothing = 0.3）
  thinning: 0.38, // 真手写笔 thinning：压感从 0 到 1，线宽从 0.62× 到 1.38×
  fingerThinning: 0.19 // M4 手指/鼠标人造压感幅度减半：线宽 0.81×~1.19×，快写小字更平缓清晰
})

// 真人书写样本的压区为 0.031–0.152。三处斜率让轻落笔、常用压力与强压力连续过渡。
export const LIGHT_PRESSURE_CURVE = 1
const LIGHT_CONTACT = { raw: 0.031, value: 0.031, slope: 1 }
const FIRM_CONTACT = { raw: 0.152, value: 0.46, slope: 0.44 }
const NORMAL_PRESSURE = { raw: 0.62, value: 0.62, slope: 1 }

function remapLightPressure (raw) {
  if (raw <= LIGHT_CONTACT.raw || raw >= NORMAL_PRESSURE.raw) return raw
  const isLight = raw <= FIRM_CONTACT.raw
  const start = isLight ? LIGHT_CONTACT : FIRM_CONTACT
  const end = isLight ? FIRM_CONTACT : NORMAL_PRESSURE
  const span = end.raw - start.raw
  const t = (raw - start.raw) / span
  // Hermite 插值使节点两侧的线宽变化率也一致。
  return start.value + (end.value - start.value) * t * t * (3 - 2 * t) +
    span * t * (1 - t) * (start.slope * (1 - t) - end.slope * t)
}

// 链首传 null。先按笔迹的曲线校准原始压力，再抬高轻压下限并执行一阶低通。
export function penPressureStep (prev, raw, pressureCurve) {
  const { floor, smoothing } = PEN_PRESSURE
  const clamped = Math.min(1, Math.max(0.02, Number.isFinite(raw) ? raw : 0.5))
  const input = pressureCurve === LIGHT_PRESSURE_CURVE ? remapLightPressure(clamped) : clamped
  const mapped = floor + (1 - floor) * Math.pow(input, 0.85)
  return prev === null ? mapped : mapped - (mapped - prev) * smoothing
}

// 真压感的笔：采样入列时记下它在成稿压感链上的取值（pt.f），活动折线据此
// 取线宽。s 是进行中的笔画，链的上一环记在 s.lp；pt.f 只活在落笔过程，
// 落盘走 encodeStroke，只取采样的 x / y / p。人造压感的笔与荧光笔不用链
export function trackPenPressure (s, pt) {
  if (s.tool !== 'pen' || s.simPressure) return
  pt.f = s.lp = penPressureStep(s.lp ?? null, pt.p, s.pressureCurve)
}

// 按笔迹自身的标记判定输入类型（渲染可由数据重放）：有真压感的笔迹来自
// 手写笔，取 pen；荧光笔与手指/鼠标画的笔取 other
export function streamlineFor (s) {
  return s.tool === 'pen' && s.pressure ? STREAMLINE.pen : STREAMLINE.other
}

/* ---- 线宽模型（perfect-freehand getStrokePoints / getStrokeOutlinePoints 的同款规则） ----
   轮廓半径 = 笔宽 × (0.5 − thinning × (0.5 − 压感))，线宽是其两倍：
   荧光笔 thinning 0 → 恒为笔宽；笔 thinning 0.38 → 线宽 = 笔宽 × (0.62 + 0.76 × 压感)。
   压感三种来源，活动折线按此逐一取值（liveWidth）：

   1. 手写笔：采样自带的真压感（pt.p）过压感链（penPressureStep）——不需要模型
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

// 活动折线在采样 pt 处的线宽（页面单位），与成稿轮廓是同一条公式。s 是进行中的
// 笔画 { tool, width, simPressure, vp }：人造压感的笔用 pt.sp（模型给的压感），
// 真压感的笔用 pt.f（入列时记下的压感链，trackPenPressure；没记过则按链首取），
// 荧光笔恒为笔宽
export function liveWidth (s, pt) {
  if (s.tool === 'hl') return s.width
  const thinning = s.simPressure ? PEN_PRESSURE.fingerThinning : PEN_PRESSURE.thinning
  const p = s.simPressure ? (pt.sp ?? s.vp ?? 0.5) : (pt.f ?? penPressureStep(null, pt.p, s.pressureCurve))
  return s.width * (1 - thinning + 2 * thinning * p)
}

/* ---- 采样 ---- */

// M4 自适应采样抽稀门限（页面单位）：
// - 未传 baseWidth 时维持经典 0.5 CSS px / cssPerUnit
// - 传入钢笔 baseWidth 时，笔越细、放大倍率越高则屏幕像素门限越小（下限 0.25 CSS px），
//   保住 3~4mm 小字的急折角与微闭合圈结构
export const SAMPLE_MIN_CSS_PX = 0.5
export const SAMPLE_MIN_CSS_PX_FLOOR = 0.25
export function sampleMinDist (cssPerUnit, baseWidth) {
  if (!(cssPerUnit > 0)) return 1
  if (!(baseWidth > 0)) return SAMPLE_MIN_CSS_PX / cssPerUnit
  const widthFactor = Math.min(1, Math.max(0.5, baseWidth / 2.8))
  const zoomFactor = cssPerUnit > 1 ? (1 / Math.min(1.5, Math.sqrt(cssPerUnit))) : 1
  const cssPx = Math.max(SAMPLE_MIN_CSS_PX_FLOOR, Math.min(SAMPLE_MIN_CSS_PX, SAMPLE_MIN_CSS_PX * widthFactor * zoomFactor))
  return cssPx / cssPerUnit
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
