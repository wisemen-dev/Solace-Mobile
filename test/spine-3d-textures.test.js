import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { createSpineTexturePool, createSharedSurfaceTextures } from '../mobile-web/js/mobile/spine-3d-textures.mjs'

function makeMockCtx () {
  return new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'measureText') return (s) => ({ width: String(s).length * 10 })
      return () => {}
    }
  })
}

function makePool (opts = {}) {
  const disposed = []
  let seq = 0
  class MockCanvasTexture {
    constructor (canvas) {
      this.id = ++seq
      this.canvas = canvas
      this.needsUpdate = false
    }
    dispose () { disposed.push(this.id) }
  }
  const THREE = {
    CanvasTexture: MockCanvasTexture,
    SRGBColorSpace: 'srgb',
    LinearMipmapLinearFilter: 1,
    LinearFilter: 2,
    ClampToEdgeWrapping: 3
  }
  const images = []
  const pool = createSpineTexturePool({
    THREE,
    coverCap: opts.coverCap ?? 2,
    spineCap: opts.spineCap ?? 2,
    backCap: opts.backCap ?? 2,
    getCoverUrl: opts.getCoverUrl ?? null,
    generateCoverImage: opts.generateCoverImage ?? null,
    onTextureUpdated: opts.onTextureUpdated ?? (() => {}),
    createCanvas: () => ({ width: 0, height: 0, getContext: () => makeMockCtx() }),
    createImage: () => {
      const img = { src: '', onload: null, onerror: null, naturalWidth: 300, naturalHeight: 420 }
      images.push(img)
      return img
    }
  })
  return { pool, disposed, images }
}

const makeItem = (id) => ({
  id,
  indexLabel: '01',
  color: '#9c2b2c',
  doc: { id, title: `Doc ${id}`, size: 1048576, openCount: 2, progress: { page: 5, totalPages: 10 } }
})

test('texture pool: LRU 淘汰与整池清理释放纹理及画布', () => {
  const { pool, disposed } = makePool({ spineCap: 2, coverCap: 2 })
  const a = pool.getTopSpineTexture(makeItem('a'), 'paper')
  pool.getTopSpineTexture(makeItem('b'), 'paper')
  assert.equal(disposed.length, 0)
  pool.getTopSpineTexture(makeItem('c'), 'paper')
  assert.equal(disposed.length, 1, '超出上限应 dispose 最旧纹理')
  assert.equal(a.canvas.width, 0)
  assert.equal(pool.stats().spines, 2)

  pool.disposeAll()
  assert.equal(pool.stats().spines, 0)
  assert.equal(disposed.length, 3)
})

test('texture pool: 真封面异步到达更新 needsUpdate；已淘汰或已销毁的请求静默作废', async () => {
  let updated = 0
  const resolvers = new Map()
  const { pool, images } = makePool({
    coverCap: 2,
    onTextureUpdated: () => { updated++ },
    getCoverUrl: (id) => new Promise((res) => resolvers.set(id, res))
  })
  const tA = pool.getFrontCoverTexture(makeItem('a'), 'AI', 'paper')
  resolvers.get('a')('https://localhost/_capacitor_file_/covers/a.jpg')
  await Promise.resolve()
  assert.equal(images.length, 1)
  tA.needsUpdate = false
  images[0].onload()
  await flush()
  assert.equal(updated, 1)
  assert.equal(tA.needsUpdate, true)

  // 触发淘汰：b 请求在途时被 c/d 顶出
  pool.getFrontCoverTexture(makeItem('b'), 'AI', 'paper')
  pool.getFrontCoverTexture(makeItem('c'), 'AI', 'paper')
  pool.getFrontCoverTexture(makeItem('d'), 'AI', 'paper')
  resolvers.get('b')('https://localhost/_capacitor_file_/covers/b.jpg')
  await flush()
  assert.equal(images.length, 1, '已被淘汰的封面不得再发起 Image 加载')

  // disposeAll 后在途加载忽略
  pool.disposeAll()
  resolvers.get('d')('https://localhost/_capacitor_file_/covers/d.jpg')
  await flush()
  assert.equal(images.length, 1)
  assert.equal(updated, 1)
})

test('texture pool: 检视首次补生成缺失封面，离开细节范围后忽略迟到结果', async () => {
  let updated = 0
  const requests = new Map()
  const { pool, disposed } = makePool({
    getCoverUrl: async () => null,
    generateCoverImage: (doc, signal) => new Promise(resolve => requests.set(doc.id, { signal, resolve })),
    onTextureUpdated: () => { updated++ }
  })
  const a = pool.getFrontCoverTexture(makeItem('a'), '数学', 'paper')
  await flush()
  assert.equal(requests.size, 0, '浏览占位书时不启动 PDF 生成')
  pool.requestMissingCover('a')
  pool.requestMissingCover('a')
  await flush()
  requests.get('a').resolve({ naturalWidth: 300, naturalHeight: 420 })
  await flush()
  assert.equal(updated, 1)
  assert.equal(pool.getFrontCoverTexture(makeItem('a'), '数学', 'paper'), a)

  const b = pool.getFrontCoverTexture(makeItem('b'), '数学', 'paper')
  pool.requestMissingCover('b')
  await flush()
  pool.releaseBook('b')
  assert.equal(requests.get('b').signal.aborted, true)
  assert.deepEqual(disposed, [b.id])
  requests.get('b').resolve({ naturalWidth: 300, naturalHeight: 420 })
  await flush()
  assert.equal(updated, 1)
  assert.equal(pool.stats().covers, 1)
})

test('texture pool: 改分类或规格数据后重新绘制封面和封底', () => {
  const { pool, disposed } = makePool()
  const item = makeItem('a')
  const cover = pool.getFrontCoverTexture(item, '数学', 'paper')
  const back = pool.getBackPlaqueTexture(item, '数学', 'paper')
  assert.notEqual(pool.getFrontCoverTexture(item, '计算机', 'paper'), cover)
  const changed = { ...item, doc: { ...item.doc, progress: { page: 10, totalPages: 20 } } }
  assert.notEqual(pool.getBackPlaqueTexture(changed, '数学', 'paper'), back)
  assert.deepEqual(disposed, [cover.id, back.id])
})

test('texture pool: getCoverUrl 异常 reject 时记录 warn 且不崩溃', async () => {
  const warns = []
  const origWarn = console.warn
  console.warn = (...args) => warns.push(args)
  try {
    const { pool } = makePool({
      getCoverUrl: async () => { throw new Error('disk io error') }
    })
    pool.getFrontCoverTexture(makeItem('err1'), 'AI', 'paper')
    await flush()
    assert.equal(warns.length, 1)
    assert.match(String(warns[0][0]), /封面读取失败/)
  } finally {
    console.warn = origWarn
  }
})

test('texture pool: pinBook 保护在场纹理不被淘汰，unpin 后回到温热 LRU', () => {
  const { pool, disposed } = makePool({ spineCap: 2, coverCap: 2 })
  const a = pool.getTopSpineTexture(makeItem('a'), 'paper')
  pool.pinBook('a')
  pool.getTopSpineTexture(makeItem('b'), 'paper')
  pool.getTopSpineTexture(makeItem('c'), 'paper')
  assert.equal(disposed.includes(a.id), false, '已 pin 的在场纹理不得被淘汰')
  pool.unpinBook('a')
  pool.getTopSpineTexture(makeItem('d'), 'paper')
  assert.equal(pool.stats().spines >= 2, true)
})

test('texture pool: pinInspect 保护 A→B 交接期间 heroFront/back 不被提前释放', () => {
  const { pool, disposed } = makePool({ spineCap: 2, coverCap: 2, backCap: 1 })
  // 显式测试 cap=1 极端情况：A 在交接退出中仍被 pinInspect 保护
  const heroA = pool.getHeroFrontCoverTexture(makeItem('a'), '物理', 'paper')
  const backA = pool.getBackPlaqueTexture(makeItem('a'), '物理', 'paper')
  pool.pinInspect('a')

  const heroB = pool.getHeroFrontCoverTexture(makeItem('b'), '物理', 'paper')
  const backB = pool.getBackPlaqueTexture(makeItem('b'), '物理', 'paper')
  pool.pinInspect('b')

  assert.equal(disposed.includes(heroA.id), false, '交接期间在场 A 的 heroFront 不得被 dispose')
  assert.equal(disposed.includes(backA.id), false, '交接期间在场 A 的 backPlaque 不得被 dispose')
  assert.ok(heroB && backB)

  pool.unpinInspect('a')
  pool.releaseHeroFront('a')
  assert.equal(disposed.includes(heroA.id), true, 'unpinInspect + releaseHeroFront 后应释放 A 的 heroFront')
  assert.equal(pool.stats().pinnedInspect, 1)
})

test('texture pool: disposeEntry 置 disposed，迟到字体回调不得复活已释放纹理', async () => {
  let updated = 0
  let resolveFont = null
  const THREE = {
    CanvasTexture: class {
      constructor (canvas) { this.canvas = canvas; this.needsUpdate = false }
      dispose () {}
    },
    SRGBColorSpace: 'srgb', LinearMipmapLinearFilter: 1, LinearFilter: 2, ClampToEdgeWrapping: 3
  }
  const pool = createSpineTexturePool({
    THREE,
    spineCap: 2,
    onTextureUpdated: () => { updated++ },
    onFontRequest: () => new Promise((res) => { resolveFont = res }),
    createCanvas: () => ({ width: 0, height: 0, getContext: () => makeMockCtx() }),
    createImage: () => ({ src: '', onload: null, onerror: null })
  })
  const tA = pool.getTopSpineTexture(makeItem('a'), 'paper')
  assert.equal(typeof resolveFont, 'function')
  pool.reclaimCanvas(tA)
  assert.equal(tA.canvas.width, 0)
  pool.invalidateSpines()
  resolveFont([{}])
  await flush()
  assert.equal(tA.canvas.width, 0, '已淘汰/清空的纹理不得因字体晚到重建画布')
  assert.equal(updated, 0)
})

test('texture pool: disposeAll 清空 decodedImgs 并结算排队 Promise；invalidateAll 保留 decodedImgs', async () => {
  const resolvers = new Map()
  const { pool, images } = makePool({
    getCoverUrl: (id) => new Promise((res) => resolvers.set(id, res))
  })
  // 先成功解码 1 本进入 decodedImgs
  pool.getFrontCoverTexture(makeItem('ok'), 'AI', 'paper')
  resolvers.get('ok')('https://localhost/_capacitor_file_/covers/ok.jpg')
  await Promise.resolve()
  images[0].onload()
  await flush()
  assert.equal(pool.stats().decodedImgs, 1)

  // invalidateAll 仅清 4 个纹理缓存，保留 decodedImgs（上下文恢复零闪回占位图）
  pool.invalidateAll()
  assert.equal(pool.stats().covers, 0)
  assert.equal(pool.stats().decodedImgs, 1)

  // 塞满并发上限 + 排队任务后 disposeAll，必须结算全部排队 Promise 且清空 decodedImgs
  for (let i = 0; i < 6; i++) pool.getFrontCoverTexture(makeItem(`q${i}`), 'AI', 'paper')
  pool.disposeAll()
  assert.equal(pool.stats().decodedImgs, 0)
  for (const r of resolvers.values()) r(null)
  await flush()
})

test('createSharedSurfaceTextures: 生成全套共享程序化建筑贴图、AO 为白底且释放时清零画布', () => {
  let created = 0
  let disposed = 0
  const canvases = []
  const stops = []
  const THREE = {
    CanvasTexture: class { constructor () { created++ } dispose () { disposed++ } },
    SRGBColorSpace: 'srgb', LinearMipmapLinearFilter: 1, LinearFilter: 2,
    ClampToEdgeWrapping: 3, RepeatWrapping: 4
  }
  const surf = createSharedSurfaceTextures(THREE, 'paper', {
    createCanvas: () => {
      const c = {
        width: 0,
        height: 0,
        getContext: () => new Proxy({}, {
          get: (_t, prop) => {
            if (prop === 'measureText') return (s) => ({ width: String(s).length * 10 })
            if (prop === 'createRadialGradient') {
              return () => ({ addColorStop: (_off, col) => stops.push(col) })
            }
            return () => {}
          }
        })
      }
      canvases.push(c)
      return c
    }
  })
  assert.ok(surf.grainBump && surf.sideMap && surf.sideBump && surf.backReliefBump && surf.floorMap && surf.distantTopMap)
  assert.equal(created, 9)
  assert.equal(stops.some(c => /rgba\(0,\s*0,\s*0,/.test(c)), false, 'contactAoMap 不得使用纯黑 RGB 吞掉主题 shadowColor')
  assert.ok(stops.some(c => /rgba\(255,\s*255,\s*255,/.test(c)), 'contactAoMap 应使用白色 RGB + alpha')
  surf.dispose()
  assert.equal(disposed, 9)
  assert.ok(canvases.every(c => c.width === 0 && c.height === 0), 'dispose 后全部离屏画布须清零')
})
