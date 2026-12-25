// 笔迹纯渲染模块（mobile-web/js/mobile/ink-render.mjs）单测
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getStroke } from 'perfect-freehand'
import {
  decodePts, encodeStroke, denoiseStrokePoints, easePenPressure,
  computeStrokeTaper, traceSmoothPoly, strokeOpts, strokeBox, createInkRenderer,
  STABILIZER_DEFAULT, resolveStabilizerTuning, PEN_TUNING
} from '../mobile-web/js/mobile/ink-render.mjs'
import { splitStroke } from '../mobile-web/js/mobile/ink-erase.mjs'
import { validateStroke } from '../bridge/stroke-schema.mjs'
import { beginStrokeState, appendStrokeSample, paintLivePen } from '../mobile-web/js/mobile/stroke-input.mjs'

test('encodeStroke / decodePts：均匀压感省空间与真实压感往返一致', () => {
  const uniform = encodeStroke({
    tool: 'pen',
    color: '#212529',
    width: 2.5,
    pts: [{ x: 10, y: 20, p: 0.5 }, { x: 30, y: 40, p: 0.5 }]
  })
  assert.equal(uniform.pressure, 0)
  assert.deepEqual(uniform.pts, [10, 20, 30, 40])
  assert.deepEqual(decodePts(uniform), [{ x: 10, y: 20, p: 0.5 }, { x: 30, y: 40, p: 0.5 }])

  const varied = encodeStroke({
    tool: 'pen',
    color: '#e03131',
    width: 2.5,
    pts: [{ x: 1, y: 2, p: 0.25 }, { x: 3, y: 4, p: 0.75 }]
  })
  assert.equal(varied.pressure, 1)
  assert.deepEqual(varied.pts, [1, 2, 0.25, 3, 4, 0.75])
  assert.deepEqual(decodePts(varied), [{ x: 1, y: 2, p: 0.25 }, { x: 3, y: 4, p: 0.75 }])
})

test('strokeOpts 与 strokeBox：荧光笔恒宽且包围盒含笔宽余量', () => {
  const hl = { tool: 'hl', color: '#fff00a', width: 12, pressure: 0, pts: [10, 20, 50, 20] }
  assert.equal(strokeOpts(hl).thinning, 0)
  assert.equal(strokeOpts(hl).simulatePressure, false)
  const box = strokeBox(hl)
  assert.deepEqual(box, { x0: 3, y0: 13, x1: 57, y1: 27 })
})

test('createInkRenderer.paintStrokes：普通笔直绘与荧光笔离屏 multiply 合成', () => {
  const calls = []
  const makeCtx = (tag) => ({
    fillStyle: '',
    globalCompositeOperation: 'source-over',
    setTransform: (...a) => calls.push([tag, 'setTransform', ...a]),
    clearRect: (...a) => calls.push([tag, 'clearRect', ...a]),
    beginPath: () => calls.push([tag, 'beginPath']),
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    fill: () => calls.push([tag, 'fill', tag]),
    save: () => calls.push([tag, 'save']),
    restore: () => calls.push([tag, 'restore']),
    drawImage: () => calls.push([tag, 'drawImage'])
  })

  const mainCtx = makeCtx('main')
  const offCtx = makeCtx('off')
  const offCanvas = { width: 0, height: 0, getContext: () => offCtx }
  const { paintStrokes } = createInkRenderer(getStroke)

  const strokes = [
    { tool: 'pen', color: '#212529', width: 2.5, pressure: 0, pts: [10, 10, 20, 20, 30, 30] },
    { tool: 'hl', color: '#fff00a', width: 12, pressure: 0, pts: [15, 15, 40, 15] }
  ]

  paintStrokes(mainCtx, 2, { x: 0, y: 0, w: 200, h: 200 }, strokes, true, (w, h) => {
    offCanvas.width = w
    offCanvas.height = h
    return offCanvas
  })

  assert.equal(offCanvas.width, 200)
  assert.equal(offCanvas.height, 200)
  assert.ok(calls.some(c => c[0] === 'main' && c[1] === 'fill'))
  assert.ok(calls.some(c => c[0] === 'off' && c[1] === 'fill'))
  assert.ok(calls.some(c => c[0] === 'main' && c[1] === 'drawImage'))
})

test('方案 3A：保角微去抖、真压感曲线生效、短点零削尖与长笔自然出锋、二次贝塞尔轮廓与微浸润柔边', () => {
  // 1. 保角微去抖：短小字笔画（< 8×笔宽）跳过平滑保小结构；长笔画平缓锯齿被抚平、直角折笔严格保留
  const tinyStroke = [
    { x: 0, y: 0, p: 0.5 },
    { x: 4, y: 1.2, p: 0.5 },
    { x: 8, y: -0.6, p: 0.5 },
    { x: 12, y: 0, p: 0.5 }
  ]
  assert.deepEqual(denoiseStrokePoints(tinyStroke, 2.8), tinyStroke, '小字短笔画应跳过三点平滑保结构')

  const jittery = [
    { x: 0, y: 0, p: 0.5 },
    { x: 10, y: 0.8, p: 0.5 },
    { x: 20, y: -0.8, p: 0.5 },
    { x: 30, y: 0, p: 0.5 }
  ]
  const denoised = denoiseStrokePoints(jittery, 2.5)
  assert.deepEqual(denoised[0], jittery[0])
  assert.deepEqual(denoised[3], jittery[3])
  assert.ok(Math.abs(denoised[1].y) < Math.abs(jittery[1].y), '长笔画高频锯齿幅度应明显收敛')

  const corner = [
    { x: 0, y: 0, p: 0.5 },
    { x: 20, y: 0, p: 0.5 }, // 90° 横折拐点（cosA = 0 < 0.35）
    { x: 20, y: 20, p: 0.5 }
  ]
  const cornerOut = denoiseStrokePoints(corner, 2.5)
  assert.ok(Math.hypot(cornerOut[1].x - 20, cornerOut[1].y - 0) < 0.8, '直角横折拐点应保持挺拔不被圆滑吞掉')

  // 2. 按尺度自适应起收笔出锋：小字短笔画（< 6×笔宽）零削尖保饱满，长笔画快挑增强收笔出锋
  const shortStroke = [{ x: 10, y: 10, p: 0.5 }, { x: 15, y: 11, p: 0.5 }, { x: 20, y: 12, p: 0.5 }]
  assert.deepEqual(computeStrokeTaper(shortStroke, 2.8), { startTaper: 0, endTaper: 0 }, '小字短笔画必须零削尖')

  const slowStroke = Array.from({ length: 12 }, (_, i) => ({ x: i * 4, y: 0, p: 0.5 }))
  const fastFlick = [...slowStroke.slice(0, 9), { x: 42, y: 0, p: 0.5 }, { x: 54, y: 0, p: 0.5 }, { x: 70, y: 0, p: 0.5 }]
  const tSlow = computeStrokeTaper(slowStroke, 2.5)
  const tFlick = computeStrokeTaper(fastFlick, 2.5)
  assert.equal(tSlow.startTaper, 0, 'M3：起笔零出锋，消除抬笔缩头跳变')
  assert.ok(tSlow.endTaper > 0)
  assert.ok(tFlick.endTaper > tSlow.endTaper, '快速挑笔收尾应获得更修长的出锋')

  // 3. 真压感曲线映射（含轻压下限 + Atrament 低通）+ [x, y, p] 真实透传给 perfect-freehand（轻按细、重按粗）
  const lightPen = {
    tool: 'pen', color: '#212529', width: 4, pressure: 1,
    pts: Array.from({ length: 10 }, (_, i) => [i * 5, 10, 0.1]).flat()
  }
  const heavyPen = {
    tool: 'pen', color: '#212529', width: 4, pressure: 1,
    pts: Array.from({ length: 10 }, (_, i) => [i * 5, 10, 0.95]).flat()
  }
  const eased = easePenPressure(decodePts(lightPen), true)
  assert.ok(eased[1].p > 0.24 && eased[1].p < 0.5, '轻压应有下限托底避免细成发丝')

  const seenPts = []
  const spyRenderer = createInkRenderer((pts, opts) => {
    seenPts.push(pts)
    return getStroke(pts, opts)
  })
  const lightPoly = spyRenderer.strokeOutline(lightPen)
  const heavyPoly = spyRenderer.strokeOutline(heavyPen)
  assert.equal(Array.isArray(seenPts[0][0]), true, '须以 [x, y, pressure] 元组喂入 getStroke 激活真压感')
  // 计算多边形法向跨度（重按笔迹厚度显著大于轻按）
  const spanY = (poly) => {
    const raw = Array.isArray(poly) ? poly : getStroke(seenPts.shift(), strokeOpts(lightPen))
    const ys = raw.map(p => p[1])
    return Math.max(...ys) - Math.min(...ys)
  }
  if (Array.isArray(lightPoly) && Array.isArray(heavyPoly)) {
    assert.ok(spanY(heavyPoly) > spanY(lightPoly) * 1.35, '真压感重按笔迹须显著粗于轻按')
  } else {
    const rawLight = getStroke(seenPts[0], strokeOpts(lightPen))
    const rawHeavy = getStroke(seenPts[1], strokeOpts(heavyPen))
    const hL = Math.max(...rawLight.map(p => p[1])) - Math.min(...rawLight.map(p => p[1]))
    const hH = Math.max(...rawHeavy.map(p => p[1])) - Math.min(...rawHeavy.map(p => p[1]))
    assert.ok(hH > hL * 1.35, '真压感重按笔迹须显著粗于轻按')
  }

  // 4. 中点二次贝塞尔轮廓（traceSmoothPoly）+ 饱和墨核（alpha 1.0）+ 粗笔柔边/极细小字跳过柔边与双轴 (kx, ky)
  const quadOps = []
  traceSmoothPoly({
    moveTo: (...a) => quadOps.push(['M', ...a]),
    quadraticCurveTo: (...a) => quadOps.push(['Q', ...a]),
    lineTo: (...a) => quadOps.push(['L', ...a]),
    closePath: () => quadOps.push(['Z'])
  }, [[0, 0], [10, 0], [10, 10], [0, 10]])
  assert.equal(quadOps.filter(o => o[0] === 'Q').length, 4, '4 顶点闭合轮廓应转为 4 段中点二次贝塞尔曲线')

  const drawLog = []
  const richCtx = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, lineJoin: '', lineCap: '', globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    setTransform: (...a) => drawLog.push(['setTransform', ...a]),
    beginPath: () => {}, moveTo: () => {}, lineTo: () => {}, quadraticCurveTo: () => {}, closePath: () => {},
    fill: () => drawLog.push(['fill', richCtx.globalAlpha]),
    stroke: () => drawLog.push(['stroke', richCtx.globalAlpha, richCtx.lineWidth])
  }
  const { paintStrokes } = createInkRenderer(getStroke)
  paintStrokes(richCtx, 2.5, { x: 0, y: 0, w: 300, h: 300 }, [heavyPen], true, () => null, 2.75)
  assert.deepEqual(drawLog[0], ['setTransform', 2.5, 0, 0, 2.75, -0, -0], '应应用精确双轴 (kx, ky) 变换')
  const fillCall = drawLog.find(c => c[0] === 'fill')
  const strokeCall = drawLog.find(c => c[0] === 'stroke')
  assert.ok(fillCall && Math.abs(fillCall[1] - 1.0) < 1e-6, '钢笔主墨核透明度应为 1.0 以保证小字锐利对比度')
  assert.ok(strokeCall && Math.abs(strokeCall[1] - 0.22) < 1e-6, '较粗笔画外缘应叠加 0.22 透明度微浸润柔边')
  assert.ok(Math.abs(strokeCall[2] - (0.82 / 2.5)) < 1e-6, '柔边线宽应按物理像素反算保持恒定细腻度')

  // 极细小字（width * k <= 5 设备像素）跳过柔边外圈，避免发灰糊边
  drawLog.length = 0
  const finePen = { tool: 'pen', color: '#212529', width: 1.8, pressure: 0, pts: [10, 10, 20, 10, 30, 10] }
  paintStrokes(richCtx, 2.5, { x: 0, y: 0, w: 300, h: 300 }, [finePen], true, () => null)
  assert.equal(drawLog.some(c => c[0] === 'stroke'), false, '极细小字渲染宽 ≤ 5px 时应跳过外圈柔边保持锐利')
})

test('strokeOpts：钢笔不得自带 easing（半径比值上套 sin 会使成稿比实时预览粗约 41%）', () => {
  const o = strokeOpts({ tool: 'pen', width: 4, pressure: true })
  assert.equal(o.easing, undefined)
  const pts = [[0, 0, 0.5], [20, 0, 0.5], [40, 0, 0.5], [60, 0, 0.5]]
  const out = getStroke(pts, { ...o, start: { cap: true, taper: 0 }, end: { cap: true, taper: 0 } })
  const ys = out.map(p => p[1])
  const w = Math.max(...ys) - Math.min(...ys)
  assert.ok(w <= 4 * 1.05, `中压直线笔宽应≈笔宽 4，实际 ${w}`)
})

test('M3 从实际画布指令检查无预测短笔：实时墨迹到达真实笔尖，与成稿四边相差 ≤ 0.3 CSS px', () => {
  for (const stabilizer of [0, 35, 100]) {
    const d = beginStrokeState({ pt: { x: 20, y: 40, p: 0.6 }, baseWidth: 2.8, stabilizer })
    for (const x of [22, 24, 26, 28, 30, 32]) appendStrokeSample(d, { x, y: 40, p: 0.6 })
    assert.equal(d.predPts.length, 0)

    const bounds = [Infinity, Infinity, -Infinity, -Infinity]
    const expand = (x, y, r) => {
      bounds[0] = Math.min(bounds[0], x - r)
      bounds[1] = Math.min(bounds[1], y - r)
      bounds[2] = Math.max(bounds[2], x + r)
      bounds[3] = Math.max(bounds[3], y + r)
    }
    let path = []
    let arc
    const ctx = {
      beginPath () { path = [] },
      moveTo (x, y) { path.push([x, y]) },
      lineTo (x, y) { path.push([x, y]) },
      quadraticCurveTo (cx, cy, x, y) { path.push([cx, cy], [x, y]) },
      arc (x, y, r) { arc = [x, y, r] },
      fill () { expand(...arc) },
      stroke () { for (const [x, y] of path) expand(x, y, this.lineWidth / 2) }
    }
    const backup = { width: 0, height: 0, getContext: () => ({ setTransform () {}, clearRect () {}, drawImage () {} }) }
    paintLivePen(ctx, d, 0, { width: 100, height: 100 }, () => backup, 1, 1)
    assert.deepEqual(path.at(-1), [32, 40], '实时画布必须画到真实笔尖，不能停在中点')

    const encoded = encodeStroke(d)
    const pts = easePenPressure(decodePts(encoded), true, encoded.pressureCurve)
    const poly = getStroke(pts.map(p => [p.x, p.y, p.p]), strokeOpts(encoded, pts))
    const xs = poly.map(([x]) => x), ys = poly.map(([, y]) => y)
    const outline = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
    for (let edge = 0; edge < bounds.length; edge++) {
      assert.ok(Math.abs(bounds[edge] - outline[edge]) <= 0.3,
        `稳定器 ${stabilizer}，包围盒边 ${edge}：实时 ${bounds[edge]}，成稿 ${outline[edge]}`)
    }
  }
})

test('M6 稳定器与连续笔宽存档兼容：35% 默认等于基准手感、0%~100% 单调增强、旧笔迹不变且侧车 JSON 与旧笔迹兼容', () => {
  // 1. 默认 35% 严格等于当前 PEN_TUNING 基准
  const defPen = resolveStabilizerTuning(STABILIZER_DEFAULT, true, 1)
  assert.ok(Math.abs(defPen.smoothing - PEN_TUNING.smoothingLong) < 1e-12)
  assert.ok(Math.abs(defPen.streamline - PEN_TUNING.streamlinePenLong) < 1e-12)

  // 2. 0% -> 35% -> 100% 单调递增
  const lowPen = resolveStabilizerTuning(0, true, 1)
  const highPen = resolveStabilizerTuning(100, true, 1)
  assert.ok(lowPen.streamline < defPen.streamline && defPen.streamline < highPen.streamline)
  assert.equal(lowPen.smoothing, defPen.smoothing)
  assert.equal(highPen.smoothing, defPen.smoothing)
  const shortPen = resolveStabilizerTuning(100, true, 0)
  assert.ok(shortPen.streamline < highPen.streamline, '强稳定保留短笔折角')

  // 3. 旧笔迹对象无稳定器绑定：即使之后画了 100% 稳定的新笔，旧笔迹的 strokeOpts 仍保持默认 35% 不变
  const legacyStroke = { tool: 'pen', color: '#212529', width: 2.3, pressure: 1, pts: [0, 0, 0.5, 40, 0, 0.5] }
  const optBefore = strokeOpts(legacyStroke)

  // 4. 新笔（笔宽 2.3 连续滑杆值 + 95% 强稳定）落盘后携带可选稳定器与压感曲线字段并严格通过 validateStroke
  const dNew = beginStrokeState({
    ptr: 1,
    pt: { x: 0, y: 0, p: 0.6 },
    tool: 'pen',
    color: '#e03131',
    baseWidth: 2.3,
    cssPerUnit: 1,
    pointerType: 'pen',
    stabilizer: 95
  })
  appendStrokeSample(dNew, { x: 12, y: 4, p: 0.7 })
  appendStrokeSample(dNew, { x: 24, y: -2, p: 0.5 })
  const newEncoded = encodeStroke(dNew)
  const reloaded = JSON.parse(JSON.stringify(newEncoded))
  assert.equal(reloaded.stabilizer, 95, '非默认稳定器必须随笔迹重开')
  assert.equal(strokeOpts(reloaded).streamline, strokeOpts(newEncoded).streamline)
  const lowStroke = JSON.parse(JSON.stringify(encodeStroke({ ...dNew, stabilizer: 0 })))
  assert.equal(lowStroke.stabilizer, 0)
  assert.ok(strokeOpts(lowStroke).streamline < optBefore.streamline)
  assert.throws(() => validateStroke({ ...reloaded, stabilizer: 101 }), /非法稳定器/)
  assert.throws(() => validateStroke({ ...reloaded, stabilizerScale: -1 }), /非法稳定器尺度/)
  const split = splitStroke({ ...reloaded, pressure: 0, pts: [0, 0, 4, 0, 8, 0, 12, 0, 16, 0] }, 8, 0, 1)
  assert.equal(split.length, 2)
  assert.ok(split.every(s => s.stabilizer === 95 && s.stabilizerScale === reloaded.stabilizerScale),
    '擦除切段仍应使用原笔稳定器及尺度')
  assert.doesNotThrow(() => validateStroke(newEncoded))
  assert.ok(strokeOpts(newEncoded).streamline > optBefore.streamline, '新笔成稿同步应用高稳定器参数')
  const optAfter = strokeOpts(legacyStroke)
  assert.equal(optAfter.streamline, optBefore.streamline, '历史旧笔迹 streamline 不受新稳定器影响')
  assert.equal(optAfter.smoothing, optBefore.smoothing, '历史旧笔迹 smoothing 不受新稳定器影响')
})

test('低压钢笔：细字短钩保留圆尾，强压长笔和旧笔迹仍保留收锋', () => {
  const finePen = { tool: 'pen', width: 1.2, pressure: 1 }
  const hook = [[0, 0], [0, 3], [0.4, 6], [1.0, 7.8], [2.5, 8.3], [3.8, 7.4]]
    .map(([x, y]) => ({ x, y, p: 0.04 }))
  const long = Array.from({ length: 16 }, (_, i) => ({ x: i * 4, y: 0, p: 0.5 }))
  assert.ok(strokeOpts(finePen, hook).end.taper > 0, '既有笔迹继续使用历史收锋')
  assert.equal(strokeOpts({ ...finePen, pressureCurve: 1 }, hook).end.taper, 0, '细字短钩保留真实末端')
  assert.equal(strokeOpts({ ...finePen, pressureCurve: 1 }, long).end.taper, strokeOpts(finePen, long).end.taper)
})

test('低压力钢笔：重开与橡皮切段保留曲线，旧笔迹仍按原曲线渲染', () => {
  const raw = [0, 0.031, 0.075, 0.112, 0.152]
  const d = beginStrokeState({ pt: { x: 0, y: 0, p: raw[0] }, baseWidth: 1.2, pointerType: 'pen' })
  for (let i = 1; i < raw.length; i++) appendStrokeSample(d, { x: i * 4, y: 0, p: raw[i] })
  const saved = JSON.parse(JSON.stringify(encodeStroke(d)))
  assert.equal(saved.pressureCurve, 1)
  assert.deepEqual(decodePts(saved).map(p => p.p), raw, '原始压感可重放')
  assert.doesNotThrow(() => validateStroke(saved))
  assert.throws(() => validateStroke({ ...saved, pressureCurve: -1 }), /非法压感曲线/)
  assert.throws(() => validateStroke({ ...saved, pressure: 0 }), /非法压感曲线/)
  const { pressureCurve, ...legacy } = saved
  let feed
  const renderer = createInkRenderer(points => { feed = points; return [[0, 0], [1, 1], [1, 0]] })
  const ctx = { beginPath () {}, moveTo () {}, lineTo () {}, closePath () {}, fill () {} }
  renderer.paintStroke(ctx, saved, 1)
  assert.deepEqual(feed.map(p => p[2]), d.pts.map(p => p.f), '重开后成稿与实时使用完全相同的压感链')
  renderer.paintStroke(ctx, legacy, 1)
  assert.ok(saved.pressureCurve && feed.at(-1)[2] < d.pts.at(-1).f, '旧存档保留原曲线')
  const split = splitStroke(saved, 8, 0, 1)
  assert.equal(split.length, 2)
  assert.ok(split.every(segment => segment.pressureCurve === 1))
})

test('恒压 0.5 实体笔：落盘保留 pressure:1 与 pressureCurve，抬笔不收缩；手指钢笔仍省空间存 pressure:0', () => {
  const penD = beginStrokeState({ pt: { x: 0, y: 0, p: 0.5 }, baseWidth: 2.8, pointerType: 'pen' })
  appendStrokeSample(penD, { x: 20, y: 0, p: 0.5 })
  const penSaved = encodeStroke(penD)
  assert.equal(penSaved.pressure, 1)
  assert.equal(penSaved.pressureCurve, 1)
  assert.equal(penSaved.pts.length, 6)
  assert.doesNotThrow(() => validateStroke(penSaved))
  assert.equal(strokeOpts(penSaved).thinning, PEN_TUNING.thinning)

  const touchD = beginStrokeState({ pt: { x: 0, y: 0, p: 0.5 }, baseWidth: 2.8, pointerType: 'touch' })
  appendStrokeSample(touchD, { x: 20, y: 0, p: 0.5 })
  const touchSaved = encodeStroke(touchD)
  assert.equal(touchSaved.pressure, 0)
  assert.equal(touchSaved.pressureCurve, undefined)
  assert.equal(touchSaved.pts.length, 4)
})

test('橡皮切割短残段与细笔单点：轮廓宽度不因 perfect-freehand 3 单位阈值膨胀成墨团', () => {
  const { strokeOutline } = createInkRenderer(getStroke)
  const distToSeg = (px, py, ax, ay, bx, by) => {
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy
    if (l2 < 1e-12) return Math.hypot(px - ax, py - ay)
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2))
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
  }
  const maxRadiusRatio = (s) => {
    const pts = decodePts(s)
    const poly = strokeOutline(s)
    assert.ok(Array.isArray(poly) && poly.length > 0)
    let maxD = 0
    for (const [x, y] of poly) {
      let best = Infinity
      if (pts.length === 1) best = Math.hypot(x - pts[0].x, y - pts[0].y)
      else for (let i = 1; i < pts.length; i++) best = Math.min(best, distToSeg(x, y, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y))
      if (best > maxD) maxD = best
    }
    return maxD / (s.width / 2)
  }

  // 1. 真机复现样本：细笔（w=1.071）被橡皮切出的 1~3 单位短残段不得膨胀成 3~5× 墨团
  const boardStroke = {
    tool: 'pen', color: '#212529', width: 1.071, pressure: 1, pressureCurve: 1, stabilizer: 100, stabilizerScale: 0.431,
    pts: [
      638.05, 572.82, 0.07, 637.69, 571.54, 0.10, 637.76, 571.22, 0.10,
      637.98, 571.04, 0.10, 638.01, 570.57, 0.10, 637.76, 569.75, 0.10,
      637.51, 568.93, 0.10, 637.26, 568.36, 0.09, 636.98, 567.86, 0.09,
      636.58, 567.04, 0.08, 636.44, 566.08, 0.07, 636.23, 564.40, 0.07
    ]
  }
  const bpts = decodePts(boardStroke)
  for (let k = 0; k < bpts.length; k++) {
    const segs = splitStroke(boardStroke, bpts[k].x, bpts[k].y, 4) || []
    for (const seg of segs) {
      const ratio = maxRadiusRatio(seg)
      assert.ok(ratio <= 1.45, `橡皮切段 k=${k} 半径比不应膨胀，实际 ${ratio.toFixed(2)}`)
    }
  }

  // 2. 真机 PDF 第 65 页 3 点短笔（len=2.97 < 3, w=1.386）不得扫出半圆墨团
  const pdfShort = {
    tool: 'pen', color: '#e03131', width: 1.386, pressure: 0,
    pts: [532.17, 48.87, 532.57, 50.77, 532.48, 51.79]
  }
  const pdfRatio = maxRadiusRatio(pdfShort)
  assert.ok(pdfRatio <= 1.45, `短笔半径比应正常，实际 ${pdfRatio.toFixed(2)}`)

  // 3. 放大态细笔单点（w=0.5）不因 [1,1] 虚拟偏移膨胀成 6× 圆团
  const fineDot = { tool: 'pen', color: '#000', width: 0.5, pressure: 0, pts: [100, 100] }
  const dotRatio = maxRadiusRatio(fineDot)
  assert.ok(dotRatio <= 1.45, `细笔单点半径比应正常，实际 ${dotRatio.toFixed(2)}`)
})
