/* 3D 书脊档案阵列 WebGL 渲染引擎（唯一 import three.js 的模块，仅在 3D 开启时懒加载）。
 *
 * 视觉与性能亮点：
 * - 程序化离线 Studio PMREM 环境光 + NeutralToneMapping（零 HDRI 外链，封面色彩不发灰）；
 * - 三主题建筑材质（素笺宣纸白瓷 / 玄墨阳极石墨 / 灯下胡桃旧黄铜）+ 共享微颗粒/侧边孔槽/封底浮雕贴图；
 * - 垂直缝隙 AO 顶点色 + 建筑导轨地板 + 接触 AO 足印 + 抽书空槽微光 PointLight + 检视动态雾景深；
 * - 性能管线：5 组圆角盒（合并 ±X 侧边）+ Layer-1 阴影代理 InstancedMesh（193→1）+ 实例化进度条（32→1）
 *   + 阴影视锥 texel-snap 与脏标记 + 分帧预算纹理晋升 + 就地主题换色零封面闪烁 + 2048² 软阴影。
 */
import * as THREE from '../../vendor/three.js'
import {
  BOOK_WIDTH, BOOK_HEIGHT, BOOK_REFERENCE_THICK, BOOK_PITCH, COL_PITCH, CAMERA_FOV_DEG,
  selectDetailedBooks
} from './spine-3d-core.mjs'
import { presetForTheme, createSpineTexturePool, createSharedSurfaceTextures } from './spine-3d-textures.mjs'

const DETAIL_BOOK_LIMIT = 32
const MAX_SHADOW_CASTERS = 160
const MAX_CONTACT_AO = 96
const FLOOR_SIZE = 28
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)
const mix = (a, b, t) => a + (b - a) * t

function mergeSideGroups (geo) {
  // RoundedBoxGeometry 继承 BoxGeometry 6 组：0:+X, 1:-X, 2:+Y, 3:-Y, 4:+Z, 5:-Z
  const g = geo.groups
  if (!g || g.length !== 6) return geo
  const merged = [
    { start: g[0].start, count: g[0].count + g[1].count, materialIndex: 0 }, // ±X 侧边
    { start: g[2].start, count: g[2].count, materialIndex: 1 },              // +Y 顶面书脊
    { start: g[3].start, count: g[3].count, materialIndex: 2 },              // -Y 底面裙边
    { start: g[4].start, count: g[4].count, materialIndex: 3 },              // +Z 正面封面
    { start: g[5].start, count: g[5].count, materialIndex: 4 }               // -Z 封底铭牌
  ]
  geo.clearGroups()
  for (const grp of merged) geo.addGroup(grp.start, grp.count, grp.materialIndex)
  return geo
}

function applyVerticalAoVertexColors (geo, bottomShade = 0.74, faceShade = 0.96) {
  const pos = geo.getAttribute('position')
  const norm = geo.getAttribute('normal')
  if (!pos || !norm) return geo
  const colors = new Float32Array(pos.count * 3)
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i)
    const nx = Math.abs(norm.getX(i))
    const ny = norm.getY(i)
    const nFactor = clamp((y + BOOK_HEIGHT / 2) / BOOK_HEIGHT, 0, 1)
    let shade = 1
    if (ny > 0.65) {
      shade = 1
    } else if (nx > 0.5 || ny < -0.5) {
      shade = bottomShade + (1 - bottomShade) * Math.pow(nFactor, 0.65)
    } else {
      shade = faceShade + (1 - faceShade) * nFactor
    }
    colors[i * 3] = shade
    colors[i * 3 + 1] = shade
    colors[i * 3 + 2] = shade
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return geo
}

function bakeStudioEnvironment (renderer, theme) {
  const studio = new THREE.Scene()
  const isLight = theme === 'paper'
  const disposables = []
  const addPanel = (w, h, colorHex, x, y, z, rx, ry, rz) => {
    const geo = new THREE.PlaneGeometry(w, h)
    // lookAt 后平面正面（+Z）即指向原点
    const mat = new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.FrontSide })
    const mesh = new THREE.Mesh(geo, mat)
    mesh.position.set(x, y, z)
    mesh.rotation.set(rx, ry, rz)
    mesh.lookAt(0, 0, 0)
    studio.add(mesh)
    disposables.push(geo, mat)
  }
  studio.background = new THREE.Color(isLight ? 0xd9d2c7 : theme === 'dusk' ? 0x201711 : 0x0f1726)
  // 顶部长条柔光天窗（沿着书脊列 Z 轴营造丝滑连续倒角高光带）
  addPanel(4.2, 24, isLight ? 0xfffaf0 : theme === 'dusk' ? 0xffe4bc : 0xdbeafe, 0, 8, 0, 0, 0, 0)
  // 左侧暖主柔光箱
  addPanel(10, 6, isLight ? 0xfff4df : theme === 'dusk' ? 0xffd194 : 0x9fc2ff, -10, 5, 6, 0, 0, 0)
  // 右侧冷补光板
  addPanel(10, 5, isLight ? 0xe6efff : theme === 'dusk' ? 0xead4b8 : 0x5f7aa8, 10, 3, 2, 0, 0, 0)
  // 后方窄轮廓灯带（勾勒暗色书盒倒角）
  addPanel(16, 2.2, isLight ? 0xfff2dc : theme === 'dusk' ? 0xffb366 : 0xb8d4ff, 0, 6, -10, 0, 0, 0)
  // 地面反射
  addPanel(28, 28, isLight ? 0xcabca8 : theme === 'dusk' ? 0x3b2b20 : 0x1e2c42, 0, -4, 0, 0, 0, 0)

  const pmrem = new THREE.PMREMGenerator(renderer)
  const rt = pmrem.fromScene(studio, 0.04)
  pmrem.dispose()
  for (const d of disposables) d.dispose()
  return rt
}

export function createSpine3dScene (opts = {}) {
  let canvas = opts.canvas
  const getCoverUrl = opts.getCoverUrl || (() => null)
  const generateCoverImage = opts.generateCoverImage || null
  const onTextureUpdated = opts.onTextureUpdated || (() => {})
  const onContextLost = opts.onContextLost || (() => {})
  const onContextRestored = opts.onContextRestored || (() => {})
  let currentTheme = opts.theme || 'ink'

  let renderer = null
  let scene = null
  let camera = null
  let envRT = null
  let surfaceTex = null
  let texPool = null
  let hemiLight = null
  let keyLight = null
  let fillLight = null
  let rimLight = null
  let slotLight = null
  let floorMesh = null
  let slotGlowMesh = null
  let booksGroup = null
  let distantBooks = null
  let shadowCasters = null
  let stripMesh = null
  let contactAoMesh = null

  let bookGeo = null
  let distantGeo = null
  let stripGeo = null
  let sideMat = null
  let skirtMat = null
  let sharedBackMat = null
  let distantSideMat = null
  let distantTopMat = null
  let distantSkirtMat = null
  let distantFaceMat = null
  let stripMat = null
  let aoMat = null
  let shadowDepthMat = null

  let itemsByIndex = []
  let activeLayout = null
  const bookEntries = new Map() // id -> { item, catName, body, topMat, frontMat, backMat, heroFront, hasPlaque, ownMats }
  const pendingPromotions = []
  let prevDetailCol = -999
  let prevDetailRow = -999
  let prevDetailCurId = null
  let prevDetailElevId = null
  let prevDetailExtSize = -1
  let detailDirty = true
  let shadowFrustumHalf = 5.4
  let lastShadowX = NaN
  let lastShadowZ = NaN
  let lastShadowFrustum = NaN
  let frameCostEma = 4
  let renderedFrames = 0
  let slowFrameStreak = 0
  let pendingDprDrop = false
  let warmedUp = false
  let activeDpr = Math.min(window.devicePixelRatio || 1, 2)
  let disposed = false
  let stageW = 0
  let stageH = 0

  const tmpMat = new THREE.Matrix4()
  const tmpColor = new THREE.Color()
  const tmpTint = new THREE.Color()
  const tmpQuatMat = new THREE.Matrix4()
  const tmpScaleMat = new THREE.Matrix4()
  const tmpRotX = new THREE.Matrix4()
  const tmpRotY = new THREE.Matrix4()
  const tmpRotZ = new THREE.Matrix4()

  const handleLost = (e) => {
    e.preventDefault()
    onContextLost(e)
  }
  const handleRestored = () => {
    if (disposed || !renderer || !scene) return
    const oldSurf = surfaceTex
    const maxAniso = Math.min(16, renderer.capabilities?.getMaxAnisotropy?.() || 4)
    surfaceTex = createSharedSurfaceTextures(THREE, currentTheme, { maxAnisotropy: maxAniso })
    surfaceTex.floorMap.repeat.set(FLOOR_SIZE / (COL_PITCH * 2), FLOOR_SIZE / (BOOK_PITCH * 8))
    bindSurfaceTextures()
    oldSurf?.dispose()

    const oldEnv = envRT
    envRT = bakeStudioEnvironment(renderer, currentTheme)
    scene.environment = envRT.texture
    oldEnv?.dispose()

    clearBooks()
    texPool?.invalidateAll()
    renderedFrames = 0
    slowFrameStreak = 0
    pendingDprDrop = false
    warmedUp = false
    renderer.shadowMap.needsUpdate = true
    onContextRestored()
  }

  function initRenderer () {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false
    })
    renderer.debug.checkShaderErrors = false
    renderer.setPixelRatio(activeDpr)
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    renderer.shadowMap.autoUpdate = false
    renderer.toneMapping = THREE.NeutralToneMapping
    renderer.outputColorSpace = THREE.SRGBColorSpace

    scene = new THREE.Scene()
    camera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, 1, 0.2, 42)
    camera.layers.set(0)

    hemiLight = new THREE.HemisphereLight()
    scene.add(hemiLight)

    keyLight = new THREE.DirectionalLight()
    keyLight.castShadow = true
    keyLight.shadow.mapSize.set(2048, 2048)
    keyLight.shadow.camera.layers.set(1)
    keyLight.shadow.camera.near = 2
    keyLight.shadow.camera.far = 22
    keyLight.shadow.camera.left = -5.4
    keyLight.shadow.camera.right = 5.4
    keyLight.shadow.camera.top = 5.4
    keyLight.shadow.camera.bottom = -5.4
    keyLight.shadow.bias = -0.00012
    keyLight.shadow.normalBias = 0.004
    keyLight.shadow.radius = 2.4
    scene.add(keyLight)
    scene.add(keyLight.target)

    fillLight = new THREE.DirectionalLight()
    fillLight.position.set(5.4, 3.2, 4.6)
    rimLight = new THREE.DirectionalLight()
    rimLight.position.set(3.4, 5.5, -7.4)
    scene.add(fillLight, rimLight)

    slotLight = new THREE.PointLight(0xffffff, 0, 3.8, 2)
    scene.add(slotLight)

    const maxAniso = Math.min(16, renderer.capabilities?.getMaxAnisotropy?.() || 4)
    surfaceTex = createSharedSurfaceTextures(THREE, currentTheme, { maxAnisotropy: maxAniso })
    surfaceTex.floorMap.repeat.set(FLOOR_SIZE / (COL_PITCH * 2), FLOOR_SIZE / (BOOK_PITCH * 8))

    const p = presetForTheme(currentTheme)
    renderer.toneMappingExposure = p.exposure

    // 紧凑移动建筑地板（28×28 导轨刻度 + 接收阴影）
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: surfaceTex.floorMap,
      roughness: 0.92,
      metalness: 0,
      dithering: true
    })
    floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(FLOOR_SIZE, FLOOR_SIZE), floorMat)
    floorMesh.rotation.x = -Math.PI / 2
    floorMesh.position.y = -0.001
    floorMesh.receiveShadow = true
    scene.add(floorMesh)

    // 空槽微光面
    const glowMat = new THREE.MeshBasicMaterial({
      color: p.slotGlowColor,
      map: surfaceTex.slotGlowMap,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: currentTheme === 'paper' ? THREE.NormalBlending : THREE.AdditiveBlending
    })
    slotGlowMesh = new THREE.Mesh(new THREE.PlaneGeometry(BOOK_WIDTH * 1.24, 0.56), glowMat)
    slotGlowMesh.rotation.x = -Math.PI / 2
    slotGlowMesh.position.y = 0.0025
    slotGlowMesh.visible = false
    scene.add(slotGlowMesh)

    // 共享几何体（合并 ±X 组 + 烘焙垂直 AO 顶点色）
    bookGeo = new THREE.RoundedBoxGeometry(BOOK_WIDTH, BOOK_HEIGHT, BOOK_REFERENCE_THICK, 2, 0.017)
    mergeSideGroups(bookGeo)
    applyVerticalAoVertexColors(bookGeo, 0.74, 0.96)

    distantGeo = new THREE.BoxGeometry(BOOK_WIDTH, BOOK_HEIGHT, BOOK_REFERENCE_THICK)
    mergeSideGroups(distantGeo)
    applyVerticalAoVertexColors(distantGeo, 0.76, 0.94)

    stripGeo = new THREE.BoxGeometry(0.010, 1, 1)

    // 共享材质
    sideMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: surfaceTex.sideMap,
      bumpMap: surfaceTex.sideBump,
      bumpScale: 0.008,
      roughness: p.sideRoughness,
      metalness: p.metalness,
      vertexColors: true
    })
    skirtMat = new THREE.MeshStandardMaterial({
      color: p.cassetteSkirt,
      bumpMap: surfaceTex.grainBump,
      bumpScale: 0.0025,
      roughness: clamp(p.sideRoughness + 0.08, 0, 1),
      metalness: p.metalness,
      vertexColors: true
    })
    sharedBackMat = new THREE.MeshStandardMaterial({
      color: p.cassetteBody,
      bumpMap: surfaceTex.grainBump,
      bumpScale: 0.0025,
      roughness: p.roughness,
      metalness: p.metalness,
      vertexColors: true
    })
    distantSideMat = new THREE.MeshStandardMaterial({
      color: p.cassetteSide,
      roughness: p.sideRoughness,
      metalness: p.metalness,
      vertexColors: true
    })
    distantTopMat = new THREE.MeshStandardMaterial({
      color: p.cassetteBody,
      map: surfaceTex.distantTopMap,
      roughness: p.roughness,
      metalness: p.metalness
    })
    distantSkirtMat = new THREE.MeshStandardMaterial({
      color: p.cassetteSkirt,
      roughness: clamp(p.sideRoughness + 0.08, 0, 1),
      metalness: p.metalness,
      vertexColors: true
    })
    distantFaceMat = new THREE.MeshStandardMaterial({
      color: p.cassetteBody,
      roughness: p.roughness,
      metalness: p.metalness,
      vertexColors: true
    })

    // 实例化进度条（32 → 1 Draw Call）
    stripMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: p.stripRoughness,
      metalness: p.stripMetalness
    })
    stripMesh = new THREE.InstancedMesh(stripGeo, stripMat, DETAIL_BOOK_LIMIT)
    stripMesh.count = 0
    stripMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    stripMesh.frustumCulled = false
    scene.add(stripMesh)

    // Layer-1 阴影代理（193 → 1 Draw Call，主相机不可见）
    shadowDepthMat = new THREE.MeshBasicMaterial({ color: 0x000000 })
    shadowCasters = new THREE.InstancedMesh(distantGeo, shadowDepthMat, MAX_SHADOW_CASTERS)
    shadowCasters.layers.set(1)
    shadowCasters.castShadow = true
    shadowCasters.count = 0
    shadowCasters.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    shadowCasters.frustumCulled = false
    scene.add(shadowCasters)

    // 软接触 AO 足印
    aoMat = new THREE.MeshBasicMaterial({
      color: p.shadowColor,
      map: surfaceTex.contactAoMap,
      transparent: true,
      opacity: currentTheme === 'paper' ? 0.62 : 0.72,
      depthWrite: false
    })
    contactAoMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(BOOK_WIDTH * 1.14, 0.36), aoMat, MAX_CONTACT_AO)
    contactAoMesh.count = 0
    contactAoMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    contactAoMesh.frustumCulled = false
    scene.add(contactAoMesh)

    booksGroup = new THREE.Group()
    scene.add(booksGroup)

    texPool = createSpineTexturePool({
      THREE,
      getCoverUrl,
      generateCoverImage,
      coverCap: 64,
      spineCap: 64,
      backCap: 2,
      heroFrontCap: 2,
      maxAnisotropy: maxAniso,
      onTextureUpdated: (id) => {
        if (!disposed) onTextureUpdated(id)
      }
    })

    envRT = bakeStudioEnvironment(renderer, currentTheme)
    scene.environment = envRT.texture
    applyThemeParams(currentTheme)

    canvas.addEventListener('webglcontextlost', handleLost)
    canvas.addEventListener('webglcontextrestored', handleRestored)
  }

  function applyThemeParams (theme) {
    const p = presetForTheme(theme)
    renderer.toneMappingExposure = p.exposure
    scene.background = new THREE.Color(p.bg)
    scene.fog = new THREE.Fog(p.bg, p.fogNear, p.fogFar)
    scene.environmentIntensity = p.envIntensity
    hemiLight.color.setHex(p.hemiSky)
    hemiLight.groundColor.setHex(p.hemiGround)
    hemiLight.intensity = p.hemiIntensity
    keyLight.color.setHex(p.keyLight)
    keyLight.intensity = p.keyIntensity
    fillLight.color.setHex(p.fillLight)
    fillLight.intensity = p.fillIntensity
    rimLight.color.setHex(p.rimColor)
    rimLight.intensity = p.rimIntensity
    slotLight.color.set(p.slotGlowColor)
    slotGlowMesh.material.color.set(p.slotGlowColor)
    slotGlowMesh.material.blending = theme === 'paper' ? THREE.NormalBlending : THREE.AdditiveBlending
    aoMat.color.set(p.shadowColor)
    aoMat.opacity = theme === 'paper' ? 0.62 : 0.72
    sideMat.roughness = p.sideRoughness
    sideMat.metalness = p.metalness
    skirtMat.color.set(p.cassetteSkirt)
    skirtMat.roughness = clamp(p.sideRoughness + 0.08, 0, 1)
    skirtMat.metalness = p.metalness
    sharedBackMat.color.set(p.cassetteBody)
    sharedBackMat.roughness = p.roughness
    sharedBackMat.metalness = p.metalness
    distantSideMat.color.set(p.cassetteSide)
    distantSideMat.roughness = p.sideRoughness
    distantSideMat.metalness = p.metalness
    distantTopMat.color.set(p.cassetteBody)
    distantTopMat.roughness = p.roughness
    distantTopMat.metalness = p.metalness
    distantSkirtMat.color.set(p.cassetteSkirt)
    distantSkirtMat.roughness = clamp(p.sideRoughness + 0.08, 0, 1)
    distantSkirtMat.metalness = p.metalness
    distantFaceMat.color.set(p.cassetteBody)
    distantFaceMat.roughness = p.roughness
    distantFaceMat.metalness = p.metalness
    stripMat.roughness = p.stripRoughness
    stripMat.metalness = p.stripMetalness
  }

  function bindSurfaceTextures () {
    floorMesh.material.map = surfaceTex.floorMap
    floorMesh.material.needsUpdate = true
    slotGlowMesh.material.map = surfaceTex.slotGlowMap
    slotGlowMesh.material.needsUpdate = true
    sideMat.map = surfaceTex.sideMap
    sideMat.bumpMap = surfaceTex.sideBump
    sideMat.needsUpdate = true
    skirtMat.bumpMap = surfaceTex.grainBump
    skirtMat.needsUpdate = true
    sharedBackMat.bumpMap = surfaceTex.grainBump
    sharedBackMat.needsUpdate = true
    distantTopMat.map = surfaceTex.distantTopMap
    distantTopMat.needsUpdate = true
    aoMat.map = surfaceTex.contactAoMap
    aoMat.needsUpdate = true
  }

  function applyTheme (nextTheme, layout) {
    if (disposed || !scene) return
    currentTheme = nextTheme
    const oldSurf = surfaceTex
    const maxAniso = Math.min(16, renderer.capabilities?.getMaxAnisotropy?.() || 4)
    surfaceTex = createSharedSurfaceTextures(THREE, currentTheme, { maxAnisotropy: maxAniso })
    surfaceTex.floorMap.repeat.set(FLOOR_SIZE / (COL_PITCH * 2), FLOOR_SIZE / (BOOK_PITCH * 8))

    bindSurfaceTextures()

    const oldEnv = envRT
    envRT = bakeStudioEnvironment(renderer, currentTheme)
    scene.environment = envRT.texture
    oldEnv?.dispose()
    oldSurf?.dispose()

    applyThemeParams(currentTheme)

    // 就地重绘远景颜色（无重建、零波浪清零）
    if (distantBooks && layout) {
      const base = presetForTheme(currentTheme).cassetteBody
      for (const item of itemsByIndex) {
        distantBooks.setColorAt(item.globalIndex, tmpColor.set(base).lerp(tmpTint.set(item.color), 0.10))
      }
      if (distantBooks.instanceColor) distantBooks.instanceColor.needsUpdate = true
    }

    // 就地刷新在场近景书材质（复用 decodedImgs，无 32 封面集体闪回占位图）
    const p = presetForTheme(currentTheme)
    for (const entry of bookEntries.values()) {
      const topTex = texPool.getTopSpineTexture(entry.item, currentTheme)
      const frontTex = entry.heroFront
        ? texPool.getHeroFrontCoverTexture(entry.item, entry.catName, currentTheme)
        : texPool.getFrontCoverTexture(entry.item, entry.catName, currentTheme)
      entry.topMat.map = topTex
      entry.topMat.bumpMap = surfaceTex.grainBump
      entry.topMat.roughness = clamp(p.roughness - 0.06, 0.2, 1)
      entry.topMat.metalness = p.metalness * 0.55
      entry.topMat.needsUpdate = true

      entry.frontMat.map = frontTex
      entry.frontMat.roughnessMap = surfaceTex.frontRoughnessMap
      entry.frontMat.needsUpdate = true

      if (entry.hasPlaque && entry.backMat) {
        entry.backMat.map = texPool.getBackPlaqueTexture(entry.item, entry.catName, currentTheme)
        entry.backMat.bumpMap = surfaceTex.backReliefBump
        entry.backMat.needsUpdate = true
      }
    }
    renderer.shadowMap.needsUpdate = true
  }

  function refreshFonts (layout) {
    if (!texPool || !layout) return
    texPool.invalidateSpines()
    for (const entry of bookEntries.values()) {
      entry.topMat.map = texPool.getTopSpineTexture(entry.item, currentTheme)
      entry.topMat.needsUpdate = true
    }
  }

  function setDistantBookVisible (item, visible, waveState) {
    if (!distantBooks || !item) return
    const scale = visible ? 1 : 0
    const wave = waveState?.get(item.id)
    const lift = wave?.lift || 0
    const depth = wave?.depth || 0
    tmpMat.makeScale(scale, scale, (scale * item.thickness) / BOOK_REFERENCE_THICK)
    tmpMat.setPosition(item.x, BOOK_HEIGHT / 2 + lift, item.z + depth)
    distantBooks.setMatrixAt(item.globalIndex, tmpMat)
    distantBooks.instanceMatrix.addUpdateRange(item.globalIndex * 16, 16)
  }

  function addBookDetail (item, layout, getCatName, waveState) {
    const p = presetForTheme(currentTheme)
    const catName = getCatName(item)
    const topTex = texPool.getTopSpineTexture(item, currentTheme)
    const frontTex = texPool.getFrontCoverTexture(item, catName, currentTheme)
    renderer.initTexture(topTex)
    renderer.initTexture(frontTex)
    texPool.reclaimCanvas(topTex)
    texPool.pinBook(item.id)

    const topMat = new THREE.MeshStandardMaterial({
      map: topTex,
      bumpMap: surfaceTex.grainBump,
      bumpScale: 0.002,
      roughness: clamp(p.roughness - 0.06, 0.2, 1),
      metalness: p.metalness * 0.55
    })
    const frontMat = new THREE.MeshStandardMaterial({
      map: frontTex,
      roughnessMap: surfaceTex.frontRoughnessMap,
      roughness: 1.0,
      metalness: 0.04
    })
    // 5 组材质顺序：±X, +Y(顶), -Y(底), +Z(正), -Z(背)
    const body = new THREE.Mesh(bookGeo, [sideMat, topMat, skirtMat, frontMat, sharedBackMat])
    body.scale.z = item.thickness / BOOK_REFERENCE_THICK
    body.castShadow = false // 阴影统一由 Layer-1 代理 InstancedMesh 投射
    body.receiveShadow = true
    const wave = waveState?.get(item.id)
    body.position.set(item.x, BOOK_HEIGHT / 2 + (wave?.lift || 0), item.z + (wave?.depth || 0))
    body.rotation.x = wave?.tiltX || 0
    body.userData.docId = item.id
    booksGroup.add(body)

    const entry = {
      item, catName, body, topMat, frontMat, backMat: null,
      heroFront: false, hasPlaque: false,
      ownMats: [topMat, frontMat]
    }
    bookEntries.set(item.id, entry)
    return entry
  }

  function removeBookDetail (entry) {
    entry.body.removeFromParent()
    for (const mat of entry.ownMats) {
      mat.map = null
      mat.dispose()
    }
    if (entry.backMat) {
      entry.backMat.map = null
      entry.backMat.dispose()
      entry.backMat = null
    }
    if (entry.heroFront) {
      texPool.releaseHeroFront(entry.item.id)
      entry.heroFront = false
    }
    texPool.unpinInspect(entry.item.id)
    // unpin 而非 releaseBook：留在温热 LRU 缓存供快速回滚复用
    texPool.unpinBook(entry.item.id)
    bookEntries.delete(entry.item.id)
  }

  function clearBooks () {
    pendingPromotions.length = 0
    for (const entry of [...bookEntries.values()]) removeBookDetail(entry)
    distantBooks?.removeFromParent()
    distantBooks?.dispose()
    distantBooks = null
    itemsByIndex = []
    activeLayout = null
    stripMesh.count = 0
    contactAoMesh.count = 0
    shadowCasters.count = 0
    detailDirty = true
    prevDetailCol = -999
    lastShadowX = lastShadowZ = lastShadowFrustum = NaN
  }

  function rebuildBooks (layout, waveState) {
    clearBooks()
    activeLayout = layout
    itemsByIndex = [...layout.itemsById.values()]
    if (!itemsByIndex.length) return
    distantBooks = new THREE.InstancedMesh(distantGeo, [distantSideMat, distantTopMat, distantSkirtMat, distantFaceMat, distantFaceMat], itemsByIndex.length)
    distantBooks.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    distantBooks.receiveShadow = true
    distantBooks.castShadow = false
    const base = presetForTheme(currentTheme).cassetteBody
    for (const item of itemsByIndex) {
      setDistantBookVisible(item, true, waveState)
      distantBooks.setColorAt(item.globalIndex, tmpColor.set(base).lerp(tmpTint.set(item.color), 0.10))
    }
    distantBooks.instanceMatrix.clearUpdateRanges()
    distantBooks.instanceMatrix.needsUpdate = true
    if (distantBooks.instanceColor) distantBooks.instanceColor.needsUpdate = true
    distantBooks.computeBoundingSphere()
    distantBooks.boundingSphere.radius += 0.9
    booksGroup.add(distantBooks)
    detailDirty = true
    renderer.shadowMap.needsUpdate = true
  }

  function ensureBackPlaque (docId) {
    const entry = bookEntries.get(docId)
    if (!entry) return
    const p = presetForTheme(currentTheme)
    texPool.pinInspect(docId)
    if (!entry.hasPlaque) {
      const backTex = texPool.getBackPlaqueTexture(entry.item, entry.catName, currentTheme)
      renderer.initTexture(backTex)
      texPool.reclaimCanvas(backTex)
      const backMat = new THREE.MeshStandardMaterial({
        map: backTex,
        bumpMap: surfaceTex.backReliefBump,
        bumpScale: 0.015,
        roughness: p.roughness,
        metalness: p.metalness * 0.5
      })
      entry.backMat = backMat
      entry.hasPlaque = true
      entry.body.material[4] = backMat
    }
    if (!entry.heroFront) {
      const heroTex = texPool.getHeroFrontCoverTexture(entry.item, entry.catName, currentTheme)
      renderer.initTexture(heroTex)
      entry.frontMat.map = heroTex
      entry.frontMat.needsUpdate = true
      entry.heroFront = true
    }
    texPool.requestMissingCover(docId)
  }

  function releasePlaque (docId) {
    const entry = bookEntries.get(docId)
    if (!entry) { texPool.unpinInspect(docId); return }
    if (entry.hasPlaque) {
      entry.body.material[4] = sharedBackMat
      entry.backMat.map = null
      entry.backMat.dispose()
      entry.backMat = null
      entry.hasPlaque = false
    }
    if (entry.heroFront) {
      entry.frontMat.map = texPool.getFrontCoverTexture(entry.item, entry.catName, currentTheme)
      entry.frontMat.needsUpdate = true
      entry.heroFront = false
    }
    texPool.unpinInspect(docId)
    texPool.releaseHeroFront(docId)
  }

  function syncDetailWindow ({
    layout,
    camTarget,
    currentId,
    elevatedId,
    extractions,
    focusVel = 0,
    getCatName,
    waveState,
    forceImmediate = false
  }) {
    if (!distantBooks || !layout.columns.length) return false
    if (!detailDirty && layout.itemsById.size <= DETAIL_BOOK_LIMIT && bookEntries.size === layout.itemsById.size && pendingPromotions.length === 0) {
      if (elevatedId && bookEntries.has(elevatedId)) ensureBackPlaque(elevatedId)
      return false
    }
    const limit = DETAIL_BOOK_LIMIT
    const col = clamp(Math.round((camTarget.x - layout.columns[0].x) / COL_PITCH), 0, layout.columns.length - 1)
    const row = Math.max(0, Math.round(camTarget.z / BOOK_PITCH))
    const changedKey = detailDirty || col !== prevDetailCol || row !== prevDetailRow ||
      currentId !== prevDetailCurId || elevatedId !== prevDetailElevId ||
      extractions.size !== prevDetailExtSize

    if (changedKey) {
      detailDirty = false
      prevDetailCol = col
      prevDetailRow = row
      prevDetailCurId = currentId
      prevDetailElevId = elevatedId
      prevDetailExtSize = extractions.size

      const req = [elevatedId, currentId]
      for (const id of extractions.keys()) req.push(id)
      const detailItems = selectDetailedBooks(layout, col, row, limit, req)
      const wanted = new Set()
      for (const it of detailItems) wanted.add(it.id)

      let distantChanged = false
      for (const entry of [...bookEntries.values()]) {
        if (wanted.has(entry.item.id)) continue
        setDistantBookVisible(entry.item, true, waveState)
        removeBookDetail(entry)
        distantChanged = true
      }
      pendingPromotions.length = 0
      for (const it of detailItems) {
        if (!bookEntries.has(it.id)) pendingPromotions.push(it)
      }
      if (distantChanged) distantBooks.instanceMatrix.needsUpdate = true
    }

    if (pendingPromotions.length > 0) {
      const budget = forceImmediate ? pendingPromotions.length : (Math.abs(focusVel) > 18 ? 1 : (Math.abs(focusVel) > 1.5 ? 2 : 4))
      const tStart = performance.now()
      let promoted = 0
      let distantChanged = false
      while (pendingPromotions.length > 0 && promoted < budget) {
        const it = pendingPromotions.shift()
        if (bookEntries.has(it.id) || !layout.itemsById.has(it.id)) continue
        addBookDetail(it, layout, getCatName, waveState)
        setDistantBookVisible(it, false, waveState)
        distantChanged = true
        promoted++
        if (!forceImmediate && performance.now() - tStart > 2.5) break
      }
      if (distantChanged) distantBooks.instanceMatrix.needsUpdate = true
    }

    if (elevatedId && bookEntries.has(elevatedId)) ensureBackPlaque(elevatedId)
    return pendingPromotions.length > 0
  }

  function composeBookMatrix (target, x, y, z, rx, ry, rz, sx, sy, sz) {
    // 与 Object3D.rotation 默认 'XYZ' 欧拉序严格一致（Rx * Ry * Rz）
    tmpScaleMat.makeScale(sx, sy, sz)
    tmpRotX.makeRotationX(rx)
    tmpRotY.makeRotationY(ry)
    tmpRotZ.makeRotationZ(rz)
    target.multiplyMatrices(tmpRotX, tmpRotY).multiply(tmpRotZ).multiply(tmpScaleMat)
    target.setPosition(x, y, z)
  }

  function updateVisualsAndRender ({
    layout,
    waveState,
    extractions,
    changedWaves,
    camPose,
    camTarget,
    orbit,
    inspectAmount,
    inspectItem,
    spinVel,
    shadowDirty,
    forceShadow = false
  }) {
    if (disposed || !renderer || !scene) return false

    const p = presetForTheme(currentTheme)

    // 1. 远景波浪矩阵增量更新
    if (distantBooks && changedWaves?.length) {
      let dirty = false
      for (const item of changedWaves) {
        if (!bookEntries.has(item.id)) {
          setDistantBookVisible(item, true, waveState)
          dirty = true
        }
      }
      if (dirty) distantBooks.instanceMatrix.needsUpdate = true
    }

    // 2. 更新近景书体、实例化进度条与接触 AO 足印
    let stripIdx = 0
    let aoIdx = 0
    const stripColor = tmpColor
    for (const entry of bookEntries.values()) {
      const it = entry.item
      const wave = waveState.get(it.id)
      const ext = extractions.get(it.id)
      const pose = ext?.pose
      const lift = Math.max(wave?.lift || 0, pose?.lift || 0)
      const depth = (wave?.depth || 0) + (pose?.forward || 0)
      const ry = pose?.spin || 0
      const rx = pose ? 0.04 * Math.sin(Math.PI * Math.min(1, (ext.amount || 0) / 0.55)) : (wave?.tiltX || 0)
      const rz = ext && !ext.closing ? clamp(-spinVel * 0.004, -0.036, 0.036) : 0
      entry.body.position.set(it.x, BOOK_HEIGHT / 2 + lift, it.z + depth)
      entry.body.rotation.set(rx, ry, rz)

      // 进度条实例化（刚体挂载于 -X 凹槽，与书体 XYZ 欧拉序严格同步）
      if (stripIdx < DETAIL_BOOK_LIMIT) {
        const stripH = it.progressPct > 0
          ? Math.max(0.15, (BOOK_HEIGHT - 0.24) * (it.progressPct / 100))
          : BOOK_HEIGHT * 0.115
        const localY = -BOOK_HEIGHT / 2 + 0.09 + stripH / 2
        const localX = -BOOK_WIDTH / 2 + 0.0025
        tmpRotX.makeRotationX(rx)
        tmpRotY.makeRotationY(ry)
        tmpRotZ.makeRotationZ(rz)
        tmpQuatMat.multiplyMatrices(tmpRotX, tmpRotY).multiply(tmpRotZ)
        tmpScaleMat.makeScale(1, stripH, it.thickness * 0.24)
        tmpScaleMat.setPosition(localX, localY, 0)
        tmpMat.multiplyMatrices(tmpQuatMat, tmpScaleMat)
        tmpMat.elements[12] += it.x
        tmpMat.elements[13] += BOOK_HEIGHT / 2 + lift
        tmpMat.elements[14] += it.z + depth
        stripMesh.setMatrixAt(stripIdx, tmpMat)
        stripColor.set(it.progressPct >= 100 ? p.done : (it.progressPct > 0 ? p.accent : it.color))
        stripMesh.setColorAt(stripIdx, stripColor)
        stripIdx++
      }

      // 书底软接触阴影足印（PlaneGeometry 位于 XY 平面，须先按 (scaleW, scaleD, 1) 缩放再绕 X 轴放平）
      if (aoIdx < MAX_CONTACT_AO) {
        const scaleW = 1 + lift * 0.18
        const scaleD = (it.thickness / 0.17) * (1 + lift * 0.28)
        tmpMat.makeScale(scaleW, scaleD, 1)
        tmpQuatMat.makeRotationX(-Math.PI / 2)
        tmpMat.multiplyMatrices(tmpQuatMat, tmpMat)
        tmpMat.setPosition(it.x, 0.0012, it.z + depth)
        contactAoMesh.setMatrixAt(aoIdx++, tmpMat)
      }
    }
    stripMesh.count = stripIdx
    stripMesh.instanceMatrix.needsUpdate = true
    if (stripMesh.instanceColor) stripMesh.instanceColor.needsUpdate = true

    contactAoMesh.count = aoIdx
    contactAoMesh.instanceMatrix.needsUpdate = true

    // 3. 空槽微光 + PointLight 照亮邻书内侧
    if (inspectAmount > 0.01 && inspectItem) {
      slotGlowMesh.visible = true
      slotGlowMesh.position.set(inspectItem.x, 0.0028, inspectItem.z)
      slotGlowMesh.material.opacity = inspectAmount * (currentTheme === 'paper' ? 0.55 : 0.72)
      slotLight.position.set(inspectItem.x, 0.36, inspectItem.z)
      slotLight.intensity = inspectAmount * (currentTheme === 'paper' ? 1.3 : 2.1)
    } else {
      slotGlowMesh.visible = false
      slotLight.intensity = 0
    }

    // 4. 动态检视雾景深拉近（零开销隔离背景书排）
    const tFog = clamp(inspectAmount, 0, 1)
    scene.fog.near = mix(p.fogNear, orbit.radius + 1.15, tFog)
    scene.fog.far = mix(p.fogFar, orbit.radius + 8.5, tFog)

    // 5. 相机姿态 & 紧凑 far 面
    camera.position.set(camPose.position.x, camPose.position.y, camPose.position.z)
    camera.lookAt(camPose.target.x, camPose.target.y, camPose.target.z)
    const wantFar = Math.max(38, orbit.radius + 32)
    if (Math.abs(camera.far - wantFar) > 4) {
      camera.far = wantFar
      camera.updateProjectionMatrix()
    }

    // 6. texel-snapped 阴影视锥 & 地板跟随
    const targetHalf = mix(5.4, 3.2, tFog)
    shadowFrustumHalf += (targetHalf - shadowFrustumHalf) * 0.25
    const texelSize = (shadowFrustumHalf * 2) / 2048
    const snapX = Math.round(camTarget.x / texelSize) * texelSize
    const snapZ = Math.round(camTarget.z / texelSize) * texelSize
    const frustumChanged = Math.abs(shadowFrustumHalf - lastShadowFrustum) > 0.05
    const lightMoved = snapX !== lastShadowX || snapZ !== lastShadowZ || frustumChanged

    if (lightMoved) {
      lastShadowX = snapX
      lastShadowZ = snapZ
      lastShadowFrustum = shadowFrustumHalf
      keyLight.shadow.camera.left = -shadowFrustumHalf
      keyLight.shadow.camera.right = shadowFrustumHalf
      keyLight.shadow.camera.top = shadowFrustumHalf
      keyLight.shadow.camera.bottom = -shadowFrustumHalf
      keyLight.shadow.normalBias = mix(0.004, 0.0025, tFog)
      keyLight.shadow.camera.updateProjectionMatrix()
      keyLight.position.set(snapX - 4.6, 8.5, snapZ + 6.1)
      keyLight.target.position.set(snapX, 0, snapZ)
      floorMesh.position.set(snapX, -0.001, snapZ)
      surfaceTex.floorMap.offset.set(snapX / (COL_PITCH * 2), -snapZ / (BOOK_PITCH * 8))
    }

    // Layer-1 阴影代理更新（按优先级：抽起书 > 近景细节书 > 距焦点最近的列/行，避免后列饿死）
    if (forceShadow || shadowDirty || lightMoved) {
      let scIdx = 0
      const rBound = shadowFrustumHalf + 2.2
      const pushCaster = (it) => {
        if (scIdx >= MAX_SHADOW_CASTERS || !it) return
        const wave = waveState.get(it.id)
        const ext = extractions.get(it.id)
        const pose = ext?.pose
        const lift = Math.max(wave?.lift || 0, pose?.lift || 0)
        const depth = (wave?.depth || 0) + (pose?.forward || 0)
        const ry = pose?.spin || 0
        const rx = pose ? 0.04 * Math.sin(Math.PI * Math.min(1, (ext.amount || 0) / 0.55)) : (wave?.tiltX || 0)
        const rz = ext && !ext.closing ? clamp(-spinVel * 0.004, -0.036, 0.036) : 0
        composeBookMatrix(tmpMat, it.x, BOOK_HEIGHT / 2 + lift, it.z + depth, rx, ry, rz, 1, 1, it.thickness / BOOK_REFERENCE_THICK)
        shadowCasters.setMatrixAt(scIdx++, tmpMat)
      }
      for (const ext of extractions.values()) pushCaster(ext.item)
      for (const entry of bookEntries.values()) {
        if (scIdx >= MAX_SHADOW_CASTERS) break
        if (!extractions.has(entry.item.id)) pushCaster(entry.item)
      }
      const cols = (layout || activeLayout)?.columns || []
      if (scIdx < MAX_SHADOW_CASTERS && cols.length) {
        const nearCols = cols
          .filter(c => Math.abs(c.x - snapX) <= rBound)
          .sort((a, b) => Math.abs(a.x - snapX) - Math.abs(b.x - snapX))
        for (const col of nearCols) {
          if (scIdx >= MAX_SHADOW_CASTERS) break
          const items = col.items
          if (!items.length) continue
          const snapRow = clamp(Math.round(snapZ / BOOK_PITCH), 0, items.length - 1)
          for (let d = 0; d < items.length && scIdx < MAX_SHADOW_CASTERS; d++) {
            const hi = snapRow + d
            const lo = snapRow - d
            const hiIn = hi < items.length && Math.abs(items[hi].z - snapZ) <= rBound
            const loIn = d > 0 && lo >= 0 && Math.abs(items[lo].z - snapZ) <= rBound
            if (!hiIn && !loIn) break
            if (hiIn && !extractions.has(items[hi].id) && !bookEntries.has(items[hi].id)) pushCaster(items[hi])
            if (loIn && scIdx < MAX_SHADOW_CASTERS && !extractions.has(items[lo].id) && !bookEntries.has(items[lo].id)) pushCaster(items[lo])
          }
        }
      }
      shadowCasters.count = scIdx
      shadowCasters.instanceMatrix.needsUpdate = true
      renderer.shadowMap.needsUpdate = true
    }

    // 在 render() 之前应用延迟降采样，绝不在 render() 后改画布尺寸清空刚画完的帧缓冲
    if (pendingDprDrop) {
      pendingDprDrop = false
      renderer.setPixelRatio(activeDpr)
    }

    const t0 = performance.now()
    renderer.render(scene, camera)
    const elapsed = performance.now() - t0
    renderedFrames++
    // 跳过首 6 帧着色器编译尖峰，仅在持续 8 帧高耗时（>16ms）时降采样至 1.5
    if (renderedFrames >= 6) {
      frameCostEma = frameCostEma * 0.85 + elapsed * 0.15
      if (frameCostEma > 16 && activeDpr > 1.5) {
        slowFrameStreak++
        if (slowFrameStreak >= 8) {
          activeDpr = 1.5
          pendingDprDrop = true
          slowFrameStreak = 0
        }
      } else {
        slowFrameStreak = 0
      }
    }
    return true
  }

  function resize (w, h) {
    if (disposed || !renderer || !camera) return
    const rw = Math.max(120, Math.round(w))
    const rh = Math.max(120, Math.round(h))
    if (rw === stageW && rh === stageH) return
    stageW = rw
    stageH = rh
    renderer.setSize(rw, rh, false)
    camera.aspect = rw / rh
    camera.updateProjectionMatrix()
  }

  async function warmup () {
    if (warmedUp || disposed || !renderer || !scene || !camera) return
    warmedUp = true
    if (typeof renderer.compileAsync === 'function') {
      try { await renderer.compileAsync(scene, camera) } catch { /* 退化首帧编译 */ }
    }
  }

  function stats () {
    if (!renderer) return null
    return {
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries,
      gpuTextures: renderer.info.memory.textures,
      detailedBooks: bookEntries.size,
      dpr: activeDpr,
      textures: texPool?.stats?.() || null
    }
  }

  function dispose () {
    if (disposed) return
    disposed = true
    canvas?.removeEventListener('webglcontextlost', handleLost)
    canvas?.removeEventListener('webglcontextrestored', handleRestored)
    clearBooks()
    texPool?.disposeAll()
    texPool = null
    surfaceTex?.dispose()
    surfaceTex = null
    envRT?.dispose()
    envRT = null
    stripMesh?.dispose?.()
    shadowCasters?.dispose?.()
    contactAoMesh?.dispose?.()
    for (const r of [
      bookGeo, distantGeo, stripGeo,
      floorMesh?.geometry, floorMesh?.material,
      slotGlowMesh?.geometry, slotGlowMesh?.material,
      contactAoMesh?.geometry,
      sideMat, skirtMat, sharedBackMat,
      distantSideMat, distantTopMat, distantSkirtMat, distantFaceMat,
      stripMat, aoMat, shadowDepthMat, keyLight?.shadow
    ]) {
      r?.dispose?.()
    }
    scene?.clear()
    renderer?.dispose()
    stripMesh = shadowCasters = contactAoMesh = floorMesh = slotGlowMesh = booksGroup = null
    renderer = scene = camera = null
  }

  function replaceCanvas (nextCanvas) {
    if (!nextCanvas) return
    canvas?.removeEventListener('webglcontextlost', handleLost)
    canvas?.removeEventListener('webglcontextrestored', handleRestored)
    dispose()
    canvas = nextCanvas
    stageW = stageH = 0
    renderedFrames = 0
    slowFrameStreak = 0
    pendingDprDrop = false
    warmedUp = false
    lastShadowX = lastShadowZ = lastShadowFrustum = NaN
    disposed = false
    try {
      initRenderer()
    } catch (err) {
      disposed = true
      renderer = scene = camera = null
      throw err
    }
  }

  initRenderer()

  return {
    applyTheme,
    refreshFonts,
    rebuildBooks,
    syncDetailWindow,
    ensureBackPlaque,
    releasePlaque,
    updateVisualsAndRender,
    resize,
    warmup,
    stats,
    dispose,
    replaceCanvas
  }
}
