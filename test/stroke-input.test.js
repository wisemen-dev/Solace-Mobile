// stroke-input.mjs 纯函数单测（M1 共享输入模块重构）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  rawEventPressure,
  eventToPagePoint,
  coalescedSamples,
  predictedSamples,
  PREDICTION_CONFIG,
  LOW_LATENCY_CANVAS,
  getLiveCanvasContext,
  buildPredictedTail,
  savePredictionPatch,
  restorePredictionPatch,
  paintLivePenSegments,
  paintLivePen,
  appendReleasePoint,
  paintLiveHighlighter,
  PEN_AUTO_TTL_MS,
  getTouchWriteMode,
  setTouchWriteMode,
  recordPenSeen,
  consumeAutoPenHint,
  clearPenSeen,
  canPointerWrite,
  clampToolWidth,
  isValidToolWidth,
  getStabilizerLevel,
  setStabilizerLevel,
  beginStrokeState,
  appendStrokeSample,
  collectMoveSamples,
  evictTouchPointers
} from '../mobile-web/js/mobile/stroke-input.mjs'
import { placeWritingPanel, buildWritingWidthPanel } from '../mobile-web/js/mobile/writing-panel.mjs'
import { LIGHT_PRESSURE_CURVE, penPressureStep, liveWidth, sampleMinDist } from '../mobile-web/js/mobile/ink-live.mjs'

test('rawEventPressure：仅真手写笔在 pen 工具下读取硬件压感，其余与异常值统一归 0.5', () => {
  assert.equal(rawEventPressure({ pointerType: 'pen', pressure: 0.72 }, 'pen'), 0.72)
  assert.equal(rawEventPressure({ pointerType: 'pen', pressure: 1.4 }, 'pen'), 1)
  assert.equal(rawEventPressure({ pointerType: 'pen', pressure: 0 }, 'pen'), 0)
  assert.equal(rawEventPressure({ pointerType: 'pen', pressure: -0.1 }, 'pen'), 0.5)
  assert.equal(rawEventPressure({ pointerType: 'pen', pressure: NaN }, 'pen'), 0.5)
  assert.equal(rawEventPressure({ pointerType: 'pen', pressure: 0.8 }, 'hl'), 0.5)
  assert.equal(rawEventPressure({ pointerType: 'touch', pressure: 0.9 }, 'pen'), 0.5)
  assert.equal(rawEventPressure({ pointerType: 'mouse', pressure: 0.5 }, 'pen'), 0.5)
})

test('eventToPagePoint：坐标线性映射与 clamp 钳位行为一致', () => {
  const rect = { left: 100, top: 50, width: 400, height: 800 }
  const p1 = eventToPagePoint({ clientX: 300, clientY: 450, pointerType: 'pen', pressure: 0.4 }, rect, 200, 400, 'pen', false)
  assert.deepEqual(p1, { x: 100, y: 200, p: 0.4 })

  const outUnclamped = eventToPagePoint({ clientX: 50, clientY: 950, pointerType: 'touch' }, rect, 200, 400, 'pen', false)
  assert.equal(outUnclamped.x, -25)
  assert.equal(outUnclamped.y, 450)
  assert.equal(outUnclamped.p, 0.5)

  const outClamped = eventToPagePoint({ clientX: 50, clientY: 950, pointerType: 'touch' }, rect, 200, 400, 'pen', true)
  assert.deepEqual(outClamped, { x: 0, y: 400, p: 0.5 })
})

test('coalescedSamples 与 predictedSamples：合并事件保序且补尾、预测事件按上限截断', () => {
  const ePlain = { clientX: 10, clientY: 20 }
  assert.deepEqual(coalescedSamples(ePlain), [ePlain])
  assert.deepEqual(predictedSamples(ePlain), [])

  const c1 = { clientX: 1 }, c2 = { clientX: 2 }
  const eWithCoal = {
    clientX: 3,
    getCoalescedEvents: () => [c1, c2],
    getPredictedEvents: () => [{ clientX: 4 }, { clientX: 5 }, { clientX: 6 }]
  }
  assert.deepEqual(coalescedSamples(eWithCoal, true), [c1, c2, eWithCoal])
  assert.deepEqual(coalescedSamples(eWithCoal, false), [c1, c2])
  assert.equal(predictedSamples(eWithCoal, 2).length, 2)
  assert.equal(predictedSamples(eWithCoal, 0).length, 0)

  const eTailIncluded = { clientX: 2, getCoalescedEvents: () => [c1, eTailIncluded] }
  assert.equal(coalescedSamples(eTailIncluded, true).length, 2)
})

test('beginStrokeState / appendStrokeSample / collectMoveSamples：抽稀门限、压感链与包围盒同步', () => {
  const rect = { left: 0, top: 0, width: 200, height: 200 }
  // cssPerUnit = 2 => minD = 0.5 / 2 = 0.25 页面单位；baseWidth 2.8 => 折算 width = 1.4
  const pt0 = eventToPagePoint({ clientX: 20, clientY: 20, pointerType: 'pen', pressure: 0.8 }, rect, 100, 100, 'pen')
  const d = beginStrokeState({
    ptr: 7,
    pt: pt0,
    tool: 'pen',
    color: '#e03131',
    baseWidth: 2.8,
    cssPerUnit: 2,
    pointerType: 'pen',
    extra: { docId: 'doc-1', page: '1' }
  })
  assert.equal(d.width, 1.4)
  assert.equal(d.minD, sampleMinDist(2, 2.8))
  assert.equal(d.simPressure, false)
  assert.equal(d.model, null)
  assert.equal(d.docId, 'doc-1')
  assert.equal(d.pressureCurve, LIGHT_PRESSURE_CURVE)
  const f0 = penPressureStep(null, 0.8, LIGHT_PRESSURE_CURVE)
  assert.equal(pt0.f, f0)
  assert.equal(d.hw, liveWidth(d, pt0) / 2)

  // 位移 < minD 页面单位：应被抽稀跳过
  const skipped = appendStrokeSample(d, { x: pt0.x + 0.08, y: pt0.y + 0.08, p: 0.5 })
  assert.equal(skipped, false)
  assert.equal(d.pts.length, 1)

  // 合并事件批量入列（含一个重合尾点自动滤除）
  const sub1 = { clientX: 40, clientY: 30, pointerType: 'pen', pressure: 0.3 }
  const sub2 = { clientX: 60, clientY: 10, pointerType: 'pen', pressure: 0.9 }
  const moveEv = {
    ...sub2,
    getCoalescedEvents: () => [sub1, sub2]
  }
  const added = collectMoveSamples(d, moveEv, rect, 100, 100, false)
  assert.equal(added, 2)
  assert.equal(d.pts.length, 3)
  assert.deepEqual(d.bb, { x0: 10, y0: 5, x1: 30, y1: 15 })
  const f1 = penPressureStep(f0, 0.3, LIGHT_PRESSURE_CURVE)
  const f2 = penPressureStep(f1, 0.9, LIGHT_PRESSURE_CURVE)
  assert.equal(d.pts[1].f, f1)
  assert.equal(d.pts[2].f, f2)
})

test('beginStrokeState（触控人造压感）与 evictTouchPointers（掌触清场）', () => {
  const d = beginStrokeState({
    ptr: 1,
    pt: { x: 0, y: 0, p: 0.5 },
    tool: 'pen',
    color: '#000',
    baseWidth: 2.8,
    cssPerUnit: 1,
    pointerType: 'touch'
  })
  assert.equal(d.simPressure, true)
  assert.ok(d.model, '触控钢笔应建立人造压感模型')
  appendStrokeSample(d, { x: 5, y: 0, p: 0.5 })
  assert.equal(d.pts.length, 2)
  assert.equal(typeof d.pts[1].sp, 'number')

  const pointers = new Map([
    [1, { x: 10, y: 10, touch: true }],
    [2, { x: 20, y: 20, touch: false }],
    [3, { x: 30, y: 30, touch: true }]
  ])
  const evicted = evictTouchPointers(pointers)
  assert.equal(evicted.length, 2)
  assert.deepEqual(evicted, [1, 3])
  assert.deepEqual([...pointers.keys()], [2])
})

test('M2 buildPredictedTail：速度衰减限幅、急转弯截断、静止零预测且绝不污染 d.pts 与 d.bb', () => {
  const rect = { left: 0, top: 0, width: 100, height: 100 }
  const d = beginStrokeState({
    ptr: 1,
    pt: { x: 10, y: 50, p: 0.6 },
    tool: 'pen',
    color: '#000',
    baseWidth: 2.8,
    cssPerUnit: 1,
    pointerType: 'pen'
  })

  // 1. 推进真实采样到 (20, 50)，附带两个向前预测事件 (30, 50), (45, 50)
  const evForward = {
    clientX: 20, clientY: 50, pointerType: 'pen', pressure: 0.6,
    getPredictedEvents: () => [
      { clientX: 30, clientY: 50, pointerType: 'pen', pressure: 0.6 },
      { clientX: 45, clientY: 50, pointerType: 'pen', pressure: 0.6 }
    ]
  }
  collectMoveSamples(d, evForward, rect, 100, 100, false)
  assert.equal(d.pts.length, 2, '预测点不得进入正式采样 d.pts')
  assert.deepEqual(d.bb, { x0: 10, y0: 50, x1: 20, y1: 50 }, '预测点不得污染正式包围盒 d.bb')
  assert.equal(d.predPts.length, 2)
  // 预测从真实笔尖起步，第一个点按衰减系数缩短，第二个点继续限幅。
  assert.equal(d.predPts[0].x, 20 + (30 - 20) * PREDICTION_CONFIG.decay[0])
  assert.ok(d.predPts[1].x > d.predPts[0].x && d.predPts[1].x < 30)

  // 2. 急转弯预测（>70°，方向相反/垂直）必须立即截断防甩尾
  const evSharpTurn = {
    clientX: 30, clientY: 50, pointerType: 'pen', pressure: 0.6,
    getPredictedEvents: () => [
      { clientX: 28, clientY: 65, pointerType: 'pen', pressure: 0.6 }
    ]
  }
  collectMoveSamples(d, evSharpTurn, rect, 100, 100, false)
  assert.equal(d.predPts.length, 0, '大折角预测必须截断')

  // 3. 静止微颤（末段不足门限）不出预测点
  const stationaryPts = [{ x: 50, y: 50, p: 0.5 }, { x: 50.1, y: 50, p: 0.5 }]
  const tailStatic = buildPredictedTail(stationaryPts, {
    getPredictedEvents: () => [{ clientX: 55, clientY: 50 }]
  }, rect, 100, 100, 'pen', false, 0.5)
  assert.equal(tailStatic.length, 0)
})

test('M2 getLiveCanvasContext 与 save/restorePredictionPatch：低延迟优先、回退安全、局部块精确备份与还原', () => {
  assert.equal(LOW_LATENCY_CANVAS, false) // desynchronized 在 Chrome 120 WebView 上有幽灵笔画，默认关闭
  const calls = []
  const lowCtx = { tag: 'desync' }
  const cvOk = {
    getContext (type, opts) {
      calls.push([type, opts])
      return opts?.desynchronized ? lowCtx : { tag: 'normal' }
    }
  }
  assert.equal(getLiveCanvasContext(cvOk, true), lowCtx)
  assert.equal(calls[0][1]?.desynchronized, true)

  // 模拟老环境抛错或返回 null 时无感回退标准 2d
  const fallbackCtx = { tag: 'fallback' }
  const cvFallback = {
    getContext (type, opts) {
      if (opts?.desynchronized) throw new Error('unsupported')
      return fallbackCtx
    }
  }
  assert.equal(getLiveCanvasContext(cvFallback, true), fallbackCtx)

  // 验证局部备份与下一帧恢复调用参数
  const ops = []
  const liveCtx = {
    save: () => ops.push(['save']),
    restore: () => ops.push(['restore']),
    setTransform: (...a) => ops.push(['xform', ...a]),
    clearRect: (...a) => ops.push(['clear', ...a]),
    drawImage: (...a) => ops.push(['draw', ...a.slice(1)])
  }
  const backupOps = []
  const backupCv = {
    width: 0, height: 0,
    getContext: () => ({
      setTransform: () => {},
      clearRect: (...a) => backupOps.push(['bclear', ...a]),
      drawImage: (...a) => backupOps.push(['bdraw', ...a.slice(1)])
    })
  }
  const liveCv = { width: 200, height: 200 }
  const state = { predPatch: null }
  state.predPatch = savePredictionPatch(
    liveCtx, liveCv, backupCv,
    [{ x: 20, y: 30 }, { x: 28, y: 34 }],
    2, 2, 2, 0, 0
  )
  assert.ok(state.predPatch && state.predPatch.w > 0 && state.predPatch.h > 0)
  assert.equal(backupOps.length, 2)

  const savedRect = { x: state.predPatch.x, y: state.predPatch.y, w: state.predPatch.w, h: state.predPatch.h }
  restorePredictionPatch(liveCtx, state)
  assert.equal(state.predPatch, null)
  assert.deepEqual(ops.find(o => o[0] === 'clear'), ['clear', savedRect.x, savedRect.y, savedRect.w, savedRect.h])
})

test('M3 paintLivePenSegments 与 paintLiveHighlighter：相近线宽合并描边、荧光笔整笔单次 stroke', () => {
  const d = beginStrokeState({
    ptr: 1,
    pt: { x: 0, y: 0, p: 0.6 },
    tool: 'pen',
    color: '#000',
    baseWidth: 2.8,
    cssPerUnit: 1,
    pointerType: 'pen'
  })
  // 同一帧内到达 5 个压感平稳的子采样：应合并为 1 次 stroke()
  for (let i = 1; i <= 5; i++) appendStrokeSample(d, { x: i * 4, y: i * 1.5, p: 0.6 })
  let strokes = 0, quads = 0
  const ctx = {
    lineWidth: 1,
    beginPath () {},
    moveTo () {},
    lineTo () {},
    quadraticCurveTo () { quads++ },
    arc () {},
    fill () {},
    stroke () { strokes++ }
  }
  paintLivePenSegments(ctx, d, 0, true)
  assert.equal(quads, 5, '5 段采样均生成二次贝塞尔段')
  assert.equal(strokes, 1, '相近线宽的 5 段应合并为单次 stroke 调用以消除圆帽重叠台阶')

  // 荧光笔：无论多少点，整笔仅调用 1 次 stroke()
  const hl = beginStrokeState({
    ptr: 2,
    pt: { x: 0, y: 10, p: 0.5 },
    tool: 'hl',
    color: '#fff00a',
    baseWidth: 12,
    cssPerUnit: 1,
    pointerType: 'pen'
  })
  for (let i = 1; i <= 6; i++) appendStrokeSample(hl, { x: i * 8, y: 10, p: 0.5 })
  strokes = 0
  paintLiveHighlighter(ctx, hl, true)
  assert.equal(strokes, 1, '荧光笔整笔必须仅一次 stroke 杜绝半透明圆帽叠深')
})

test('M4 小字微闭合圈与折角保护：3~4mm 小字（约 12 CSS px 高）细笔采样完整保留折角与闭合圈', () => {
  // 模拟 3.5mm 高的小字闭合圈（半径 5.5 CSS px 的 12 点小圆圈，步长 ~2.8px；以及 10px 急横折）
  const dLoop = beginStrokeState({
    ptr: 1,
    pt: { x: 52.75, y: 50, p: 0.5 },
    tool: 'pen',
    color: '#000',
    baseWidth: 1.8,
    cssPerUnit: 2,
    pointerType: 'pen'
  })
  for (let i = 1; i <= 12; i++) {
    const a = (i / 12) * Math.PI * 2
    appendStrokeSample(dLoop, { x: 50 + Math.cos(a) * 2.75, y: 50 + Math.sin(a) * 2.75, p: 0.5 })
  }
  assert.equal(dLoop.pts.length, 13, '细笔放大态下微闭合圈的 12 段弧点应 100% 保留不被抽稀吞掉')
  const start = dLoop.pts[0], end = dLoop.pts[dLoop.pts.length - 1]
  assert.ok(Math.hypot(end.x - start.x, end.y - start.y) < 0.01, '微闭合圈首尾严格闭合')
})

test('M5 手指书写策略纯函数：auto / allow / pen 三态、15 分钟超时自动恢复与重启复位', () => {
  const map = new Map()
  const storage = {
    getItem: k => map.has(k) ? map.get(k) : null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k)
  }
  const t0 = 1_000_000
  assert.equal(getTouchWriteMode(storage), 'auto')
  assert.equal(canPointerWrite('touch', storage, t0), true, '默认 auto 未见笔时允许手指写')
  assert.equal(canPointerWrite('pen', storage, t0), true)

  recordPenSeen(storage, t0)
  assert.equal(canPointerWrite('touch', storage, t0 + 5000), false, '检测到笔后 auto 模式手指转为滚屏/缩放')
  assert.equal(map.size, 0, '手写笔活动只记在会话内')
  assert.equal(canPointerWrite('touch', storage, t0 + 5000, false), true, '固定画幅草稿的自动模式保留手指书写')
  assert.equal(consumeAutoPenHint(storage), true)
  recordPenSeen(storage, t0)
  assert.equal(consumeAutoPenHint(storage), false, '提示在本 WebView 会话仅显示一次')
  assert.equal(canPointerWrite('pen', storage, t0 + 5000), true, '手写笔始终可写')
  assert.equal(canPointerWrite('mouse', storage, t0 + 5000), true, '鼠标始终可写')

  // 超过 15 分钟未见手写笔：自动恢复手指可写，防锁死
  assert.equal(canPointerWrite('touch', storage, t0 + PEN_AUTO_TTL_MS + 1), true, '笔超时未出现自动恢复手指可写')

  // 显式设为「仅笔」：即使未见笔或超时也不允许手指写
  recordPenSeen(storage, t0)
  setTouchWriteMode('pen', storage)
  assert.equal(canPointerWrite('touch', storage, t0 + PEN_AUTO_TTL_MS + 9999), false)
  assert.equal(canPointerWrite('touch', storage, t0, false), false, '草稿遵循显式仅笔选择')

  // 显式设为「允许」：即使刚用过笔也允许手指写
  setTouchWriteMode('allow', storage)
  assert.equal(canPointerWrite('touch', storage, t0 + 100), true)

  // 冷启动 clearPenSeen 复位时间戳，但保留用户显式选择的模式
  setTouchWriteMode('auto', storage)
  recordPenSeen(storage, t0)
  clearPenSeen(storage)
  assert.equal(getTouchWriteMode(storage), 'auto')
  assert.equal(canPointerWrite('touch', storage, t0 + 100), true, '冷启动复位后 auto 恢复允许手指写')
})

test('M6 连续笔宽范围钳制与稳定器滑杆持久化：钢笔 1.2~6.0、荧光笔 6~24、稳定器 0~100%', () => {
  assert.equal(clampToolWidth('pen', 0.4), 1.2)
  assert.equal(clampToolWidth('pen', 2.36), 2.4)
  assert.equal(clampToolWidth('pen', 9.5), 6.0)
  assert.equal(isValidToolWidth('pen', 2.3), true)
  assert.equal(isValidToolWidth('pen', 0.8), false)

  assert.equal(clampToolWidth('hl', 3), 6)
  assert.equal(clampToolWidth('hl', 15.4), 15)
  assert.equal(clampToolWidth('hl', 30), 24)
  assert.equal(isValidToolWidth('hl', 15), true)

  const map = new Map()
  const storage = { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)) }
  assert.equal(getStabilizerLevel(storage), 35)
  assert.equal(setStabilizerLevel(80, storage), 80)
  assert.equal(getStabilizerLevel(storage), 80)
  assert.equal(setStabilizerLevel(150, storage), 100)
  assert.equal(setStabilizerLevel(-10, storage), 0)
})

test('高稳定度不拉回采样、不让原本应被抽稀的重复采样入列', () => {
  const d = beginStrokeState({ pt: { x: 0, y: 0, p: 0.6 }, stabilizer: 100 })
  assert.equal(appendStrokeSample(d, { x: 2, y: 0, p: 0.6 }), true)
  assert.equal(appendStrokeSample(d, { x: 2, y: 0, p: 0.6 }), false)
  assert.deepEqual(d.pts.map(({ x, y }) => [x, y]), [[0, 0], [2, 0]])
})

test('荧光笔不请求预测点', () => {
  const d = beginStrokeState({ pt: { x: 0, y: 10, p: 0.5 }, tool: 'hl' })
  const rect = { left: 0, top: 0, width: 100, height: 100 }
  collectMoveSamples(d, {
    clientX: 10,
    clientY: 10,
    getPredictedEvents () { assert.fail('荧光笔不进入预测分支') }
  }, rect, 100, 100)
  assert.deepEqual(d.predPts, [])
})

test('粗细弹层：22% 高度的草稿工具栏下方有空间时翻转，窄视口夹紧横向范围', () => {
  const styles = new Map()
  const panel = {
    classList: {
      contains: () => true,
      toggle (name, value) { this[name] = value }
    },
    style: { setProperty: (name, value) => styles.set(name, value) },
    parentElement: { getBoundingClientRect: () => ({ top: 108, bottom: 152 }) },
    getBoundingClientRect: () => ({ left: -37, width: 260, height: 220 })
  }
  placeWritingPanel(panel, { innerWidth: 360, innerHeight: 710 })
  assert.equal(panel.classList['ink-pop-below'], true)
  assert.equal(styles.get('--ink-pop-shift'), '45px')
  assert.equal(styles.get('--ink-pop-max-height'), '540px')
  assert.equal(styles.get('--ink-pop-max-width'), '344px')
})

test('实体笔微移低于抽稀门限时，活动层仍画到真实位置，小钩抬手回到原地也保留轨迹', () => {
  const d = beginStrokeState({ pt: { x: 10, y: 10, p: 0.04 } })
  const rect = { left: 0, top: 0, width: 100, height: 100 }
  const move = { pointerType: 'pen', type: 'pointermove', timeStamp: 8, clientX: 10.4, clientY: 10, pressure: 0.06 }
  assert.equal(collectMoveSamples(d, move, rect, 100, 100), 0)
  assert.equal(d.pts.length, 1)
  const endpoints = []
  const ctx = {
    beginPath () {}, arc () {}, fill () {}, moveTo () {}, stroke () {},
    quadraticCurveTo (cx, cy, x, y) { endpoints.push([x, y]) }
  }
  const backup = { width: 0, height: 0, getContext: () => ({ setTransform () {}, clearRect () {}, drawImage () {} }) }
  paintLivePen(ctx, d, 0, { width: 100, height: 100 }, () => backup, 1, 1)
  assert.deepEqual(endpoints.at(-1), [10.4, 10], '活动笔尖不能停在抽稀前的位置')
  appendReleasePoint(d, { ...move, type: 'pointerup', clientX: 10, pressure: 0 }, rect, 100, 100)
  assert.deepEqual(d.pts.map(({ x }) => x), [10, 10.4, 10], '短促的实际出回轨迹保留')
  appendReleasePoint(d, { ...move, type: 'pointerup', clientX: 10.0000001, pressure: 0 }, rect, 100, 100)
  assert.equal(d.pts.length, 3, '布局换算造成的微小误差不会生成重合收笔点')
})

test('实时笔采样先吃 rawupdate，再合并 pointermove 的迟到批次，不重复折回且可回退到普通事件', () => {
  const d = beginStrokeState({ pt: { x: 10, y: 10, p: 0.04 } })
  const rect = { left: 0, top: 0, width: 100, height: 100 }
  const sample = (x, t, type = 'pointermove') => ({ pointerType: 'pen', type, clientX: x, clientY: 10, timeStamp: t, pressure: 0.12 })
  const raw = sample(16, 16, 'pointerrawupdate')
  collectMoveSamples(d, { ...raw, getCoalescedEvents: () => [sample(14, 8), raw] }, rect, 100, 100)
  // 同毫秒连续到达的第二次 pointerrawupdate 不应被 previousRawStamp <= 误删
  collectMoveSamples(d, sample(17, 16, 'pointerrawupdate'), rect, 100, 100)
  const later = sample(19, 20)
  collectMoveSamples(d, { ...later, getCoalescedEvents: () => [sample(14, 8), sample(16, 16), later] }, rect, 100, 100)
  collectMoveSamples(d, sample(21, 28), rect, 100, 100)
  assert.deepEqual(d.pts.map(({ x }) => +x.toFixed(6)), [10, 14, 16, 17, 19, 21])
})

test('writing-panel：统一装配粗细预设、滑杆与手指书写三态，缺省预览色走主题令牌', () => {
  const makeEl = (tag) => ({
    tag,
    className: '',
    innerHTML: '',
    textContent: '',
    dataset: {},
    style: {},
    children: [],
    listeners: {},
    classList: {
      set: new Set(),
      add (c) { this.set.add(c) },
      toggle (c, on) { if (on) this.set.add(c); else this.set.delete(c) }
    },
    appendChild (c) { this.children.push(c); return c },
    addEventListener (t, fn) { (this.listeners[t] ||= []).push(fn) }
  })
  const container = makeEl('div')
  const doc = { createElement: makeEl }
  let picked = null
  let slid = null
  buildWritingWidthPanel(container, doc, {
    tool: 'pen',
    color: '',
    presets: [1.8, 2.8, 4.2],
    current: 2.3,
    isEraser: false,
    onPresetSelect: w => { picked = w },
    onWidthInput: w => { slid = w }
  })
  assert.equal(container.classList.set.has('ink-pop-panel'), true)
  assert.equal(container.children.length, 4, '预设行 + 笔宽滑杆 + 稳定器滑杆 + 手指书写三态')
  // 验证无指定笔色时回退到主题令牌 var(--on-dark) 而非硬编码 #fff
  const previewBar = container.children[1].children[1].children[0].children[0]
  assert.equal(previewBar.style.background, 'var(--on-dark)')
  container.children[0].children[2].listeners.click[0]()
  assert.equal(picked, 4.2)
  const wInput = container.children[1].children[1].children[1]
  wInput.value = '3.5'
  wInput.listeners.input[0]({ stopPropagation () {} })
  assert.equal(slid, 3.5)
})
