/* 3D 书脊档案盒程序化材质预设与纹理池（依赖注入 THREE，Node 可直测）。
 *
 * 三类 CanvasTexture：
 *   1. 顶面书脊标签（512×128）：序号、分类色标、智能截断书名、阅读进度刻槽；
 *   2. 正面档案盒封面（512×704）：工业档案盒框架 + 同源直读真实 PDF 封面
 *      （window.solace.getCoverUrl，零 base64 过桥、零 blob URL，严守 CSP）；
 *   3. 封底规格铭牌（512×704）：仅在抬升时懒创建，供 360° 旋书端详。
 * 纹理池容量与近景网格数量配套。网格移出时显式释放对应纹理。
 */
import { progressPctOf } from './spine-3d-core.mjs'

export const THEME_3D_PRESETS = Object.freeze({
  paper: Object.freeze({
    id: 'paper',
    bg: '#eee9df',
    fogNear: 14,
    fogFar: 30,
    shadowColor: '#594632',
    cassetteBody: '#f3ebdd',
    cassetteSide: '#dfd1ba',
    cassetteSkirt: '#cabba5',
    roughness: 0.57,
    metalness: 0.025,
    accent: '#9c2b2c',
    done: '#2f7a53',
    textPrimary: '#2c211a',
    textMuted: '#786859',
    trackBg: 'rgba(62, 48, 36, 0.14)',
    hairline: 'rgba(62, 48, 36, 0.16)',
    slotFill: 'rgba(62, 48, 36, 0.08)',
    coverBg: '#f6f2e8',
    keyLight: 0xfff4de,
    keyIntensity: 2.0,
    fillLight: 0xe9efff,
    fillIntensity: 0.67,
    hemiSky: 0xfffbf4,
    hemiGround: 0xb9a993,
    hemiIntensity: 1.31,
    rimColor: 0xfff4e0,
    rimIntensity: 0.56,
    shadowOpacity: 0.30,
    emissiveBoost: 0.045
  }),
  ink: Object.freeze({
    id: 'ink',
    bg: '#18202d',
    fogNear: 13,
    fogFar: 30,
    shadowColor: '#090e16',
    cassetteBody: '#3c4b61',
    cassetteSide: '#465669',
    cassetteSkirt: '#344257',
    roughness: 0.48,
    metalness: 0.055,
    accent: '#8ca5d4',
    done: '#6fc28e',
    textPrimary: '#e6ebf2',
    textMuted: '#b5c3d9',
    trackBg: 'rgba(218, 232, 255, 0.14)',
    hairline: 'rgba(218, 232, 255, 0.15)',
    slotFill: 'rgba(12, 23, 39, 0.32)',
    coverBg: '#2c394d',
    keyLight: 0xe0edff,
    keyIntensity: 2.2,
    fillLight: 0xf3e7cf,
    fillIntensity: 0.84,
    hemiSky: 0xbed4f2,
    hemiGround: 0x5d6c86,
    hemiIntensity: 1.52,
    rimColor: 0xabc8ff,
    rimIntensity: 0.82,
    shadowOpacity: 0.50,
    emissiveBoost: 0.10
  }),
  dusk: Object.freeze({
    id: 'dusk',
    bg: '#271d17',
    fogNear: 13,
    fogFar: 30,
    shadowColor: '#190f09',
    cassetteBody: '#5a4537',
    cassetteSide: '#655040',
    cassetteSkirt: '#4a382b',
    roughness: 0.54,
    metalness: 0.055,
    accent: '#e0a54e',
    done: '#79bc84',
    textPrimary: '#f0e8dc',
    textMuted: '#c8b59e',
    trackBg: 'rgba(244, 224, 194, 0.14)',
    hairline: 'rgba(244, 224, 194, 0.16)',
    slotFill: 'rgba(18, 11, 6, 0.38)',
    coverBg: '#49372d',
    keyLight: 0xffdeb1,
    keyIntensity: 2.05,
    fillLight: 0xf1dcc1,
    fillIntensity: 0.77,
    hemiSky: 0xf5d8b5,
    hemiGround: 0x7b604b,
    hemiIntensity: 1.42,
    rimColor: 0xffbf79,
    rimIntensity: 0.67,
    shadowOpacity: 0.46,
    emissiveBoost: 0.085
  })
})

export function presetForTheme (theme) {
  return THEME_3D_PRESETS[theme] || THEME_3D_PRESETS.ink
}

function fmtSize (bytes) {
  const n = Number(bytes) || 0
  if (n <= 0) return '—'
  const mb = n / 1048576
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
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

function wrapLines (ctx, text, maxW, maxLines) {
  const chars = Array.from(String(text || '').trim())
  const lines = []
  let line = ''
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (ch === '\n') {
      lines.push(line)
      line = ''
      if (lines.length === maxLines) break
      continue
    }
    const next = line + ch
    if (ctx.measureText(next).width > maxW && line.length > 0) {
      if (lines.length === maxLines - 1) {
        lines.push(fitText(ctx, line + chars.slice(i).join(''), maxW))
        return lines
      }
      lines.push(line)
      line = ch === ' ' ? '' : ch
    } else {
      line = next
    }
  }
  if (line && lines.length < maxLines) lines.push(line)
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

// 简洁的带 dispose 回调 LRU（淘汰与清空时及时释放 GPU 纹理）
function createTextureLru (cap) {
  const map = new Map()
  const safeCap = Math.max(1, cap | 0)
  const remove = (id) => {
    const entry = map.get(id)
    if (!entry) return
    map.delete(id)
    entry.controller?.abort()
    entry.tex.dispose()
    entry.canvas.width = entry.canvas.height = 0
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
      remove(id)
      map.set(id, entry)
      while (map.size > safeCap) {
        remove(map.keys().next().value)
      }
    },
    remove,
    clear () {
      for (const id of map.keys()) remove(id)
    },
    get size () { return map.size }
  }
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

export function createSpineTexturePool (opts = {}) {
  const {
    THREE,
    getCoverUrl = null,
    generateCoverImage = null,
    maxAnisotropy = 4,
    createCanvas = () => document.createElement('canvas'),
    createImage = () => new Image(),
    onTextureUpdated = () => {},
    coverCap = 48,
    spineCap = 96,
    backCap = 16
  } = opts

  const spineCache = createTextureLru(spineCap)
  const coverCache = createTextureLru(coverCap)
  const backCache = createTextureLru(backCap)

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
    return tex
  }

  /* ---- 1. 顶面书脊标签（512×128，3/4 俯视清晰直读） ---- */
  function drawTopSpine (ctx, W, H, item, p) {
    ctx.fillStyle = p.cassetteBody
    ctx.fillRect(0, 0, W, H)

    // 极细腻边缘倒角线
    ctx.strokeStyle = p.hairline
    ctx.lineWidth = 2
    ctx.strokeRect(1, 1, W - 2, H - 2)

    // 左侧分类色标块
    ctx.fillStyle = item.color || p.accent
    ctx.fillRect(0, 0, 14, H)

    // 序号
    ctx.fillStyle = p.textMuted
    ctx.font = '600 30px "SFMono-Regular", Consolas, monospace'
    ctx.textBaseline = 'middle'
    ctx.fillText(item.indexLabel || '00', 26, H * 0.48)

    // 细竖分隔
    ctx.fillStyle = p.hairline
    ctx.fillRect(96, 27, 1.5, H - 54)

    // 书名（霞鹜文楷优先 + 系统无衬线回退）
    ctx.fillStyle = p.textPrimary
    ctx.font = '600 49px "LXGW WenKai Lite", "KaiTi", "Segoe UI", sans-serif'
    const title = fitText(ctx, item.doc?.title || '未命名', W - 132)
    ctx.fillText(title, 111, H * 0.48)

    // 前缘阅读进度细光槽
    const pct = progressPctOf(item.doc)
    const barX = 14
    const barY = H - 14
    const barW = W - 28
    const barH = 6
    ctx.fillStyle = p.trackBg
    ctx.fillRect(barX, barY, barW, barH)
    if (pct > 0) {
      ctx.fillStyle = pct >= 100 ? p.done : p.accent
      ctx.fillRect(barX, barY, Math.max(8, (barW * pct) / 100), barH)
    }
  }

  function getTopSpineTexture (item, theme) {
    const p = presetForTheme(theme)
    const pct = progressPctOf(item.doc)
    const key = JSON.stringify([p.id, item.indexLabel, item.doc?.title, pct, item.color])
    const hit = spineCache.get(item.id, key)
    if (hit) return hit.tex

    const W = 512
    const H = 128
    const canvas = createCanvas()
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d')
    drawTopSpine(ctx, W, H, item, p)
    const tex = configureTexture(canvas)
    spineCache.set(item.id, { key, tex, canvas })
    return tex
  }

  /* ---- 2. 正面档案盒封面（512×704，真封面异步直读合成） ---- */
  function drawCassetteFrame (ctx, W, H, item, catName, p) {
    ctx.fillStyle = p.cassetteBody
    ctx.fillRect(0, 0, W, H)

    // 顶部微导头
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

    // 底部卡座裙边装饰与进度条
    ctx.fillStyle = p.cassetteSkirt
    ctx.fillRect(0, 598, W, H - 598)
    ctx.fillStyle = p.hairline
    ctx.fillRect(0, 598, W, 1.5)

    const pct = progressPctOf(item.doc)
    ctx.fillStyle = p.textMuted
    ctx.font = '500 18px "SFMono-Regular", Consolas, monospace'
    ctx.fillText(pct >= 100 ? 'COMPLETED' : pct > 0 ? `PROGRESS ${pct}%` : 'UNREAD', 30, 634)
    ctx.textAlign = 'right'
    ctx.fillText(fmtSize(item.doc?.size), W - 30, 634)
    ctx.textAlign = 'left'

    ctx.fillStyle = p.trackBg
    roundRect(ctx, 30, 654, W - 60, 8, 4)
    ctx.fill()
    if (pct > 0) {
      ctx.fillStyle = pct >= 100 ? p.done : p.accent
      roundRect(ctx, 30, 654, Math.max(12, ((W - 60) * pct) / 100), 8, 4)
      ctx.fill()
    }

    // 工业盒底角定位孔
    ctx.fillStyle = p.hairline
    ctx.beginPath()
    ctx.arc(34, 682, 4, 0, Math.PI * 2)
    ctx.arc(W - 34, 682, 4, 0, Math.PI * 2)
    ctx.fill()
  }

  function drawCoverPlaceholder (ctx, rx, ry, rw, rh, item, catName, p) {
    ctx.save()
    roundRect(ctx, rx, ry, rw, rh, 6)
    ctx.clip()

    ctx.fillStyle = p.coverBg
    ctx.fillRect(rx, ry, rw, rh)

    ctx.fillStyle = p.hairline
    ctx.fillRect(rx + 20, ry + 24, 2, rh - 48)

    ctx.fillStyle = item.color || p.accent
    ctx.fillRect(rx + 36, ry + 48, 44, 6)

    ctx.fillStyle = p.textPrimary
    ctx.font = '600 40px "LXGW WenKai Lite", "KaiTi", "Segoe UI", sans-serif'
    ctx.textBaseline = 'top'
    const lines = wrapLines(ctx, item.doc?.title || '未命名', rw - 72, 4)
    lines.forEach((ln, idx) => ctx.fillText(ln, rx + 36, ry + 78 + idx * 54))

    ctx.fillStyle = p.textMuted
    ctx.font = '500 20px "Segoe UI", sans-serif'
    ctx.fillText(fitText(ctx, catName || '未分类', rw - 72), rx + 36, ry + rh - 56)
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
    ctx.fillStyle = p.slotFill
    roundRect(ctx, rx, ry, rw, rh, 6)
    ctx.fill()
    roundRect(ctx, dx, dy, dw, dh, 3)
    ctx.clip()
    ctx.drawImage(img, dx, dy, dw, dh)
    ctx.restore()

    ctx.strokeStyle = p.hairline
    ctx.lineWidth = 2
    roundRect(ctx, dx, dy, dw, dh, 3)
    ctx.stroke()
  }

  function getFrontCoverTexture (item, catName, theme) {
    const p = presetForTheme(theme)
    const pct = progressPctOf(item.doc)
    const key = JSON.stringify([p.id, item.indexLabel, item.doc?.title, pct, item.color, catName, item.doc?.size])
    const hit = coverCache.get(item.id, key)
    if (hit) return hit.tex

    const W = 512
    const H = 704
    const rx = 28
    const ry = 66
    const rw = W - 56
    const rh = 518

    const canvas = createCanvas()
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d')
    drawCassetteFrame(ctx, W, H, item, catName, p)
    drawCoverPlaceholder(ctx, rx, ry, rw, rh, item, catName, p)
    const tex = configureTexture(canvas)
    const controller = new AbortController()
    const { signal } = controller
    const drawImage = (img) => {
      if (!img || signal.aborted) return false
      ctx.fillStyle = p.cassetteBody
      ctx.fillRect(rx - 2, ry - 2, rw + 4, rh + 4)
      drawRealCover(ctx, rx, ry, rw, rh, img, p)
      tex.needsUpdate = true
      onTextureUpdated(item.id)
      return true
    }
    const entry = { key, tex, canvas, controller, doc: item.doc, drawImage }
    coverCache.set(item.id, entry)
    entry.request = loadStoredCover(item.id, signal).then(drawImage).catch(() => false)
    return tex
  }

  async function loadStoredCover (id, signal) {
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
      img.onload = () => finish(img)
      img.onerror = () => finish(null)
      signal.addEventListener('abort', onAbort, { once: true })
      img.src = url
    })
  }

  function requestMissingCover (id) {
    const entry = coverCache.get(id)
    if (!entry || entry.upgrade || !generateCoverImage) return
    const { signal } = entry.controller
    entry.upgrade = entry.request.then(async (loaded) => {
      if (loaded || signal.aborted) return
      entry.drawImage(await generateCoverImage(entry.doc, signal))
    }).catch(() => { /* PDF 无法生成时保留书名封面 */ })
  }

  /* ---- 3. 封底规格铭牌（512×704，仅抬升检视时懒创建） ---- */
  function getBackPlaqueTexture (item, catName, theme) {
    const p = presetForTheme(theme)
    const pr = item.doc?.progress
    const pct = progressPctOf(item.doc)
    const key = JSON.stringify([p.id, item.indexLabel, item.doc?.title, item.color, catName,
      pr?.page, pr?.totalPages, item.doc?.openCount, item.doc?.size, item.doc?.addedAt])
    const hit = backCache.get(item.id, key)
    if (hit) return hit.tex

    const W = 512
    const H = 704
    const canvas = createCanvas()
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d')

    ctx.fillStyle = p.cassetteBody
    ctx.fillRect(0, 0, W, H)

    // 浮雕圆环装饰
    ctx.strokeStyle = p.hairline
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.arc(W * 0.72, 230, 118, 0, Math.PI * 2)
    ctx.stroke()
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.arc(W * 0.72, 230, 88, 0, Math.PI * 2)
    ctx.stroke()

    ctx.fillStyle = item.color || p.accent
    ctx.fillRect(0, 0, W, 10)

    ctx.fillStyle = p.textMuted
    ctx.font = '600 18px "SFMono-Regular", Consolas, monospace'
    ctx.textBaseline = 'top'
    ctx.fillText(`SPECIFICATION // FILE ${item.indexLabel || '00'}`, 36, 40)

    ctx.fillStyle = p.textPrimary
    ctx.font = '600 34px "LXGW WenKai Lite", "KaiTi", "Segoe UI", sans-serif'
    const lines = wrapLines(ctx, item.doc?.title || '未命名', W - 72, 4)
    lines.forEach((ln, idx) => ctx.fillText(ln, 36, 92 + idx * 48))

    const tableY = 326
    const rows = [
      ['分类', catName || '未分类'],
      ['进度', pct >= 100 ? '已读完' : pr?.totalPages ? `${pr.page} / ${pr.totalPages} 页（${pct}%）` : '未开始'],
      ['翻开', `${item.doc?.openCount || 0} 次`],
      ['体积', fmtSize(item.doc?.size)],
      ['入库', String(item.doc?.addedAt || '').slice(0, 10) || '—']
    ]
    rows.forEach(([label, val], i) => {
      const y = tableY + i * 52
      ctx.fillStyle = p.hairline
      ctx.fillRect(36, y, W - 72, 1.2)
      ctx.fillStyle = p.textMuted
      ctx.font = '500 20px "Segoe UI", sans-serif'
      ctx.fillText(label, 36, y + 15)
      ctx.fillStyle = p.textPrimary
      ctx.textAlign = 'right'
      ctx.font = '500 21px "SFMono-Regular", Consolas, "Segoe UI", monospace'
      ctx.fillText(fitText(ctx, val, W - 180), W - 36, y + 14)
      ctx.textAlign = 'left'
    })

    // 底部确定性条形码装饰
    const barBaseY = 602
    let h = hashId(item.id)
    let bx = 36
    ctx.fillStyle = p.textMuted
    for (let i = 0; i < 42 && bx < W - 44; i++) {
      h = Math.imul(h ^ (h >>> 13), 1597334677) >>> 0
      const bw = 2 + (h % 5)
      const gap = 3 + ((h >>> 3) % 5)
      if ((h & 1) === 0) ctx.fillRect(bx, barBaseY, bw, 46)
      bx += bw + gap
    }
    ctx.fillStyle = p.hairline
    ctx.fillRect(36, 660, W - 72, 1.5)
    ctx.fillStyle = p.textMuted
    ctx.font = '500 15px "SFMono-Regular", Consolas, monospace'
    ctx.fillText('SOLACE LOCAL-FIRST ARCHIVE UNIT', 36, 670)

    const tex = configureTexture(canvas)
    backCache.set(item.id, { key, tex, canvas })
    return tex
  }

  function disposeAll () {
    spineCache.clear()
    coverCache.clear()
    backCache.clear()
  }

  return {
    getTopSpineTexture,
    getFrontCoverTexture,
    getBackPlaqueTexture,
    requestMissingCover,
    releaseBook (id) {
      spineCache.remove(id)
      coverCache.remove(id)
      backCache.remove(id)
    },
    releasePlaque: backCache.remove,
    disposeAll,
    stats: () => ({ spines: spineCache.size, covers: coverCache.size, backs: backCache.size })
  }
}
