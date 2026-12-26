/* 3D 书脊档案阵列纯状态机与物理模拟内核（零 DOM / 零 Three.js，Node 直测）。
 *
 * 收敛原 spine-3d.js 闭包内的全部状态与运动逻辑：
 * - 多列布局、焦点滑行、开场编排与深滚搜索瞬移防空屏；
 * - 统一 elevatedId 与 activeCol/focus 真源（检视内切书、切列、滚动、键盘完全一致）；
 * - 零除法爆炸的可逆抽书/放回路径与书 A→B 高度门控无停顿交接；
 * - 双向垂直手势（下拉放回/上拉直开）、长按预备抬升、0°/180° 旋书磁吸与零闪烁 HUD 模型。
 */
import {
  BOOK_WIDTH, BOOK_HEIGHT, BOOK_PITCH, COL_PITCH, BROWSE_TARGET_Y, CAMERA_FOV_DEG,
  DEFAULT_ORBIT, PHI_MIN, PHI_MAX, RADIUS_MIN, RADIUS_MAX,
  COLUMN_WAVE_DURATION, INSPECT_PHI_MAX,
  layoutArchiveMatrix, overviewPosition, overviewOrbit,
  projectScreenDeltaToWorld, rubberBand, createVelocityTracker, projectSnapTarget,
  stepSpring, stepAngleSpring, stepFocusPhysics, shortestAngleDelta,
  applyWheelDelta, settleWheelFocus, resolveTapTarget, computeSpinSnapTarget,
  inspectionMotion, inspectionOrbit, inspectionTarget,
  computeBookWaveTargets, computeSlotParting, computeOrbitCamera,
  clampOrbitState, isOrbitDeviated
} from './spine-3d-core.mjs'

export const INSPECT_DURATION = 0.61
export const RETURN_DURATION = 0.53
const ENTRANCE_DURATION = 0.48
const HANDOFF_GATE = 0.185
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)
const mix = (a, b, t) => a + (b - a) * t
const smooth01 = (t) => { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c) }

export function createSpine3dState (opts = {}) {
  let theme = opts.theme || 'ink'
  let keyword = opts.keyword || ''
  let stageW = opts.width || 1000
  let stageH = opts.height || 650
  let inspectFrame = { width: stageW, height: stageH, left: 32, top: 68, right: stageW * 0.64, bottom: stageH - 80 }

  let layout = { columns: [], itemsById: new Map(), flat: false }
  let categoryNames = new Map()
  let overview = overviewPosition(layout.columns)
  let cachedDefaultOrbit = { ...DEFAULT_ORBIT }
  let centeredOverview = true
  let activeCol = 0
  let userOrbited = false
  let elevatedId = null
  let inspection = null
  let swipe = null
  let columnSwitches = []
  let recentElevateTap = null
  let lastTickRow = 0
  let dragStartFocus = 0
  let wasCoasting = false
  let lastBoundaryKey = ''
  let entranceWave = null // { age, originCol, originRow }
  let searchRiseAge = -1
  let hadSceneBooks = false

  const focus = { count: 0, dragging: false, rawFocus: 0, current: 0, velocity: 0, snapTarget: 0 }
  const camTarget = { x: 0, y: BROWSE_TARGET_Y, z: 0, vx: 0, vy: 0, vz: 0 }
  const orbit = { ...DEFAULT_ORBIT, vTheta: 0, vPhi: 0, vRadius: 0 }
  const targetOrbit = { ...DEFAULT_ORBIT }
  const colParallax = { value: 0, vel: 0, target: 0 }
  const spin = { angle: 0, vel: 0, dragging: false, snapTarget: null, startAngle: 0, lockNotified: false }
  const orbitDrag = {
    active: false,
    target: null,
    velTheta: createVelocityTracker(90, 100),
    velPhi: createVelocityTracker(90, 100),
    velLnRadius: createVelocityTracker(90, 100)
  }
  const focusVel = createVelocityTracker(95, 105)
  const spinVel = createVelocityTracker(90, 100)
  const bookWaves = new Map() // id -> { lift, liftVelocity, depth, depthVelocity, tiltX, tiltXVelocity }
  const extractions = new Map() // id -> extraction record
  const verticalPull = { dismiss: 0, open: 0, armedDismiss: false, armedOpen: false }
  const longPress = { id: null, progress: 0, active: false }
  const camPoseOut = { position: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 } }
  const eventsBuf = []

  function syncCamPoseOut () {
    const pose = computeOrbitCamera(orbit, camTarget)
    camPoseOut.position.x = pose.position.x
    camPoseOut.position.y = pose.position.y
    camPoseOut.position.z = pose.position.z
    camPoseOut.target.x = pose.target.x
    camPoseOut.target.y = pose.target.y
    camPoseOut.target.z = pose.target.z
  }
  syncCamPoseOut()

  const defaultOrbitForViewport = () => overviewOrbit(stageW || 1000, stageH || 650, layout.columns, overview)

  function recomputeDefaultOrbit () {
    cachedDefaultOrbit = defaultOrbitForViewport()
    return cachedDefaultOrbit
  }

  function focusedItem () {
    const items = layout.columns[activeCol]?.items
    if (!items?.length) return null
    const index = focus.dragging ? focus.current : focus.snapTarget
    return items[clamp(Math.round(index), 0, items.length - 1)]
  }

  function inspectedItem () {
    return elevatedId ? (layout.itemsById.get(elevatedId) || null) : null
  }

  function browseTarget () {
    const colX = centeredOverview ? overview.x : (layout.columns[activeCol]?.x || 0)
    return { x: colX + colParallax.value, y: BROWSE_TARGET_Y, z: focus.current * BOOK_PITCH }
  }

  function inspectOrbitTarget () {
    return inspection?.manualOrbit || inspectionOrbit(inspectFrame)
  }

  function setViewport (w, h, nextInspectFrame) {
    stageW = Math.max(120, Math.round(w || stageW))
    stageH = Math.max(120, Math.round(h || stageH))
    if (nextInspectFrame) inspectFrame = nextInspectFrame
    recomputeDefaultOrbit()
    if (!userOrbited) Object.assign(targetOrbit, cachedDefaultOrbit)
  }

  function setInspectFrame (nextInspectFrame) {
    if (nextInspectFrame) inspectFrame = nextInspectFrame
  }

  function updateLayoutColors (categories, nextTheme) {
    theme = nextTheme === 'paper' || nextTheme === 'dusk' || nextTheme === 'ink' ? nextTheme : 'ink'
    const dummy = { flat: layout.flat, groups: layout.columns.map(c => ({ key: c.key, name: c.name, docs: c.items.map(it => it.doc) })) }
    const colored = layoutArchiveMatrix(dummy, categories, theme, keyword)
    for (let c = 0; c < layout.columns.length; c++) {
      const col = layout.columns[c]
      const cCol = colored.columns[c]
      if (!cCol) continue
      col.color = cCol.color
      for (let r = 0; r < col.items.length; r++) {
        col.items[r].color = cCol.items[r].color
      }
    }
    return layout
  }

  function triggerEntrance (reduced = false) {
    if (reduced || !layout.columns.length || elevatedId) {
      entranceWave = null
      return
    }
    entranceWave = { age: 0, originCol: activeCol, originRow: focus.current }
    orbit.theta = targetOrbit.theta - 0.10
    orbit.phi = Math.max(PHI_MIN, targetOrbit.phi - 0.06)
    orbit.radius = Math.min(RADIUS_MAX, targetOrbit.radius * 1.10)
    orbit.vTheta = orbit.vPhi = orbit.vRadius = 0
    syncCamPoseOut()
  }

  function applyLayout (payload, { nextTheme = theme, reduced = false, preserveCamera = true } = {}) {
    theme = nextTheme
    const prevKeyword = keyword
    const prevFlat = layout.flat
    const prevItem = inspectedItem() || focusedItem()
    const prevColKey = layout.columns[activeCol]?.key
    const prevCam = { x: camTarget.x, y: camTarget.y, z: camTarget.z }
    const wasEmpty = !hadSceneBooks

    const categories = Array.isArray(payload?.categories) ? payload.categories : []
    keyword = payload?.keyword || ''
    const res = payload?.res || { flat: true, groups: [] }

    layout = layoutArchiveMatrix(res, categories, theme, keyword)
    overview = overviewPosition(layout.columns)
    categoryNames = new Map(categories.map(c => [c.id, c.name]))
    columnSwitches = []
    recentElevateTap = null
    verticalPull.dismiss = verticalPull.open = 0
    verticalPull.armedDismiss = verticalPull.armedOpen = false
    longPress.id = null; longPress.active = false; longPress.progress = 0

    if (!layout.columns.length) {
      activeCol = 0
      focus.count = 0
      focus.current = focus.rawFocus = focus.snapTarget = focus.velocity = 0
      elevatedId = null
      inspection = null
      extractions.clear()
      bookWaves.clear()
      centeredOverview = true
      hadSceneBooks = false
      userOrbited = false
      return { layout, teleported: true, filterChanged: prevKeyword !== keyword }
    }

    const filterChanged = prevKeyword !== keyword || prevFlat !== layout.flat
    const survivingItem = layout.itemsById.get(prevItem?.id)
    const survivingCol = prevColKey == null ? -1 : layout.columns.findIndex(c => c.key === prevColKey)
    if (!survivingItem && survivingCol < 0) centeredOverview = true
    if (filterChanged) centeredOverview = true
    activeCol = centeredOverview ? overview.colIndex : (survivingItem?.colIndex ?? survivingCol)
    const curItems = layout.columns[activeCol].items
    const keptRow = survivingItem?.colIndex === activeCol && !filterChanged ? survivingItem.rowIndex : undefined
    const nextRow = keptRow ?? (centeredOverview ? overview.rowIndex : prevItem?.rowIndex ?? 0)
    focus.count = curItems.length
    focus.current = focus.rawFocus = focus.snapTarget = clamp(nextRow, 0, curItems.length - 1)
    focus.velocity = 0
    lastTickRow = focus.snapTarget

    for (const [id, extraction] of extractions) {
      const item = layout.itemsById.get(id)
      if (item) extraction.item = item
      else extractions.delete(id)
    }
    if (!extractions.has(inspection?.item.id)) inspection = null
    if (!extractions.has(elevatedId)) {
      elevatedId = null
      spin.angle = spin.vel = 0
      spin.snapTarget = null
    }
    for (const id of [...bookWaves.keys()]) {
      if (!layout.itemsById.has(id)) bookWaves.delete(id)
    }

    recomputeDefaultOrbit()
    if (!userOrbited) Object.assign(targetOrbit, cachedDefaultOrbit)

    const nextBrowse = browseTarget()
    const jumpDist = Math.hypot(nextBrowse.x - prevCam.x, nextBrowse.z - prevCam.z)
    const teleported = wasEmpty || !preserveCamera || filterChanged || jumpDist > 8
    if (teleported) {
      Object.assign(camTarget, nextBrowse, { vx: 0, vy: 0, vz: 0 })
      Object.assign(orbit, targetOrbit, { vTheta: 0, vPhi: 0, vRadius: 0 })
    }
    if (!reduced && !wasEmpty && filterChanged) {
      searchRiseAge = 0
    } else if (wasEmpty && !reduced) {
      triggerEntrance(false)
    }
    syncCamPoseOut()
    hadSceneBooks = true
    return { layout, teleported, filterChanged }
  }

  function clearForEmpty () {
    hadSceneBooks = false
    elevatedId = null
    inspection = null
    extractions.clear()
    bookWaves.clear()
    columnSwitches = []
    swipe = null
    recentElevateTap = null
    verticalPull.dismiss = verticalPull.open = 0
    longPress.id = null; longPress.active = false; longPress.progress = 0
    spin.angle = spin.vel = 0; spin.snapTarget = null
    userOrbited = false
  }

  function clearElevation () {
    recentElevateTap = null
    verticalPull.dismiss = verticalPull.open = 0
    verticalPull.armedDismiss = verticalPull.armedOpen = false
    if (!elevatedId) return false
    const ext = extractions.get(elevatedId)
    if (ext) {
      ext.spinAtClose = shortestAngleDelta(0, ext.pose.spin)
      ext.closeAmount = Math.max(0.57, ext.amount)
      ext.closing = true
      ext.handoff = false
    }
    elevatedId = null
    spin.angle = 0
    spin.vel = 0
    spin.snapTarget = null
    spin.dragging = false
    return true
  }

  function syncFocusToItem (item) {
    if (!item) return
    const col = layout.columns[item.colIndex]
    if (!col?.items.length) return
    centeredOverview = false
    activeCol = item.colIndex
    focus.count = col.items.length
    focus.snapTarget = focus.rawFocus = item.rowIndex
    focus.current = item.rowIndex
    focus.velocity = 0
    lastTickRow = item.rowIndex
  }

  function elevateBook (docId, { handoff = false, syncFocus = true } = {}) {
    const item = layout.itemsById.get(docId)
    if (!item || docId === elevatedId) return false
    const wasInspecting = !!elevatedId || handoff
    clearElevation()
    if (syncFocus) {
      // 同步列与行作为唯一真源（关闭检视/切列/方向键永不跳回旧列）
      const col = layout.columns[item.colIndex]
      if (col?.items.length) {
        if (wasInspecting || item.colIndex !== activeCol) {
          centeredOverview = false
          activeCol = item.colIndex
          focus.count = col.items.length
          if (item.rowIndex !== Math.round(focus.current)) {
            focus.current = item.rowIndex
          }
        }
        focus.snapTarget = focus.rawFocus = item.rowIndex
        focus.velocity = 0
        lastTickRow = item.rowIndex
      }
    }
    const previous = extractions.get(docId)
    const entryOrbit = { theta: orbit.theta, phi: orbit.phi, radius: orbit.radius }
    const entryTarget = { x: camTarget.x, y: camTarget.y, z: camTarget.z }
    const resumedSpin = previous && previous.amount > 0.57
      ? shortestAngleDelta(0, previous.pose.spin)
      : 0
    inspection = {
      item,
      entryOrbit,
      entryTarget,
      amount: previous?.amount || 0,
      pose: previous?.pose || inspectionMotion(0),
      closing: false,
      handoff: wasInspecting,
      manualOrbit: previous?.amount > 0.15 ? (previous.manualOrbit || null) : null,
      spinAtClose: 0,
      closeAmount: 1
    }
    extractions.set(docId, inspection)
    spin.angle = resumedSpin
    spin.vel = 0
    spin.snapTarget = null
    spin.lockNotified = false
    elevatedId = docId
    return true
  }

  function lowerBook () {
    return clearElevation()
  }

  function stepBook (delta) {
    const inspected = inspectedItem()
    const base = inspected || focusedItem()
    if (!base) return false
    const col = layout.columns[base.colIndex]
    if (!col?.items.length) return false
    const nextIdx = clamp(base.rowIndex + delta, 0, col.items.length - 1)
    if (nextIdx === base.rowIndex) return false
    if (inspected) {
      // 保持检视打开，无缝切换至相邻书籍
      return elevateBook(col.items[nextIdx].id, { handoff: true, syncFocus: true })
    }
    clearElevation()
    focus.snapTarget = focus.rawFocus = nextIdx
    focus.velocity = 0
    return true
  }

  function jumpToRow (rowIdx) {
    const col = layout.columns[activeCol]
    if (!col?.items.length) return false
    const nextIdx = clamp(rowIdx, 0, col.items.length - 1)
    clearElevation()
    focus.snapTarget = focus.rawFocus = nextIdx
    focus.velocity = 0
    return true
  }

  function selectColumn (colIdx, reduced = false) {
    if (!layout.columns.length) return false
    const inspected = inspectedItem()
    const fromCol = inspected ? inspected.colIndex : activeCol
    const fromRow = inspected ? inspected.rowIndex : Math.round(focus.current)
    const next = clamp(colIdx, 0, layout.columns.length - 1)
    if (next === fromCol) {
      if (elevatedId) { lowerBook(); return 'lowered' }
      return false
    }
    clearElevation()
    centeredOverview = false
    activeCol = next
    const items = layout.columns[activeCol].items
    focus.count = items.length
    const nearRow = clamp(fromRow, 0, items.length - 1)
    focus.snapTarget = focus.rawFocus = nearRow
    focus.velocity = 0
    lastTickRow = nearRow
    if (!reduced) {
      const startAge = swipe && swipe.to === next ? swipe.age : 0
      columnSwitches.push({ from: fromCol, to: next, fromRow, toRow: nearRow, age: startAge })
      if (columnSwitches.length > 5) columnSwitches.shift()
    }
    swipe = null
    return 'switched'
  }

  function resetCameraView (reduced = false) {
    if (elevatedId && inspection) {
      inspection.manualOrbit = null
      spin.vel = 0
      if (reduced) {
        spin.angle = 0
        spin.snapTarget = null
      } else {
        spin.snapTarget = 0
      }
      return true
    }
    userOrbited = false
    recomputeDefaultOrbit()
    Object.assign(targetOrbit, cachedDefaultOrbit)
    orbitDrag.active = false
    orbit.vTheta = orbit.vPhi = orbit.vRadius = 0
    return true
  }

  function flipInspected (reduced = false) {
    if (!elevatedId) return false
    const curHalf = Math.round(shortestAngleDelta(0, spin.angle) / Math.PI)
    const target = curHalf === 0 ? Math.PI : 0
    spin.vel = 0
    if (reduced) {
      spin.angle = target
      spin.snapTarget = null
    } else {
      spin.snapTarget = target
    }
    return true
  }

  function isResettable () {
    if (elevatedId && inspection) {
      return (
        isOrbitDeviated(inspection.manualOrbit, inspectionOrbit(inspectFrame)) ||
        Math.abs(shortestAngleDelta(spin.angle, 0)) > 0.08
      )
    }
    return isOrbitDeviated(targetOrbit, cachedDefaultOrbit)
  }

  function onPointerDownBrake () {
    wasCoasting = !elevatedId && Math.abs(focus.velocity) > 2.2
    if (wasCoasting) {
      focus.velocity *= 0.2
      focus.snapTarget = clamp(Math.round(focus.current), 0, Math.max(0, focus.count - 1))
      focus.rawFocus = focus.snapTarget
    }
    return wasCoasting
  }

  function consumeBrakeTap () {
    if (!wasCoasting) return false
    wasCoasting = false
    return true
  }

  function handleTap (hitId, x, y, t) {
    if (consumeBrakeTap()) return { action: 'braked', docId: null }
    const res = resolveTapTarget({ hitId, elevatedId, x, y, t, recentTap: recentElevateTap })
    if (res.action === 'open') {
      recentElevateTap = null
      return res
    }
    if (res.action === 'elevate') {
      const ok = elevateBook(res.docId)
      recentElevateTap = ok && elevatedId === res.docId ? res.recentTap : null
      return ok ? res : { action: 'none', docId: null }
    }
    recentElevateTap = null
    const lowered = lowerBook()
    return { action: lowered ? 'lower' : 'none', docId: null }
  }

  function startQueueDrag (t) {
    entranceWave = null
    if (elevatedId) {
      const item = inspectedItem()
      lowerBook()
      if (item) syncFocusToItem(item)
    }
    dragStartFocus = focus.current
    focus.dragging = true
    focus.rawFocus = dragStartFocus
    lastBoundaryKey = ''
    focusVel.reset()
    focusVel.push(dragStartFocus, t)
  }

  function moveQueueDrag (dxTotal, dyTotal, t) {
    const d = projectScreenDeltaToWorld(dxTotal, dyTotal, orbit, stageH, CAMERA_FOV_DEG)
    const nextRaw = dragStartFocus + d.deltaFocus
    focus.rawFocus = nextRaw
    const maxIdx = Math.max(0, focus.count - 1)
    focusVel.push(rubberBand(nextRaw, 0, maxIdx, 1.5, 0.42), t)
    const bKey = nextRaw < -0.15 ? 'min' : (nextRaw > maxIdx + 0.15 ? 'max' : '')
    const hitBound = !!(bKey && bKey !== lastBoundaryKey)
    lastBoundaryKey = bKey
    return hitBound
  }

  function endQueueDrag (t, cancelled, reduced) {
    focus.dragging = false
    const v = cancelled || reduced ? 0 : focusVel.velocity(t)
    const anchor = !cancelled && reduced ? focus.rawFocus : focus.current
    focus.velocity = v
    focus.snapTarget = projectSnapTarget(anchor, v, focus.count, 5.2)
    lastBoundaryKey = ''
  }

  function beginScrub () {
    entranceWave = null
    clearElevation()
    focus.dragging = true
    focus.rawFocus = focus.current
    focus.velocity = 0
  }

  function moveScrub (targetFloat) {
    const maxIdx = Math.max(0, focus.count - 1)
    focus.rawFocus = clamp(targetFloat, 0, maxIdx)
    focus.snapTarget = Math.round(focus.rawFocus)
  }

  function endScrub () {
    focus.dragging = false
    focus.velocity = 0
    focus.snapTarget = clamp(Math.round(focus.rawFocus), 0, Math.max(0, focus.count - 1))
    focus.rawFocus = focus.snapTarget
  }

  function startColSwipe () {
    entranceWave = null
    colParallax.target = 0
    swipe = null
    lastBoundaryKey = ''
  }

  function moveColSwipe (distance, reduced = false) {
    const direction = -Math.sign(distance)
    const canGo = !!(direction && layout.columns[activeCol + direction])
    // 到达首尾列时施以阻尼弹性回弹而非自由漂移
    colParallax.target = canGo
      ? clamp(-distance * 0.0028, -0.58, 0.58)
      : rubberBand(-distance * 0.0028, 0, 0, 0.18, 0.30)
    const hitBound = !canGo && Math.abs(distance) > 28 && lastBoundaryKey !== 'col'
    if (hitBound) lastBoundaryKey = 'col'
    if (!reduced && direction && canGo) {
      const to = activeCol + direction
      const fromRow = Math.round(focus.current)
      const toRow = clamp(fromRow, 0, layout.columns[to].items.length - 1)
      swipe = {
        from: activeCol,
        to,
        fromRow,
        toRow,
        age: Math.min(0.29, (Math.abs(distance) / 140) * 0.29)
      }
    } else {
      swipe = null
    }
    return { hitBound, armed: Math.abs(distance) >= 36 && canGo }
  }

  function endColSwipe (distance, velocity, cancelled, reduced = false) {
    colParallax.target = 0
    lastBoundaryKey = ''
    if (!cancelled && layout.columns.length > 1) {
      const dir = Math.sign(velocity) !== 0 && Math.abs(velocity) > 320
        ? -Math.sign(velocity)
        : (Math.abs(distance) >= 36 && Math.sign(velocity) !== -Math.sign(distance) ? -Math.sign(distance) : 0)
      if (dir !== 0) {
        const steps = (Math.abs(distance) > 165 || Math.abs(velocity) > 950) ? 2 : 1
        const next = clamp(activeCol + dir * steps, 0, layout.columns.length - 1)
        if (next !== activeCol) {
          selectColumn(next, reduced)
          return true
        }
      }
    }
    swipe = null
    return false
  }

  function startBookSpin () {
    spin.dragging = true
    spin.vel = 0
    spin.snapTarget = null
    spin.startAngle = spin.angle
    spin.lockNotified = false
    spinVel.reset()
  }

  function moveBookSpin (dxStep, t) {
    spin.angle += dxStep * 0.012
    spinVel.push(spin.angle, t)
  }

  function endBookSpin (cancelled, t, reduced = false) {
    spin.dragging = false
    if (cancelled) { spin.vel = 0; return }
    const v = clamp(spinVel.velocity(t), -14, 14)
    if (reduced) {
      spin.vel = 0
      const snap = computeSpinSnapTarget(spin.angle, 0, spin.startAngle)
      if (snap !== null) spin.angle = snap
      spin.snapTarget = null
      return
    }
    const snap = computeSpinSnapTarget(spin.angle, v, spin.startAngle)
    if (snap !== null) {
      spin.vel = v
      spin.snapTarget = snap
      spin.lockNotified = false
    } else {
      spin.vel = v
      spin.snapTarget = null
    }
  }

  function updateVerticalPull ({ pullDismiss = 0, pullOpen = 0 }) {
    const prevD = verticalPull.armedDismiss
    const prevO = verticalPull.armedOpen
    verticalPull.dismiss = clamp(pullDismiss, 0, 1)
    verticalPull.open = clamp(pullOpen, 0, 1)
    verticalPull.armedDismiss = verticalPull.dismiss >= 0.44
    verticalPull.armedOpen = verticalPull.open >= 0.58
    return {
      armedDismiss: verticalPull.armedDismiss,
      armedOpen: verticalPull.armedOpen,
      dismissArmedNow: verticalPull.armedDismiss && !prevD,
      openArmedNow: verticalPull.armedOpen && !prevO
    }
  }

  function endVerticalPull (action) {
    verticalPull.dismiss = 0
    verticalPull.open = 0
    verticalPull.armedDismiss = false
    verticalPull.armedOpen = false
    if (action === 'dismiss') return lowerBook()
    return false
  }

  function setLongPress (id, active) {
    longPress.id = active ? id : null
    longPress.active = !!active
    if (!active) longPress.progress = 0
  }

  function startOrbit () {
    entranceWave = null
    orbitDrag.active = true
    if (elevatedId && inspection) {
      inspection.manualOrbit ??= inspectionOrbit(inspectFrame)
      orbitDrag.target = inspection.manualOrbit
    } else {
      orbitDrag.target = targetOrbit
    }
    orbitDrag.velTheta.reset()
    orbitDrag.velPhi.reset()
    orbitDrag.velLnRadius.reset()
    orbit.vTheta = orbit.vPhi = orbit.vRadius = 0
  }

  function moveOrbit ({ dMidX, dMidY, radius, t }) {
    const view = orbitDrag.target
    if (!view) return
    if (view === targetOrbit) userOrbited = true
    const maxPhi = view === targetOrbit ? PHI_MAX : INSPECT_PHI_MAX
    const refSize = clamp(Math.min(stageW || 720, stageH || 720), 420, 900)
    const sens = 4.6 / refSize
    view.theta -= dMidX * sens
    view.phi = rubberBand(view.phi - dMidY * sens * 0.86, PHI_MIN, maxPhi, 0.10, 0.5)
    view.radius = radius
    orbitDrag.velTheta.push(view.theta, t)
    orbitDrag.velPhi.push(view.phi, t)
    orbitDrag.velLnRadius.push(Math.log(Math.max(0.5, view.radius)), t)
  }

  function endOrbit (cancelled, t, reduced = false) {
    const view = orbitDrag.target
    orbitDrag.active = false
    orbitDrag.target = null
    if (!view) return
    const drift = !cancelled && !reduced
    const vt = drift ? clamp(orbitDrag.velTheta.velocity(t), -4.5, 4.5) : 0
    const vp = drift ? clamp(orbitDrag.velPhi.velocity(t), -3.0, 3.0) : 0
    const vLnR = drift ? clamp(orbitDrag.velLnRadius.velocity(t), -2.5, 2.5) : 0
    const maxPhi = view === targetOrbit ? PHI_MAX : INSPECT_PHI_MAX
    const nextR = Math.exp(Math.log(clamp(view.radius, RADIUS_MIN, RADIUS_MAX)) + vLnR / 6.0)
    Object.assign(view, clampOrbitState({
      theta: view.theta + vt / 4.2,
      phi: view.phi + vp / 5.0,
      radius: nextR
    }, maxPhi))
    if (drift) {
      // C¹ 速度连续衔接，消除松手瞬间阻尼突变
      orbit.vTheta = vt
      orbit.vPhi = vp
      orbit.vRadius = view.radius * vLnR
    } else {
      orbit.vTheta = orbit.vPhi = orbit.vRadius = 0
    }
  }

  function applyWheelZoom (deltaY) {
    if (elevatedId && inspection) {
      inspection.manualOrbit ??= inspectionOrbit(inspectFrame)
      inspection.manualOrbit.radius = clamp(inspection.manualOrbit.radius * (1 + deltaY * 0.0014), RADIUS_MIN, RADIUS_MAX)
    } else {
      userOrbited = true
      targetOrbit.radius = clamp(targetOrbit.radius * (1 + deltaY * 0.0014), RADIUS_MIN, RADIUS_MAX)
    }
  }

  function applyWheelScroll (deltaX, deltaY, deltaMode, continuous) {
    entranceWave = null
    if (elevatedId) {
      const item = inspectedItem()
      lowerBook()
      if (item) syncFocusToItem(item)
    }
    applyWheelDelta(focus, deltaX, deltaY, deltaMode, continuous)
  }

  function settleWheel () {
    return settleWheelFocus(focus)
  }

  function cameraGoal () {
    const browse = browseTarget()
    if (!inspection) return { view: targetOrbit, anchor: browse }

    const { item, pose, closing, handoff, entryOrbit, entryTarget } = inspection
    const fromView = closing ? targetOrbit : entryOrbit
    const fromTarget = closing ? browse : entryTarget
    const shotViewBase = inspectOrbitTarget()
    const openPull = !closing && item.id === elevatedId ? verticalPull.open : 0
    const shotView = openPull > 0
      ? { theta: shotViewBase.theta, phi: shotViewBase.phi, radius: Math.max(RADIUS_MIN, shotViewBase.radius - 0.35 * openPull) }
      : shotViewBase
    // A→B 检视交接期间锚定完整抬升高度，水平 glide 无下沉点头
    const anchorPose = handoff && !closing ? { ...pose, lift: inspectionMotion(1).lift, forward: inspectionMotion(1).forward } : pose
    const shotTarget = inspectionTarget(item, anchorPose, shotView, inspectFrame)
    if (openPull > 0) shotTarget.y += 0.14 * openPull
    const tPos = handoff && !closing ? smooth01(Math.max(pose.follow, 0.35)) : pose.follow
    return {
      view: {
        theta: fromView.theta + shortestAngleDelta(fromView.theta, shotView.theta) * (handoff && !closing ? 1 : pose.turn),
        phi: mix(fromView.phi, shotView.phi, handoff && !closing ? 1 : pose.turn),
        radius: mix(fromView.radius, shotView.radius, handoff && !closing ? 1 : pose.dolly)
      },
      anchor: {
        x: mix(fromTarget.x, shotTarget.x, tPos),
        y: mix(fromTarget.y, shotTarget.y, tPos),
        z: mix(fromTarget.z, shotTarget.z, tPos)
      }
    }
  }

  function advanceExtractions (dt, reduced) {
    let moving = false
    for (const [id, ext] of extractions) {
      if (ext.closing) {
        ext.amount = reduced ? 0 : clamp(ext.amount - dt / RETURN_DURATION, 0, 1)
        const closeSpan = Math.max(0.58, ext.closeAmount || 1)
        const tSpin = clamp((ext.amount - 0.57) / Math.max(0.01, closeSpan - 0.57), 0, 1)
        const spinVal = (ext.spinAtClose || 0) * (tSpin * tSpin * (3 - 2 * tSpin))
        const basePose = inspectionMotion(ext.amount, 0)
        ext.pose = { ...basePose, spin: spinVal }
        if (ext.amount > 0) moving = true
        else {
          extractions.delete(id)
          if (inspection === ext) inspection = null
          eventsBuf.push({ type: 'seated', docId: id })
        }
        continue
      }

      // 高度门控 A→B 交接：新书立即抬升，若前书仍在旋转或 +Z 遮挡则停在安全净空门限以下
      const dismissPull = id === elevatedId && !reduced ? verticalPull.dismiss : 0
      const targetAmount = dismissPull > 0
        ? mix(1, 0.38, rubberBand(dismissPull, 0, 1, 0.25, 0.85))
        : 1
      if (reduced) {
        ext.amount = targetAmount
      } else if (dismissPull > 0) {
        ext.amount += (targetAmount - ext.amount) * Math.min(1, dt * 18)
        moving = true
      } else {
        const nextAmount = clamp(ext.amount + dt / INSPECT_DURATION, 0, 1)
        let blocked = false
        if (nextAmount > HANDOFF_GATE) {
          for (const other of extractions.values()) {
            if (!other.closing) continue
            if (other.item.colIndex !== ext.item.colIndex) continue
            if (Math.abs(other.item.z - ext.item.z) >= BOOK_WIDTH / 2 + 0.38) continue
            const spinBlocks = Math.abs(other.pose.spin) > 0.12
            const fwdBlocks = ext.item.z > other.item.z && other.pose.forward > 0.04
            if (spinBlocks || fwdBlocks) { blocked = true; break }
          }
        }
        ext.amount = blocked ? Math.min(nextAmount, HANDOFF_GATE) : nextAmount
      }
      ext.pose = inspectionMotion(ext.amount, id === elevatedId ? spin.angle : 0)
      if (ext.amount !== targetAmount) moving = true
    }
    return moving
  }

  function stepFrame (dtRaw, { reduced = false } = {}) {
    const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0.016, 0.001, 0.05)
    eventsBuf.length = 0
    let busy = false
    let shadowDirty = false

    // 1. 焦点物理
    if (!stepFocusPhysics(focus, dt, reduced)) busy = true
    if (focus.dragging) busy = true

    const roundedRow = focus.count > 0 ? clamp(Math.round(focus.current), 0, focus.count - 1) : 0
    if (roundedRow !== lastTickRow && focus.count > 0) {
      lastTickRow = roundedRow
      if (focus.dragging || Math.abs(focus.velocity) > 0.35 || reduced) {
        const isMajor = focus.count >= 15 && (roundedRow + 1) % 10 === 0
        eventsBuf.push({ type: isMajor ? 'major' : 'tick' })
      }
    }

    // 2. 列视差
    if (reduced) {
      colParallax.value = colParallax.target
      colParallax.vel = 0
    } else {
      const cp = stepSpring(colParallax.value, colParallax.vel, colParallax.target, 16, dt, 0.001)
      colParallax.value = cp.value
      colParallax.vel = cp.velocity
      if (!cp.settled) busy = true
    }

    // 3. 长按预备微抬进度
    if (longPress.active && !reduced) {
      longPress.progress = clamp(longPress.progress + dt / 0.21, 0, 1)
      if (longPress.progress < 1) busy = true
    } else if (!longPress.active && longPress.progress > 0) {
      longPress.progress = reduced ? 0 : Math.max(0, longPress.progress - dt / 0.14)
      if (longPress.progress > 0) busy = true
    }

    // 4. 旋书惯性 / 0°·180° 磁吸
    if (elevatedId) {
      if (spin.dragging) {
        busy = true
      } else if (spin.snapTarget !== null) {
        const r = stepAngleSpring(spin.angle, spin.vel, spin.snapTarget, 12.5, dt, 0.0012)
        spin.angle = r.value
        spin.vel = r.velocity
        if (!r.settled) busy = true
        else {
          if (!spin.lockNotified) {
            spin.lockNotified = true
            eventsBuf.push({ type: 'spinLock' })
          }
          spin.snapTarget = null
        }
      } else if (Math.abs(spin.vel) > 0.02) {
        spin.angle += spin.vel * dt
        spin.vel *= Math.exp(-5.0 * dt)
        busy = true
      } else {
        spin.vel = 0
      }
    }

    // 5. 抽出 / 放回 + 相机弹簧
    if (advanceExtractions(dt, reduced)) { busy = true; shadowDirty = true }
    const { view, anchor } = cameraGoal()
    if (reduced) {
      Object.assign(orbit, view)
      orbit.vTheta = orbit.vPhi = orbit.vRadius = 0
      Object.assign(camTarget, anchor, { vx: 0, vy: 0, vz: 0 })
    } else {
      const omega = orbitDrag.active || inspection ? 25 : 11.5
      const rT = stepAngleSpring(orbit.theta, orbit.vTheta, view.theta, omega, dt)
      const rP = stepSpring(orbit.phi, orbit.vPhi, view.phi, omega, dt)
      const rR = stepSpring(orbit.radius, orbit.vRadius, view.radius, omega, dt, 0.0015)
      orbit.theta = rT.value; orbit.vTheta = rT.velocity
      orbit.phi = rP.value; orbit.vPhi = rP.velocity
      orbit.radius = rR.value; orbit.vRadius = rR.velocity
      if (!rT.settled || !rP.settled || !rR.settled || orbitDrag.active) busy = true

      const cOmega = inspection ? 23 : 11.5
      const tx = stepSpring(camTarget.x, camTarget.vx, anchor.x, cOmega, dt, 0.001)
      const ty = stepSpring(camTarget.y, camTarget.vy, anchor.y, cOmega, dt, 0.001)
      const tz = stepSpring(camTarget.z, camTarget.vz, anchor.z, cOmega, dt, 0.001)
      camTarget.x = tx.value; camTarget.vx = tx.velocity
      camTarget.y = ty.value; camTarget.vy = ty.velocity
      camTarget.z = tz.value; camTarget.vz = tz.velocity
      if (!tx.settled || !ty.settled || !tz.settled) busy = true
    }

    syncCamPoseOut()

    // 6. 开场波、搜索入场波、纵向波峰与张槽微倾
    if (entranceWave) {
      entranceWave.age += dt
      if (reduced || entranceWave.age >= ENTRANCE_DURATION) entranceWave = null
      else busy = true
    }
    if (searchRiseAge >= 0) {
      searchRiseAge += dt
      if (reduced || searchRiseAge >= 0.42) searchRiseAge = -1
      else busy = true
    }
    for (let i = 0; i < columnSwitches.length; i++) columnSwitches[i].age += dt
    if (columnSwitches.length > 0) {
      columnSwitches = reduced ? [] : columnSwitches.filter(w => w.age < COLUMN_WAVE_DURATION)
      if (columnSwitches.length > 0) busy = true
    }

    const waveTargets = computeBookWaveTargets(layout.columns, {
      activeCol, focusIndex: focus.current, scrollSpeed: focus.velocity,
      elevated: inspectedItem(), switches: columnSwitches, swipe, reducedMotion: reduced
    })
    const partingTargets = computeSlotParting(layout.columns, {
      activeCol, focusIndex: focus.current, scrollSpeed: focus.velocity,
      elevated: inspectedItem(), switches: columnSwitches, swipe, reducedMotion: reduced
    })

    for (const id of waveTargets.keys()) {
      if (!bookWaves.has(id)) bookWaves.set(id, { lift: 0, liftVelocity: 0, depth: 0, depthVelocity: 0, tiltX: 0, tiltXVelocity: 0 })
    }
    for (const id of partingTargets.keys()) {
      if (!bookWaves.has(id)) bookWaves.set(id, { lift: 0, liftVelocity: 0, depth: 0, depthVelocity: 0, tiltX: 0, tiltXVelocity: 0 })
    }
    if (longPress.id && !bookWaves.has(longPress.id)) {
      bookWaves.set(longPress.id, { lift: 0, liftVelocity: 0, depth: 0, depthVelocity: 0, tiltX: 0, tiltXVelocity: 0 })
    }

    const changedWaves = []
    for (const [id, st] of bookWaves) {
      const item = layout.itemsById.get(id)
      if (!item) { bookWaves.delete(id); continue }
      const wt = waveTargets.get(id)
      const pt = partingTargets.get(id)
      let goalLift = wt?.lift || 0
      const goalDepth = (wt?.depth || 0) + (pt?.depth || 0)
      const goalTilt = pt?.tiltX || 0
      if (longPress.id === id && longPress.progress > 0 && !reduced) {
        goalLift += 0.18 * smooth01(longPress.progress)
      }
      if (entranceWave && !reduced) {
        const dist = Math.hypot(item.colIndex - entranceWave.originCol, (item.rowIndex - entranceWave.originRow) * 0.35)
        const p = clamp((entranceWave.age - dist * 0.032) / 0.30, 0, 1)
        goalLift = Math.max(0, goalLift - 0.16 * (1 - smooth01(p)))
      } else if (searchRiseAge >= 0 && !reduced) {
        const p = clamp(searchRiseAge / 0.32, 0, 1)
        goalLift = Math.max(0, goalLift - 0.14 * (1 - smooth01(p)))
      }

      const l = reduced ? { value: goalLift, velocity: 0, settled: true } : stepSpring(st.lift, st.liftVelocity, goalLift, 20, dt, 0.0011)
      const d = reduced ? { value: goalDepth, velocity: 0, settled: true } : stepSpring(st.depth, st.depthVelocity, goalDepth, 24, dt, 0.0007)
      const tx = reduced ? { value: goalTilt, velocity: 0, settled: true } : stepSpring(st.tiltX, st.tiltXVelocity, goalTilt, 18, dt, 0.0008)
      const changed = l.value !== st.lift || d.value !== st.depth || tx.value !== st.tiltX
      st.lift = l.value; st.liftVelocity = l.velocity
      st.depth = d.value; st.depthVelocity = d.velocity
      st.tiltX = tx.value; st.tiltXVelocity = tx.velocity
      if (!l.settled || !d.settled || !tx.settled) busy = true
      if (changed) { changedWaves.push(item); shadowDirty = true }
      if (l.settled && d.settled && tx.settled && !wt && !pt && longPress.id !== id && !entranceWave && searchRiseAge < 0) {
        bookWaves.delete(id)
      }
    }

    return {
      busy,
      shadowDirty,
      changedWaves,
      camPose: camPoseOut,
      events: eventsBuf,
      inspectAmount: inspection && !inspection.closing ? inspection.amount : 0,
      inspectItem: inspection ? inspection.item : null,
      openPull: verticalPull.open,
      dismissPull: verticalPull.dismiss,
      spinVel: spin.vel,
      spinAngle: spin.angle
    }
  }

  function deriveHudModel () {
    const cols = layout.columns
    const totalBooks = layout.itemsById.size
    if (!cols.length) {
      return {
        empty: true,
        totalBooks: 0,
        colCount: 0,
        displayColIndex: 0,
        displayRow: 0,
        targetRow: 0,
        col: null,
        item: null,
        targetItem: null,
        inspected: null,
        catName: '',
        resettable: false,
        columns: cols
      }
    }
    const inspected = inspectedItem()
    const displayColIndex = inspected ? inspected.colIndex : activeCol
    const col = cols[displayColIndex] || cols[0]
    // 滑行/拖动时显示当前经过的圆整行号，消除松手 05→12→06 跳闪
    const displayRow = inspected
      ? inspected.rowIndex
      : clamp(Math.round(focus.current), 0, col.items.length - 1)
    const targetRow = inspected
      ? inspected.rowIndex
      : clamp(Math.round(focus.snapTarget), 0, col.items.length - 1)
    const item = inspected || col.items[displayRow]
    const targetItem = inspected || col.items[targetRow]
    const catName = item ? (categoryNames.get(item.doc?.categoryId) || col.name) : col.name
    return {
      empty: false,
      totalBooks,
      colCount: cols.length,
      displayColIndex,
      displayRow,
      targetRow,
      col,
      item,
      targetItem,
      inspected,
      catName,
      resettable: isResettable(),
      columns: cols
    }
  }

  return {
    applyLayout,
    clearForEmpty,
    updateLayoutColors,
    setViewport,
    setInspectFrame,
    triggerEntrance,
    elevateBook,
    lowerBook,
    stepBook,
    jumpToRow,
    selectColumn,
    resetCameraView,
    flipInspected,
    isResettable,
    onPointerDownBrake,
    consumeBrakeTap,
    handleTap,
    startQueueDrag,
    moveQueueDrag,
    endQueueDrag,
    beginScrub,
    moveScrub,
    endScrub,
    startColSwipe,
    moveColSwipe,
    endColSwipe,
    startBookSpin,
    moveBookSpin,
    endBookSpin,
    updateVerticalPull,
    endVerticalPull,
    setLongPress,
    startOrbit,
    moveOrbit,
    endOrbit,
    applyWheelZoom,
    applyWheelScroll,
    settleWheel,
    stepFrame,
    deriveHudModel,
    getLayout: () => layout,
    getKeyword: () => keyword,
    getCategoryName: (item) => categoryNames.get(item?.doc?.categoryId) || layout.columns[item?.colIndex]?.name || '未分类',
    getActiveCol: () => activeCol,
    getElevatedId: () => elevatedId,
    getFocus: () => focus,
    getOrbit: () => orbit,
    getTargetOrbit: () => targetOrbit,
    getDefaultOrbit: () => cachedDefaultOrbit,
    getInspectOrbit: () => inspectOrbitTarget(),
    getCamTarget: () => camTarget,
    getCamPose: () => camPoseOut,
    getBookWaves: () => bookWaves,
    getExtractions: () => extractions,
    getInspection: () => inspection,
    getSpin: () => spin,
    isOrbitDragging: () => orbitDrag.active,
    isUserOrbited: () => userOrbited,
    setUserOrbited: (v) => { userOrbited = !!v },
    snapshot: () => ({
      columns: layout.columns.length,
      books: layout.itemsById.size,
      activeCol,
      focus: focus.current,
      snapTarget: focus.snapTarget,
      elevatedId,
      spinAngle: spin.angle,
      orbit: { theta: orbit.theta, phi: orbit.phi, radius: orbit.radius },
      target: { x: camTarget.x, y: camTarget.y, z: camTarget.z },
      inspection: inspection && { progress: inspection.amount, ...inspection.pose },
      deviated: isResettable()
    })
  }
}
