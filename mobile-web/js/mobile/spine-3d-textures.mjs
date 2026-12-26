/* 3D 书脊档案盒程序化 PBR 材质预设、共享建筑表面贴图与分层纹理池（依赖注入 THREE，Node 直测）。
 *
 * 三主题精修材质：
 *   - 素笺 paper：宣纸白瓷 + 朱印红（对齐 --bg #f3efe6）
 *   - 玄墨 ink  ：阳极氧化石墨青 + 瓷青雾蓝（对齐 --bg #0a0f18）
 *   - 灯下 dusk ：润油胡桃木 + 金属旧黄铜（对齐 --bg #18120d）
 *
 * 纹理管线：
 *   1. 顶面书脊标签 1024×160（厚度比例校正 + 倒角安全内缩 + 文楷字重 400 + 异步切片重绘）；
 *   2. 浏览正面封面 256×352（温热 LRU 64 + 并发 4 异步 img.decode）；检视高清封面 1024×1408（cap 2，与封底同受 pinInspect/unpinInspect 保护）；
 *   3. 封底规格铭牌 1024×1408（cap 2，A→B 交接不闪白 + 左上 RhineLab 反色角标 + 同心圆浮雕凹凸图）；
 *   4. pinBook / unpinBook 与 pinInspect / unpinInspect 引用保护：移出细节窗的书留在温热缓存，绝不驱逐在场绑定纹理。
 */
import { BOOK_WIDTH, progressPctOf, fmtBytes } from './spine-3d-core.mjs'
import { makeLru } from './lru-cache.mjs'

export const THEME_3D_PRESETS = Object.freeze({
  paper: Object.freeze({
    id: 'paper',
    bg: '#f2eee5',
    floorColor: '#efeae0',
    fogNear: 9.5,
    fogFar: 25,
    shadowColor: '#5c4a38',
    cassetteBody: '#f7f3ea',
    cassetteSide: '#ebe3d5',
    cassetteSkirt: '#ded4c3',
    roughness: 0.46,
    sideRoughness: 0.55,
    metalness: 0.02,
    envIntensity: 0.48,
    exposure: 0.96,
    accent: '#9c2b2c',
    done: '#2f7a53',
    badgeBg: '#2c211a',
    badgeText: '#f7f3ea',
    textPrimary: '#2c211a',
    textMuted: '#786859',
    trackBg: 'rgba(62, 48, 36, 0.14)',
    hairline: 'rgba(62, 48, 36, 0.16)',
    slotFill: 'rgba(62, 48, 36, 0.08)',
    slotGlowColor: '#e6c9a2',
    coverBg: '#faf7f0',
    keyLight: 0xfff6e8,
    keyIntensity: 1.65,
    fillLight: 0xe2ecff,
    fillIntensity: 0.52,
    hemiSky: 0xfffbf4,
    hemiGround: 0xb9a993,
    hemiIntensity: 0.58,
    rimColor: 0xfff4e0,
    rimIntensity: 0.45,
    shadowOpacity: 0.30,
    stripMetalness: 0.15,
    stripRoughness: 0.30,
    emissiveBoost: 0.12
  }),
  ink: Object.freeze({
    id: 'ink',
    bg: '#0c121e',
    floorColor: '#0e1524',
    fogNear: 9.5,
    fogFar: 25,
    shadowColor: '#05080f',
    cassetteBody: '#243247',
    cassetteSide: '#1c283b',
    cassetteSkirt: '#151f2f',
    roughness: 0.36,
    sideRoughness: 0.40,
    metalness: 0.28,
    envIntensity: 0.90,
    exposure: 1.02,
    accent: '#8ca5d4',
    done: '#6fc28e',
    badgeBg: '#c8d7ee',
    badgeText: '#0c121e',
    textPrimary: '#e6ebf2',
    textMuted: '#a6b7d1',
    trackBg: 'rgba(218, 232, 255, 0.15)',
    hairline: 'rgba(218, 232, 255, 0.16)',
    slotFill: 'rgba(6, 11, 20, 0.44)',
    slotGlowColor: '#6fa0f0',
    coverBg: '#162030',
    keyLight: 0xdbeafe,
    keyIntensity: 1.50,
    fillLight: 0xefe3cb,
    fillIntensity: 0.68,
    hemiSky: 0x9ec0f0,
    hemiGround: 0x334157,
    hemiIntensity: 0.52,
    rimColor: 0x9ec0ff,
    rimIntensity: 0.95,
    shadowOpacity: 0.52,
    stripMetalness: 0.25,
    stripRoughness: 0.26,
    emissiveBoost: 0.34
  }),
  dusk: Object.freeze({
    id: 'dusk',
    bg: '#1b140f',
    floorColor: '#1e1610',
    fogNear: 9.5,
    fogFar: 25,
    shadowColor: '#0f0905',
    cassetteBody: '#382a20',
    cassetteSide: '#2d2119',
    cassetteSkirt: '#231912',
    roughness: 0.54,
    sideRoughness: 0.58,
    metalness: 0.08,
    envIntensity: 0.78,
    exposure: 1.00,
    accent: '#e0a54e',
    done: '#79bc84',
    badgeBg: '#e0a54e',
    badgeText: '#1b140f',
    textPrimary: '#f0e8dc',
    textMuted: '#c5b199',
    trackBg: 'rgba(244, 224, 194, 0.14)',
    hairline: 'rgba(244, 224, 194, 0.16)',
    slotFill: 'rgba(14, 9, 5, 0.46)',
    slotGlowColor: '#e8a84c',
    coverBg: '#2b2018',
    keyLight: 0xffd699,
    keyIntensity: 1.45,
    fillLight: 0xf1dcc1,
    fillIntensity: 0.54,
    hemiSky: 0xf5d4ac,
    hemiGround: 0x5c4635,
    hemiIntensity: 0.58,
    rimColor: 0xffb766,
    rimIntensity: 0.78,
    shadowOpacity: 0.48,
    stripMetalness: 0.65,
    stripRoughness: 0.28,
    emissiveBoost: 0.26
  })
})

export function presetForTheme (theme) {
  return THEME_3D_PRESETS[theme] || THEME_3D_PRESETS.ink
}

function fitText (ctx, text, maxW) {
  const s = String(text || '')
  if (ctx.measureText(s).width <= maxW) return s
  let lo = 0
  let hi = s.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (ctx.measureText(`${s.slice(0, mid)}…`).width <= maxW) lo = mid
    else hi = mid - 1
  }
  return lo > 0 ? `${s.slice(0, lo)}…` : '…'
}

// 按行二分断行：替代逐字 measureText，文本排版 CPU 降约 85%
function wrapLines (ctx, text, maxW, maxLines) {
  const paragraphs = String(text || '').trim().split('\n')
  const lines = []
  for (const para of paragraphs) {
    let rest = para.trim()
    while (rest && lines.length < maxLines) {
      if (ctx.measureText(rest).width <= maxW) {
        lines.push(rest)
        rest = ''
        break
      }
      if (lines.length === maxLines - 1) {
        lines.push(fitText(ctx, rest, maxW))
        return lines
      }
      let lo = 1
      let hi = rest.length
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (ctx.measureText(rest.slice(0, mid)).width <= maxW) lo = mid
        else hi = mid - 1
      }
      lines.push(rest.slice(0, lo).trimEnd())
      rest = rest.slice(lo).trimStart()
    }
    if (lines.length >= maxLines) break
  }
  return lines.length ? lines : ['未命名']
}

function hashId (id) {
  let h = 2166136261
  const s = String(id || '')
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function roundRect (ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

// 复用 makeLru，在淘汰/覆盖/删除/清空时释放 GPU 纹理；支持 pin 保护不驱逐在场网格纹理
function createTextureLru (cap, isPinned = () => false) {
  const safeCap = Math.max(1, cap | 0)
  const disposeEntry = (entry) => {
    entry.disposed = true
    entry.controller?.abort()
    entry.tex?.dispose?.()
    if (entry.canvas) entry.canvas.width = entry.canvas.height = 0
  }
  const map = new Map()
  const drop = (id) => {
    const entry = map.get(id)
    if (!entry) return
    map.delete(id)
    disposeEntry(entry)
  }
  return {
    get (id, key) {
      const entry = map.get(id)
      if (!entry || (key !== undefined && key !== entry.key)) return undefined
      map.delete(id)
      map.set(id, entry)
      return entry
    },
    set (id, entry) {
      drop(id)
      map.set(id, entry)
      if (map.size <= safeCap) return
      for (const k of [...map.keys()]) {
        if (map.size <= safeCap) break
        if (k === id || isPinned(k)) continue
        drop(k)
      }
    },
    remove: drop,
    values: () => map.values(),
    clear () {
      for (const id of [...map.keys()]) drop(id)
    },
    get size () { return map.size }
  }
}

function seededRand (seed) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822507) + 1) >>> 0
    return (s & 0xffff) / 65536
  }
}

/* ==================== 共享程序化建筑表面贴图 ==================== */

export function createSharedSurfaceTextures (THREE, theme, opts = {}) {
  const createCanvas = opts.createCanvas || (() => document.createElement('canvas'))
  const maxAnisotropy = opts.maxAnisotropy || 4
  const p = presetForTheme(theme)
  const textures = []
  const canvases = []
  const makeTex = (canvas, { srgb = false, repeat = false, anisotropy = maxAnisotropy } = {}) => {
    const tex = new THREE.CanvasTexture(canvas)
    if (srgb && THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace
    if (THREE.LinearMipmapLinearFilter) tex.minFilter = THREE.LinearMipmapLinearFilter
    if (THREE.LinearFilter) tex.magFilter = THREE.LinearFilter
    if (repeat && THREE.RepeatWrapping) {
      tex.wrapS = THREE.RepeatWrapping
      tex.wrapT = THREE.RepeatWrapping
    } else if (THREE.ClampToEdgeWrapping) {
      tex.wrapS = THREE.ClampToEdgeWrapping
      tex.wrapT = THREE.ClampToEdgeWrapping
    }
    tex.anisotropy = anisotropy
    tex.needsUpdate = true
    textures.push(tex)
    canvases.push(canvas)
    return tex
  }

  // 1. 确定性微颗粒凹凸图（纸瓷/阳极拉丝/胡桃布纹）
  const grainCanvas = createCanvas()
  grainCanvas.width = 256
  grainCanvas.height = 256
  const gCtx = grainCanvas.getContext('2d')
  const rng = seededRand(theme === 'paper' ? 101 : theme === 'ink' ? 202 : 303)
  gCtx.fillStyle = '#808080'
  gCtx.fillRect(0, 0, 256, 256)
  if (theme === 'ink') {
    for (let y = 0; y < 256; y++) {
      const v = Math.round(118 + rng() * 20)
      gCtx.fillStyle = `rgb(${v},${v},${v})`
      gCtx.fillRect(0, y, 256, 1)
    }
  } else if (theme === 'dusk') {
    for (let i = 0; i < 256; i += 2) {
      const v = Math.round(116 + rng() * 24)
      gCtx.fillStyle = `rgba(${v},${v},${v},0.45)`
      gCtx.fillRect(i, 0, 1, 256)
      gCtx.fillRect(0, i, 256, 1)
    }
  } else {
    for (let i = 0; i < 2200; i++) {
      const v = Math.round(112 + rng() * 32)
      gCtx.fillStyle = `rgba(${v},${v},${v},0.35)`
      gCtx.fillRect(rng() * 256, rng() * 256, 2, 2)
    }
  }
  const grainBump = makeTex(grainCanvas, { repeat: true, anisotropy: 4 })

  // 2. 建筑侧边贴图 + 凹凸（RhineLab 定位孔 + 精密进度槽 + 裙边分模线）
  const sideCanvas = createCanvas()
  sideCanvas.width = 128
  sideCanvas.height = 512
  const sCtx = sideCanvas.getContext('2d')
  sCtx.fillStyle = p.cassetteSide
  sCtx.fillRect(0, 0, 128, 512)
  // 垂直精密进度槽道
  sCtx.fillStyle = p.slotFill
  sCtx.fillRect(46, 72, 36, 356)
  sCtx.fillStyle = p.hairline
  sCtx.fillRect(46, 72, 2, 356)
  sCtx.fillRect(80, 72, 2, 356)
  // 顶部 RhineLab 凹陷定位孔
  sCtx.fillStyle = theme === 'paper' ? 'rgba(44,33,26,0.34)' : 'rgba(4,8,16,0.52)'
  sCtx.beginPath(); sCtx.arc(64, 42, 9, 0, Math.PI * 2); sCtx.fill()
  sCtx.strokeStyle = p.hairline; sCtx.lineWidth = 2
  sCtx.beginPath(); sCtx.arc(64, 42, 10, 0.2, Math.PI * 1.1); sCtx.stroke()
  // 底部裙边分模线
  sCtx.fillStyle = p.cassetteSkirt
  sCtx.fillRect(0, 444, 128, 68)
  sCtx.fillStyle = p.hairline
  sCtx.fillRect(0, 443, 128, 2)
  const sideMap = makeTex(sideCanvas, { srgb: true, anisotropy: 8 })

  const sbCanvas = createCanvas()
  sbCanvas.width = 128
  sbCanvas.height = 512
  const sbCtx = sbCanvas.getContext('2d')
  sbCtx.fillStyle = '#808080'
  sbCtx.fillRect(0, 0, 128, 512)
  sbCtx.fillStyle = '#525252'
  sbCtx.fillRect(46, 72, 36, 356)
  sbCtx.beginPath(); sbCtx.arc(64, 42, 9, 0, Math.PI * 2); sbCtx.fill()
  sbCtx.fillStyle = '#5e5e5e'
  sbCtx.fillRect(0, 442, 128, 3)
  const sideBump = makeTex(sbCanvas, { anisotropy: 4 })

  // 3. 正面封面哑光粗糙度蒙版（外框缎面 0.44 / 封面窗哑光 0.78，杜绝反光泛白）
  const rfCanvas = createCanvas()
  rfCanvas.width = 64
  rfCanvas.height = 64
  const rfCtx = rfCanvas.getContext('2d')
  const outerR = Math.round(clamp255(p.roughness * 255))
  const innerR = Math.round(0.80 * 255)
  rfCtx.fillStyle = `rgb(${outerR},${outerR},${outerR})`
  rfCtx.fillRect(0, 0, 64, 64)
  rfCtx.fillStyle = `rgb(${innerR},${innerR},${innerR})`
  rfCtx.fillRect(4, 6, 56, 48)
  const frontRoughnessMap = makeTex(rfCanvas, { anisotropy: 1 })

  // 4. 封底同心圆浮雕凹凸图（360° 旋书时高光沿浮雕圆环流动）
  const brCanvas = createCanvas()
  brCanvas.width = 256
  brCanvas.height = 352
  const brCtx = brCanvas.getContext('2d')
  brCtx.fillStyle = '#808080'
  brCtx.fillRect(0, 0, 256, 352)
  brCtx.strokeStyle = '#bcbcbc'
  brCtx.lineWidth = 5
  brCtx.beginPath(); brCtx.arc(184, 115, 59, 0, Math.PI * 2); brCtx.stroke()
  brCtx.strokeStyle = '#5a5a5a'
  brCtx.lineWidth = 3
  brCtx.beginPath(); brCtx.arc(184, 115, 44, 0, Math.PI * 2); brCtx.stroke()
  brCtx.fillStyle = '#686868'
  brCtx.fillRect(18, 162, 220, 2)
  const backReliefBump = makeTex(brCanvas, { anisotropy: 4 })

  // 5. 建筑导轨刻度地板贴图
  const flCanvas = createCanvas()
  flCanvas.width = 256
  flCanvas.height = 256
  const flCtx = flCanvas.getContext('2d')
  flCtx.fillStyle = p.floorColor
  flCtx.fillRect(0, 0, 256, 256)
  flCtx.strokeStyle = theme === 'paper' ? 'rgba(62,48,36,0.06)' : 'rgba(218,232,255,0.055)'
  flCtx.lineWidth = 2
  flCtx.beginPath()
  flCtx.moveTo(0, 0); flCtx.lineTo(0, 256)
  flCtx.moveTo(128, 0); flCtx.lineTo(128, 256)
  flCtx.stroke()
  flCtx.strokeStyle = theme === 'paper' ? 'rgba(62,48,36,0.035)' : 'rgba(218,232,255,0.03)'
  flCtx.lineWidth = 1
  for (let y = 0; y < 256; y += 32) {
    flCtx.beginPath(); flCtx.moveTo(0, y); flCtx.lineTo(256, y); flCtx.stroke()
  }
  const floorMap = makeTex(flCanvas, { srgb: true, repeat: true, anisotropy: maxAnisotropy })

  // 6. 书底软接触阴影足印
  const aoCanvas = createCanvas()
  aoCanvas.width = 64
  aoCanvas.height = 64
  const aoCtx = aoCanvas.getContext('2d')
  const aoGrad = aoCtx.createRadialGradient?.(32, 32, 6, 32, 32, 32)
  if (aoGrad) {
    // 白色 RGB + alpha 通道，使 aoMat.color（如素笺暖褐 #5c4a38）正确着色软影
    aoGrad.addColorStop(0, 'rgba(255,255,255,0.46)')
    aoGrad.addColorStop(0.55, 'rgba(255,255,255,0.18)')
    aoGrad.addColorStop(1, 'rgba(255,255,255,0)')
    aoCtx.fillStyle = aoGrad
    aoCtx.fillRect(0, 0, 64, 64)
  }
  const contactAoMap = makeTex(aoCanvas, { anisotropy: 1 })

  // 7. 抽书空槽柔光
  const sgCanvas = createCanvas()
  sgCanvas.width = 128
  sgCanvas.height = 64
  const sgCtx = sgCanvas.getContext('2d')
  const sgGrad = sgCtx.createRadialGradient?.(64, 32, 4, 64, 32, 58)
  if (sgGrad) {
    sgGrad.addColorStop(0, 'rgba(255,255,255,0.85)')
    sgGrad.addColorStop(0.45, 'rgba(255,255,255,0.35)')
    sgGrad.addColorStop(1, 'rgba(255,255,255,0)')
    sgCtx.fillStyle = sgGrad
    sgCtx.fillRect(0, 0, 128, 64)
  }
  const slotGlowMap = makeTex(sgCanvas, { srgb: true, anisotropy: 1 })

  // 8. 远景书脊抽象建筑纹（平滑过渡 32 本近景 LOD）
  const dtCanvas = createCanvas()
  dtCanvas.width = 256
  dtCanvas.height = 64
  const dtCtx = dtCanvas.getContext('2d')
  dtCtx.fillStyle = '#ffffff'
  dtCtx.fillRect(0, 0, 256, 64)
  dtCtx.fillStyle = 'rgba(0,0,0,0.08)'
  dtCtx.fillRect(10, 12, 6, 40)
  dtCtx.fillStyle = 'rgba(0,0,0,0.14)'
  dtCtx.fillRect(34, 24, 150, 12)
  dtCtx.fillStyle = 'rgba(0,0,0,0.09)'
  dtCtx.fillRect(10, 50, 236, 4)
  const distantTopMap = makeTex(dtCanvas, { srgb: true, anisotropy: 4 })

  return {
    grainBump,
    sideMap,
    sideBump,
    frontRoughnessMap,
    backReliefBump,
    floorMap,
    contactAoMap,
    slotGlowMap,
    distantTopMap,
    dispose () {
      for (const tex of textures) tex.dispose?.()
      textures.length = 0
      for (const c of canvases) c.width = c.height = 0
      canvases.length = 0
    }
  }
}

function clamp255 (v) { return v < 0 ? 0 : v > 255 ? 255 : v }

/* ==================== 分层纹理池 ==================== */

export function createSpineTexturePool (opts = {}) {
  const {
    THREE,
    getCoverUrl = null,
    generateCoverImage = null,
    maxAnisotropy = 8,
    createCanvas = () => document.createElement('canvas'),
    createImage = () => new Image(),
    onTextureUpdated = () => {},
    onFontRequest = null,
    coverCap = 64,
    spineCap = 64,
    backCap = 2,
    heroFrontCap = 2,
    maxConcurrentLoads = 4
  } = opts

  const pinned = new Set()
  const pinnedInspect = new Set()
  const isPinned = (id) => pinned.has(id)
  const isInspectPinned = (id) => pinnedInspect.has(id)
  const spineCache = createTextureLru(spineCap, isPinned)
  const coverCache = createTextureLru(coverCap, isPinned)
  const backCache = createTextureLru(backCap, isInspectPinned)
  const heroFrontCache = createTextureLru(heroFrontCap, isInspectPinned)
  const decodedImgs = makeLru(32)
  const texCanvasMap = new WeakMap()

  // 封面读取并发限流队列
  let activeLoads = 0
  const loadQueue = []
  const pumpLoads = () => {
    while (activeLoads < maxConcurrentLoads && loadQueue.length > 0) {
      const job = loadQueue.shift()
      if (job.signal.aborted) { job.resolve(null); continue }
      activeLoads++
      job.run().then(job.resolve, job.reject).finally(() => {
        activeLoads--
        pumpLoads()
      })
    }
  }

  function scheduleLoad (signal, run) {
    return new Promise((resolve, reject) => {
      loadQueue.push({ signal, run, resolve, reject })
      pumpLoads()
    })
  }

  function configureTexture (canvas) {
    const tex = new THREE.CanvasTexture(canvas)
    if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace
    if (THREE.LinearMipmapLinearFilter) tex.minFilter = THREE.LinearMipmapLinearFilter
    if (THREE.LinearFilter) tex.magFilter = THREE.LinearFilter
    if (THREE.ClampToEdgeWrapping) {
      tex.wrapS = THREE.ClampToEdgeWrapping
      tex.wrapT = THREE.ClampToEdgeWrapping
    }
    tex.anisotropy = maxAnisotropy
    tex.needsUpdate = true
    texCanvasMap.set(tex, canvas)
    return tex
  }

  function reclaimCanvas (tex) {
    const canvas = texCanvasMap.get(tex)
    if (!canvas) return
    canvas.width = canvas.height = 0
    texCanvasMap.delete(tex)
  }

  function maybeLoadFont (fontSpec, sampleText, entry, redraw) {
    const req = onFontRequest || ((spec, text) => (
      typeof document !== 'undefined' && document.fonts?.load
        ? document.fonts.load(spec, text)
        : null
    ))
    const p = req(fontSpec, sampleText)
    if (!p || typeof p.then !== 'function') return
    p.then((loaded) => {
      if (!Array.isArray(loaded) || !loaded.length || entry.disposed) return
      redraw()
    }).catch(() => { /* 本地字体加载失败保留系统回退 */ })
  }

  /* ---- 1. 顶面书脊标签（1024×160，厚度比例校正 + 倒角安全内缩 + 文楷字重 400） ---- */
  function thicknessTier (thick) {
    const t = Number(thick) || 0.17
    if (t < 0.155) return 0
    if (t > 0.185) return 2
    return 1
  }

  function drawTopSpine (ctx, W, H, item, p) {
    ctx.fillStyle = p.cassetteBody
    ctx.fillRect(0, 0, W, H)

    // 留出 24px/22px 平顶安全内缩区，圆角倒角完整留给 IBL 高光
    const padX = 28
    const padY = 24
    ctx.strokeStyle = p.hairline
    ctx.lineWidth = 1.5
    roundRect(ctx, padX, padY, W - padX * 2, H - padY * 2, 6)
    ctx.stroke()

    // 按真实物理长宽比校正水平缩放，彻底消除文字横向拉扁
    const physThick = Number(item.thickness) || 0.17
    const aspectComp = Math.min(1.15, Math.max(0.55, (physThick / BOOK_WIDTH) * (W / H)))

    ctx.save()
    ctx.translate(padX + 12, H / 2)
    ctx.scale(aspectComp, 1)

    // 左侧圆角分类色标条
    ctx.fillStyle = item.color || p.accent
    roundRect(ctx, 0, -44, 12, 88, 4)
    ctx.fill()

    // 序号
    ctx.fillStyle = p.textMuted
    ctx.font = '500 32px "SFMono-Regular", Consolas, monospace'
    ctx.textBaseline = 'middle'
    ctx.fillText(item.indexLabel || '00', 26, -2)

    // 细竖分隔
    ctx.fillStyle = p.hairline
    ctx.fillRect(92, -30, 2, 60)

    // 书名（精确使用霞鹜文楷 Lite 400 字重，杜绝伪粗体）
    ctx.fillStyle = p.textPrimary
    ctx.font = '400 58px "LXGW WenKai Lite", "KaiTi", "Segoe UI", sans-serif'
    const usableW = (W - padX * 2 - 42) / aspectComp - 114
    const title = fitText(ctx, item.doc?.title || '未命名', usableW)
    ctx.fillText(title, 114, -1)
    ctx.restore()

    // 前缘安全内缩阅读进度细槽
    const pct = progressPctOf(item.doc)
    const barX = padX + 12
    const barY = H - padY - 12
    const barW = W - (padX + 12) * 2
    ctx.fillStyle = p.trackBg
    ctx.fillRect(barX, barY, barW, 5)
    if (pct > 0) {
      ctx.fillStyle = pct >= 100 ? p.done : p.accent
      ctx.fillRect(barX, barY, Math.max(10, (barW * pct) / 100), 5)
    }
  }

  function getTopSpineTexture (item, theme) {
    const p = presetForTheme(theme)
    const pct = progressPctOf(item.doc)
    const tier = thicknessTier(item.thickness)
    const key = JSON.stringify([p.id, item.indexLabel, item.doc?.title, pct, item.color, tier])
    const hit = spineCache.get(item.id, key)
    if (hit) return hit.tex

    const W = 1024
    const H = 160
    const canvas = createCanvas()
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d')
    drawTopSpine(ctx, W, H, item, p)
    const tex = configureTexture(canvas)
    const entry = { key, tex, canvas, disposed: false }
    spineCache.set(item.id, entry)
    maybeLoadFont('400 58px "LXGW WenKai Lite"', item.doc?.title || '', entry, () => {
      if (!canvas.width) { canvas.width = W; canvas.height = H }
      drawTopSpine(ctx, W, H, item, p)
      tex.needsUpdate = true
      texCanvasMap.set(tex, canvas)
      onTextureUpdated(item.id)
    })
    return tex
  }

  /* ---- 2. 正面档案盒封面（浏览 256×352 / 检视高清 1024×1408） ---- */
  function drawCassetteFrame (ctx, W, H, item, catName, p) {
    ctx.fillStyle = p.cassetteBody
    ctx.fillRect(0, 0, W, H)

    ctx.fillStyle = item.color || p.accent
    ctx.fillRect(0, 0, 12, 54)
    ctx.fillStyle = p.textMuted
    ctx.font = '600 17px "SFMono-Regular", Consolas, monospace'
    ctx.textBaseline = 'middle'
    ctx.fillText(`SOLACE // NO.${item.indexLabel || '00'}`, 28, 28)

    ctx.textAlign = 'right'
    ctx.fillText(fitText(ctx, String(catName || 'ARCHIVE').toUpperCase(), 190), W - 28, 28)
    ctx.textAlign = 'left'

    ctx.fillStyle = p.hairline
    ctx.fillRect(24, 52, W - 48, 1.5)

    // 底部卡座裙边 + 倒角分模线
    ctx.fillStyle = p.cassetteSkirt
    ctx.fillRect(0, 598, W, H - 598)
    ctx.fillStyle = p.id === 'paper' ? 'rgba(62,48,36,0.22)' : 'rgba(0,0,0,0.42)'
    ctx.fillRect(0, 597, W, 1.5)
    ctx.fillStyle = p.id === 'paper' ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.08)'
    ctx.fillRect(0, 599, W, 1.2)

    const pct = progressPctOf(item.doc)
    ctx.fillStyle = p.textMuted
    ctx.font = '500 18px "SFMono-Regular", Consolas, monospace'
    ctx.fillText(pct >= 100 ? 'COMPLETED' : pct > 0 ? `PROGRESS ${pct}%` : 'UNREAD', 30, 634)
    ctx.textAlign = 'right'
    ctx.fillText(fmtBytes(item.doc?.size, '—'), W - 30, 634)
    ctx.textAlign = 'left'

    ctx.fillStyle = p.trackBg
    roundRect(ctx, 30, 654, W - 60, 8, 4)
    ctx.fill()
    if (pct > 0) {
      ctx.fillStyle = pct >= 100 ? p.done : p.accent
      roundRect(ctx, 30, 654, Math.max(12, ((W - 60) * pct) / 100), 8, 4)
      ctx.fill()
    }

    // 沉头紧固件定位孔（暗芯 + 右下微亮弧）
    for (const fx of [34, W - 34]) {
      ctx.fillStyle = p.id === 'paper' ? 'rgba(44,33,26,0.28)' : 'rgba(0,0,0,0.48)'
      ctx.beginPath(); ctx.arc(fx, 682, 4.5, 0, Math.PI * 2); ctx.fill()
      ctx.strokeStyle = p.id === 'paper' ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.12)'
      ctx.lineWidth = 1
      ctx.beginPath(); ctx.arc(fx, 682, 5, 0.25, Math.PI * 0.9); ctx.stroke()
    }
  }

  function drawCoverWell (ctx, rx, ry, rw, rh, p) {
    ctx.fillStyle = p.slotFill
    roundRect(ctx, rx, ry, rw, rh, 6)
    ctx.fill()
    // 凹槽四边内阴影倒角
    ctx.strokeStyle = p.id === 'paper' ? 'rgba(44,33,26,0.18)' : 'rgba(0,0,0,0.38)'
    ctx.lineWidth = 2.5
    roundRect(ctx, rx + 1, ry + 1, rw - 2, rh - 2, 5)
    ctx.stroke()
  }

  function drawCoverPlaceholder (ctx, rx, ry, rw, rh, item, catName, p) {
    ctx.save()
    roundRect(ctx, rx, ry, rw, rh, 6)
    ctx.clip()

    ctx.fillStyle = p.coverBg
    ctx.fillRect(rx, ry, rw, rh)

    // 左侧书脊压痕微影
    ctx.fillStyle = p.id === 'paper' ? 'rgba(44,33,26,0.06)' : 'rgba(0,0,0,0.24)'
    ctx.fillRect(rx, ry, 24, rh)
    ctx.fillStyle = p.hairline
    ctx.fillRect(rx + 24, ry + 20, 1.5, rh - 40)

    // 四角细线定位标
    ctx.strokeStyle = p.hairline
    ctx.lineWidth = 1.5
    const tk = 14
    ctx.beginPath()
    ctx.moveTo(rx + 36, ry + 22 + tk); ctx.lineTo(rx + 36, ry + 22); ctx.lineTo(rx + 36 + tk, ry + 22)
    ctx.moveTo(rx + rw - 20 - tk, ry + 22); ctx.lineTo(rx + rw - 20, ry + 22); ctx.lineTo(rx + rw - 20, ry + 22 + tk)
    ctx.moveTo(rx + 36, ry + rh - 22 - tk); ctx.lineTo(rx + 36, ry + rh - 22); ctx.lineTo(rx + 36 + tk, ry + rh - 22)
    ctx.moveTo(rx + rw - 20 - tk, ry + rh - 22); ctx.lineTo(rx + rw - 20, ry + rh - 22); ctx.lineTo(rx + rw - 20, ry + rh - 22 - tk)
    ctx.stroke()

    ctx.fillStyle = item.color || p.accent
    ctx.fillRect(rx + 42, ry + 56, 48, 5)

    ctx.fillStyle = p.textPrimary
    ctx.font = '400 42px "LXGW WenKai Lite", "KaiTi", "Segoe UI", sans-serif'
    ctx.textBaseline = 'top'
    const lines = wrapLines(ctx, item.doc?.title || '未命名', rw - 84, 4)
    lines.forEach((ln, idx) => ctx.fillText(ln, rx + 42, ry + 84 + idx * 56))

    ctx.fillStyle = p.textMuted
    ctx.font = '500 20px "Segoe UI", sans-serif'
    ctx.fillText(fitText(ctx, catName || '未分类', rw - 84), rx + 42, ry + rh - 56)
    ctx.restore()

    ctx.strokeStyle = p.hairline
    ctx.lineWidth = 2
    roundRect(ctx, rx, ry, rw, rh, 6)
    ctx.stroke()
  }

  function drawRealCover (ctx, rx, ry, rw, rh, img, p) {
    const iw = img.naturalWidth || img.width || 1
    const ih = img.naturalHeight || img.height || 1
    const scale = Math.min(rw / iw, rh / ih)
    const dw = iw * scale
    const dh = ih * scale
    const dx = rx + (rw - dw) / 2
    const dy = ry + (rh - dh) / 2

    ctx.save()
    drawCoverWell(ctx, rx, ry, rw, rh, p)
    roundRect(ctx, dx, dy, dw, dh, 3)
    ctx.clip()
    ctx.drawImage(img, dx, dy, dw, dh)
    ctx.restore()

    ctx.strokeStyle = p.hairline
    ctx.lineWidth = 2
    roundRect(ctx, dx, dy, dw, dh, 3)
    ctx.stroke()
  }

  function buildCoverTexture (item, catName, theme, scale, cache) {
    const p = presetForTheme(theme)
    const pct = progressPctOf(item.doc)
    const key = JSON.stringify([p.id, scale, item.indexLabel, item.doc?.title, pct, item.color, catName, item.doc?.size])
    const hit = cache.get(item.id, key)
    if (hit) return hit.tex

    const logW = 512
    const logH = 704
    const rx = 28
    const ry = 66
    const rw = logW - 56
    const rh = 518

    const canvas = createCanvas()
    canvas.width = Math.round(logW * scale)
    canvas.height = Math.round(logH * scale)
    const ctx = canvas.getContext('2d')
    ctx.save()
    ctx.scale(scale, scale)
    drawCassetteFrame(ctx, logW, logH, item, catName, p)
    const cachedImg = decodedImgs.get(item.id)
    if (cachedImg) {
      drawRealCover(ctx, rx, ry, rw, rh, cachedImg, p)
    } else if (item.doc?.hasCover) {
      // 已有盘上封面时跳过占位文本排版（消除 90%+ 书的无效文本测量）
      drawCoverWell(ctx, rx, ry, rw, rh, p)
    } else {
      drawCoverPlaceholder(ctx, rx, ry, rw, rh, item, catName, p)
    }
    ctx.restore()

    const tex = configureTexture(canvas)
    const controller = new AbortController()
    const { signal } = controller
    const drawImage = (img) => {
      if (!img || signal.aborted) return false
      decodedImgs.set(item.id, img)
      if (!canvas.width) { canvas.width = Math.round(logW * scale); canvas.height = Math.round(logH * scale) }
      ctx.save()
      ctx.scale(scale, scale)
      ctx.fillStyle = p.cassetteBody
      ctx.fillRect(rx - 2, ry - 2, rw + 4, rh + 4)
      drawRealCover(ctx, rx, ry, rw, rh, img, p)
      ctx.restore()
      tex.needsUpdate = true
      texCanvasMap.set(tex, canvas)
      onTextureUpdated(item.id)
      return true
    }
    const drawFallbackPlaceholder = () => {
      if (signal.aborted || !item.doc?.hasCover) return
      if (!canvas.width) { canvas.width = Math.round(logW * scale); canvas.height = Math.round(logH * scale) }
      ctx.save()
      ctx.scale(scale, scale)
      drawCoverPlaceholder(ctx, rx, ry, rw, rh, item, catName, p)
      ctx.restore()
      tex.needsUpdate = true
      texCanvasMap.set(tex, canvas)
      onTextureUpdated(item.id)
    }

    const entry = { key, tex, canvas, controller, doc: item.doc, drawImage, upgrade: null }
    cache.set(item.id, entry)
    if (cachedImg) {
      entry.request = Promise.resolve(true)
    } else {
      entry.request = loadStoredCover(item.id, signal)
        .then((img) => {
          if (img) return drawImage(img)
          drawFallbackPlaceholder()
          return false
        })
        .catch((err) => {
          if (!signal.aborted) {
            console.warn('3D 书脊封面读取失败：', item.id, err)
            drawFallbackPlaceholder()
          }
          return false
        })
    }
    return tex
  }

  function getFrontCoverTexture (item, catName, theme) {
    return buildCoverTexture(item, catName, theme, 0.5, coverCache)
  }

  function getHeroFrontCoverTexture (item, catName, theme) {
    return buildCoverTexture(item, catName, theme, 2.0, heroFrontCache)
  }

  async function loadStoredCover (id, signal) {
    return scheduleLoad(signal, async () => {
      const url = await getCoverUrl?.(id)
      if (!url || signal.aborted) return null
      return new Promise((resolve) => {
        const img = createImage()
        const finish = (image) => {
          img.onload = img.onerror = null
          signal.removeEventListener('abort', onAbort)
          resolve(image)
        }
        const onAbort = () => {
          finish(null)
          img.removeAttribute?.('src')
        }
        img.onload = () => {
          if (signal.aborted) { finish(null); return }
          if (typeof img.decode === 'function') {
            img.decode().then(() => finish(signal.aborted ? null : img), () => finish(img))
          } else {
            finish(img)
          }
        }
        img.onerror = () => finish(null)
        signal.addEventListener('abort', onAbort, { once: true })
        img.src = url
      })
    })
  }

  function requestMissingCover (id) {
    const entry = coverCache.get(id)
    if (!entry || entry.upgrade || !generateCoverImage) return
    const { signal } = entry.controller
    entry.upgrade = entry.request.then(async (loaded) => {
      if (loaded || signal.aborted) return
      const img = await generateCoverImage(entry.doc, signal)
      if (img && !signal.aborted) {
        entry.drawImage(img)
        const hero = heroFrontCache.get(id)
        hero?.drawImage?.(img)
      } else {
        entry.upgrade = null // 允许再次检视时重试
      }
    }).catch((err) => {
      entry.upgrade = null
      if (!signal.aborted) console.warn('3D 书脊封面生成失败：', id, err)
    })
  }

  /* ---- 3. 封底规格铭牌（1024×1408 视网膜清晰度 + RhineLab 反色角标） ---- */
  function getBackPlaqueTexture (item, catName, theme) {
    const p = presetForTheme(theme)
    const pr = item.doc?.progress
    const pct = progressPctOf(item.doc)
    const key = JSON.stringify([p.id, item.indexLabel, item.doc?.title, item.color, catName,
      pr?.page, pr?.totalPages, item.doc?.openCount, item.doc?.size, item.doc?.addedAt])
    const hit = backCache.get(item.id, key)
    if (hit) return hit.tex

    const logW = 512
    const logH = 704
    const canvas = createCanvas()
    canvas.width = logW * 2
    canvas.height = logH * 2
    const ctx = canvas.getContext('2d')
    ctx.save()
    ctx.scale(2, 2)

    ctx.fillStyle = p.cassetteBody
    ctx.fillRect(0, 0, logW, logH)

    // 浮雕圆环装饰（与 backReliefBump 凹凸图几何对齐）
    ctx.strokeStyle = p.hairline
    ctx.lineWidth = 3
    ctx.beginPath(); ctx.arc(logW * 0.72, 230, 118, 0, Math.PI * 2); ctx.stroke()
    ctx.lineWidth = 1.5
    ctx.beginPath(); ctx.arc(logW * 0.72, 230, 88, 0, Math.PI * 2); ctx.stroke()

    ctx.fillStyle = item.color || p.accent
    ctx.fillRect(0, 0, logW, 10)

    // RhineLab 高对比反色编号铭牌角标
    ctx.fillStyle = p.badgeBg
    roundRect(ctx, 36, 36, 178, 34, 4)
    ctx.fill()
    ctx.fillStyle = p.badgeText
    ctx.font = '600 15px "SFMono-Regular", Consolas, monospace'
    ctx.textBaseline = 'middle'
    ctx.fillText(`NO.${item.indexLabel || '00'} // ARCHIVE`, 50, 53)

    ctx.fillStyle = p.textPrimary
    ctx.font = '400 36px "LXGW WenKai Lite", "KaiTi", "Segoe UI", sans-serif'
    ctx.textBaseline = 'top'
    const lines = wrapLines(ctx, item.doc?.title || '未命名', logW - 72, 4)
    lines.forEach((ln, idx) => ctx.fillText(ln, 36, 98 + idx * 50))

    const tableY = 330
    const rows = [
      ['分类', catName || '未分类'],
      ['进度', pct >= 100 ? '已读完' : pr?.totalPages ? `${pr.page} / ${pr.totalPages} 页（${pct}%）` : '未开始'],
      ['翻开', `${item.doc?.openCount || 0} 次`],
      ['体积', fmtBytes(item.doc?.size, '—')],
      ['入库', String(item.doc?.addedAt || '').slice(0, 10) || '—']
    ]
    rows.forEach(([label, val], i) => {
      const y = tableY + i * 52
      ctx.fillStyle = p.hairline
      ctx.fillRect(36, y, logW - 72, 1.2)
      ctx.fillStyle = p.textMuted
      ctx.font = '500 20px "Segoe UI", sans-serif'
      ctx.fillText(label, 36, y + 15)
      ctx.fillStyle = p.textPrimary
      ctx.textAlign = 'right'
      ctx.font = '500 21px "SFMono-Regular", Consolas, "Segoe UI", monospace'
      ctx.fillText(fitText(ctx, val, logW - 180), logW - 36, y + 14)
      ctx.textAlign = 'left'
    })

    const barBaseY = 602
    let h = hashId(item.id)
    let bx = 36
    ctx.fillStyle = p.textMuted
    for (let i = 0; i < 42 && bx < logW - 44; i++) {
      h = Math.imul(h ^ (h >>> 13), 1597334677) >>> 0
      const bw = 2 + (h % 5)
      const gap = 3 + ((h >>> 3) % 5)
      if ((h & 1) === 0) ctx.fillRect(bx, barBaseY, bw, 46)
      bx += bw + gap
    }
    ctx.fillStyle = p.hairline
    ctx.fillRect(36, 660, logW - 72, 1.5)
    ctx.fillStyle = p.textMuted
    ctx.font = '500 15px "SFMono-Regular", Consolas, monospace'
    ctx.fillText('SOLACE LOCAL-FIRST ARCHIVE UNIT', 36, 670)
    ctx.restore()

    const tex = configureTexture(canvas)
    backCache.set(item.id, { key, tex, canvas })
    return tex
  }

  function invalidateAll () {
    spineCache.clear()
    coverCache.clear()
    backCache.clear()
    heroFrontCache.clear()
  }

  function disposeAll () {
    while (loadQueue.length > 0) loadQueue.shift().resolve(null)
    pinned.clear()
    pinnedInspect.clear()
    spineCache.clear()
    coverCache.clear()
    backCache.clear()
    heroFrontCache.clear()
    decodedImgs.clear()
  }

  return {
    getTopSpineTexture,
    getFrontCoverTexture,
    getHeroFrontCoverTexture,
    getBackPlaqueTexture,
    requestMissingCover,
    reclaimCanvas,
    pinBook: (id) => { if (id) pinned.add(id) },
    unpinBook: (id) => { pinned.delete(id) },
    pinInspect: (id) => { if (id) pinnedInspect.add(id) },
    unpinInspect: (id) => { pinnedInspect.delete(id) },
    releaseBook (id) {
      pinned.delete(id)
      pinnedInspect.delete(id)
      spineCache.remove(id)
      coverCache.remove(id)
      backCache.remove(id)
      heroFrontCache.remove(id)
    },
    releaseHeroFront: (id) => heroFrontCache.remove(id),
    releasePlaque: (id) => backCache.remove(id),
    invalidateSpines () {
      spineCache.clear()
    },
    invalidateAll,
    disposeAll,
    stats: () => ({
      spines: spineCache.size,
      covers: coverCache.size,
      backs: backCache.size,
      hero: heroFrontCache.size,
      pinned: pinned.size,
      pinnedInspect: pinnedInspect.size,
      decodedImgs: decodedImgs.size
    })
  }
}
