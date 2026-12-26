// 3D 书脊档案阵列（SPINE-3D）：零桌面补丁接管 #docGrid.spine-mode。
//
// 职责：
// - 从 spine-group.js 接收书目/分类/平铺状态，保留 2D .doc-card
//   DOM 以复用 app.js 打开 PDF、搜索命中跳页、简介编辑和删除链路；
// - Three.js（离线树摇 www/vendor/three.js）构建三主题 PBR 建筑档案阵列，
//   支持单指波浪浏览、跨列切分类、单击抬升、再次点击直开、单书 360° 旋看、
//   双指全域 360° 环绕缩放与一键复位视角；
// - 按需渲染（Demand-Driven rAF）：静止后自动停帧；预览打开、
//   对话框覆盖、页面切后台、非书脊视图或 2D 回退态下立即停帧并清手势。
import * as THREE from '../../vendor/three.js'
import { ensureCover } from '../covers.js'
import { textHit } from '../textindex.js'
import { normText } from '../util.js'
import {
  BOOK_WIDTH, BOOK_HEIGHT, BOOK_REFERENCE_THICK, BOOK_PITCH, COL_PITCH, CAMERA_FOV_DEG,
  DEFAULT_ORBIT, BROWSE_TARGET_Y, PHI_MIN, PHI_MAX, RADIUS_MIN, RADIUS_MAX,
  COLUMN_WAVE_DURATION, INSPECT_PHI_MAX,
  fmtBytes, layoutArchiveMatrix, selectDetailedBooks, screenAxesForOrbit, projectScreenDeltaToWorld,
  rubberBand, createVelocityTracker, projectSnapTarget,
  stepSpring, stepAngleSpring, stepFocusPhysics, shortestAngleDelta,
  applyWheelDelta, settleWheelFocus, resolveTapTarget,
  overviewPosition, overviewOrbit, inspectionMotion, inspectionOrbit, inspectionTarget,
  computeBookWaveTargets, computeOrbitCamera, clampOrbitState,
  isOrbitDeviated, createGestureController
} from './spine-3d-core.mjs'
import { presetForTheme, createSpineTexturePool } from './spine-3d-textures.mjs'
import { createDialSoundPlayer, normalizeDialSound, DEFAULT_DIAL_SOUND } from './dial-sound.mjs'
import { openDocInfo } from './doc-info.js'

const MODE_KEY = 'solace.spine3d.enabled'
const DETAIL_BOOK_LIMIT = 32
const INSPECT_DURATION = 0.61
const RETURN_DURATION = 0.53
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)
const mix = (a, b, t) => a + (b - a) * t

function readModePref () {
  try {
    return localStorage.getItem(MODE_KEY) !== '0'
  } catch {
    return true
  }
}

function writeModePref (enabled) {
  try {
    localStorage.setItem(MODE_KEY, enabled ? '1' : '0')
  } catch { /* ignore */ }
}

function getCurrentTheme () {
  const t = document.documentElement.dataset.theme
  return t === 'paper' || t === 'dusk' || t === 'ink' ? t : 'ink'
}

export function initSpine3d () {
  const grid = document.getElementById('docGrid')
  const mainEl = grid?.closest('.main')
  if (!mainEl) return null
  const previewOverlay = document.getElementById('previewOverlay')
  const rmMq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  const isReducedMotion = () => !!rmMq?.matches

  let mode3d = readModePref()
  let webglAvailable = true
  let stageActive = false
  let contextLostFallback = false
  let userOrbited = false
  let lastSpinePayload = null
  let matrixDirty = true
  let recentElevateTap = null

  // 音效联动（复用 dial-sound.mjs）
  let tickOn = false
  let soundStyle = DEFAULT_DIAL_SOUND
  const sound = createDialSoundPlayer()
  const applySoundSettings = (s) => {
    if (!s || typeof s !== 'object') return
    if ('dialTick' in s) tickOn = s.dialTick === true
    if ('dialSound' in s) soundStyle = normalizeDialSound(s.dialSound)
  }
  const playSfx = (kind) => {
    if (!tickOn) return
    sound.play(kind, soundStyle)
  }
  window.addEventListener('solace-settings', (e) => applySoundSettings(e.detail))
  window.solace?.getLibrary?.().then((d) => applySoundSettings(d?.settings)).catch((err) => {
    console.warn('3D 书脊音效设置读取失败：', err)
  })

  /* ---- DOM 挂载（兄弟节点放在 .main 内，绝不破坏 #docGrid 内部结构） ---- */
  const stage = document.createElement('div')
  stage.id = 'spine3dStage'
  stage.className = 'spine-3d-stage'
  stage.hidden = true
  stage.innerHTML = `
    <canvas class="spine-3d-canvas" tabindex="0" aria-label="3D 书脊档案阵列" aria-describedby="spine3dKeys spine3dCurrent"></canvas>
    <div class="spine-3d-sr-only" id="spine3dKeys">上下方向键浏览图书，左右切换分类，回车检视或打开当前书。</div>
    <div class="spine-3d-sr-only" id="spine3dCurrent" role="status"></div>
    <div class="spine-3d-hud-tl" aria-hidden="true">
      <div class="spine-3d-summary" id="spine3dSummary"></div>
    </div>
    <div class="spine-3d-hud-tr">
      <button type="button" id="btnSpine3dReset" class="spine-3d-pill" hidden aria-label="复位视角">↺ 复位视角</button>
      <button type="button" id="btnSpine3dMode" class="spine-3d-pill" aria-label="切换 2D 书脊">2D 书脊</button>
    </div>
    <div class="spine-3d-hud-bl">
      <div class="spine-3d-cat-label" id="spine3dCatLabel"></div>
      <div class="spine-3d-counter">
        <span class="spine-3d-idx" id="spine3dIdx">01</span>
        <span class="spine-3d-total" id="spine3dTotal">/ 01</span>
      </div>
      <div class="spine-3d-rail" id="spine3dRail" role="group" aria-label="切换分类"></div>
      <div class="spine-3d-hint">滑动浏览 · 点选检视 · 双指环绕或缩放</div>
    </div>
    <div class="spine-3d-nav" role="group" aria-label="浏览当前分类的图书" aria-describedby="spine3dCurrent">
      <button type="button" class="spine-3d-pill" data-step="-1">上一本</button>
      <button type="button" class="spine-3d-pill" data-step="1">下一本</button>
      <button type="button" class="spine-3d-pill" data-inspect>检视</button>
      <button type="button" class="spine-3d-pill" data-open>打开</button>
    </div>
    <aside class="spine-3d-inspect" id="spine3dInspect" hidden aria-label="当前书籍详情">
      <div class="spine-3d-inspect-card">
        <div class="spine-3d-inspect-head">
          <div class="spine-3d-inspect-code" id="spine3dInspectCode"></div>
          <button type="button" id="btnSpine3dClose" class="spine-3d-info-btn" aria-label="放回书籍">×</button>
        </div>
        <h3 class="spine-3d-inspect-title" id="spine3dInspectTitle"></h3>
        <div class="spine-3d-inspect-bar"><i id="spine3dInspectFill"></i></div>
        <div class="spine-3d-inspect-meta" id="spine3dInspectMeta"></div>
        <div class="spine-3d-inspect-actions">
          <button type="button" id="btnSpine3dOpen" class="btn-primary spine-3d-open-btn">打开阅读 →</button>
          <button type="button" id="btnSpine3dInfo" class="spine-3d-info-btn" title="简介与编辑" aria-label="简介与编辑">ⓘ</button>
        </div>
      </div>
    </aside>`

  const restoreBtn = document.createElement('button')
  restoreBtn.id = 'btnSpine3dRestore'
  restoreBtn.type = 'button'
  restoreBtn.className = 'spine-3d-pill spine-3d-restore'
  restoreBtn.hidden = true
  restoreBtn.textContent = '3D 视角'
  restoreBtn.setAttribute('aria-label', '切换到 3D 书脊视角')

  grid.insertAdjacentElement('afterend', stage)
  mainEl.appendChild(restoreBtn)

  const canvas = stage.querySelector('.spine-3d-canvas')
  const summaryEl = stage.querySelector('#spine3dSummary')
  const resetBtn = stage.querySelector('#btnSpine3dReset')
  const modeBtn = stage.querySelector('#btnSpine3dMode')
  const catLabelEl = stage.querySelector('#spine3dCatLabel')
  const idxEl = stage.querySelector('#spine3dIdx')
  const totalEl = stage.querySelector('#spine3dTotal')
  const railEl = stage.querySelector('#spine3dRail')
  const navEl = stage.querySelector('.spine-3d-nav')
  const currentEl = stage.querySelector('#spine3dCurrent')
  const inspectEl = stage.querySelector('#spine3dInspect')
  const inspectCodeEl = stage.querySelector('#spine3dInspectCode')
  const inspectTitleEl = stage.querySelector('#spine3dInspectTitle')
  const inspectFillEl = stage.querySelector('#spine3dInspectFill')
  const inspectMetaEl = stage.querySelector('#spine3dInspectMeta')
  const openBtn = stage.querySelector('#btnSpine3dOpen')
  const infoBtn = stage.querySelector('#btnSpine3dInfo')
  const closeBtn = stage.querySelector('#btnSpine3dClose')

  /* ---- 场景与状态 ---- */
  let renderer = null
  let scene = null
  let camera = null
  let hemiLight = null
  let keyLight = null
  let fillLight = null
  let rimLight = null
  let shadowPlane = null
  let booksGroup = null
  let distantBooks = null
  let distantMat = null
  let itemsByIndex = []
  let detailKey = null
  let categoryNames = new Map()
  let bookGeo = null
  let distantGeo = null
  let stripGeo = null
  let sideMat = null
  let skirtMat = null
  let texPool = null
  let currentTheme = getCurrentTheme()
  let layout = { columns: [], itemsById: new Map(), flat: false }
  const bookEntries = new Map()
  const bookWaves = new Map()
  const extractions = new Map()
  let columnSwitches = []
  let swipe = null
  let overview = overviewPosition(layout.columns)
  let centeredOverview = true
  let activeCol = 0
  let elevatedId = null
  let plaqueId = null
  let inspection = null
  let inspectFrame = null
  let lastTickRow = 0
  let stageW = 0
  let stageH = 0
  let rafId = 0
  let lastFrameMs = 0

  const focus = { count: 0, dragging: false, rawFocus: 0, current: 0, velocity: 0, snapTarget: 0 }
  const camTarget = { x: 0, y: BROWSE_TARGET_Y, z: 0, vx: 0, vy: 0, vz: 0 }
  const orbit = { ...DEFAULT_ORBIT, vTheta: 0, vPhi: 0, vRadius: 0 }
  const targetOrbit = { ...DEFAULT_ORBIT }
  const colParallax = { value: 0, vel: 0, target: 0 }
  const spin = { angle: 0, vel: 0, dragging: false }
  const orbitDrag = { active: false, target: null, velTheta: createVelocityTracker(90, 100), velPhi: createVelocityTracker(90, 100) }
  const focusVel = createVelocityTracker(95, 105)
  const spinVel = createVelocityTracker(90, 100)
  const raycaster = new THREE.Raycaster()
  const ndc = new THREE.Vector2()
  const bookMatrix = new THREE.Matrix4()
  let dragStartFocus = 0
  let wheelTimer = 0

  const defaultOrbitForViewport = () => overviewOrbit(stageW || 1000, stageH || 650, layout.columns, overview)

  function ensureRenderer () {
    if (renderer || !webglAvailable) return !!renderer
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        powerPreference: 'high-performance',
        alpha: false
      })
    } catch {
      webglAvailable = false
      return false
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.04
    renderer.outputColorSpace = THREE.SRGBColorSpace

    scene = new THREE.Scene()
    camera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, 1, 0.2, 80)

    hemiLight = new THREE.HemisphereLight()
    scene.add(hemiLight)

    keyLight = new THREE.DirectionalLight()
    keyLight.castShadow = true
    keyLight.shadow.mapSize.set(1024, 1024)
    keyLight.shadow.camera.near = 1
    keyLight.shadow.camera.far = 26
    keyLight.shadow.camera.left = -6.5
    keyLight.shadow.camera.right = 6.5
    keyLight.shadow.camera.top = 6.5
    keyLight.shadow.camera.bottom = -6.5
    keyLight.shadow.bias = -0.00014
    keyLight.shadow.normalBias = 0.008
    keyLight.shadow.radius = 1.7
    scene.add(keyLight)
    scene.add(keyLight.target)

    fillLight = new THREE.DirectionalLight()
    fillLight.position.set(5.4, 3.2, 4.6)
    rimLight = new THREE.DirectionalLight()
    rimLight.position.set(3.4, 5.5, -7.4)
    scene.add(fillLight, rimLight)

    const p = presetForTheme(currentTheme)
    shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial())
    shadowPlane.rotation.x = -Math.PI / 2
    shadowPlane.position.y = -0.002
    shadowPlane.receiveShadow = true
    shadowPlane.material.depthWrite = false
    scene.add(shadowPlane)

    sideMat = new THREE.MeshStandardMaterial({ color: p.cassetteSide, roughness: p.roughness, metalness: p.metalness })
    skirtMat = new THREE.MeshStandardMaterial({ color: p.cassetteSkirt, roughness: p.roughness + 0.08, metalness: p.metalness })
    distantMat = new THREE.MeshStandardMaterial({ roughness: p.roughness, metalness: p.metalness })
    bookGeo = new THREE.RoundedBoxGeometry(BOOK_WIDTH, BOOK_HEIGHT, BOOK_REFERENCE_THICK, 2, 0.012)
    distantGeo = new THREE.BoxGeometry(BOOK_WIDTH, BOOK_HEIGHT, BOOK_REFERENCE_THICK)
    stripGeo = new THREE.BoxGeometry(0.009, 1, 1)

    booksGroup = new THREE.Group()
    scene.add(booksGroup)

    texPool = createSpineTexturePool({
      THREE,
      getCoverUrl: (id) => window.solace?.getCoverUrl?.(id) ?? null,
      generateCoverImage,
      coverCap: DETAIL_BOOK_LIMIT,
      spineCap: DETAIL_BOOK_LIMIT,
      backCap: 1,
      maxAnisotropy: Math.min(8, renderer.capabilities?.getMaxAnisotropy?.() || 4),
      onTextureUpdated: () => { if (stageActive) wakeLoop() }
    })

    applyThemeToScene(currentTheme)
    return true
  }

  function onContextLost (e) {
    e.preventDefault()
    const wasActive = stageActive
    contextLostFallback = true
    if (wasActive) mode3d = false
    syncVisibility()
    if (wasActive) window.toast?.('3D 视图上下文已回收，已自动切回经典书脊')
  }

  function generateCoverImage (doc, signal) {
    if (!doc || signal.aborted) return null
    // 上游封面队列通过文档内同 ID 的 .doc-cover-img 回填生成结果。
    return new Promise((resolve) => {
      const img = document.createElement('img')
      img.className = 'doc-cover-img'
      img.dataset.docId = doc.id
      img.alt = ''
      img.hidden = true
      img.style.display = 'none'
      const finish = (image) => {
        clearTimeout(timeout)
        signal.removeEventListener('abort', cancel)
        img.onload = img.onerror = null
        img.remove()
        if (!image) img.removeAttribute('src')
        resolve(image)
      }
      const cancel = () => finish(null)
      const timeout = setTimeout(cancel, 15000)
      img.onload = () => finish(img)
      img.onerror = cancel
      signal.addEventListener('abort', cancel, { once: true })
      stage.appendChild(img)
      try {
        ensureCover({ ...doc, hasCover: false }, img)
      } catch (err) {
        console.warn('3D 书脊触发封面生成失败：', doc.id, err)
        cancel()
      }
    })
  }

  function applyThemeToScene (theme) {
    currentTheme = theme
    if (!scene) return
    const p = presetForTheme(theme)
    stage.style.background = p.bg
    scene.background = new THREE.Color(p.bg)
    scene.fog = new THREE.Fog(p.bg, p.fogNear, p.fogFar)
    hemiLight.color.setHex(p.hemiSky)
    hemiLight.groundColor.setHex(p.hemiGround)
    hemiLight.intensity = p.hemiIntensity
    keyLight.color.setHex(p.keyLight)
    keyLight.intensity = p.keyIntensity
    fillLight.color.setHex(p.fillLight)
    fillLight.intensity = p.fillIntensity
    rimLight.color.setHex(p.rimColor)
    rimLight.intensity = p.rimIntensity
    shadowPlane.material.color.set(p.shadowColor)
    shadowPlane.material.opacity = p.shadowOpacity
    sideMat.color.set(p.cassetteSide)
    sideMat.roughness = p.roughness
    sideMat.metalness = p.metalness
    skirtMat.color.set(p.cassetteSkirt)
    skirtMat.roughness = p.roughness + 0.08
    skirtMat.metalness = p.metalness
    distantMat.roughness = p.roughness
    distantMat.metalness = p.metalness
  }

  function removeBookDetail (entry) {
    entry.group.removeFromParent()
    for (const mat of entry.ownMats) {
      mat.map = null
      mat.dispose()
    }
    texPool.releaseBook(entry.item.id)
    bookEntries.delete(entry.item.id)
  }

  function clearBooks () {
    for (const entry of bookEntries.values()) removeBookDetail(entry)
    distantBooks?.removeFromParent()
    distantBooks?.dispose()
    distantBooks = null
    itemsByIndex = []
    detailKey = null
    plaqueId = null
    bookWaves.clear()
  }

  function releaseRenderer () {
    if (!renderer) return
    clearBooks()
    extractions.clear()
    columnSwitches = []
    elevatedId = null
    inspection = null
    spin.angle = spin.vel = 0
    texPool?.disposeAll()
    texPool = null
    for (const resource of [bookGeo, distantGeo, stripGeo, shadowPlane?.geometry, shadowPlane?.material,
      sideMat, skirtMat, distantMat, keyLight?.shadow]) {
      resource?.dispose()
    }
    scene?.clear()
    renderer.dispose()
    renderer = scene = camera = null
    hemiLight = keyLight = fillLight = rimLight = null
    shadowPlane = booksGroup = null
    bookGeo = distantGeo = stripGeo = sideMat = skirtMat = distantMat = null
    canvas.width = canvas.height = 1
    stageW = stageH = 0
    matrixDirty = true
  }

  function setDistantBookVisible (item, visible) {
    const scale = visible ? 1 : 0
    const wave = bookWaves.get(item.id)
    bookMatrix.makeScale(scale, scale, scale * item.thickness / BOOK_REFERENCE_THICK)
    bookMatrix.setPosition(item.x, BOOK_HEIGHT / 2 + (wave?.lift || 0), item.z + (wave?.depth || 0))
    distantBooks.setMatrixAt(item.globalIndex, bookMatrix)
    distantBooks.instanceMatrix.addUpdateRange(item.globalIndex * 16, 16)
  }

  function rebuildDistantBooks () {
    itemsByIndex = [...layout.itemsById.values()]
    distantBooks = new THREE.InstancedMesh(distantGeo, distantMat, itemsByIndex.length)
    distantBooks.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    distantBooks.receiveShadow = true
    distantBooks.castShadow = true
    const color = new THREE.Color()
    const tint = new THREE.Color()
    const base = presetForTheme(currentTheme).cassetteBody
    for (const item of itemsByIndex) {
      setDistantBookVisible(item, true)
      distantBooks.setColorAt(item.globalIndex, color.set(base).lerp(tint.set(item.color), 0.10))
    }
    distantBooks.instanceMatrix.clearUpdateRanges()
    distantBooks.instanceMatrix.needsUpdate = true
    distantBooks.computeBoundingSphere()
    distantBooks.boundingSphere.radius += 0.8 // 纳入远景波峰及纵深滑移
    booksGroup.add(distantBooks)
    const farZ = layout.columns.reduce((maxZ, col) => Math.max(maxZ, col.items.at(-1).z), 0)
    shadowPlane.position.z = farZ / 2
    shadowPlane.scale.set(Math.max(90, layout.columns.length * COL_PITCH + 64), farZ + 90, 1)
  }

  function addBookDetail (item) {
    const p = presetForTheme(currentTheme)
    const col = layout.columns[item.colIndex]
    const catName = categoryNames.get(item.doc?.categoryId) || col.name
    const topMat = new THREE.MeshStandardMaterial({
      map: texPool.getTopSpineTexture(item, currentTheme),
      roughness: p.roughness - 0.08,
      metalness: p.metalness * 0.6
    })
    const frontMat = new THREE.MeshStandardMaterial({
      map: texPool.getFrontCoverTexture(item, catName, currentTheme),
      roughness: p.roughness - 0.05,
      metalness: 0.04
    })
    const backMat = new THREE.MeshStandardMaterial({
      color: p.cassetteBody,
      roughness: p.roughness,
      metalness: p.metalness
    })
    // 圆角盒继承 BoxGeometry 的 UV 与材质顺序：+X, -X, 顶, 底, 正, 背
    const body = new THREE.Mesh(bookGeo, [sideMat, sideMat, topMat, skirtMat, frontMat, backMat])
    body.scale.z = item.thickness / BOOK_REFERENCE_THICK
    body.castShadow = true
    body.receiveShadow = true
    body.userData.docId = item.id

    const stripColor = item.progressPct >= 100 ? p.done : (item.progressPct > 0 ? p.accent : item.color)
    const stripMat = new THREE.MeshStandardMaterial({
      color: stripColor,
      emissive: stripColor,
      emissiveIntensity: item.progressPct > 0 ? p.emissiveBoost : 0.025,
      roughness: 0.42,
      metalness: 0.1
    })
    const stripH = item.progressPct > 0
      ? Math.max(0.15, (BOOK_HEIGHT - 0.24) * (item.progressPct / 100))
      : BOOK_HEIGHT * 0.115
    const strip = new THREE.Mesh(stripGeo, stripMat)
    strip.scale.set(1, stripH, item.thickness * 0.30)
    strip.position.set(-BOOK_WIDTH / 2 + 0.003, -BOOK_HEIGHT / 2 + 0.085 + stripH / 2, 0)

    const group = new THREE.Group()
    group.position.set(item.x, BOOK_HEIGHT / 2, item.z)
    group.add(body, strip)
    booksGroup.add(group)
    bookEntries.set(item.id, {
      item, catName, group, body, backMat,
      ownMats: [topMat, frontMat, backMat, stripMat]
    })
  }

  function syncDetailWindow () {
    if (!distantBooks) return
    const col = clamp(Math.round((camTarget.x - layout.columns[0].x) / COL_PITCH), 0, layout.columns.length - 1)
    const row = Math.max(0, Math.round(camTarget.z / BOOK_PITCH))
    const currentId = focusedItem()?.id
    const returningIds = [...extractions.keys()]
    const key = JSON.stringify([col, row, currentId, elevatedId, returningIds])
    if (key === detailKey) return
    detailKey = key
    const detailItems = selectDetailedBooks(layout, col, row, DETAIL_BOOK_LIMIT, [elevatedId, currentId, ...returningIds])
    const wanted = new Set(detailItems.map(item => item.id))
    let changed = false
    for (const entry of bookEntries.values()) {
      if (wanted.has(entry.item.id)) continue
      setDistantBookVisible(entry.item, true)
      removeBookDetail(entry)
      changed = true
    }
    for (const item of detailItems) {
      if (bookEntries.has(item.id)) continue
      addBookDetail(item)
      setDistantBookVisible(item, false)
      changed = true
    }
    if (changed) distantBooks.instanceMatrix.needsUpdate = true
  }

  function rebuildMatrix () {
    if (!lastSpinePayload) return
    clearWheelTimer(false)
    recentElevateTap = null
    const hadSceneBooks = !!distantBooks
    const previousItem = focusedItem()
    const prevColKey = layout.columns[activeCol]?.key

    clearBooks()
    columnSwitches = []
    swipe = null

    const { categories, res } = lastSpinePayload
    layout = layoutArchiveMatrix(res, categories, currentTheme)
    overview = overviewPosition(layout.columns)
    categoryNames = new Map(categories.map(c => [c.id, c.name]))
    matrixDirty = false

    if (!layout.columns.length) {
      activeCol = 0
      focus.count = 0
      focus.current = focus.rawFocus = focus.snapTarget = focus.velocity = 0
      elevatedId = null
      inspection = null
      extractions.clear()
      centeredOverview = true
      updateHud()
      return
    }

    const survivingItem = layout.itemsById.get(previousItem?.id)
    const survivingCol = prevColKey == null ? -1 : layout.columns.findIndex(c => c.key === prevColKey)
    if (!survivingItem && survivingCol < 0) centeredOverview = true
    activeCol = centeredOverview ? overview.colIndex : (survivingItem?.colIndex ?? survivingCol)
    const curItems = layout.columns[activeCol].items
    const keptRow = survivingItem?.colIndex === activeCol ? survivingItem.rowIndex : undefined
    const nextRow = keptRow ?? (centeredOverview ? overview.rowIndex : previousItem?.rowIndex ?? 0)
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
      spin.angle = 0
      spin.vel = 0
    }

    rebuildDistantBooks()

    if (!userOrbited) Object.assign(targetOrbit, defaultOrbitForViewport())
    if (!hadSceneBooks) {
      Object.assign(camTarget, browseTarget(), { vx: 0, vy: 0, vz: 0 })
      Object.assign(orbit, targetOrbit, { vTheta: 0, vPhi: 0, vRadius: 0 })
    }
    syncDetailWindow()
    if (elevatedId) ensureBackPlaque(elevatedId)
    updateHud()
    wakeLoop()
  }

  function ensureBackPlaque (docId) {
    const entry = bookEntries.get(docId)
    if (!entry || entry.backMat.map) return
    releaseBackPlaque()
    const backTex = texPool.getBackPlaqueTexture(entry.item, entry.catName, currentTheme)
    entry.backMat.map = backTex
    entry.backMat.color.set('#ffffff')
    entry.backMat.needsUpdate = true
    plaqueId = docId
    texPool.requestMissingCover(docId)
  }

  function releaseBackPlaque () {
    if (!plaqueId) return
    const entry = bookEntries.get(plaqueId)
    if (entry) {
      entry.backMat.map = null
      entry.backMat.color.set(presetForTheme(currentTheme).cassetteBody)
      entry.backMat.needsUpdate = true
      texPool.releasePlaque(plaqueId)
    }
    plaqueId = null
  }

  function clearElevation () {
    recentElevateTap = null
    if (!elevatedId) return false
    const extraction = extractions.get(elevatedId)
    const spinFraction = inspectionMotion(extraction.amount, 1).spin
    extraction.returnSpin = spinFraction ? shortestAngleDelta(0, extraction.pose.spin) / spinFraction : 0
    extraction.closing = true
    elevatedId = null
    spin.angle = 0
    spin.vel = 0
    return true
  }

  /* ---- 辅助动作 ---- */
  function findDocCard (docId) {
    return grid.querySelector(`.doc-card[data-id="${CSS.escape(docId)}"]`)
  }

  function hitPageFor (doc, cardEl) {
    const direct = Number(cardEl?.dataset?.hit) || 0
    if (direct) return direct
    const kw = lastSpinePayload?.keyword || ''
    if (!kw || !doc) return 0
    if (normText(doc.title).includes(kw) || normText(doc.fileName).includes(kw)) return 0
    return textHit(doc.id, kw) || 0
  }

  function openDocInApp (docId) {
    if (!docId) return
    const action = findDocCard(docId)?.querySelector('[data-action="preview-doc"]')
    if (!action) {
      window.toast?.('书目已变化，请重试')
      return
    }
    try {
      window.__docInfoBypass = true
      action.click()
    } finally {
      window.__docInfoBypass = false
    }
  }

  function focusedItem () {
    const items = layout.columns[activeCol]?.items
    if (!items?.length) return null
    const index = focus.dragging ? focus.current : focus.snapTarget
    return items[clamp(Math.round(index), 0, items.length - 1)]
  }

  function browseTarget () {
    return {
      x: (centeredOverview ? overview.x : (layout.columns[activeCol]?.x || 0)) + colParallax.value,
      y: BROWSE_TARGET_Y,
      z: focus.current * BOOK_PITCH
    }
  }

  function refreshInspectionFrame () {
    const width = stageW || 1000
    const height = stageH || 650
    const compact = width < 600 || width < height * 1.06
    stage.classList.toggle('is-compact-inspect', compact)
    const edge = compact ? 18 : 32
    const top = Math.min(68, height * 0.19)
    const bottom = compact ? height - inspectEl.offsetHeight - 28 : height - Math.min(90, height * 0.16)
    inspectFrame = {
      width, height, left: edge, top,
      right: compact ? width - edge : Math.max(width * 0.43, width - inspectEl.offsetWidth - 54),
      bottom: Math.max(top + 40, bottom)
    }
  }

  function inspectOrbitTarget () {
    return inspection?.manualOrbit || inspectionOrbit(inspectFrame)
  }

  function clearWheelTimer (settle = false) {
    if (!wheelTimer) return
    clearTimeout(wheelTimer)
    wheelTimer = 0
    if (settle) settleWheelFocus(focus)
  }

  function stepBook (delta) {
    clearWheelTimer(false)
    const inspected = elevatedId ? layout.itemsById.get(elevatedId) : null
    const item = inspected || focusedItem()
    if (!item) return
    const col = layout.columns[item.colIndex]
    if (!col?.items.length) return
    const index = clamp(item.rowIndex + delta, 0, col.items.length - 1)
    if (index === item.rowIndex) return
    if (inspected && inspected.colIndex !== activeCol) {
      centeredOverview = false
      activeCol = inspected.colIndex
      focus.count = col.items.length
      focus.current = inspected.rowIndex
    }
    clearElevation()
    focus.snapTarget = focus.rawFocus = index
    focus.velocity = 0
    updateHud()
    wakeLoop()
  }

  function selectColumn (colIdx, playSound = true) {
    clearWheelTimer(false)
    if (!layout.columns.length) return
    const next = clamp(colIdx, 0, layout.columns.length - 1)
    if (next === activeCol) {
      if (elevatedId) lowerBook()
      return
    }
    const from = activeCol
    const prevRow = Math.round(focus.current)
    clearElevation()
    centeredOverview = false
    activeCol = next
    const items = layout.columns[activeCol].items
    focus.count = items.length
    const nearRow = clamp(prevRow, 0, items.length - 1)
    focus.snapTarget = nearRow
    focus.rawFocus = nearRow
    focus.velocity = 0
    lastTickRow = nearRow
    if (!isReducedMotion()) {
      const sweep = swipe?.from === from && swipe.to === next
        ? swipe
        : { from, to: next, fromRow: prevRow, toRow: nearRow, age: 0 }
      columnSwitches.push(sweep)
      if (columnSwitches.length > 5) columnSwitches.shift()
    }
    swipe = null
    if (playSound) playSfx('major')
    updateHud()
    wakeLoop()
  }

  function elevateBook (docId) {
    const item = layout.itemsById.get(docId)
    if (!item || docId === elevatedId) return
    clearElevation()
    const previous = extractions.get(docId)
    const entryOrbit = { theta: orbit.theta, phi: orbit.phi, radius: orbit.radius }
    const entryTarget = { x: camTarget.x, y: camTarget.y, z: camTarget.z }
    inspection = {
      item, entryOrbit, entryTarget,
      amount: previous?.amount || 0,
      pose: previous?.pose || inspectionMotion(0),
      closing: false,
      manualOrbit: previous?.manualOrbit || null,
      returnSpin: 0
    }
    extractions.set(docId, inspection)
    spin.angle = previous?.returnSpin || 0
    elevatedId = docId
    syncDetailWindow()
    ensureBackPlaque(docId)
    playSfx('chapter')
    updateHud()
    wakeLoop()
  }

  function lowerBook () {
    if (!clearElevation()) return false
    updateHud()
    wakeLoop()
    return true
  }

  function resetCameraView () {
    if (elevatedId && inspection) {
      inspection.manualOrbit = null
      spin.angle = spin.vel = 0
      updateResetBtn()
      wakeLoop()
      return
    }
    userOrbited = false
    const def = defaultOrbitForViewport()
    Object.assign(targetOrbit, def)
    orbitDrag.active = false
    orbit.vTheta = 0
    orbit.vPhi = 0
    orbit.vRadius = 0
    updateResetBtn()
    wakeLoop()
  }

  /* ---- HUD 刷新 ---- */
  function updateResetBtn () {
    const deviated = elevatedId && inspection
      ? isOrbitDeviated(inspection.manualOrbit, inspectionOrbit(inspectFrame))
      : isOrbitDeviated(targetOrbit, defaultOrbitForViewport())
    resetBtn.hidden = !deviated
  }

  function updateHud () {
    const cols = layout.columns
    const totalBooks = layout.itemsById.size
    summaryEl.textContent = `${totalBooks} 本 · ${cols.length} 列`
    if (!cols.length) {
      catLabelEl.textContent = ''
      idxEl.textContent = '00'
      totalEl.textContent = '/ 00'
      railEl.innerHTML = ''
      delete railEl.dataset.sig
      currentEl.textContent = ''
      inspectEl.hidden = true
      stage.classList.remove('is-inspecting')
      updateResetBtn()
      return
    }
    const inspectedItem = elevatedId ? layout.itemsById.get(elevatedId) : null
    const displayColIndex = inspectedItem ? inspectedItem.colIndex : activeCol
    const col = cols[displayColIndex] || cols[0]
    const item = inspectedItem || focusedItem()
    if (!item) return
    const curRow = item.rowIndex
    catLabelEl.textContent = col.name
    idxEl.textContent = String(curRow + 1).padStart(2, '0')
    totalEl.textContent = `/ ${String(col.items.length).padStart(2, '0')}`
    const status = `${col.name}，第 ${curRow + 1} 本，共 ${col.items.length} 本，${item.doc?.title || '未命名'}`
    if (currentEl.textContent !== status) currentEl.textContent = status
    navEl.querySelector('[data-step="-1"]').setAttribute('aria-disabled', String(curRow === 0))
    navEl.querySelector('[data-step="1"]').setAttribute('aria-disabled', String(curRow === col.items.length - 1))

    // 分类列快速切换点
    const sig = cols.map((c, i) => `${i}:${c.key}:${c.name}:${c.color}:${c.items.length}`).join('|')
    if (railEl.dataset.sig !== sig) {
      railEl.dataset.sig = sig
      railEl.innerHTML = ''
      if (cols.length > 1) {
        cols.forEach((c, i) => {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'spine-3d-rail-btn'
          btn.dataset.col = String(i)
          const dot = document.createElement('i')
          dot.className = 'spine-3d-rail-dot'
          dot.style.background = c.color
          const label = document.createElement('span')
          label.textContent = c.name
          btn.appendChild(dot)
          btn.appendChild(label)
          btn.addEventListener('click', () => selectColumn(i, true))
          railEl.appendChild(btn)
        })
      }
    }
    railEl.querySelectorAll('.spine-3d-rail-btn').forEach((b, i) => {
      b.classList.toggle('is-active', i === displayColIndex)
      b.setAttribute('aria-pressed', String(i === displayColIndex))
    })

    // 抬升检视卡片
    const elEntry = elevatedId ? bookEntries.get(elevatedId) : null
    if (!elEntry) {
      inspectEl.hidden = true
      stage.classList.remove('is-inspecting')
    } else {
      const it = elEntry.item
      const cardEl = findDocCard(it.id)
      const hitPage = hitPageFor(it.doc, cardEl)
      const pr = it.doc?.progress
      const sizeStr = fmtBytes(it.doc?.size)
      inspectCodeEl.textContent = `${elEntry.catName} · ${it.indexLabel}`
      inspectTitleEl.textContent = it.doc?.title || '未命名'
      inspectFillEl.style.width = `${it.progressPct}%`
      inspectFillEl.dataset.done = it.progressPct >= 100 ? '1' : '0'
      const parts = []
      if (hitPage) parts.push(`全文命中 P.${hitPage}`)
      else if (it.progressPct >= 100) parts.push('已读完')
      else if (pr?.totalPages) parts.push(`读到 ${pr.page}/${pr.totalPages} 页（${it.progressPct}%）`)
      else parts.push('尚未开始')
      if (sizeStr) parts.push(sizeStr)
      inspectMetaEl.textContent = parts.join(' · ')
      openBtn.textContent = hitPage ? `打开 · 第 ${hitPage} 页 →` : '打开阅读 →'
      inspectEl.hidden = false
      stage.classList.add('is-inspecting')
      refreshInspectionFrame()
    }
    updateResetBtn()
  }

  /* ---- 射线拾取 ---- */
  function hitTestBook (clientX, clientY) {
    if (!camera || !distantBooks) return null
    const rect = canvas.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return null
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1
    raycaster.setFromCamera(ndc, camera)
    const bodies = Array.from(bookEntries.values(), entry => entry.body)
    const hits = raycaster.intersectObjects([...bodies, distantBooks], false)
    for (const hit of hits) {
      if (hit.object !== distantBooks) return hit.object.userData.docId
      const id = itemsByIndex[hit.instanceId]?.id
      if (id && !bookEntries.has(id)) return id
    }
    return null
  }

  /* ---- 单/双指手势绑定 ---- */
  const gestures = createGestureController({
    getOrbitRadius: () => elevatedId ? inspectOrbitTarget().radius : targetOrbit.radius,
    onTap: (x, y, t) => {
      const res = resolveTapTarget({
        hitId: hitTestBook(x, y),
        elevatedId,
        x,
        y,
        t,
        recentTap: recentElevateTap
      })
      if (res.action === 'open') {
        recentElevateTap = null
        openDocInApp(res.docId)
      } else if (res.action === 'elevate') {
        elevateBook(res.docId)
        // elevateBook 内部 clearElevation 会清零 recentElevateTap，必须在之后记录
        recentElevateTap = elevatedId === res.docId ? res.recentTap : null
      } else {
        recentElevateTap = null
        lowerBook()
      }
    },
    onQueueStart: (t) => {
      clearWheelTimer(false)
      if (elevatedId) lowerBook()
      dragStartFocus = focus.current
      focus.dragging = true
      focus.rawFocus = dragStartFocus
      focusVel.reset()
      focusVel.push(dragStartFocus, t)
      wakeLoop()
    },
    onQueueMove: (dxTotal, dyTotal, t) => {
      const d = projectScreenDeltaToWorld(dxTotal, dyTotal, orbit, stageH, CAMERA_FOV_DEG)
      const nextRaw = dragStartFocus + d.deltaFocus
      focus.rawFocus = nextRaw
      focusVel.push(rubberBand(nextRaw, 0, Math.max(0, focus.count - 1), 1.5, 0.42), t)
      wakeLoop()
    },
    onQueueEnd: (t, cancelled) => {
      focus.dragging = false
      const reduced = isReducedMotion()
      const v = cancelled || reduced ? 0 : focusVel.velocity(t)
      const anchor = !cancelled && reduced ? focus.rawFocus : focus.current
      focus.velocity = v
      focus.snapTarget = projectSnapTarget(anchor, v, focus.count, 5.2)
      updateHud()
      wakeLoop()
    },
    onColSwipeStart: () => {
      colParallax.target = 0
      swipe = null
      wakeLoop()
    },
    onColSwipeMove: (distance) => {
      colParallax.target = clamp(-distance * 0.0028, -0.58, 0.58)
      const to = activeCol - Math.sign(distance)
      const col = layout.columns[to]
      const fromRow = Math.round(focus.current)
      swipe = to !== activeCol && col?.items.length
        ? {
            from: activeCol, to, fromRow,
            toRow: clamp(fromRow, 0, col.items.length - 1),
            age: COLUMN_WAVE_DURATION * 0.42 * clamp(Math.abs(distance) / 108, 0, 1)
          }
        : null
      wakeLoop()
    },
    onColSwipeEnd: (distance, velocity, cancelled) => {
      colParallax.target = 0
      if (!cancelled && layout.columns.length > 1) {
        if (Math.abs(distance) >= 36 || Math.abs(velocity) > 320) {
          selectColumn(activeCol - Math.sign(distance))
        }
      }
      swipe = null
      wakeLoop()
    },
    onBookSpinStart: () => {
      spin.dragging = true
      spin.vel = 0
      spinVel.reset()
      wakeLoop()
    },
    onBookSpinMove: (dxStep, t) => {
      spin.angle += dxStep * 0.012
      spinVel.push(spin.angle, t)
      wakeLoop()
    },
    onBookSpinEnd: (cancelled) => {
      spin.dragging = false
      spin.vel = cancelled || isReducedMotion() ? 0 : clamp(spinVel.velocity(), -14, 14)
      wakeLoop()
    },
    onBookDismiss: () => {
      lowerBook()
    },
    onOrbitStart: () => {
      orbitDrag.active = true
      if (elevatedId && inspection) {
        inspection.manualOrbit ??= inspectionOrbit(inspectFrame)
        orbitDrag.target = inspection.manualOrbit
      } else {
        orbitDrag.target = targetOrbit
      }
      orbitDrag.velTheta.reset()
      orbitDrag.velPhi.reset()
      orbit.vTheta = 0
      orbit.vPhi = 0
      orbit.vRadius = 0
      wakeLoop()
    },
    onOrbitMove: ({ dMidX, dMidY, radius, t }) => {
      const view = orbitDrag.target
      if (!view) return
      if (view === targetOrbit) userOrbited = true
      const maxPhi = view === targetOrbit ? PHI_MAX : INSPECT_PHI_MAX
      view.theta -= dMidX * 0.0072
      view.phi = rubberBand(view.phi - dMidY * 0.0062, PHI_MIN, maxPhi, 0.10, 0.5)
      view.radius = radius
      orbitDrag.velTheta.push(view.theta, t)
      orbitDrag.velPhi.push(view.phi, t)
      updateResetBtn()
      wakeLoop()
    },
    onOrbitEnd: (cancelled) => {
      const view = orbitDrag.target
      orbitDrag.active = false
      orbitDrag.target = null
      if (!view) return
      const drift = !cancelled && !isReducedMotion()
      const vt = drift ? clamp(orbitDrag.velTheta.velocity(), -4.5, 4.5) : 0
      const vp = drift ? clamp(orbitDrag.velPhi.velocity(), -3.0, 3.0) : 0
      const maxPhi = view === targetOrbit ? PHI_MAX : INSPECT_PHI_MAX
      Object.assign(view, clampOrbitState({
        theta: view.theta + vt * 0.08,
        phi: view.phi + vp * 0.06,
        radius: view.radius
      }, maxPhi))
      updateResetBtn()
      wakeLoop()
    }
  })

  canvas.addEventListener('pointerdown', (e) => {
    if (!stageActive || isOccluded()) return
    e.preventDefault()
    try { canvas.setPointerCapture?.(e.pointerId) } catch { /* ignore */ }
    const hitId = gestures.pointerCount() === 0 ? hitTestBook(e.clientX, e.clientY) : null
    gestures.down(e, {
      onElevated: !!(elevatedId && hitId === elevatedId),
      axes: screenAxesForOrbit(orbit)
    })
  })
  canvas.addEventListener('pointermove', (e) => {
    if (!stageActive || !gestures.pointerCount()) return
    e.preventDefault()
    gestures.move(e)
  })
  const onPtrUp = (e) => {
    if (!gestures.pointerCount()) return
    gestures.up(e)
  }
  const onPtrCancel = (e) => {
    if (!gestures.pointerCount()) return
    gestures.cancel(e)
  }
  canvas.addEventListener('pointerup', onPtrUp)
  canvas.addEventListener('pointercancel', onPtrCancel)
  canvas.addEventListener('lostpointercapture', onPtrCancel)
  window.addEventListener('pointerup', onPtrUp)
  window.addEventListener('pointercancel', onPtrCancel)

  // 外接鼠标/触控板滚轮支持
  canvas.addEventListener('wheel', (e) => {
    if (!stageActive || isOccluded() || !layout.columns.length) return
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) {
      if (elevatedId && inspection) {
        inspection.manualOrbit ??= inspectionOrbit(inspectFrame)
        const view = inspection.manualOrbit
        view.radius = clamp(view.radius * (1 + e.deltaY * 0.0014), RADIUS_MIN, RADIUS_MAX)
      } else {
        userOrbited = true
        targetOrbit.radius = clamp(targetOrbit.radius * (1 + e.deltaY * 0.0014), RADIUS_MIN, RADIUS_MAX)
      }
      updateResetBtn()
    } else {
      if (elevatedId) lowerBook()
      applyWheelDelta(focus, e.deltaX, e.deltaY, e.deltaMode, !!wheelTimer)
      clearTimeout(wheelTimer)
      wheelTimer = setTimeout(() => {
        wheelTimer = 0
        settleWheelFocus(focus)
        updateHud()
        wakeLoop()
      }, 110)
    }
    wakeLoop()
  }, { passive: false })

  /* ---- 按钮事件 ---- */
  resetBtn.addEventListener('click', resetCameraView)
  modeBtn.addEventListener('click', () => {
    mode3d = false
    writeModePref(false)
    syncVisibility()
  })
  restoreBtn.addEventListener('click', () => {
    mode3d = true
    writeModePref(true)
    syncVisibility()
    if (stageActive) canvas.focus({ preventScroll: true })
  })
  openBtn.addEventListener('click', () => openDocInApp(elevatedId))
  closeBtn.addEventListener('click', () => {
    if (lowerBook()) canvas.focus({ preventScroll: true })
  })
  infoBtn.addEventListener('click', () => {
    if (!elevatedId) return
    const item = layout.itemsById.get(elevatedId)
    const hitPage = item ? hitPageFor(item.doc, findDocCard(elevatedId)) : 0
    openDocInfo(elevatedId, null, { hitPage })
  })
  navEl.addEventListener('click', (e) => {
    const button = e.target.closest('button')
    if (!button || isOccluded() || !stageActive) return
    const activeId = elevatedId || focusedItem()?.id
    if (button.dataset.step) stepBook(Number(button.dataset.step))
    else if (button.hasAttribute('data-inspect')) elevateBook(activeId)
    else openDocInApp(activeId)
  })
  canvas.addEventListener('keydown', (e) => {
    if (!stageActive || isOccluded() || e.altKey || e.ctrlKey || e.metaKey) return
    const baseCol = (elevatedId && layout.itemsById.get(elevatedId)?.colIndex) ?? activeCol
    switch (e.key) {
      case 'ArrowLeft': selectColumn(baseCol - 1); break
      case 'ArrowRight': selectColumn(baseCol + 1); break
      case 'ArrowUp': stepBook(-1); break
      case 'ArrowDown': stepBook(1); break
      case 'Enter':
        if (e.repeat) break
        if (elevatedId) openDocInApp(elevatedId)
        else elevateBook(focusedItem()?.id)
        break
      default: return
    }
    e.preventDefault()
  })

  /* ---- 按需渲染循环 ---- */
  function isOccluded () {
    if (document.hidden) return true
    if (previewOverlay && !previewOverlay.hidden) return true
    if (document.querySelector('dialog[open]')) return true
    return false
  }

  function stopLoop () {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    lastFrameMs = 0
  }

  function pauseInteraction () {
    gestures.reset()
    recentElevateTap = null
    spin.vel = 0
    clearWheelTimer(true)
    stopLoop()
  }

  function syncOcclusion () {
    if (isOccluded()) pauseInteraction()
    else syncVisibility()
  }

  function wakeLoop () {
    if (!stageActive || isOccluded() || !renderer || rafId) return
    lastFrameMs = performance.now()
    rafId = requestAnimationFrame(tick)
  }

  function tick (now) {
    rafId = 0
    if (!stageActive || isOccluded() || !renderer) return
    try {
      if (renderFrame(now)) rafId = requestAnimationFrame(tick)
    } catch (error) {
      webglAvailable = false
      syncVisibility()
      console.warn('3D 书脊绘制失败', error)
    }
  }

  function advanceExtractions (dt, reduced) {
    let moving = false
    for (const [id, extraction] of extractions) {
      const { closing } = extraction
      const goal = closing ? 0 : 1
      const delta = closing ? -dt / RETURN_DURATION : dt / INSPECT_DURATION
      // 连续点选相邻两本时，先让前一本沿原槽对齐，再开始抽新书。
      const waiting = !reduced && !closing && [...extractions.values()].some(other =>
        other.closing && (other.pose.forward > 0 || other.pose.spin !== 0) &&
        other.item.colIndex === extraction.item.colIndex &&
        Math.abs(other.item.z - extraction.item.z) < BOOK_WIDTH / 2 + 0.38)
      if (!waiting) extraction.amount = reduced ? goal : clamp(extraction.amount + delta, 0, 1)
      extraction.pose = inspectionMotion(extraction.amount, closing ? extraction.returnSpin : spin.angle)
      if (extraction.amount !== goal) moving = true
      if (closing && extraction.amount === 0) {
        if (plaqueId === id) releaseBackPlaque()
        extractions.delete(id)
        if (inspection === extraction) inspection = null
      }
    }
    return moving
  }

  function cameraGoal () {
    const browse = browseTarget()
    if (!inspection) return { view: targetOrbit, anchor: browse }

    const { item, pose, closing, entryOrbit, entryTarget } = inspection
    const fromView = closing ? targetOrbit : entryOrbit
    const fromTarget = closing ? browse : entryTarget
    const shotView = inspectOrbitTarget()
    const shotTarget = inspectionTarget(item, pose, shotView, inspectFrame)
    return {
      view: {
        theta: fromView.theta + shortestAngleDelta(fromView.theta, shotView.theta) * pose.turn,
        phi: mix(fromView.phi, shotView.phi, pose.turn),
        radius: mix(fromView.radius, shotView.radius, pose.dolly)
      },
      anchor: {
        x: mix(fromTarget.x, shotTarget.x, pose.follow),
        y: mix(fromTarget.y, shotTarget.y, pose.follow),
        z: mix(fromTarget.z, shotTarget.z, pose.follow)
      }
    }
  }

  function advanceBookWaves (dt, reduced) {
    for (const wave of columnSwitches) wave.age += dt
    columnSwitches = reduced ? [] : columnSwitches.filter(wave => wave.age < COLUMN_WAVE_DURATION)
    const targets = computeBookWaveTargets(layout.columns, {
      activeCol, focusIndex: focus.current, scrollSpeed: focus.velocity,
      elevated: layout.itemsById.get(elevatedId), switches: columnSwitches, swipe, reducedMotion: reduced
    })
    for (const id of targets.keys()) {
      if (!bookWaves.has(id)) bookWaves.set(id, { lift: 0, liftVelocity: 0, depth: 0, depthVelocity: 0 })
    }

    let moving = columnSwitches.length > 0
    let distantChanged = false
    for (const [id, state] of bookWaves) {
      const goal = targets.get(id)
      const lift = reduced
        ? { value: goal?.lift || 0, velocity: 0, settled: true }
        : stepSpring(state.lift, state.liftVelocity, goal?.lift || 0, 20, dt, 0.0011)
      const depth = reduced
        ? { value: goal?.depth || 0, velocity: 0, settled: true }
        : stepSpring(state.depth, state.depthVelocity, goal?.depth || 0, 24, dt, 0.0007)
      const changed = lift.value !== state.lift || depth.value !== state.depth
      state.lift = lift.value
      state.liftVelocity = lift.velocity
      state.depth = depth.value
      state.depthVelocity = depth.velocity
      if (!lift.settled || !depth.settled) moving = true
      if (changed && distantBooks && !bookEntries.has(id)) {
        setDistantBookVisible(layout.itemsById.get(id), true)
        distantChanged = true
      }
      if (lift.settled && depth.settled && !goal) bookWaves.delete(id)
    }
    if (distantChanged) distantBooks.instanceMatrix.needsUpdate = true

    for (const entry of bookEntries.values()) {
      const wave = bookWaves.get(entry.item.id)
      const pose = extractions.get(entry.item.id)?.pose
      entry.group.position.y = BOOK_HEIGHT / 2 + Math.max(wave?.lift || 0, pose?.lift || 0)
      entry.group.position.z = entry.item.z + (wave?.depth || 0) + (pose?.forward || 0)
      entry.group.rotation.y = pose?.spin || 0
    }
    return moving
  }

  function renderFrame (now) {
    const dt = clamp((now - lastFrameMs) / 1000, 0.001, 0.05)
    lastFrameMs = now
    const reduced = isReducedMotion()
    let busy = false

    // 1. 焦点滑动物理
    if (!stepFocusPhysics(focus, dt, reduced)) busy = true
    if (focus.dragging) busy = true

    const roundedRow = clamp(Math.round(focus.current), 0, Math.max(0, focus.count - 1))
    if (roundedRow !== lastTickRow && focus.count > 0) {
      lastTickRow = roundedRow
      if (focus.dragging || Math.abs(focus.velocity) > 0.35) playSfx('tick')
      if (!elevatedId && idxEl.textContent !== String(roundedRow + 1).padStart(2, '0')) {
        idxEl.textContent = String(roundedRow + 1).padStart(2, '0')
      }
    }

    // 2. 列视差弹性回位
    if (reduced) {
      colParallax.value = colParallax.target
      colParallax.vel = 0
    } else {
      const cp = stepSpring(colParallax.value, colParallax.vel, colParallax.target, 16, dt, 0.001)
      colParallax.value = cp.value
      colParallax.vel = cp.velocity
      if (!cp.settled) busy = true
    }

    // 3. 旋书惯性阻尼
    if (elevatedId) {
      if (spin.dragging) {
        busy = true
      } else if (Math.abs(spin.vel) > 0.02) {
        spin.angle += spin.vel * dt
        spin.vel *= Math.exp(-5.0 * dt)
        busy = true
      } else {
        spin.vel = 0
      }
    }

    // 4. 抽出与放回沿可逆路径，镜头先转正再拉近。
    if (advanceExtractions(dt, reduced)) busy = true
    const { view, anchor } = cameraGoal()
    if (reduced) {
      Object.assign(orbit, view)
      orbit.vTheta = orbit.vPhi = orbit.vRadius = 0
    } else {
      const omega = orbitDrag.active || inspection ? 25 : 11.5
      const rT = stepAngleSpring(orbit.theta, orbit.vTheta, view.theta, omega, dt)
      const rP = stepSpring(orbit.phi, orbit.vPhi, view.phi, omega, dt)
      const rR = stepSpring(orbit.radius, orbit.vRadius, view.radius, omega, dt, 0.0015)
      orbit.theta = rT.value; orbit.vTheta = rT.velocity
      orbit.phi = rP.value; orbit.vPhi = rP.velocity
      orbit.radius = rR.value; orbit.vRadius = rR.velocity
      if (!rT.settled || !rP.settled || !rR.settled || orbitDrag.active) busy = true
    }

    if (reduced) {
      Object.assign(camTarget, anchor, { vx: 0, vy: 0, vz: 0 })
    } else {
      const omega = inspection ? 23 : 11.5
      const tx = stepSpring(camTarget.x, camTarget.vx, anchor.x, omega, dt, 0.001)
      const ty = stepSpring(camTarget.y, camTarget.vy, anchor.y, omega, dt, 0.001)
      const tz = stepSpring(camTarget.z, camTarget.vz, anchor.z, omega, dt, 0.001)
      camTarget.x = tx.value; camTarget.vx = tx.velocity
      camTarget.y = ty.value; camTarget.vy = ty.velocity
      camTarget.z = tz.value; camTarget.vz = tz.velocity
      if (!tx.settled || !ty.settled || !tz.settled) busy = true
    }

    const camPose = computeOrbitCamera(orbit, camTarget)
    camera.position.set(camPose.position.x, camPose.position.y, camPose.position.z)
    camera.lookAt(camPose.target.x, camPose.target.y, camPose.target.z)

    // 灯光方向固定，阴影取景范围随焦点平移。
    keyLight.position.set(camTarget.x - 4.6, 8.5, camTarget.z + 6.1)
    keyLight.target.position.set(camTarget.x, 0, camTarget.z)

    syncDetailWindow()
    if (advanceBookWaves(dt, reduced)) busy = true

    renderer.render(scene, camera)
    return busy
  }

  /* ---- 尺寸与可见性同步 ---- */
  function resizeStage () {
    if (!stageActive || !renderer || !camera) return
    const rect = stage.getBoundingClientRect()
    const w = Math.max(120, Math.round(rect.width || mainEl.clientWidth || window.innerWidth))
    const h = Math.max(120, Math.round(rect.height || mainEl.clientHeight || window.innerHeight))
    if (w === stageW && h === stageH) return
    stageW = w
    stageH = h
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    refreshInspectionFrame()
    if (!userOrbited) Object.assign(targetOrbit, defaultOrbitForViewport())
    updateResetBtn()
    wakeLoop()
  }

  function setHostHidden (hidden) {
    // 绝不改写 #docGrid 的 class：gridObs 正监听 #docGrid，改写自身 class 会触发微任务死循环
    if (mainEl.classList.contains('spine-3d-on') !== hidden) {
      mainEl.classList.toggle('spine-3d-on', hidden)
    }
  }

  function syncVisibility () {
    const inSpine = grid.classList.contains('spine-mode')
    const hasBooks = inSpine && !!lastSpinePayload && !!grid.querySelector('.doc-card')
    const can3d = hasBooks && mode3d && webglAvailable && !contextLostFallback

    if (can3d) {
      if (isOccluded()) {
        pauseInteraction()
        return
      }
      try {
        if (ensureRenderer()) {
          const wasActive = stageActive
          stageActive = true
          setHostHidden(true)
          stage.hidden = false
          restoreBtn.hidden = true
          if (!wasActive) {
            resizeStage()
            if (!userOrbited) {
              Object.assign(orbit, { ...targetOrbit, vTheta: 0, vPhi: 0, vRadius: 0 })
            }
          }
          if (matrixDirty) {
            pauseInteraction()
            rebuildMatrix()
          }
          resizeStage()
          wakeLoop()
          return
        }
      } catch (error) {
        webglAvailable = false
        console.warn('3D 书脊初始化失败', error)
      }
    }
    const moveFocus = stage.contains(document.activeElement)
    stageActive = false
    pauseInteraction()
    releaseRenderer()
    setHostHidden(false)
    stage.hidden = true
    restoreBtn.hidden = !(hasBooks && webglAvailable && !contextLostFallback)
    if (moveFocus && !restoreBtn.hidden) restoreBtn.focus({ preventScroll: true })
  }

  /* ---- 返回键与生命周期 ---- */
  window.__spine3dBack = function () {
    if (!stageActive || isOccluded()) return false
    if (elevatedId) {
      lowerBook()
      return true
    }
    if (isOrbitDeviated(targetOrbit, defaultOrbitForViewport())) {
      resetCameraView()
      return true
    }
    return false
  }

  // 供调试与自动化核验使用的只读诊断快照
  window.__spine3dState = () => ({
    active: stageActive,
    mode3d,
    webglAvailable,
    rafRunning: !!rafId,
    theme: currentTheme,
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
    deviated: isOrbitDeviated(targetOrbit, defaultOrbitForViewport()),
    detailedBooks: bookEntries.size,
    textures: texPool?.stats?.() || null
  })

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && stageActive && !isOccluded()) {
      if (window.__spine3dBack?.()) e.preventDefault()
    }
  })

  const gridObs = new MutationObserver(() => syncVisibility())
  gridObs.observe(grid, { attributes: true, attributeFilter: ['class'], childList: true })

  const themeObs = new MutationObserver(() => {
    const t = getCurrentTheme()
    if (t !== currentTheme) {
      applyThemeToScene(t)
      matrixDirty = true
      syncVisibility()
    }
  })
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

  const dialogChanged = (node) => node.nodeType === 1 &&
    (node.matches('dialog[open]') || node.querySelector('dialog[open]'))
  const occlusionObs = new MutationObserver((records) => {
    if (records.some(record => record.target === previewOverlay ||
      (record.type === 'attributes' && record.target.matches('dialog')) ||
      [...record.addedNodes, ...record.removedNodes].some(dialogChanged))) syncOcclusion()
  })
  occlusionObs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] })
  if (previewOverlay) occlusionObs.observe(previewOverlay, { attributes: true, attributeFilter: ['hidden'] })

  if (typeof ResizeObserver === 'function') {
    const stageSize = new ResizeObserver(resizeStage)
    stageSize.observe(stage)
    const inspectSize = new ResizeObserver(() => {
      if (elevatedId && !inspectEl.hidden) {
        refreshInspectionFrame()
        updateResetBtn()
        wakeLoop()
      }
    })
    inspectSize.observe(inspectEl)
  }
  rmMq?.addEventListener?.('change', wakeLoop)
  window.addEventListener('resize', resizeStage)
  window.addEventListener('orientationchange', () => setTimeout(resizeStage, 120))
  window.addEventListener('blur', pauseInteraction)
  window.addEventListener('focus', syncVisibility)
  document.addEventListener('visibilitychange', syncOcclusion)
  canvas.addEventListener('webglcontextlost', onContextLost)
  canvas.addEventListener('webglcontextrestored', () => {
    contextLostFallback = false
    syncVisibility()
  })

  return (payload) => {
    lastSpinePayload = payload
    matrixDirty = true
    queueMicrotask(syncVisibility)
  }
}
