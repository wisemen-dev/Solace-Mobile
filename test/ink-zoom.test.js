// 双指捏合与静态层视口化的纯函数单测（INK-V2 §6/§7）：变换帧、落定滚动、
// 区域计算与重算判定；另有三处哨兵——缩放常量与 preview.js 同值、上游钩子与
// 事件已同步进 www、手势变换的 CSS 规则在位。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ZOOM_MIN, ZOOM_MAX, REGION_BUDGET, GESTURE_BUDGET, clampScale,
  pinchFrame, clampFrame, settleScroll, computeRegion, needShift, gestureK, smoothPinchSample
} from '../mobile-web/js/mobile/ink-zoom.mjs'

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}：${a} ≠ ${b}`)

test('哨兵：缩放范围与 preview.js 的 ＋/− 同值；上游钩子、事件与 isMobile 分支已同步', () => {
  const preview = read('../www/js/preview.js')
  assert.equal(ZOOM_MIN, Number(preview.match(/const ZOOM_MIN = ([\d.]+)/)[1]))
  assert.equal(ZOOM_MAX, Number(preview.match(/const ZOOM_MAX = ([\d.]+)/)[1]))
  assert.match(preview, /window\.__previewZoomTo = /)
  assert.match(preview, /fireWin\('solace-page-rendered'/)
  assert.match(preview, /window\.solace\?\.isMobile \? Math\.max\(0\.2, zoom\)/)
  assert.equal(clampScale(0.01), ZOOM_MIN)
  assert.equal(clampScale(99), ZOOM_MAX)
  assert.equal(clampScale(1.5), 1.5)
})

test('哨兵：手势变换的一条 CSS 规则同时作用于 PDF 画布、墨迹层、摘录文本层', () => {
  const css = read('../mobile-web/css/mobile.css')
  const rule = css.match(/body\.ink-zooming #previewCanvas,\s*body\.ink-zooming \.ink-layer,\s*body\.ink-zooming \.ink-text-layer\s*\{[^}]*\}/)
  assert.ok(rule, '找不到 body.ink-zooming 变换规则')
  assert.match(rule[0], /translate\(var\(--pz-dx, 0px\), var\(--pz-dy, 0px\)\) scale\(var\(--pz-r, 1\)\)/)
})

test('变换帧：两指张开多少倍页面就放大多少倍，中点位移即平移；比例钳制在缩放范围内', () => {
  const s0 = 1.77
  const mid0 = { x: 500, y: 350 }
  // 切换时两指相距 200，中点 mid0
  const p1 = { x: 400, y: 350 }
  const p2 = { x: 600, y: 350 }
  const still = pinchFrame(s0, 200, mid0, p1, p2)
  assert.deepEqual(still, { scale: s0, r: 1, dx: 0, dy: 0 })
  // 张开到 300 且中点右移 40、下移 10：比例 ×1.5，平移跟随中点
  const open = pinchFrame(s0, 200, mid0, { x: 390, y: 360 }, { x: 690, y: 360 })
  near(open.r, 1.5, '倍率')
  near(open.scale, s0 * 1.5, '绝对比例')
  assert.deepEqual([open.dx, open.dy], [40, 10])
  // 合拢到 20：比例 ×0.1，远低于下限 → 钳到 25%，倍率随之是 0.25 / s0
  const close = pinchFrame(s0, 200, mid0, { x: 490, y: 350 }, { x: 510, y: 350 })
  assert.equal(close.scale, ZOOM_MIN)
  near(close.r, ZOOM_MIN / s0, '钳制后的倍率')
  // 张到超过上限 → 钳到 600%
  const wide = pinchFrame(s0, 200, mid0, { x: -5000, y: 350 }, { x: 5000, y: 350 })
  assert.equal(wide.scale, ZOOM_MAX)
})

test('起始比例低于下限时（超大页面在窄窗口里，适应模式给 22%）：向内捏到起始比例为止，不会被下限顶成放大', () => {
  const s0 = 0.22
  const mid0 = { x: 500, y: 350 }
  // 合拢一半：没有口子的话会被钳到 25%，倍率 1.14——捏小反而放大
  const close = pinchFrame(s0, 200, mid0, { x: 450, y: 350 }, { x: 550, y: 350 })
  assert.deepEqual(close, { scale: s0, r: 1, dx: 0, dy: 0 })
  // 张开 1.5 倍：照常
  const open = pinchFrame(s0, 200, mid0, { x: 350, y: 350 }, { x: 650, y: 350 })
  near(open.scale, 0.33, '绝对比例')
  near(open.r, 1.5, '倍率')
  // 起始比例不在下限之下时，口子不生效：下限仍是 25%
  assert.equal(pinchFrame(1, 200, mid0, { x: 490, y: 350 }, { x: 510, y: 350 }).scale, ZOOM_MIN)
})

test('平移约束：页面宽于可用区时前缘停在滚动范围内；窄于可用区时按落定后的摆放（横向居中、纵向居中对齐 margin-block:auto）', () => {
  // 滚动窗口 1098×610、内距 18；页面盒子在滚动窗口 (18, -100)，变换原点 (300, 200)
  const base = { box: { x: 18, y: -100 }, origin: { x: 300, y: 200 }, port: { w: 1098, h: 610, padL: 18, padR: 18, padT: 18, padB: 18 } }
  // 放大一倍 → 2000×2600，两维都超出可用区：前缘范围 横 [-920, 18]、纵 [-2018, 18]
  const wide = clampFrame({ ...base, r: 2, dx: 500, dy: -500, pageW: 1000, pageH: 1300 })
  assert.deepEqual(wide, { dx: 300, dy: -500 }) // 前缘 218 > 18 被钳回 18（页面左缘顶到内距）；纵向 -800 在范围内不动
  // 缩到一半 → 500×650：横向装得下 → 居中，前缘 = 18 + (1062 - 500) / 2 = 299；纵向仍超出，前缘 0 在 [-58, 18] 内
  const narrow = clampFrame({ ...base, r: 0.5, dx: 0, dy: 0, pageW: 1000, pageH: 1300 })
  assert.deepEqual(narrow, { dx: 131, dy: 0 })
  // 缩到 0.2 → 200×260：横向居中（前缘 449），纵向居中（前缘 18 + (574 - 260) / 2 = 175）
  const tiny = clampFrame({ ...base, r: 0.2, dx: 100, dy: 100, pageW: 1000, pageH: 1300 })
  assert.deepEqual(tiny, { dx: 191, dy: 115 })
  // 约束后的位置恰是落定布局能给的位置：按 settleScroll 算出的滚动恒在范围内
  for (const c of [wide, narrow, tiny]) {
    const r = c === wide ? 2 : c === narrow ? 0.5 : 0.2
    const port = base.port
    const w = 1000 * r
    const h = 1300 * r
    const offX = w <= port.w - 36 ? port.padL + (port.w - 36 - w) / 2 : port.padL
    const offY = h <= port.h - 36 ? port.padT + (port.h - 36 - h) / 2 : port.padT
    const s = settleScroll({ anchor: base.origin, target: { x: base.box.x + base.origin.x + c.dx, y: base.box.y + base.origin.y + c.dy }, r, canvasOffset: { x: offX, y: offY } })
    const maxL = w + 36 - port.w
    const maxT = h + 36 - port.h
    assert.ok(s.left >= -1e-9 && (maxL <= 0 ? s.left <= 1e-9 : s.left <= maxL + 1e-9), `横向滚动 ${s.left} 超出 [0, ${maxL}]`)
    assert.ok(s.top >= -1e-9 && (maxT <= 0 ? s.top <= 1e-9 : s.top <= maxT + 1e-9), `纵向滚动 ${s.top} 超出 [0, ${maxT}]`)
  }
})

test('落定滚动：中点下的页面内容点在新布局下仍落在视口同一位置；纯平移等价于改滚动', () => {
  // 锚点 (100, 200) 放大 2 倍后应落在滚动窗口的 (300, 400)；新布局下画布在内容 (18, 18)
  const z = settleScroll({ anchor: { x: 100, y: 200 }, target: { x: 300, y: 400 }, r: 2, canvasOffset: { x: 18, y: 18 } })
  assert.deepEqual(z, { left: -82, top: 18 }) // 左侧越界，由浏览器钳到 0
  // 验算：内容点 = 画布位置 + 锚点 × r；视口位置 = 内容点 − 滚动
  near(18 + 100 * 2 - z.left, 300, '锚点的视口横坐标')
  near(18 + 200 * 2 - z.top, 400, '锚点的视口纵坐标')
  // 纯平移（r = 1）：旧滚动 500，内容点原在视口 (200, 300)（页面局部 = 视口位置 + 滚动 − 画布位置），
  // 手势把它移到 (230, 280)
  const pan = settleScroll({ anchor: { x: 682, y: 782 }, target: { x: 230, y: 280 }, r: 1, canvasOffset: { x: 18, y: 18 } })
  assert.deepEqual(pan, { left: 470, top: 520 }) // = 旧滚动 − 位移
})

test('静态层区域：整页在预算内取整页；超预算取可见区域加余量、裁到页边；再超则收缩余量而不裁可见区域', () => {
  const budget = 1000 // 便于手算的小预算
  // 整页 30×30 = 900 ≤ 1000：整页，窗口在哪都一样
  assert.deepEqual(computeRegion({ pageW: 30, pageH: 30, view: { x0: 10, y0: 10, x1: 20, y1: 20 }, margin: { x: 5, y: 5 }, budget }), { x: 0, y: 0, w: 30, h: 30 })
  // 页 100×100 超预算：可见 40..60 外扩 10 → 30..70，面积 1600 超预算 → 余量收缩
  const view = { x0: 40, y0: 40, x1: 60, y1: 60 }
  const r = computeRegion({ pageW: 100, pageH: 100, view, margin: { x: 10, y: 10 }, budget })
  assert.ok(r.w * r.h <= budget, `区域面积 ${r.w * r.h} 超预算`)
  assert.ok(r.x <= 40 && r.y <= 40 && r.x + r.w >= 60 && r.y + r.h >= 60, '可见区域必须完整在区域内')
  assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 100 && r.y + r.h <= 100, '不越页边')
  assert.ok(Number.isInteger(r.x) && Number.isInteger(r.w) && Number.isInteger(r.h), '对齐整像素')
  // 余量对称时面积恰在预算附近：20×20 可见 + 两侧各 (a) → (20+2a)² ≤ 1000 → a ≈ 5.8
  assert.ok(r.x > 30 && r.x < 40, `余量收缩后左缘 ${r.x}`)
  // 预算够铺满余量但装不下整页（5000：余量盒 2500 装得下，整页 10000 装不下）
  const big = computeRegion({ pageW: 100, pageH: 100, view: { x0: 0, y0: 0, x1: 40, y1: 40 }, margin: { x: 10, y: 10 }, budget: 5000 })
  assert.deepEqual(big, { x: 0, y: 0, w: 50, h: 50 })
  // 可见矩形伸到页外：裁到页边
  const edge = computeRegion({ pageW: 100, pageH: 100, view: { x0: 90, y0: 90, x1: 140, y1: 140 }, margin: { x: 10, y: 10 }, budget: 5000 })
  assert.deepEqual(edge, { x: 80, y: 80, w: 20, h: 20 })
  // 页面整体不在窗口内：退化成一点附近的区域，仍在页内
  const gone = computeRegion({ pageW: 100, pageH: 100, view: { x0: 200, y0: 200, x1: 260, y1: 260 }, margin: { x: 10, y: 10 }, budget: 5000 })
  assert.deepEqual(gone, { x: 90, y: 90, w: 10, h: 10 })
  // 默认预算：适应宽度下的整页（2710×3507）取整页；放大一倍后转为视口化
  assert.deepEqual(computeRegion({ pageW: 2710, pageH: 3507, view: { x0: 0, y0: 0, x1: 2710, y1: 1770 }, margin: { x: 700, y: 442 } }), { x: 0, y: 0, w: 2710, h: 3507 })
  const zoomed = computeRegion({ pageW: 5420, pageH: 7014, view: { x0: 1300, y0: 2600, x1: 4100, y1: 4370 }, margin: { x: 700, y: 442 } })
  assert.ok(zoomed.w * zoomed.h <= REGION_BUDGET && zoomed.w < 5420, '放大后必须视口化且不超预算')
})

test('区域重算判定：可见区域进到余量内半区才重算；那一侧已到页边则不重算', () => {
  const region = { x: 100, y: 100, w: 400, h: 300 }
  const margin = { x: 100, y: 75 }
  // 余量 100：可见左缘距区域左缘 100（外缘）→ 不重算
  assert.equal(needShift(region, { x0: 200, y0: 175, x1: 400, y1: 300 }, margin, 1000, 1000), false)
  // 左移到距区域左缘 49（< 余量的一半）→ 重算
  assert.equal(needShift(region, { x0: 149, y0: 175, x1: 349, y1: 300 }, margin, 1000, 1000), true)
  // 右移到内半区 → 重算
  assert.equal(needShift(region, { x0: 250, y0: 175, x1: 452, y1: 300 }, margin, 1000, 1000), true)
  // 上移进内半区，但区域上缘已在页边 → 不因这一侧重算
  assert.equal(needShift({ x: 100, y: 0, w: 400, h: 300 }, { x0: 200, y0: 10, x1: 400, y1: 200 }, margin, 1000, 1000), false)
})

test('手势画布栅格系数：整页在预算内保持原分辨率，超预算按面积缩到预算内', () => {
  assert.equal(gestureK(2000, 2000), 1)
  // 适应宽度下的整页 2710×3507 ≈ 950 万像素，超 800 万预算 → 缩到恰好 800 万
  const k = gestureK(2710, 3507)
  assert.ok(k < 1 && Math.abs(k * k * 2710 * 3507 - GESTURE_BUDGET) < 1e-3, `系数 ${k}`)
})

test('pinchFrame：d0 === 0 时不除零产出 NaN/Infinity（Batch B）', () => {
  const f = pinchFrame(1.5, 0, { x: 100, y: 100 }, { x: 110, y: 120 }, { x: 110, y: 120 })
  assert.equal(f.scale, 1.5)
  assert.equal(f.r, 1)
  assert.equal(f.dx, 10)
  assert.equal(f.dy, 20)
})

test('smoothPinchSample：静止微颤进入死区锁定、慢速捏合低通抑抖、快速捏合零延迟直通', () => {
  const s0 = smoothPinchSample(null, { mx: 400, my: 300, dist: 200 })
  assert.deepEqual(s0, { mx: 400, my: 300, dist: 200 })

  // 电容屏静止持握微噪（位移 < 0.35px, 间距差 < 0.45px）：返回原引用，画面完全静止
  const jitter = smoothPinchSample(s0, { mx: 400.2, my: 299.9, dist: 200.3 })
  assert.equal(jitter, s0)

  // 慢速微捏（步长 2px）：平滑过渡，吸收高频交替噪声
  const slow = smoothPinchSample(s0, { mx: 402, my: 300, dist: 202 })
  assert.ok(slow.mx > 400.8 && slow.mx < 401.6)
  assert.ok(slow.dist > 200.8 && slow.dist < 201.6)

  // 快速捏合（步长 >= 9px）：alpha = 1 直通，零跟手滞后
  const fast = smoothPinchSample(s0, { mx: 420, my: 310, dist: 260 })
  assert.deepEqual(fast, { mx: 420, my: 310, dist: 260 })
})
