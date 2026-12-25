import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, Vector3 } from 'three'
import {
  BOOK_MIN_THICK, BOOK_MAX_THICK, BOOK_WIDTH, BOOK_HEIGHT, BOOK_PITCH, COL_PITCH, BROWSE_TARGET_Y, CAMERA_FOV_DEG,
  DEFAULT_ORBIT, PHI_MIN, PHI_MAX, RADIUS_MIN, RADIUS_MAX,
  ELEVATED_Y, WAVE_AMP, WAVE_AMP_REDUCED, COLUMN_WAVE_DURATION,
  categoryColorFor, thicknessForDoc, layoutArchiveMatrix, selectDetailedBooks,
  screenAxesForOrbit, projectScreenDeltaToWorld,
  rubberBand, createVelocityTracker, projectSnapTarget,
  stepSpring, stepAngleSpring, stepFocusPhysics, shortestAngleDelta,
  computeWaveElevations, clampOrbitState, pinchRadiusRubber,
  computeOrbitCamera, isOrbitDeviated, createGestureController,
  overviewPosition, overviewOrbit, inspectionMotion, inspectionOrbit, inspectionTarget
} from '../mobile-web/js/mobile/spine-3d-core.mjs'

const cats = [
  { id: 'c1', name: 'AI', parentId: null },
  { id: 'c1a', name: 'LLM', parentId: 'c1' },
  { id: 'c2', name: 'Math', parentId: null }
]

const makeDoc = (id, categoryId = 'c1', size = 2 * 1048576, progress = null) => ({
  id, title: `Book ${id}`, categoryId, size, progress
})

test('categoryColorFor: 继承顶级色、三主题分深浅支、成环不死循环', () => {
  const darkTop = categoryColorFor('c1', cats, 'ink')
  const darkSub = categoryColorFor('c1a', cats, 'ink')
  const duskSub = categoryColorFor('c1a', cats, 'dusk')
  const lightTop = categoryColorFor('c1', cats, 'paper')
  assert.equal(darkTop, darkSub)
  assert.equal(darkSub, duskSub)
  assert.notEqual(darkTop, lightTop)
  assert.equal(categoryColorFor(null, cats, 'ink'), '#5b6672')

  const cyclic = [
    { id: 'x', name: 'X', parentId: 'y' },
    { id: 'y', name: 'Y', parentId: 'x' }
  ]
  assert.equal(categoryColorFor('x', cyclic, 'ink'), '#5b6672')
})

test('thicknessForDoc: 随页数或体积对数平滑映射并钳制在物理区间内', () => {
  const thin = thicknessForDoc(makeDoc('a', 'c1', 0.2 * 1048576))
  const mid = thicknessForDoc(makeDoc('b', 'c1', 10 * 1048576))
  const thick = thicknessForDoc(makeDoc('c', 'c1', 200 * 1048576))
  assert.equal(thin, BOOK_MIN_THICK)
  assert.equal(thick, BOOK_MAX_THICK)
  assert.ok(mid > thin && mid < thick)
  const byPages = thicknessForDoc(makeDoc('p', 'c1', 1000, { page: 50, totalPages: 600 }))
  assert.ok(byPages > BOOK_MIN_THICK && byPages < BOOK_MAX_THICK)
  assert.ok(BOOK_PITCH - BOOK_MAX_THICK >= 0.089)
  assert.ok(COL_PITCH - BOOK_WIDTH >= 0.179)
})

test('layoutArchiveMatrix: 多列对称居中，平铺超 10 本自动均衡拆列', () => {
  const g = {
    flat: false,
    groups: [
      { key: 'c1', name: 'AI', docs: [makeDoc('1'), makeDoc('2')] },
      { key: 'c2', name: 'Math', docs: [makeDoc('3', 'c2')] }
    ]
  }
  const m = layoutArchiveMatrix(g, cats, 'paper')
  assert.equal(m.columns.length, 2)
  assert.ok(Math.abs(m.columns[0].x + COL_PITCH / 2) < 1e-9)
  assert.ok(Math.abs(m.columns[1].x - COL_PITCH / 2) < 1e-9)
  assert.equal(m.columns[0].items[1].z, BOOK_PITCH)
  assert.equal(m.columns[0].items[1].indexLabel, '02')
  assert.equal(m.itemsById.size, 3)
  assert.deepEqual(overviewPosition(m.columns), { colIndex: 0, rowIndex: 1, x: 0 })

  const flat24 = {
    flat: true,
    groups: [{ key: null, name: '', docs: Array.from({ length: 24 }, (_, i) => makeDoc(`f${i}`)) }]
  }
  const mf = layoutArchiveMatrix(flat24, cats, 'ink')
  assert.equal(mf.columns.length, 3)
  assert.equal(mf.columns[0].items.length, 8)
  assert.equal(mf.itemsById.size, 24)
  assert.deepEqual(overviewPosition(mf.columns), { colIndex: 1, rowIndex: 4, x: 0 })
  assert.ok(overviewOrbit(680, 1040, mf.columns).radius > overviewOrbit(1100, 710, mf.columns).radius)
})

test('screenAxesForOrbit & projectScreenDeltaToWorld: 屏幕轴与拖动方向一致', () => {
  const axes0 = screenAxesForOrbit({ theta: 0, phi: 0.9, radius: 7 })
  assert.ok(Math.abs(axes0.column.x - 1) < 1e-9)
  assert.ok(Math.abs(axes0.queue.y - 1) < 1e-9)

  // 默认斜视角下队列轴指向右下方，拖向右下减少 focusIndex（书向手指贴合移动）
  const d = projectScreenDeltaToWorld(30, 22, DEFAULT_ORBIT, 720)
  assert.ok(d.deltaFocus < 0)
  const dBack = projectScreenDeltaToWorld(-30, -22, DEFAULT_ORBIT, 720)
  assert.ok(dBack.deltaFocus > 0)
})

test('初始取景考虑近处边角的透视放大，横竖屏保留五列完整轮廓', () => {
  const layout = layoutArchiveMatrix({
    groups: Array.from({ length: 5 }, (_, col) => ({
      name: `第 ${col + 1} 列`,
      docs: Array.from({ length: 8 }, (_, row) => makeDoc(`${col}-${row}`))
    }))
  })
  const start = overviewPosition(layout.columns)
  for (const [width, height] of [[1120, 708], [736, 1076], [706, 1120]]) {
    const view = overviewOrbit(width, height, layout.columns, start)
    const { position, target } = computeOrbitCamera(view, {
      x: start.x, y: BROWSE_TARGET_Y, z: start.rowIndex * BOOK_PITCH
    })
    const camera = new PerspectiveCamera(CAMERA_FOV_DEG, width / height, 0.2, 80)
    camera.position.set(position.x, position.y, position.z)
    camera.lookAt(target.x, target.y, target.z)
    camera.updateMatrixWorld()
    for (const item of layout.itemsById.values()) {
      for (const dx of [-BOOK_WIDTH / 2, BOOK_WIDTH / 2]) {
        for (const dz of [-item.thickness / 2, item.thickness / 2]) {
          for (const y of [0, BOOK_HEIGHT]) {
            const point = new Vector3(item.x + dx, y, item.z + dz).project(camera)
            assert.ok(Math.abs(point.x) < 0.92 && point.y > -0.845 && point.y < 0.89)
          }
        }
      }
    }
    const peak = new Vector3(start.x, BOOK_HEIGHT + WAVE_AMP, start.rowIndex * BOOK_PITCH).project(camera)
    assert.ok(peak.y < 0.89)
  }
})

test('细节窗口限制纹理数量，优先保留远处刚选中的书', () => {
  const groups = Array.from({ length: 8 }, (_, col) => ({
    name: `Col ${col}`,
    docs: Array.from({ length: 120 }, (_, row) => makeDoc(`${col}-${row}`))
  }))
  const layout = layoutArchiveMatrix({ groups })
  const items = selectDetailedBooks(layout, 3, 50, 32, ['7-118', '3-50', '3-50', '0-117'])
  const ids = new Set(items.map(item => item.id))
  assert.equal(ids.size, 32)
  assert.ok(ids.has('7-118') && ids.has('3-50') && ids.has('3-49') && ids.has('4-50'))
  assert.ok(ids.has('0-117'), '尚未放回的远处书要保留独立网格')
  assert.ok(!ids.has('0-0'))
  assert.equal(layout.itemsById.size, 960)
})

test('rubberBand / velocityTracker / projectSnapTarget: 越界阻尼与甩动必进一格', () => {
  assert.equal(rubberBand(3, 0, 5), 3)
  assert.ok(rubberBand(-1, 0, 5) < 0 && rubberBand(-1, 0, 5) > -1)
  assert.ok(rubberBand(10, 0, 5) > 5 && rubberBand(10, 0, 5) < 6.6)

  const vt = createVelocityTracker(100, 100)
  vt.push(0, 100)
  vt.push(0.5, 140)
  vt.push(1.0, 180)
  const v = vt.velocity(190)
  assert.ok(Math.abs(v - 12.5) < 0.1)
  assert.equal(vt.velocity(320), 0, '停顿超时应清零速度避免松手误甩')

  assert.equal(projectSnapTarget(2.0, 1.5, 8), 3, '明显快甩至少推进 1 本')
  assert.equal(projectSnapTarget(2.0, -1.5, 8), 1, '反向快甩至少后退 1 本')
  assert.equal(projectSnapTarget(0.2, -20, 8), 0, '钳制到首本')
  assert.equal(projectSnapTarget(6.8, 20, 8), 7, '钳制到末本')
})

test('stepSpring / stepAngleSpring / stepFocusPhysics: 临界阻尼收敛与最短弧长复位', () => {
  let x = 0, v = 0, settled = false
  for (let i = 0; i < 120; i++) {
    const r = stepSpring(x, v, 5, 13.5, 1 / 60)
    x = r.value; v = r.velocity; settled = r.settled
    assert.ok(x <= 5.0001, '零速度起点不得过冲')
    if (settled) break
  }
  assert.equal(settled, true)
  assert.equal(x, 5)

  assert.ok(Math.abs(shortestAngleDelta(0.1, Math.PI * 2 - 0.1) + 0.2) < 1e-9)
  const aStep = stepAngleSpring(Math.PI * 2 - 0.2, 0, 0.2, 12, 0.016)
  assert.ok(aStep.value > Math.PI * 2 - 0.2, '应跨 0° 最短弧推进而非倒转近 360°')

  const st = { count: 8, dragging: false, rawFocus: 0, current: 1, velocity: 0, snapTarget: 4 }
  assert.equal(stepFocusPhysics(st, 0.016, true), true)
  assert.equal(st.current, 4)
})

test('computeWaveElevations: 高斯波峰、邻列涟漪与检视时邻书回落', () => {
  const g = {
    flat: false,
    groups: [
      { key: 'c1', name: 'AI', docs: Array.from({ length: 6 }, (_, i) => makeDoc(`a${i}`)) },
      { key: 'c2', name: 'Math', docs: Array.from({ length: 6 }, (_, i) => makeDoc(`b${i}`, 'c2')) }
    ]
  }
  const m = layoutArchiveMatrix(g, cats, 'paper')
  const w = computeWaveElevations(m.columns, { activeCol: 0, focusIndex: 2, scrollSpeed: 6 })
  assert.ok(Math.abs(w.get('a2') - WAVE_AMP) < 1e-9)
  assert.ok(w.get('a1') > w.get('a0') && w.get('a3') > w.get('a4'))
  assert.ok(w.get('b2') > 0 && w.get('b2') < w.get('a2'))

  const el0 = computeWaveElevations(m.columns, { activeCol: 0, focusIndex: 2, elevated: m.itemsById.get('a2') })
  assert.ok(el0.get('a1') < 0.05, '抬升时邻书收敛贴槽')
})

test('相邻分类的起伏按方向传递，重叠切换有上限，减少动效旁路脉冲', () => {
  const groups = Array.from({ length: 5 }, (_, c) => ({
    name: `列 ${c}`,
    docs: Array.from({ length: 6 }, (_, r) => makeDoc(`${c}-${r}`))
  }))
  const { columns } = layoutArchiveMatrix({ groups })
  const sweep = { from: 1, to: 2, fromRow: 2, toRow: 2 }
  const sample = (age, reducedMotion = false) => computeWaveElevations(columns, {
    activeCol: 2, focusIndex: 2, switches: [{ ...sweep, age }], reducedMotion
  })
  const base = sample(COLUMN_WAVE_DURATION)
  assert.ok(sample(0.06).get('1-2') > base.get('1-2'))
  assert.equal(sample(0.06).get('3-2'), base.get('3-2'))
  assert.ok(sample(0.30).get('3-2') - base.get('3-2') >= 0.13)
  assert.equal(sample(0.31, true).get('3-2'), undefined)
  assert.equal(sample(0.31, true).get('2-2'), WAVE_AMP_REDUCED)
  const overlapping = computeWaveElevations(columns, {
    activeCol: 2, focusIndex: 2,
    switches: [sweep, sweep, { ...sweep, from: 2, to: 1 }].map(s => ({ ...s, age: 0.24 }))
  })
  assert.ok(overlapping.get('2-2') > WAVE_AMP && overlapping.get('2-2') <= WAVE_AMP + 0.21)
})

test('检视达到净空后才抽出与旋转，横竖屏镜头为操作区留位', () => {
  const beforeExtraction = inspectionMotion(0.52, Math.PI / 2)
  assert.equal(beforeExtraction.spin, 0)
  assert.equal(beforeExtraction.forward, 0)
  assert.equal(beforeExtraction.dolly, 0)
  assert.ok(beforeExtraction.turn > 0)
  const clear = inspectionMotion(0.58, Math.PI / 2)
  assert.equal(clear.lift, ELEVATED_Y)
  assert.ok(clear.lift > BOOK_HEIGHT + WAVE_AMP + 0.21)
  assert.ok(clear.forward > 0 && clear.spin > 0 && clear.dolly === 0)
  const settled = inspectionMotion(1, Math.PI / 2)
  assert.equal(settled.spin, Math.PI / 2)
  assert.equal(settled.dolly, 1)
  const landscape = { width: 1100, height: 700, left: 32, right: 750, top: 68, bottom: 615 }
  const portrait = { width: 700, height: 1100, left: 18, right: 682, top: 68, bottom: 860 }
  const view = inspectionOrbit(landscape)
  assert.equal(view.theta, 0)
  assert.ok(view.phi > 1.45 && view.radius < overviewOrbit(1100, 700, []).radius)
  const book = { x: 0, z: 1.5 }
  const sideTarget = inspectionTarget(book, settled, view, landscape)
  const tallTarget = inspectionTarget(book, settled, inspectionOrbit(portrait), portrait)
  assert.ok(sideTarget.x > book.x, '为右侧详情卡留出空间')
  assert.equal(tallTarget.x, book.x)
  assert.ok(tallTarget.y < BOOK_HEIGHT / 2 + ELEVATED_Y, '封面上移避开下方详情卡')
})

test('orbit camera & logarithmic pinch rubber-band', () => {
  const clamped = clampOrbitState({ theta: 1, phi: 9, radius: 0.1 })
  assert.equal(clamped.phi, PHI_MAX)
  assert.equal(clamped.radius, RADIUS_MIN)
  assert.equal(clampOrbitState({ theta: 1, phi: -1, radius: 999 }).phi, PHI_MIN)
  assert.equal(clampOrbitState({ theta: 1, phi: -1, radius: 999 }).radius, RADIUS_MAX)

  const overZoomIn = pinchRadiusRubber(4, 100, 300)
  assert.ok(overZoomIn < RADIUS_MIN && overZoomIn > RADIUS_MIN * 0.85, '越界捏合应柔和缓冲')

  const cam = computeOrbitCamera({ theta: 0, phi: Math.PI / 2, radius: 10 }, { x: 0, y: 0, z: 0 })
  assert.ok(cam.position.z > 9.99, '地平极限钳制到 0.49π，z 应接近 radius')
  assert.ok(cam.position.y > 0.3 && cam.position.y < 0.4, '防穿地微仰角')
  assert.equal(isOrbitDeviated(DEFAULT_ORBIT), false)
  assert.equal(isOrbitDeviated({ ...DEFAULT_ORBIT, theta: DEFAULT_ORBIT.theta + 0.1 }), true)
})

test('createGestureController: 单指点击/波浪滑/旋转抬升书与双指抬手防误触', () => {
  const events = []
  const g = createGestureController({
    getOrbitRadius: () => 7.4,
    onTap: (x, y) => events.push(['tap', x, y]),
    onQueueStart: () => events.push(['qStart']),
    onQueueMove: (dx, dy) => events.push(['qMove', dx, dy]),
    onQueueEnd: (_t, c) => events.push(['qEnd', c]),
    onColSwipeStart: () => events.push(['cStart']),
    onColSwipeEnd: (dx, _vx, c) => events.push(['cEnd', dx, c]),
    onBookSpinStart: () => events.push(['sStart']),
    onBookSpinMove: (dx) => events.push(['sMove', dx]),
    onBookSpinEnd: (c) => events.push(['sEnd', c]),
    onBookDismiss: () => events.push(['dismiss']),
    onOrbitStart: () => events.push(['oStart']),
    onOrbitMove: (m) => events.push(['oMove', m.radius]),
    onOrbitEnd: () => events.push(['oEnd'])
  })

  // 1. 单击立即派发 tap
  g.down({ pointerId: 1, clientX: 100, clientY: 100, timeStamp: 10 })
  g.up({ pointerId: 1, clientX: 102, clientY: 101, timeStamp: 90 })
  assert.deepEqual(events, [['tap', 102, 101]])

  // 2. 在抬升书体上横拖 = 360° 旋转书体；下划 = 放回
  events.length = 0
  g.down({ pointerId: 1, clientX: 100, clientY: 100, timeStamp: 10 }, { onElevated: true })
  g.move({ pointerId: 1, clientX: 130, clientY: 104, timeStamp: 25 })
  g.move({ pointerId: 1, clientX: 150, clientY: 105, timeStamp: 40 })
  g.up({ pointerId: 1, clientX: 150, clientY: 105, timeStamp: 55 })
  assert.equal(events[0][0], 'sStart')
  assert.equal(events[events.length - 1][0], 'sEnd')

  events.length = 0
  g.down({ pointerId: 1, clientX: 100, clientY: 100, timeStamp: 10 }, { onElevated: true })
  g.move({ pointerId: 1, clientX: 102, clientY: 165, timeStamp: 40 })
  g.up({ pointerId: 1, clientX: 102, clientY: 165, timeStamp: 60 })
  assert.deepEqual(events, [['dismiss']])

  // 3. 双指环绕后先后抬指不得误发 tap 或 queue-scroll
  events.length = 0
  g.down({ pointerId: 1, clientX: 100, clientY: 100, timeStamp: 10 })
  g.down({ pointerId: 2, clientX: 200, clientY: 100, timeStamp: 15 })
  g.move({ pointerId: 2, clientX: 240, clientY: 100, timeStamp: 30 })
  g.up({ pointerId: 2, clientX: 240, clientY: 100, timeStamp: 45 })
  g.move({ pointerId: 1, clientX: 130, clientY: 130, timeStamp: 55 })
  g.up({ pointerId: 1, clientX: 130, clientY: 130, timeStamp: 70 })
  assert.equal(events.some(e => e[0] === 'tap' || e[0] === 'qStart' || e[0] === 'cStart'), false)
  assert.equal(events[0][0], 'oStart')
  assert.equal(events[events.length - 1][0], 'oEnd')
})

test('切列结束使用起始机位的有符号投影，转过 90° 后垂直拖动仍可切列', () => {
  const axes = screenAxesForOrbit({ ...DEFAULT_ORBIT, theta: -Math.PI / 2 })
  const endEvents = []
  const g = createGestureController({ onColSwipeEnd: (...args) => endEvents.push(args) })
  for (const delta of [100, -100]) {
    g.down({ pointerId: 1, clientX: 100, clientY: 100, timeStamp: 0 }, { axes })
    assert.equal(g.move({ pointerId: 1, clientX: 100, clientY: 100 + delta, timeStamp: 50 }), 'col-swipe')
    g.up({ pointerId: 1, clientX: 100, clientY: 100 + delta, timeStamp: 100 })
  }
  assert.deepEqual(endEvents, [[-100, -1000, false], [100, 1000, false]])
})

test('清理手势会取消队列、切列、旋书或环绕，并吞掉旧指针的抬手', () => {
  const axes = screenAxesForOrbit({ ...DEFAULT_ORBIT, theta: 0 })
  const events = []
  const g = createGestureController({
    onQueueEnd: (_t, cancelled) => events.push(['queue', cancelled]),
    onColSwipeEnd: (_distance, _velocity, cancelled) => events.push(['column', cancelled]),
    onBookSpinEnd: (cancelled) => events.push(['spin', cancelled]),
    onOrbitEnd: (cancelled) => events.push(['orbit', cancelled]),
    onTap: () => events.push(['tap'])
  })
  const pointer = (pointerId, clientX, clientY) => ({ pointerId, clientX, clientY, timeStamp: 16 })
  const origin = pointer(1, 100, 100)
  for (const [end, onElevated] of [[pointer(1, 100, 160), false], [pointer(1, 160, 100), false], [pointer(1, 160, 100), true]]) {
    g.down(origin, { axes, onElevated })
    g.move(end)
    g.reset()
    g.up(end)
  }
  g.down(origin)
  const second = pointer(2, 200, 100)
  g.down(second)
  g.reset()
  g.reset()
  g.up(origin)
  g.up(second)
  assert.equal(g.pointerCount(), 0)
  assert.equal(g.getMode(), 'idle')
  assert.deepEqual(events, [['queue', true], ['column', true], ['spin', true], ['orbit', true]])
})
