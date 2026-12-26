/* 3D 书脊档案阵列纯数学、物理与手势仲裁内核（无 DOM / Three.js 依赖，Node 直测）。
 *
 * 专注三项核心手感：
 *   1. 滑动：任意 360° 机位下的屏幕→地面投影映射、橡皮筋越界阻尼、
 *      速度窗口采样 + 惯性落点预测磁吸、临界阻尼闭式弹簧（零抖动零相位接缝）；
 *   2. 抬升：纵向高斯波峰、横向分类波与有净空的抽书路径；
 *   3. 缩放与环绕：对数空间乘法捏合 + 软边界回弹 + 最短弧长方位角复位。
 */

export const BOOK_WIDTH = 1.18
export const BOOK_HEIGHT = 1.62
export const BOOK_MIN_THICK = 0.13
export const BOOK_MAX_THICK = 0.21
export const BOOK_REFERENCE_THICK = (BOOK_MIN_THICK + BOOK_MAX_THICK) / 2
export const BOOK_PITCH = 0.30
export const COL_PITCH = 1.36
export const BROWSE_TARGET_Y = 0.55

export const CAMERA_FOV_DEG = 34
export const DEFAULT_ORBIT = Object.freeze({ theta: -0.50, phi: 0.92, radius: 6.8 })
export const PHI_MIN = 0.28
export const PHI_MAX = 1.41
export const RADIUS_MIN = 3.2
export const RADIUS_MAX = 20

export const WAVE_AMP = 0.46
export const WAVE_AMP_REDUCED = 0.10
export const WAVE_SIGMA = 2.0
export const COLUMN_WAVE_DURATION = 0.65
const COLUMN_SWEEP_DURATION = 0.49
const COLUMN_SWEEP_ROWS = 6
const COLUMN_LIFT_LIMIT = 0.21
const COLUMN_SLIDE_LIMIT = 0.22
const COLUMN_LIFT_SIGMA = 1.5
const COLUMN_SLIDE_SIGMA = 2.4
export const ELEVATED_Y = BOOK_HEIGHT + WAVE_AMP + COLUMN_LIFT_LIMIT + 0.055
export const INSPECT_PHI = Math.PI / 2 - 0.076
export const INSPECT_PHI_MAX = 1.52

// 与 app.js topCategoryColor 保持同色相同序
const PALETTE_DARK = ['#6ea8fe', '#7bd88f', '#ffd166', '#ef8354', '#c792ea', '#4dd0e1', '#f06292', '#aed581', '#ffb74d']
const PALETTE_LIGHT = ['#1f5fa8', '#2f7a45', '#8a6100', '#b1501f', '#7b45a8', '#0e6f7a', '#b5346a', '#4a6b1f', '#a05a00']
const MISC_COLOR = '#5b6672'

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)

export function fmtBytes (bytes, empty = '') {
  const n = Number(bytes) || 0
  if (n <= 0) return empty
  const mb = n / 1048576
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
}

export function progressPctOf (doc) {
  const pr = doc?.progress
  if (!pr || !(pr.totalPages > 0) || !(pr.page > 0)) return 0
  return clamp(Math.round((pr.page / pr.totalPages) * 100), 0, 100)
}

export function categoryColorFor (catId, categories = [], theme = 'ink') {
  const list = theme === 'paper' ? PALETTE_LIGHT : PALETTE_DARK
  if (!catId) return MISC_COLOR
  const topList = categories.filter(c => c && !c.parentId)
  const topIndex = new Map(topList.map((c, i) => [c.id, i]))
  const byId = new Map(categories.filter(Boolean).map(c => [c.id, c]))
  let c = byId.get(catId)
  const seen = new Set()
  while (c && c.parentId && !seen.has(c.id)) {
    seen.add(c.id)
    c = byId.get(c.parentId)
  }
  return c && !c.parentId && topIndex.has(c.id)
    ? list[topIndex.get(c.id) % list.length]
    : MISC_COLOR
}

export function thicknessForDoc (doc) {
  const pages = Number(doc?.progress?.totalPages || doc?.pages || 0)
  if (pages > 0 && Number.isFinite(pages)) {
    const t = clamp((Math.log(Math.max(60, pages)) - Math.log(60)) / (Math.log(1200) - Math.log(60)), 0, 1)
    return BOOK_MIN_THICK + t * (BOOK_MAX_THICK - BOOK_MIN_THICK)
  }
  const size = Number(doc?.size || 0)
  if (size > 0 && Number.isFinite(size)) {
    const mb = size / 1048576
    const t = clamp((Math.log(Math.max(0.5, mb)) - Math.log(0.5)) / (Math.log(80) - Math.log(0.5)), 0, 1)
    return BOOK_MIN_THICK + t * (BOOK_MAX_THICK - BOOK_MIN_THICK)
  }
  return BOOK_REFERENCE_THICK
}

/* ==================== 多列档案矩阵排布 ==================== */

export function layoutArchiveMatrix (spineResult, categories = [], theme = 'ink') {
  const flat = !!spineResult?.flat
  const rawGroups = Array.isArray(spineResult?.groups) ? spineResult.groups : []
  let colsSource = []

  if (flat) {
    const docs = rawGroups.flatMap(g => (Array.isArray(g?.docs) ? g.docs : []))
    if (docs.length > 0) {
      if (docs.length <= 10) {
        const firstCat = docs[0]?.categoryId || null
        const sameCat = docs.every(d => (d?.categoryId || null) === firstCat)
        colsSource = [{
          key: sameCat ? firstCat : null,
          name: sameCat ? (categories.find(c => c.id === firstCat)?.name || '当前筛选') : '当前结果',
          docs
        }]
      } else {
        const colCount = Math.min(3, Math.ceil(docs.length / 10))
        const perCol = Math.ceil(docs.length / colCount)
        for (let c = 0; c < colCount; c++) {
          const slice = docs.slice(c * perCol, (c + 1) * perCol)
          if (!slice.length) continue
          colsSource.push({
            key: null,
            name: `队列 ${c + 1}`,
            docs: slice
          })
        }
      }
    }
  } else {
    colsSource = rawGroups
      .filter(g => Array.isArray(g?.docs) && g.docs.length > 0)
      .map(g => ({
        key: g.key ?? null,
        name: g.name || '未分类',
        docs: g.docs
      }))
  }

  const colCount = colsSource.length
  const itemsById = new Map()
  let globalIndex = 0
  const columns = colsSource.map((g, colIndex) => {
    const x = (colIndex - (colCount - 1) / 2) * COL_PITCH
    const colColor = categoryColorFor(g.key, categories, theme)
    const items = g.docs.map((doc, rowIndex) => {
      const z = rowIndex * BOOK_PITCH
      const itemColor = flat ? categoryColorFor(doc?.categoryId || null, categories, theme) : colColor
      const item = {
        id: doc.id,
        doc,
        colIndex,
        rowIndex,
        globalIndex: globalIndex++,
        indexLabel: String(rowIndex + 1).padStart(2, '0'),
        x,
        z,
        thickness: thicknessForDoc(doc),
        color: itemColor,
        progressPct: progressPctOf(doc)
      }
      itemsById.set(doc.id, item)
      return item
    })
    return {
      key: g.key,
      name: g.name,
      color: colColor,
      x,
      items
    }
  })

  return { columns, itemsById, flat }
}

export function overviewPosition (columns) {
  if (!columns.length) return { colIndex: 0, rowIndex: 0, x: 0 }
  const colIndex = Math.floor((columns.length - 1) / 2)
  const rowIndex = Math.min(4, Math.round((columns[colIndex].items.length - 1) / 2))
  return { colIndex, rowIndex, x: (columns[0].x + columns.at(-1).x) / 2 }
}

export function selectDetailedBooks (layout, colIndex, rowIndex, limit, requiredIds = []) {
  const ids = new Set()
  for (const id of requiredIds) {
    if (ids.size >= limit) break
    if (layout.itemsById.has(id)) ids.add(id)
  }
  const candidates = []
  // 同列只需比较离焦点最近的 limit 本，更多书不可能进入前 limit 名。
  const reach = limit - 1
  const startCol = Math.max(0, colIndex - reach)
  const endCol = Math.min(layout.columns.length - 1, colIndex + reach)
  for (let c = startCol; c <= endCol; c++) {
    const { items } = layout.columns[c]
    const nearRow = clamp(rowIndex, 0, items.length - 1)
    for (let r = Math.max(0, nearRow - reach); r <= Math.min(items.length - 1, nearRow + reach); r++) {
      const item = items[r]
      const distance = ((c - colIndex) * COL_PITCH) ** 2 + ((r - rowIndex) * BOOK_PITCH) ** 2
      candidates.push({ item, distance })
    }
  }
  candidates.sort((a, b) => a.distance - b.distance)
  for (const { item } of candidates) {
    if (ids.size >= limit) break
    ids.add(item.id)
  }
  return [...ids].map(id => layout.itemsById.get(id))
}

/* ==================== 任意视角屏幕→地面投影 ==================== */

export function screenAxesForOrbit (orbit) {
  const theta = Number.isFinite(orbit?.theta) ? orbit.theta : DEFAULT_ORBIT.theta
  const phi = Number.isFinite(orbit?.phi) ? orbit.phi : DEFAULT_ORBIT.phi
  const sinT = Math.sin(theta)
  const cosT = Math.cos(theta)
  const cosP = Math.cos(phi)
  // 世界 +Z（队列轴）投影到屏幕 (x 向右, y 向下)
  const qx = -sinT
  const qy = cosP * cosT
  const qLen = Math.hypot(qx, qy) || 1
  // 世界 +X（列轴）投影到屏幕 (x 向右, y 向下)
  const cx = cosT
  const cy = cosP * sinT
  const cLen = Math.hypot(cx, cy) || 1
  return {
    queue: { x: qx / qLen, y: qy / qLen },
    column: { x: cx / cLen, y: cy / cLen }
  }
}

export function projectScreenDeltaToWorld (dxPx, dyPx, orbit, viewportHeight, fovDeg = CAMERA_FOV_DEG) {
  const theta = Number.isFinite(orbit?.theta) ? orbit.theta : DEFAULT_ORBIT.theta
  const phi = Number.isFinite(orbit?.phi) ? orbit.phi : DEFAULT_ORBIT.phi
  const radius = Number.isFinite(orbit?.radius) ? orbit.radius : DEFAULT_ORBIT.radius
  const halfTan = Math.tan(((fovDeg * Math.PI) / 180) / 2)
  const pxScale = (2 * radius * halfTan) / Math.max(120, viewportHeight || 600)

  const cosT = Math.cos(theta)
  const sinT = Math.sin(theta)
  const rx = cosT
  const rz = -sinT
  const gx = -sinT
  const gz = -cosT
  const invCos = 1 / Math.max(0.45, Math.cos(phi))

  const wx = dxPx * pxScale * rx + (-dyPx * pxScale * invCos) * gx
  const wz = dxPx * pxScale * rz + (-dyPx * pxScale * invCos) * gz

  return {
    wx,
    wz,
    deltaFocus: -wz / BOOK_PITCH,
    deltaCol: -wx / COL_PITCH
  }
}

/* ==================== 橡皮筋、速度追踪、惯性磁吸与闭式弹簧 ==================== */

export function rubberBand (value, min, max, limit = 1.6, resistance = 0.42) {
  if (value >= min && value <= max) return value
  const safeLimit = Math.max(0.001, limit)
  if (value < min) {
    const over = min - value
    return min - (over * resistance) / (1 + (over * resistance) / safeLimit)
  }
  const over = value - max
  return max + (over * resistance) / (1 + (over * resistance) / safeLimit)
}

export function createVelocityTracker (windowMs = 95, staleMs = 105) {
  let samples = []
  return {
    push (value, timeMs) {
      if (!Number.isFinite(value) || !Number.isFinite(timeMs)) return
      samples.push({ v: value, t: timeMs })
      const cutoff = timeMs - windowMs * 1.4
      while (samples.length > 2 && samples[0].t < cutoff) samples.shift()
      if (samples.length > 16) samples.splice(0, samples.length - 16)
    },
    velocity (nowMs) {
      if (samples.length < 2) return 0
      const last = samples[samples.length - 1]
      const refNow = Number.isFinite(nowMs) ? nowMs : last.t
      if (refNow - last.t > staleMs) return 0
      const minT = last.t - windowMs
      let first = samples[0]
      for (let i = 0; i < samples.length - 1; i++) {
        if (samples[i].t >= minT) { first = samples[i]; break }
      }
      const dt = (last.t - first.t) / 1000
      if (dt < 0.004) return 0
      return (last.v - first.v) / dt
    },
    reset () {
      samples = []
    }
  }
}

export function projectSnapTarget (focus, velocity, count, friction = 5.2) {
  if (!(count > 0)) return 0
  const maxIdx = count - 1
  const v = clamp(Number.isFinite(velocity) ? velocity : 0, -30, 30)
  const projected = focus + v / Math.max(0.5, friction)
  let target = Math.round(projected)
  const roundedFocus = Math.round(focus)
  if (Math.abs(v) > 1.1 && target === roundedFocus) {
    if (v > 0 && focus <= roundedFocus + 0.05) target = roundedFocus + 1
    else if (v < 0 && focus >= roundedFocus - 0.05) target = roundedFocus - 1
  }
  return clamp(target, 0, maxIdx)
}

export function shortestAngleDelta (from, to) {
  let d = (to - from) % (Math.PI * 2)
  if (d > Math.PI) d -= Math.PI * 2
  else if (d < -Math.PI) d += Math.PI * 2
  return d
}

// 闭式临界阻尼弹簧（ζ=1）：任意 dt 绝对稳定、无震荡过冲
export function stepSpring (value, velocity, target, omega, dt, eps = 0.0006) {
  const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.064)
  if (safeDt <= 0) {
    const dist = Math.abs(value - target)
    const settled = dist < eps && Math.abs(velocity) < eps * omega
    return settled ? { value: target, velocity: 0, settled: true } : { value, velocity, settled: false }
  }
  const d = value - target
  const c = velocity + omega * d
  const e = Math.exp(-omega * safeDt)
  const nextVal = target + (d + c * safeDt) * e
  const nextVel = (velocity - c * omega * safeDt) * e
  if (Math.abs(nextVal - target) < eps && Math.abs(nextVel) < eps * omega) {
    return { value: target, velocity: 0, settled: true }
  }
  return { value: nextVal, velocity: nextVel, settled: false }
}

export function stepAngleSpring (angle, velocity, targetAngle, omega, dt, eps = 0.0008) {
  const goal = angle + shortestAngleDelta(angle, targetAngle)
  return stepSpring(angle, velocity, goal, omega, dt, eps)
}

export function stepFocusPhysics (state, dt, reducedMotion = false) {
  const count = Math.max(0, state.count | 0)
  const maxIdx = Math.max(0, count - 1)
  if (state.dragging) {
    const raw = rubberBand(state.rawFocus, 0, maxIdx, 1.5, 0.42)
    if (reducedMotion) {
      state.current = raw
      state.velocity = 0
      return true
    }
    const r = stepSpring(state.current, state.velocity, raw, 42, dt, 0.0004)
    state.current = r.value
    state.velocity = r.velocity
    return r.settled
  }
  const goal = clamp(state.snapTarget, 0, maxIdx)
  if (reducedMotion) {
    state.current = goal
    state.velocity = 0
    return true
  }
  const r = stepSpring(state.current, state.velocity, goal, 13.5, dt, 0.0006)
  state.current = r.value
  state.velocity = r.velocity
  return r.settled
}

/* ==================== 纵向波峰与横向分类波 ==================== */

function addBookWave (targets, items, row, lift, sigma, depth = 0) {
  if (!items?.length) return
  const extent = 3.6 * (depth ? Math.max(sigma, COLUMN_SLIDE_SIGMA) : sigma)
  const first = Math.max(0, Math.ceil(row - extent))
  const last = Math.min(items.length - 1, Math.floor(row + extent))
  for (let i = first; i <= last; i++) {
    const id = items[i].id
    const distance = i - row
    const wave = targets.get(id) || { lift: 0, depth: 0 }
    wave.lift += lift * Math.exp(-0.5 * (distance / sigma) ** 2)
    if (depth) wave.depth += depth * Math.exp(-0.5 * (distance / COLUMN_SLIDE_SIGMA) ** 2)
    targets.set(id, wave)
  }
}

function collectColumnSweeps (columns, switches, swipe) {
  const sweeps = new Map()
  for (const { from, to, fromRow, toRow, age } of swipe ? [...switches, swipe] : switches) {
    const direction = Math.sign(to - from)
    if (!direction) continue
    const addSweep = (index, row, delay, strength) => {
      const items = columns[index]?.items
      const phase = (age - delay) / COLUMN_SWEEP_DURATION
      if (!items?.length || phase <= 0 || phase >= 1) return

      // 短列或首尾也取一段完整路径，避免把整段波峰钳死在同一本。
      const travel = Math.min(COLUMN_SWEEP_ROWS, items.length - 1)
      const start = clamp(row - travel / 2, 0, items.length - 1 - travel)
      const center = start + travel * (direction > 0 ? phase : 1 - phase)
      const envelope = strength * Math.sin(Math.PI * phase) ** 1.25
      const waves = sweeps.get(index) || []
      waves.push({ center, envelope, direction })
      sweeps.set(index, waves)
    }
    addSweep(from, fromRow, 0, 0.88)
    addSweep(from - direction, fromRow, 0.035, 0.70)
    addSweep(from - 2 * direction, fromRow, 0.085, 0.46)
    addSweep(to, toRow, 0.065, 1)
    addSweep(to + direction, toRow, 0.12, 0.88)
    addSweep(to + 2 * direction, toRow, 0.16, 0.48)
  }
  return sweeps
}

export function computeBookWaveTargets (columns, {
  activeCol = 0,
  focusIndex = 0,
  scrollSpeed = 0,
  elevated = null,
  reducedMotion = false,
  switches = [],
  swipe = null
} = {}) {
  const targets = new Map()
  const waveCol = elevated?.colIndex ?? activeCol
  const waveRow = elevated?.rowIndex ?? focusIndex
  const peak = elevated ? 0.022 : (reducedMotion ? WAVE_AMP_REDUCED : WAVE_AMP)
  addBookWave(targets, columns[waveCol]?.items, waveRow, peak, WAVE_SIGMA)
  if (reducedMotion) return targets

  const ripple = elevated ? 0.028 : 0.043 + 0.051 * Math.min(1, Math.abs(scrollSpeed) / 6)
  addBookWave(targets, columns[waveCol - 1]?.items, waveRow, ripple, 2.5)
  addBookWave(targets, columns[waveCol + 1]?.items, waveRow, ripple, 2.5)
  if (!switches.length && !swipe) return targets

  const sideWaves = new Map()
  for (const [col, sweeps] of collectColumnSweeps(columns, switches, elevated ? null : swipe)) {
    // 按列限位保留平滑斜率。快速反向的波重叠时，相邻两本的位移差仍小于书间净距。
    const depthScale = COLUMN_SLIDE_LIMIT / Math.max(1, sweeps.reduce((sum, wave) => sum + wave.envelope, 0))
    for (const { center, envelope, direction } of sweeps) {
      addBookWave(sideWaves, columns[col].items, center, COLUMN_LIFT_LIMIT * envelope, COLUMN_LIFT_SIGMA,
        direction * envelope * depthScale)
    }
  }

  for (const [id, side] of sideWaves) {
    targets.set(id, {
      lift: (targets.get(id)?.lift || 0) + Math.min(side.lift, COLUMN_LIFT_LIMIT),
      depth: side.depth
    })
  }
  return targets
}

/* ==================== 浏览构图、抽书与镜头检视 ==================== */

export function overviewOrbit (width, height, columns, start = overviewPosition(columns)) {
  const aspect = width / Math.max(1, height)
  const portrait = aspect < 1.06
  const theta = portrait ? (columns.length >= 4 ? -0.95 : -0.40) : DEFAULT_ORBIT.theta
  const phi = portrait ? 0.91 : DEFAULT_ORBIT.phi
  const halfFov = Math.tan(CAMERA_FOV_DEG * Math.PI / 360)
  const sinT = Math.sin(theta)
  const cosT = Math.cos(theta)
  const sinP = Math.sin(phi)
  const cosP = Math.cos(phi)
  const halfWidth = ((clamp(columns.length, 1, 7) - 1) * COL_PITCH + BOOK_WIDTH) / 2
  const rows = columns.reduce((max, col) => Math.max(max, Math.min(9, col.items.length)), 1)
  const centerZ = start.rowIndex * BOOK_PITCH
  const fitDistance = (x, y, z) => {
    const right = x * cosT - z * sinT
    const along = x * sinT + z * cosT
    const up = y * sinP - along * cosP
    const closer = y * cosP + along * sinP
    return closer + Math.max(
      Math.abs(right) / (halfFov * Math.max(0.35, aspect) * 0.9),
      Math.abs(up) / (halfFov * (up > 0 ? 0.88 : 0.83))
    )
  }

  // 取开场前几排书的包围盒。近处的角深度更小，需要额外留出透视边距。
  let distance = Math.max(portrait ? 7.8 : DEFAULT_ORBIT.radius, fitDistance(0, BOOK_HEIGHT + WAVE_AMP - BROWSE_TARGET_Y, 0))
  const minZ = -BOOK_MAX_THICK / 2 - centerZ
  const maxZ = (rows - 1) * BOOK_PITCH + BOOK_MAX_THICK / 2 - centerZ
  for (const x of [-halfWidth, halfWidth]) {
    for (const y of [-BROWSE_TARGET_Y, BOOK_HEIGHT - BROWSE_TARGET_Y]) {
      distance = Math.max(distance, fitDistance(x, y, minZ), fitDistance(x, y, maxZ))
    }
  }
  return { theta, phi, radius: clamp(distance, RADIUS_MIN, RADIUS_MAX) }
}

const smoothPhase = (progress, from, to) => {
  const t = clamp((progress - from) / (to - from), 0, 1)
  return t * t * (3 - 2 * t)
}

export function inspectionMotion (progress, spinAngle = 0) {
  return {
    lift: ELEVATED_Y * smoothPhase(progress, 0, 0.53),
    forward: 0.23 * smoothPhase(progress, 0.53, 0.85),
    spin: spinAngle * smoothPhase(progress, 0.57, 0.86),
    follow: smoothPhase(progress, 0.14, 0.86),
    turn: smoothPhase(progress, 0.40, 0.70),
    dolly: smoothPhase(progress, 0.74, 1)
  }
}

export function inspectionOrbit (frame) {
  const { width, height, left, top, right, bottom } = frame
  const halfFov = Math.tan(CAMERA_FOV_DEG * Math.PI / 360)
  const viewHeight = Math.min(height * 0.46, (bottom - top) * 0.73)
  const viewWidth = (right - left) * 0.77
  const radius = clamp(
    height / (2 * halfFov) * Math.max(BOOK_HEIGHT / viewHeight, BOOK_WIDTH / viewWidth) + BOOK_REFERENCE_THICK / 2,
    RADIUS_MIN, RADIUS_MAX
  )
  return { theta: 0, phi: INSPECT_PHI, radius }
}

export function inspectionTarget (item, motion, orbit, frame) {
  const { width, height, left, top, right, bottom } = frame
  const worldPerPx = 2 * orbit.radius * Math.tan(CAMERA_FOV_DEG * Math.PI / 360) / height
  const dx = (width - left - right) * worldPerPx / 2
  const dy = (top + bottom - height) * worldPerPx / 2
  const sinT = Math.sin(orbit.theta)
  const cosT = Math.cos(orbit.theta)
  const cosP = Math.cos(orbit.phi)
  return {
    x: item.x + dx * cosT - dy * cosP * sinT,
    y: BOOK_HEIGHT / 2 + motion.lift + dy * Math.sin(orbit.phi),
    z: item.z + motion.forward - dx * sinT - dy * cosP * cosT
  }
}

export function applyWheelDelta (focus, deltaX, deltaY, deltaMode = 0, continuous = false) {
  const maxIdx = Math.max(0, (focus.count | 0) - 1)
  const unit = deltaMode === 1 ? 32 : deltaMode === 2 ? 320 : 1
  const delta = ((Number(deltaY) || 0) + (Number(deltaX) || 0)) * unit * 0.0055
  const base = continuous ? focus.rawFocus : focus.snapTarget
  const next = clamp(base + delta, 0, maxIdx)
  focus.rawFocus = next
  focus.snapTarget = next
  return next
}

export function settleWheelFocus (focus) {
  const maxIdx = Math.max(0, (focus.count | 0) - 1)
  const snapped = clamp(Math.round(focus.rawFocus), 0, maxIdx)
  focus.snapTarget = snapped
  focus.rawFocus = snapped
  return snapped
}

export function resolveTapTarget ({
  hitId = null,
  elevatedId = null,
  x = 0,
  y = 0,
  t = 0,
  recentTap = null,
  maxDelayMs = 420,
  maxDistPx = 32
} = {}) {
  if (
    elevatedId &&
    recentTap &&
    recentTap.docId === elevatedId &&
    t - recentTap.t >= 0 &&
    t - recentTap.t <= maxDelayMs &&
    Math.hypot(x - recentTap.x, y - recentTap.y) <= maxDistPx
  ) {
    return { action: 'open', docId: elevatedId, recentTap: null }
  }
  if (hitId) {
    if (hitId === elevatedId) return { action: 'open', docId: hitId, recentTap: null }
    return { action: 'elevate', docId: hitId, recentTap: { docId: hitId, x, y, t } }
  }
  return { action: 'lower', docId: null, recentTap: null }
}

/* ==================== 球面 360° 轨道相机与对数捏合 ==================== */

export function clampOrbitState (orbit, maxPhi = PHI_MAX) {
  return {
    theta: Number.isFinite(orbit?.theta) ? orbit.theta : DEFAULT_ORBIT.theta,
    phi: clamp(Number.isFinite(orbit?.phi) ? orbit.phi : DEFAULT_ORBIT.phi, PHI_MIN, maxPhi),
    radius: clamp(Number.isFinite(orbit?.radius) ? orbit.radius : DEFAULT_ORBIT.radius, RADIUS_MIN, RADIUS_MAX)
  }
}

export function pinchRadiusRubber (startRadius, startDist, curDist) {
  const ratio = Math.max(20, startDist) / Math.max(20, curDist)
  const rawR = Math.max(0.5, startRadius * ratio)
  const lnMin = Math.log(RADIUS_MIN)
  const lnMax = Math.log(RADIUS_MAX)
  const lnSoft = rubberBand(Math.log(rawR), lnMin, lnMax, 0.15, 0.45)
  return Math.exp(lnSoft)
}

export function computeOrbitCamera (orbit, target = { x: 0, y: 0.72, z: 0 }) {
  const o = {
    theta: Number.isFinite(orbit?.theta) ? orbit.theta : DEFAULT_ORBIT.theta,
    phi: clamp(Number.isFinite(orbit?.phi) ? orbit.phi : DEFAULT_ORBIT.phi, 0.08, Math.PI * 0.49),
    radius: Math.max(1.5, Number.isFinite(orbit?.radius) ? orbit.radius : DEFAULT_ORBIT.radius)
  }
  const sinP = Math.sin(o.phi)
  return {
    position: {
      x: target.x + o.radius * sinP * Math.sin(o.theta),
      y: target.y + o.radius * Math.cos(o.phi),
      z: target.z + o.radius * sinP * Math.cos(o.theta)
    },
    target: { x: target.x, y: target.y, z: target.z }
  }
}

export function isOrbitDeviated (orbit, def = DEFAULT_ORBIT) {
  if (!orbit) return false
  return (
    Math.abs(shortestAngleDelta(orbit.theta, def.theta)) > 0.045 ||
    Math.abs(orbit.phi - def.phi) > 0.045 ||
    Math.abs(orbit.radius - def.radius) > 0.22
  )
}

/* ==================== 单/双指手势仲裁状态机 ==================== */

export function createGestureController (callbacks = {}) {
  const TAP_SLOP = 10
  const DRAG_SLOP = 8
  const TAP_MAX_MS = 320

  const pointers = new Map() // pointerId -> { x, y }
  let mode = 'idle' // 'idle' | 'pending' | 'queue-scroll' | 'col-swipe' | 'book-spin' | 'book-dismiss' | 'orbit'
  let wasMultiTouch = false
  let primary = null // { id, x, y, lastX, t0, onElevated, axes }
  let orbitState = null // { startDist, prevMidX, prevMidY, startRadius }

  const cancelGesture = (activeMode, t) => {
    if (activeMode === 'queue-scroll') callbacks.onQueueEnd?.(t, true)
    else if (activeMode === 'col-swipe') callbacks.onColSwipeEnd?.(0, 0, true)
    else if (activeMode === 'book-spin') callbacks.onBookSpinEnd?.(true)
    else if (activeMode === 'orbit') callbacks.onOrbitEnd?.(true)
  }

  const reset = () => {
    const activeMode = mode
    pointers.clear()
    mode = 'idle'
    wasMultiTouch = false
    primary = null
    orbitState = null
    cancelGesture(activeMode, 0)
  }

  const pairMetrics = () => {
    const arr = [...pointers.entries()]
    const [idA, a] = arr[0]
    const [idB, b] = arr[1]
    return {
      ids: [idA, idB],
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
      dist: Math.hypot(b.x - a.x, b.y - a.y)
    }
  }

  const reanchorOrbit = () => {
    const m = pairMetrics()
    const startRadius = callbacks.getOrbitRadius?.() ?? orbitState?.startRadius ?? DEFAULT_ORBIT.radius
    orbitState = { ids: m.ids, startDist: Math.max(20, m.dist), prevMidX: m.midX, prevMidY: m.midY, startRadius }
  }

  const projectColumn = (dx, dy) => dx * primary.axes.column.x + dy * primary.axes.column.y

  const down = (ev, meta = {}) => {
    const id = ev.pointerId
    const x = ev.clientX
    const y = ev.clientY
    const t = Number.isFinite(ev.timeStamp) ? ev.timeStamp : Date.now()
    pointers.set(id, { x, y })

    if (pointers.size >= 2) {
      if (!wasMultiTouch) {
        cancelGesture(mode, t)
        wasMultiTouch = true
      }
      if (mode !== 'orbit') {
        mode = 'orbit'
        reanchorOrbit()
        callbacks.onOrbitStart?.()
      }
      return mode
    }

    wasMultiTouch = false
    mode = 'pending'
    primary = {
      id,
      x,
      y,
      lastX: x,
      t0: t,
      onElevated: !!meta.onElevated,
      axes: meta.axes || screenAxesForOrbit(DEFAULT_ORBIT)
    }
    return mode
  }

  const move = (ev) => {
    const p = pointers.get(ev.pointerId)
    if (!p) return mode
    const x = ev.clientX
    const y = ev.clientY
    const t = Number.isFinite(ev.timeStamp) ? ev.timeStamp : Date.now()
    p.x = x
    p.y = y

    if (mode === 'orbit' && pointers.size >= 2 && orbitState) {
      if (ev.pointerId !== orbitState.ids[0] && ev.pointerId !== orbitState.ids[1]) return mode
      const m = pairMetrics()
      const dMidX = m.midX - orbitState.prevMidX
      const dMidY = m.midY - orbitState.prevMidY
      orbitState.prevMidX = m.midX
      orbitState.prevMidY = m.midY
      callbacks.onOrbitMove?.({
        dMidX,
        dMidY,
        radius: pinchRadiusRubber(orbitState.startRadius, orbitState.startDist, m.dist),
        t
      })
      return mode
    }

    if (wasMultiTouch || !primary || ev.pointerId !== primary.id) return mode

    const dxTotal = x - primary.x
    const dyTotal = y - primary.y
    const dxStep = x - primary.lastX
    primary.lastX = x

    if (mode === 'pending') {
      const dist = Math.hypot(dxTotal, dyTotal)
      if (dist < DRAG_SLOP) return mode
      if (primary.onElevated) {
        if (Math.abs(dxTotal) >= Math.abs(dyTotal) * 0.75) {
          mode = 'book-spin'
          callbacks.onBookSpinStart?.()
          callbacks.onBookSpinMove?.(dxTotal, t)
        } else if (dyTotal > 0) {
          mode = 'book-dismiss'
        } else {
          mode = 'queue-scroll'
          callbacks.onQueueStart?.(t)
          callbacks.onQueueMove?.(dxTotal, dyTotal, t)
        }
        return mode
      }
      const qProj = Math.abs(dxTotal * primary.axes.queue.x + dyTotal * primary.axes.queue.y)
      const cProj = projectColumn(dxTotal, dyTotal)
      // 队列方向优先角宽放宽到约 52°（tan 52° ≈ 1.28），防斜滑误切列
      if (qProj * 1.28 >= Math.abs(cProj)) {
        mode = 'queue-scroll'
        callbacks.onQueueStart?.(t)
        callbacks.onQueueMove?.(dxTotal, dyTotal, t)
      } else {
        mode = 'col-swipe'
        callbacks.onColSwipeStart?.(t)
        callbacks.onColSwipeMove?.(cProj, t)
      }
      return mode
    }

    if (mode === 'queue-scroll') callbacks.onQueueMove?.(dxTotal, dyTotal, t)
    else if (mode === 'col-swipe') callbacks.onColSwipeMove?.(projectColumn(dxTotal, dyTotal), t)
    else if (mode === 'book-spin') callbacks.onBookSpinMove?.(dxStep, t)
    else if (mode === 'book-dismiss') callbacks.onBookDismissMove?.(dyTotal, dxTotal)
    return mode
  }

  const end = (ev, cancelled = false) => {
    if (!pointers.has(ev.pointerId)) return
    const x = Number.isFinite(ev.clientX) ? ev.clientX : pointers.get(ev.pointerId).x
    const y = Number.isFinite(ev.clientY) ? ev.clientY : pointers.get(ev.pointerId).y
    const t = Number.isFinite(ev.timeStamp) ? ev.timeStamp : Date.now()
    pointers.delete(ev.pointerId)

    if (mode === 'orbit') {
      if (pointers.size < 2) {
        callbacks.onOrbitEnd?.(cancelled)
        orbitState = null
        mode = 'idle'
      } else if (orbitState && (orbitState.ids[0] === ev.pointerId || orbitState.ids[1] === ev.pointerId)) {
        reanchorOrbit()
      }
      if (pointers.size === 0) {
        wasMultiTouch = false
        primary = null
      }
      return
    }

    // 双指结束后的最后一根手指抬起：严格吞掉，不触发点按或单指滑动
    if (wasMultiTouch) {
      if (pointers.size === 0) {
        wasMultiTouch = false
        primary = null
        mode = 'idle'
      }
      return
    }

    if (primary && ev.pointerId === primary.id) {
      const dx = x - primary.x
      const dy = y - primary.y
      const dt = t - primary.t0
      const endedMode = mode
      const colDelta = endedMode === 'col-swipe' ? projectColumn(dx, dy) : 0
      primary = null
      mode = 'idle'
      if (cancelled) {
        cancelGesture(endedMode, t)
        return
      }
      if (endedMode === 'pending') {
        if (Math.hypot(dx, dy) < TAP_SLOP && dt < TAP_MAX_MS) {
          callbacks.onTap?.(x, y, t)
        }
      } else if (endedMode === 'queue-scroll') {
        callbacks.onQueueEnd?.(t, false)
      } else if (endedMode === 'col-swipe') {
        const velocity = dt > 8 ? (colDelta / dt) * 1000 : 0
        callbacks.onColSwipeEnd?.(colDelta, velocity, false)
      } else if (endedMode === 'book-spin') {
        callbacks.onBookSpinEnd?.(false)
      } else if (endedMode === 'book-dismiss') {
        if (dy > 44 && dy > Math.abs(dx) * 1.35) callbacks.onBookDismiss?.()
      }
    }
  }

  return {
    down,
    move,
    up: (ev) => end(ev, false),
    cancel: (ev) => end(ev, true),
    reset,
    getMode: () => mode,
    isMultiTouch: () => wasMultiTouch,
    pointerCount: () => pointers.size
  }
}
