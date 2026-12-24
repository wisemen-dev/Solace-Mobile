// 活动笔画纯函数的单测（INK-V2 §4）：线宽模型与 perfect-freehand 逐点对拍、
// 落笔过程与成稿的线宽一致性、streamline 滞后上限、采样抽稀换算、活动画布盒子。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getStrokePoints, getStrokeOutlinePoints } from 'perfect-freehand'
import {
  STREAMLINE, streamlineFor, newModel, feed, liveWidth,
  PEN_PRESSURE, penPressureStep, trackPenPressure,
  sampleMinDist, SAMPLE_MIN_CSS_PX_FLOOR, strokeWidthForScale, eraserRadiusForScale, WIDTH_SCALE_MIN,
  boxFor, boxContains, clipBox, growBox, BOX_SLACK_MIN
} from '../mobile-web/js/mobile/ink-live.mjs'
import { easePenPressure, strokeOpts, PEN_TUNING } from '../mobile-web/js/mobile/ink-render.mjs'

// 匀速直线（页面单位）；pressure(i) 给真压感，缺省均匀 0.5（手指）
const line = (step, n = 60, pressure) =>
  Array.from({ length: n }, (_, i) => ({ x: i * step, y: 0, pressure: pressure ? pressure(i) : 0.5 }))

// 向右推进的弯曲笔画（正弦 + 伪随机抖动；方向不折返）
const wiggle = (step, n = 80) => {
  let seed = 7
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5
  return Array.from({ length: n }, (_, i) => ({ x: i * step, y: 8 * Math.sin(i / 6) + 1.2 * rnd(), pressure: 0.5 }))
}

// 变速直线：慢起（0.1）→ 常速（1）→ 快收（4）
const speedUp = () => {
  const raw = []
  let x = 0
  for (let i = 0; i < 60; i++) {
    raw.push({ x, y: 0, pressure: 0.5 })
    x += i < 20 ? 0.1 : i < 40 ? 1 : 4
  }
  return raw
}

// 尖角掉头：朝右 25 个采样（常速）后折返朝左 35 个（慢速）
const uTurn = () => {
  const raw = Array.from({ length: 25 }, (_, i) => ({ x: i, y: 0, pressure: 0.5 }))
  for (let i = 0; i < 35; i++) raw.push({ x: 24 - i * 0.3, y: 0.05 * i, pressure: 0.5 })
  return raw
}

// 把原始采样逐个喂进线宽模型（ink.js 的 startStroke / pushSample 同款），
// 记下有效采样的下标、插值位置、段长，与每次重算（dirty）发生时的有效采样数
const run = (raw, size, streamline) => {
  const pts = [{ ...raw[0] }]
  const m = newModel(pts, size, streamline)
  const keptIdx = [0]
  const keptPos = [[m.x, m.y]]
  const dists = [0]
  const rechainAt = []
  raw.forEach((pt, i) => {
    if (!i) return
    pts.push({ ...pt })
    const before = m.kept
    feed(m, pts)
    if (m.kept > before) { keptIdx.push(i); keptPos.push([m.x, m.y]); dists.push(m.dist) }
    if (m.dirty) { rechainAt.push(m.kept); m.dirty = false }
  })
  return { m, pts, keptIdx, keptPos, dists, rechainAt }
}

// 库实际采用的逐点线宽。轮廓顶点 = 采样点 ± 法向 × 半径 × 转角系数（常规点
// 系数 |k(1−A)+hA|，A 是前后两段方向的点积；>90° 的尖角走「帽」分支，系数 1、
// 每帽 14 个顶点）；收尾前 3 单位内的采样不出顶点。按库自己的分支逻辑走一遍
// 第一侧边，把转角系数除掉
const outlineWidths = (sp, poly) => {
  const end = sp[sp.length - 1].runningLength
  const out = []
  let W = sp[0].vector
  let capped = false
  let j = 0
  sp.forEach((s, i) => {
    const last = i === sp.length - 1
    if (!last && end - s.runningLength < 3) return
    const h = s.vector
    const k = sp[Math.min(i + 1, sp.length - 1)].vector
    const A = last ? 1 : h[0] * k[0] + h[1] * k[1]
    const cap = (h[0] * W[0] + h[1] * W[1] < 0 && !capped) || (!last && A < 0)
    const kf = cap ? 1 : Math.sqrt((1 - A) ** 2 + A * A + 2 * A * A * (1 - A))
    out.push({ i, last, cap, w: Math.hypot(poly[j][0] - s.point[0], poly[j][1] - s.point[1]) / kf * 2 })
    if (cap) { j += 14; if (!last && A < 0) capped = true; return }
    capped = false
    W = h
    j++
  })
  return out
}

const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}：${a} ≠ ${b}`)
const within = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}：${a} 与 ${b} 相差超过 ${tol}`)

test('streamline 按笔迹判定：真压感的笔 0.1，手指的笔与荧光笔 0.15', () => {
  assert.equal(STREAMLINE.pen, 0.1)
  assert.equal(STREAMLINE.other, 0.15)
  assert.equal(streamlineFor({ tool: 'pen', pressure: 1 }), 0.1)
  assert.equal(streamlineFor({ tool: 'pen', pressure: 0 }), 0.15)
  assert.equal(streamlineFor({ tool: 'hl', pressure: 0 }), 0.15)
})

test('收笔后轮廓中心线的滞后不超过最细笔宽 1.5（每采样 10 单位：0.1→0.93，0.15→1.46）', () => {
  for (const [sl, expected] of [[0.1, 0.93], [0.15, 1.46]]) {
    const raw = line(10)
    const live = getStrokePoints(raw, { size: 2.5, streamline: sl, last: false })
    const lag = raw[raw.length - 1].x - live[live.length - 1].point[0]
    assert.ok(Math.abs(lag - expected) < 0.02, `streamline ${sl}: 滞后 ${lag}`)
    assert.ok(lag <= 1.5, `streamline ${sl}: ${lag} 超过最细笔宽`)
    // 最终轮廓（last:true）的末端落在真实终点
    const done = getStrokePoints(raw, { size: 2.5, streamline: sl, last: true })
    assert.equal(raw[raw.length - 1].x - done[done.length - 1].point[0], 0)
  }
})

test('线宽模型与 perfect-freehand 逐点一致：有效采样与线宽（手指笔，平滑路径）', () => {
  const paths = [
    ['慢直线（步长 0.2，小于笔宽）', line(0.2), 2.5],
    ['常速直线（步长 1）', line(1), 2.5],
    ['快直线（步长 5，超过笔宽）', line(5), 2.5],
    ['细笔慢写（步长 0.6，笔宽 1.5）', line(0.6), 1.5],
    ['变速直线（慢起常速快收）', speedUp(), 2.5],
    ['弯曲笔画', wiggle(2), 2.5]
  ]
  // 0.15 是手指笔的实际取值；0 与 0.5 证明模型跟着参数走，不是凑出来的。
  // thinning 取成稿 strokeOpts 的实际值（两端共用 PEN_PRESSURE）
  for (const streamline of [0, 0.15, 0.5]) {
    for (const [name, raw, size] of paths) {
      const { pts, keptIdx, keptPos, dists } = run(raw, size, streamline)
      const sp = getStrokePoints(raw, { size, streamline, last: false })
      const poly = getStrokeOutlinePoints(sp, { size, thinning: PEN_PRESSURE.fingerThinning, smoothing: 0, simulatePressure: true })
      const tag = `${name} streamline ${streamline}`
      // 起笔跳过与「插值点重合不采」：有效采样逐个相同（插值位置逐位相等），段长相同
      assert.deepEqual(keptPos, sp.map(s => s.point), `${tag}: 有效采样`)
      dists.forEach((d, j) => near(d, sp[j].distance, `${tag} 第 ${j} 个有效采样的段长`))
      const d = { tool: 'pen', width: size, simPressure: true }
      for (const o of outlineWidths(sp, poly)) {
        assert.ok(!o.cap, `${tag}: 意外的帽`)
        const w = liveWidth(d, pts[keptIdx[o.i]])
        // 末端点：库以收尾裁剪后剩下的上一个采样起算压感链，落笔时无从预知，
        // 差异只落在最后一个采样上（实测 ≤ 5%）
        if (o.last) within(o.w, w, o.w * 0.05, `${tag} 末端线宽`)
        else near(o.w, w, `${tag} 第 ${o.i} 个有效采样的线宽（轮廓 ${o.w}，活动折线 ${w}）`)
      }
    }
  }
})

test('尖角之后线宽仍然一致（库在 >90° 尖角处重启压感链，活动折线不复现：误差 <1%）', () => {
  const { pts, keptIdx } = run(uTurn(), 2.5, 0.15)
  const sp = getStrokePoints(uTurn(), { size: 2.5, streamline: 0.15, last: false })
  const poly = getStrokeOutlinePoints(sp, { size: 2.5, thinning: PEN_PRESSURE.fingerThinning, smoothing: 0, simulatePressure: true })
  const rows = outlineWidths(sp, poly)
  assert.equal(rows.filter(o => o.cap).length, 1)
  const d = { tool: 'pen', width: 2.5, simPressure: true }
  for (const o of rows) {
    if (o.last) continue
    within(o.w, liveWidth(d, pts[keptIdx[o.i]]), o.w * 0.01, `第 ${o.i} 个有效采样`)
  }
})

test('被跳过的采样沿用最近有效采样的压感；凑满 10 个有效采样前每个都重算一次、之后不再重算', () => {
  const raw = line(0.2)
  const { pts, keptIdx, rechainAt } = run(raw, 2.5, 0.15)
  rechainAt.forEach((kept, j) => {
    const first = keptIdx[j]
    const until = j + 1 < keptIdx.length ? keptIdx[j + 1] : pts.length
    for (let i = first; i < until; i++) assert.equal(pts[i].sp, pts[first].sp, `第 ${i} 个采样的压感`)
  })
  assert.deepEqual(rechainAt, [2, 3, 4, 5, 6, 7, 8, 9, 10])
  assert.ok(keptIdx.length > 10)
})

test('真压感的笔与荧光笔不用模型：线宽逐点等于轮廓线宽', () => {
  const cases = [
    ['手写笔（真压感渐变）', line(1, 60, i => 0.2 + 0.6 * (i / 60)), 4, 'pen'],
    ['荧光笔（恒定宽度）', line(1), 12, 'hl']
  ]
  for (const [name, raw, size, tool] of cases) {
    // 落笔过程：采样入列时记压感链（ink.js pushSample 同款）；成稿喂给库的
    // 是同一条链上的压感（easePenPressure 的输出）
    const d = { tool, width: size, simPressure: false }
    const pts = raw.map(q => { const pt = { x: q.x, y: q.y, p: q.pressure }; trackPenPressure(d, pt); return pt })
    const fed = pts.map(pt => ({ x: pt.x, y: pt.y, pressure: pt.f ?? pt.p }))
    const sp = getStrokePoints(fed, { size, streamline: 0.15, last: false })
    const poly = getStrokeOutlinePoints(sp, { size, thinning: PEN_PRESSURE.thinning, smoothing: 0, simulatePressure: false })
    const end = sp[sp.length - 1].runningLength
    sp.forEach((s, i) => {
      if (i !== sp.length - 1 && end - s.runningLength < 3) return
      const r = Math.hypot(poly[i][0] - s.point[0], poly[i][1] - s.point[1])
      // 库把每个输入点自带的压感原样带在有效采样上：按压感找回它对应的原始采样
      // （起笔跳过的采样不出顶点；渐变压感逐点不同，不会认错）
      const k = pts.findIndex(pt => (pt.f ?? pt.p) === s.pressure)
      assert.ok(k >= 0, `${name} 第 ${i} 个采样找不到原始采样`)
      near(r * 2, liveWidth(d, pts[k]), `${name} 第 ${i} 个采样的线宽`)
    })
    if (tool === 'hl') assert.equal(liveWidth(d, { p: 0.9, sp: 0.2 }), size)
    else {
      // 没记过链的采样按链首取值：轻压 0.02 → 约 0.82×，中压 0.5 → 约 1.12×，满压 → 1.38×
      assert.ok(Math.abs(liveWidth(d, { p: 0 }) / size - 0.823) < 0.001, `${liveWidth(d, { p: 0 }) / size}`)
      assert.ok(Math.abs(liveWidth(d, { p: 0.5 }) / size - 1.123) < 0.001, `${liveWidth(d, { p: 0.5 }) / size}`)
      near(liveWidth(d, { p: 1 }), size * 1.38, '满压线宽')
    }
  }
})

test('真压感的笔：落笔过程的压感链与成稿 easePenPressure 逐点相同，两端只有一条线宽公式（第七轮审查 P2，抬笔不变粗）', () => {
  // 三个线宽参数两端共用，只在 ink-live 定义一处
  assert.equal(PEN_TUNING.thinning, PEN_PRESSURE.thinning)
  assert.equal(PEN_TUNING.pressureFloor, PEN_PRESSURE.floor)
  assert.equal(PEN_TUNING.pressureSmoothing, PEN_PRESSURE.smoothing)

  // 成稿压感链的一环：下限抬高轻压、0.85 次幂拉开中段、低通抹平台阶
  const mapped = raw => 0.24 + 0.76 * Math.pow(raw, 0.85)
  near(penPressureStep(null, 0.8), mapped(0.8), '链首：下限 + 0.85 次幂')
  near(penPressureStep(0.3, 0.8), mapped(0.8) - (mapped(0.8) - 0.3) * 0.3, '链上：一阶低通')
  near(penPressureStep(null, 0), penPressureStep(null, 0.02), '压感钳到下限')
  near(penPressureStep(null, NaN), penPressureStep(null, 0.5), '缺压感按 0.5')
  near(penPressureStep(null, 2), 1, '压感钳到 1')

  // 抬笔不变粗：同一串采样，落笔过程逐点记下的链 = 成稿 easePenPressure 的输出；
  // 逐点线宽 = 成稿喂给库的线宽（size × (0.5 − thinning × (0.5 − 压感)) 的两倍）
  const ramp = line(1, 80, i => (i < 40 ? 0.1 + 0.02 * i : 0.9 - 0.02 * (i - 40))) // 渐升再渐降
  const jitter = line(0.7, 60, i => 0.5 + (i % 2 ? 0.25 : -0.25)) // 轻重交替（硬件抖动）
  for (const [name, raw] of [['渐变', ramp], ['抖动', jitter]]) {
    const d = { tool: 'pen', width: 2.8, simPressure: false }
    const pts = raw.map(q => { const pt = { x: q.x, y: q.y, p: q.pressure }; trackPenPressure(d, pt); return pt })
    const eased = easePenPressure(pts, true)
    pts.forEach((pt, i) => {
      near(pt.f, eased[i].p, `${name} 第 ${i} 个采样的压感`)
      near(liveWidth(d, pt), 2 * 2.8 * (0.5 - PEN_PRESSURE.thinning * (0.5 - eased[i].p)), `${name} 第 ${i} 个采样的线宽`)
    })
  }

  // 人造压感的笔与荧光笔不记链
  for (const s of [{ tool: 'pen', simPressure: true }, { tool: 'hl', simPressure: false }]) {
    const pt = { x: 0, y: 0, p: 0.7 }
    trackPenPressure(s, pt)
    assert.equal(pt.f, undefined)
    assert.equal(s.lp, undefined)
  }
})

test('低压曲线：放大 0.031–0.152，保留轻压下限、高压余量与整段单调性', () => {
  const width = (raw, curve) => liveWidth({ tool: 'pen', width: 1, pressureCurve: curve }, { p: raw })
  const legacySpan = width(0.152) - width(0.031)
  const tunedSpan = width(0.152, 1) - width(0.031, 1)
  assert.ok(tunedSpan >= 0.25 && tunedSpan >= 3 * legacySpan, `实测压区线宽跨度只有 ${tunedSpan}`)
  near(width(0.031, 1), width(0.031), '轻落笔保持基准')
  near(width(0, 1), width(0), '零压保留最小有效墨迹')
  assert.ok(width(0.152, 1) < width(0.4, 1) && width(0.4, 1) < width(0.62, 1))
  near(width(0.62, 1), width(0.62), '平滑接回常规压力')
  near(width(1, 1), width(1), '全压范围保持')
  for (let i = 1; i <= 1000; i++) {
    const a = width((i - 1) / 1000, 1)
    const b = width(i / 1000, 1)
    assert.ok(b >= a && b - a < 0.004, `压感不应倒退或跳变，采样 ${i}`)
  }
})

test('低压曲线：轻压起收与中段微抖保留稳定线宽，压力持续上升能及时变粗', () => {
  const d = { tool: 'pen', width: 1.2, pressureCurve: 1 }
  const pressures = [0, 0.026, 0.031, 0.036, 0.033, 0.03, 0.028]
  const widths = pressures.map(p => {
    const pt = { p }
    trackPenPressure(d, pt)
    return liveWidth(d, pt) / d.width
  })
  assert.ok(Math.min(...widths) > 0.82 && Math.max(...widths) < 0.85, '轻触和细笔有可见线宽')
  const samples = [0.079, 0.081, 0.078, 0.082, 0.08, 0.079]
  d.lp = null
  const steady = samples.map(p => { const pt = { p }; trackPenPressure(d, pt); return liveWidth(d, pt) })
  assert.ok(Math.max(...steady) - Math.min(...steady) < 0.015 * d.width, '中段硬件微抖不会产生突兀粗细')
  const base = liveWidth(d, { f: d.lp })
  for (let i = 0; i < 3; i++) trackPenPressure(d, { p: 0.152 })
  assert.ok(liveWidth(d, { f: d.lp }) - base > 0.14 * d.width, '持续加压后快速显出笔锋')
})

test('人造压感：快笔更细', () => {
  const last = raw => { const { pts } = run(raw, 2.5, 0.15); return liveWidth({ tool: 'pen', width: 2.5, simPressure: true }, pts[pts.length - 1]) }
  assert.ok(last(line(5)) < last(line(0.2)))
  assert.ok(last(line(1)) < last(line(0.2)))
})

test('采样抽稀门限按屏幕像素与笔宽自适应换算：笔越细、放大倍率越高门限越小，且有 0.25 CSS px 下限（M4）', () => {
  assert.ok(Math.abs(sampleMinDist(1.77) - 0.5 / 1.77) < 1e-9)
  assert.ok(Math.abs(sampleMinDist(5.33) - 0.5 / 5.33) < 1e-9)
  assert.ok(sampleMinDist(5.33) < sampleMinDist(1.77))
  assert.equal(sampleMinDist(0), 1)
  assert.equal(sampleMinDist(NaN), 1)

  // M4：细笔（1.8 < 2.8）门限小于中笔（2.8），放大（cssPerUnit > 1）进一步收紧屏幕像素门限但有 0.25 下限
  assert.equal(SAMPLE_MIN_CSS_PX_FLOOR, 0.25)
  assert.ok(sampleMinDist(1, 1.8) < sampleMinDist(1, 2.8), '细笔抽稀门限必须小于粗笔')
  assert.ok(sampleMinDist(2.5, 2.8) * 2.5 < 0.5, '放大后屏幕像素抽稀门限应进一步收紧')
  assert.ok(Math.abs(sampleMinDist(4, 1.2) * 4 - 0.25) < 1e-9, '极细笔+高倍放大严格遵守 0.25 CSS px 下限')

  // M4：手指/鼠标人造压感幅度减半，落笔与成稿共用 fingerThinning
  assert.equal(PEN_TUNING.fingerThinning, PEN_PRESSURE.fingerThinning)
  assert.ok(Math.abs(PEN_PRESSURE.fingerThinning - PEN_PRESSURE.thinning * 0.5) < 1e-9)
  assert.equal(strokeOpts({ tool: 'pen', width: 2.8, pressure: 0 }).thinning, PEN_TUNING.fingerThinning)
  assert.equal(strokeOpts({ tool: 'pen', width: 2.8, pressure: 1 }).thinning, PEN_TUNING.thinning)
})

test('活动画布盒子：需求盒对齐整像素、包含判定、余量按笔画自身算并裁到页内', () => {
  const need = boxFor({ x0: 10.4, y0: 20.6, x1: 30.2, y1: 40.1 }, 5)
  assert.deepEqual(need, { x: 5, y: 15, w: 31, h: 31 })
  assert.equal(boxContains(need, { x: 5, y: 15, w: 31, h: 31 }), true)
  assert.equal(boxContains(need, { x: 4, y: 15, w: 31, h: 31 }), false)
  assert.equal(boxContains(need, { x: 5, y: 15, w: 32, h: 31 }), false)
  const page = { w: 1000, h: 1000 }
  // 小笔画：余量取下限（31 的 25% 才 7.75）；探出页边的部分裁掉
  assert.deepEqual(growBox(need, page), { x: 0, y: 0, w: 132, h: 142 })
  // 大笔画：余量取边长的 25%
  const bigNeed = boxFor({ x0: 200, y0: 300, x1: 600, y1: 700 }, 10)
  const big = growBox(bigNeed, page)
  assert.deepEqual(big, { x: 85, y: 185, w: 630, h: 630 })
  assert.ok(boxContains(big, bigNeed))
  assert.deepEqual(clipBox({ x: -5, y: 3, w: 15, h: 8 }, { w: 100, h: 100 }), { x: 0, y: 3, w: 10, h: 8 }) // −5..10 只剩 0..10
  assert.deepEqual(clipBox({ x: 90, y: 90, w: 30, h: 30 }, { w: 100, h: 100 }), { x: 90, y: 90, w: 10, h: 10 })
  // 整个需求盒探出页边：裁完仍是整像素、不出页
  assert.deepEqual(growBox(boxFor({ x0: -3, y0: 5, x1: 8, y1: 9 }, 2), { w: 100, h: 100 }), { x: 0, y: 0, w: 100, h: 100 })
})

test('活动画布重铺不越滚越大：长笔画逐段延伸时，盒子始终含笔画、且不超出页面', () => {
  // 真机实测过的反例（2026-12-03）：按旧盒子外扩，一条只往下长的笔画把画布
  // 撑到 28098×1770（整页 2710×3507），重铺单帧 110ms
  const page = { w: 2710, h: 3507 }
  const x0 = 60 * 4.428
  const x1 = 550 * 4.428 // 一开始就横跨整行
  let box = null
  let relays = 0
  for (let y1 = 2000; y1 > 300; y1 -= 80) { // 每轮往上长 80 设备像素
    const need = boxFor({ x0, y0: y1, x1, y1 }, 8)
    if (!box || !boxContains(box, need)) { box = growBox(need, page); relays++ }
    assert.ok(boxContains(box, need), '盒子含笔画')
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.w <= page.w && box.y + box.h <= page.h, '不超出页面')
    assert.ok(box.w <= need.w * 1.5 + 2 * BOX_SLACK_MIN + 2 && box.h <= need.h * 1.5 + 2 * BOX_SLACK_MIN + 2, '余量不超过 25% 与下限')
  }
  assert.ok(relays < 40, `重铺次数有限（实际 ${relays}）`)
})

test('笔宽与橡皮缩放折算：钢笔/橡皮按当前倍率屏幕等宽、荧光笔保持纸面比例、极小倍率有下限保护', () => {
  // 1x 基准：原值不变
  assert.equal(strokeWidthForScale('pen', 2.5, 1), 2.5)
  assert.equal(eraserRadiusForScale(14, 1), 14)
  // 放大 3x / 6x：钢笔按倍率缩小，使屏幕像素粗细恒定（2.5/3 ≈ 0.833；1.5/6 = 0.25）
  assert.equal(strokeWidthForScale('pen', 2.5, 3), 0.833)
  assert.equal(strokeWidthForScale('pen', 1.5, 6), 0.25)
  assert.equal(eraserRadiusForScale(14, 3), 4.667)
  // 荧光笔不折算：文字放大 3 倍时荧光笔需等比盖住行高
  assert.equal(strokeWidthForScale('hl', 12, 3), 12)
  assert.equal(strokeWidthForScale('hl', 12, 0.5), 12)
  // 极小倍率（0.25x）受 WIDTH_SCALE_MIN(0.5) 保护，不暴涨到 4 倍
  assert.equal(strokeWidthForScale('pen', 2.5, 0.25), 2.5 / WIDTH_SCALE_MIN)
  assert.equal(eraserRadiusForScale(14, 0.25), 14 / WIDTH_SCALE_MIN)
  // 非法/零倍率退回原值
  assert.equal(strokeWidthForScale('pen', 2.5, 0), 2.5)
  assert.equal(eraserRadiusForScale(14, NaN), 14)
})
