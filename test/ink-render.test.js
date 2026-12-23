// 笔迹纯渲染模块（mobile-web/js/mobile/ink-render.mjs）单测
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getStroke } from 'perfect-freehand'
import {
  decodePts, encodeStroke, denoiseStrokePoints, easePenPressure,
  computeStrokeTaper, traceSmoothPoly, strokeOpts, strokeBox, createInkRenderer
} from '../mobile-web/js/mobile/ink-render.mjs'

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
  assert.ok(tSlow.startTaper > 0 && tSlow.endTaper > 0)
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
