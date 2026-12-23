// 空白画板与下拉草稿数据层：boards/ 目录（移动端专有，桌面端静默忽略）。
// - boards/index.json：画板列表缓存（缺失或损坏时从 boards/<uuid>.json 重建）
// - boards/<uuid>.json：单个画板的全部内容（含背景参数、尺寸、可选来源书目、多页笔迹）
// - boards/<uuid>.thumb.jpg：首页缩略图（渲染层生成）
// - boards/scratch.json：全局临时草稿（单份，跨书跨页持久，仅清空/保存时移除）
import { checkDocId } from './doc-id.mjs'
import { isNotFoundError } from './file-errors.mjs'
import { createSerialQueue } from './serial-queue.mjs'
import { readSidecarJson } from './sidecar-json.mjs'
import { validateStroke } from './stroke-schema.mjs'
import {
  normalizeBoardTitle,
  hasBoardTitleConflict,
  dedupeBoardTitle
} from '../mobile-web/js/mobile/board-title.mjs'

export const BOARD_PATTERNS = Object.freeze(['blank', 'lined', 'grid', 'dot', 'cornell'])
export const BOARD_PAPERS = Object.freeze(['white', 'ivory', 'green', 'slate'])
export const BOARD_SPACINGS = Object.freeze([18, 24, 32])
export const MAX_BOARD_PAGES = 200
export const MAX_PAGE_STROKES = 20000

const BOARD_UUID_JSON_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i
const DEFAULT_BG = Object.freeze({ pattern: 'dot', paper: 'ivory', spacing: 24 })
const DEFAULT_SIZE = Object.freeze({ w: 1000, h: 1414 })

export function createBoards ({ fs, randomUUID, now = () => new Date() }) {
  const q = createSerialQueue()
  let sweptTmp = false

  function boardPath (id) {
    return `boards/${checkDocId(id)}.json`
  }

  function thumbPath (id) {
    return `boards/${checkDocId(id)}.thumb.jpg`
  }

  function normalizeTitle (title) {
    return normalizeBoardTitle(title)
  }

  function validateBg (bg) {
    if (!bg || typeof bg !== 'object' || Array.isArray(bg)) throw new Error('非法画板背景')
    if (!BOARD_PATTERNS.includes(bg.pattern)) throw new Error('不支持的画板纹样')
    if (!BOARD_PAPERS.includes(bg.paper)) throw new Error('不支持的画板纸色')
    if (!BOARD_SPACINGS.includes(bg.spacing)) throw new Error('不支持的画板间距')
  }

  function validateSize (size) {
    if (!size || typeof size !== 'object' || Array.isArray(size)) throw new Error('非法画板尺寸')
    if (!(Number.isFinite(size.w) && size.w > 0) || !(Number.isFinite(size.h) && size.h > 0)) {
      throw new Error('非法画板宽高')
    }
  }

  function validateOrigin (origin) {
    if (origin == null) return
    if (typeof origin !== 'object' || Array.isArray(origin)) throw new Error('非法画板来源')
    if (typeof origin.docId !== 'string' || !origin.docId.trim()) throw new Error('非法来源文档')
    if (typeof origin.docTitle !== 'string') throw new Error('非法来源书名')
    if (!Number.isInteger(origin.page) || origin.page < 1) throw new Error('非法来源页码')
  }

  function validatePages (pages) {
    if (!Array.isArray(pages) || !pages.length) throw new Error('画板至少包含一页')
    if (pages.length > MAX_BOARD_PAGES) throw new Error(`画板页数超出上限（${MAX_BOARD_PAGES}）`)
    for (const p of pages) {
      if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('非法画板页')
      if (!Array.isArray(p.strokes)) throw new Error('非法画板笔迹表')
      if (p.strokes.length > MAX_PAGE_STROKES) throw new Error(`单页笔迹超出上限（${MAX_PAGE_STROKES}）`)
      for (const s of p.strokes) validateStroke(s)
    }
  }

  function validateBoard (data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('非法画板数据')
    if (data.version !== 1) {
      const err = new Error('不支持的画板数据版本')
      if (Number.isInteger(data.version) && data.version > 1) {
        err.futureVersion = true
        err.message = `画板数据版本 ${data.version} 高于本应用支持（1），已停止读写以保护数据`
      }
      throw err
    }
    checkDocId(data.id)
    if (typeof data.title !== 'string') throw new Error('非法画板标题')
    if (typeof data.createdAt !== 'string' || typeof data.updatedAt !== 'string') throw new Error('非法画板时间')
    validateBg(data.bg)
    validateSize(data.size)
    validateOrigin(data.origin)
    validatePages(data.pages)
  }

  function validateScratch (data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('非法草稿数据')
    if (data.version !== 1) {
      const err = new Error('不支持的草稿数据版本')
      if (Number.isInteger(data.version) && data.version > 1) {
        err.futureVersion = true
        err.message = `草稿数据版本 ${data.version} 高于本应用支持（1），已停止读写以保护数据`
      }
      throw err
    }
    validateBg(data.bg)
    validateSize(data.size)
    if (!Array.isArray(data.strokes)) throw new Error('非法草稿笔迹表')
    if (data.strokes.length > MAX_PAGE_STROKES) throw new Error(`草稿笔迹超出上限（${MAX_PAGE_STROKES}）`)
    for (const s of data.strokes) validateStroke(s)
  }

  function validateIndex (data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('非法画板索引')
    if (data.version !== 1) {
      const err = new Error('不支持的画板索引版本')
      if (Number.isInteger(data.version) && data.version > 1) {
        err.futureVersion = true
        err.message = `画板索引版本 ${data.version} 高于本应用支持（1），已停止读写以保护数据`
      }
      throw err
    }
    if (!Array.isArray(data.boards)) throw new Error('非法画板索引列表')
    for (const item of data.boards) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('非法索引条目')
      checkDocId(item.id)
      if (typeof item.title !== 'string') throw new Error('非法索引标题')
      if (typeof item.createdAt !== 'string' || typeof item.updatedAt !== 'string') throw new Error('非法索引时间')
      validateBg(item.bg)
      validateSize(item.size)
      if (!Number.isInteger(item.pageCount) || item.pageCount < 1) throw new Error('非法索引页数')
      validateOrigin(item.origin)
    }
  }

  function toMeta (board) {
    const meta = {
      id: board.id,
      title: board.title,
      createdAt: board.createdAt,
      updatedAt: board.updatedAt,
      bg: { ...board.bg },
      size: { ...board.size },
      pageCount: board.pages.length
    }
    if (board.origin) {
      meta.origin = {
        docId: String(board.origin.docId),
        docTitle: String(board.origin.docTitle),
        page: board.origin.page
      }
    }
    return meta
  }

  function sortIndex (boards) {
    boards.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0))
    return boards
  }

  async function sweepTmpOnce () {
    if (sweptTmp) return
    let entries
    try {
      entries = await fs.readdir('boards')
    } catch (err) {
      if (isNotFoundError(err)) { sweptTmp = true; return }
      throw err
    }
    for (const ent of entries) {
      if (ent.type === 'directory') continue
      if (ent.name.endsWith('.json.tmp') || ent.name.endsWith('.thumb.jpg.tmp')) {
        await fs.rm(`boards/${ent.name}`)
      }
    }
    sweptTmp = true
  }

  async function archiveCorrupt (path, baseName, raw) {
    let n = 1
    while (await fs.exists(`boards/${baseName}.corrupt-${n}.json`)) n++
    const archive = `boards/${baseName}.corrupt-${n}.json`
    try {
      await fs.rename(path, archive)
    } catch {
      try {
        await fs.writeText(archive, raw)
        await fs.rm(path)
      } catch { /* 留档失败不阻断重建 */ }
    }
  }

  async function rebuildIndex () {
    let entries = []
    try {
      entries = await fs.readdir('boards')
    } catch (err) {
      if (!isNotFoundError(err)) throw err
      return { version: 1, boards: [] }
    }
    const items = []
    for (const ent of entries) {
      if (ent.type === 'directory') continue
      const m = BOARD_UUID_JSON_RE.exec(ent.name)
      if (!m) continue
      const id = m[1]
      const p = `boards/${ent.name}`
      const raw = await fs.readFileText(p)
      try {
        const b = JSON.parse(raw)
        validateBoard(b)
        if (b.id !== id) throw new Error('画板 ID 不一致')
        items.push(toMeta(b))
      } catch (err) {
        if (err && err.futureVersion) continue
        await archiveCorrupt(p, id, raw)
      }
    }
    const rebuilt = { version: 1, boards: sortIndex(items) }
    await fs.mkdirp('boards')
    await fs.writeFileAtomicText('boards/index.json', JSON.stringify(rebuilt))
    return rebuilt
  }

  async function loadIndex () {
    await sweepTmpOnce()
    if (!await fs.exists('boards/index.json')) return rebuildIndex()
    const raw = await fs.readFileText('boards/index.json')
    try {
      const idx = JSON.parse(raw)
      validateIndex(idx)
      sortIndex(idx.boards)
      return idx
    } catch (err) {
      if (err && err.futureVersion) throw err
      await archiveCorrupt('boards/index.json', 'index', raw)
      return rebuildIndex()
    }
  }

  async function saveIndex (idx) {
    await fs.mkdirp('boards')
    sortIndex(idx.boards)
    await fs.writeFileAtomicText('boards/index.json', JSON.stringify({ version: 1, boards: idx.boards }))
  }

  function upsertIndex (idx, board) {
    const meta = toMeta(board)
    const i = idx.boards.findIndex(b => b.id === board.id)
    if (i >= 0) idx.boards[i] = meta
    else idx.boards.push(meta)
  }

  function list () {
    return q.run(async () => {
      const idx = await loadIndex()
      return structuredClone(idx.boards)
    })
  }

  async function create (payload = {}) {
    const iso = now().toISOString()
    const id = checkDocId(randomUUID())
    const bg = payload.bg ? {
      pattern: payload.bg.pattern,
      paper: payload.bg.paper,
      spacing: payload.bg.spacing
    } : { ...DEFAULT_BG }
    const size = payload.size ? { w: payload.size.w, h: payload.size.h } : { ...DEFAULT_SIZE }
    const pages = Array.isArray(payload.pages) && payload.pages.length
      ? JSON.parse(JSON.stringify(payload.pages))
      : [{ strokes: [] }]
    const board = {
      version: 1,
      id,
      title: normalizeTitle(payload.title),
      createdAt: iso,
      updatedAt: iso,
      bg,
      size,
      pages
    }
    if (payload.origin != null) {
      board.origin = JSON.parse(JSON.stringify(payload.origin))
    }
    validateBoard(board)
    return q.run(async () => {
      const idx = await loadIndex()
      board.title = dedupeBoardTitle(board.title, idx.boards)
      await fs.mkdirp('boards')
      await fs.writeFileAtomicText(boardPath(id), JSON.stringify(board))
      upsertIndex(idx, board)
      await saveIndex(idx)
      return structuredClone(board)
    })
  }

  async function read (id) {
    const safeId = checkDocId(id)
    return q.run(async () => {
      await sweepTmpOnce()
      const p = boardPath(safeId)
      return readSidecarJson({
        fs,
        path: p,
        dir: 'boards',
        docId: safeId,
        label: '画板',
        empty: () => ({
          version: 1,
          id: safeId,
          title: '未命名画板',
          createdAt: now().toISOString(),
          updatedAt: now().toISOString(),
          bg: { ...DEFAULT_BG },
          size: { ...DEFAULT_SIZE },
          pages: [{ strokes: [] }],
          missing: true
        }),
        validate: validateBoard
      })
    })
  }

  async function write (id, board) {
    const safeId = checkDocId(id)
    const snap = JSON.parse(JSON.stringify(board))
    snap.id = safeId
    snap.version = 1
    snap.title = normalizeTitle(snap.title)
    snap.updatedAt = now().toISOString()
    if (!snap.createdAt) snap.createdAt = snap.updatedAt
    validateBoard(snap)
    return q.run(async () => {
      const idx = await loadIndex()
      snap.title = dedupeBoardTitle(snap.title, idx.boards, safeId)
      await fs.mkdirp('boards')
      await fs.writeFileAtomicText(boardPath(safeId), JSON.stringify(snap))
      upsertIndex(idx, snap)
      await saveIndex(idx)
      return true
    })
  }

  async function rename (id, title) {
    const safeId = checkDocId(id)
    const nextTitle = normalizeTitle(title)
    return q.run(async () => {
      const idx = await loadIndex()
      if (hasBoardTitleConflict(nextTitle, idx.boards, safeId)) {
        const err = new Error(`已存在同名画板「${nextTitle}」`)
        err.code = 'BOARD_TITLE_CONFLICT'
        err.suggestedTitle = dedupeBoardTitle(nextTitle, idx.boards, safeId)
        throw err
      }
      const p = boardPath(safeId)
      if (!await fs.exists(p)) throw new Error('画板不存在')
      const raw = await fs.readFileText(p)
      let board
      try {
        board = JSON.parse(raw)
        validateBoard(board)
        if (board.id !== safeId) throw new Error('画板 ID 不一致')
      } catch (err) {
        if (err && err.futureVersion) throw err
        await archiveCorrupt(p, safeId, raw)
        idx.boards = idx.boards.filter(b => b.id !== safeId)
        await saveIndex(idx)
        throw new Error('画板文件已损坏，已留档备份，无法重命名')
      }
      board.title = nextTitle
      board.updatedAt = now().toISOString()
      await fs.writeFileAtomicText(p, JSON.stringify(board))
      upsertIndex(idx, board)
      await saveIndex(idx)
      return true
    })
  }

  async function remove (id) {
    const safeId = checkDocId(id)
    return q.run(async () => {
      const idx = await loadIndex()
      // 先删缩略图：它删不掉（被占用等）就此刻中止，本体与索引都原样保留，
      // 用户可重试。反过来先删本体的话，缩略图删失败只会留下一张无人认领、
      // 也无从重试的孤儿缩略图
      if (!await fs.rm(thumbPath(safeId))) throw new Error('删除画板缩略图失败（文件可能被占用）')
      if (!await fs.rm(boardPath(safeId))) throw new Error('删除画板文件失败（文件可能被占用）')
      // 画板的损坏留档（<id>.corrupt-N.json）也属于这块画板：删画板一并清
      // （与 library-core 删书清 annotations/links 的 .corrupt 留档同策略）。
      // boards/ 没有通用的孤儿清扫，不清会永久积留
      let entries = []
      try { entries = await fs.readdir('boards') } catch { /* 目录不存在 */ }
      const re = new RegExp(`^${safeId}\\.corrupt-\\d+\\.json$`)
      for (const e of entries) {
        if (re.test(e.name)) await fs.rm(`boards/${e.name}`)
      }
      idx.boards = idx.boards.filter(b => b.id !== safeId)
      await saveIndex(idx)
      return true
    })
  }

  async function setThumb (id, dataUrl) {
    const safeId = checkDocId(id)
    const m = /^data:image\/(jpeg|png);base64,(.+)$/.exec(String(dataUrl || ''))
    if (!m) throw new Error('无效的缩略图数据')
    return q.run(async () => {
      await sweepTmpOnce()
      // 迟到写防御：画板已删除则放弃缩略图落盘，防止留下孤儿 .thumb.jpg
      if (!await fs.exists(boardPath(safeId))) return false
      await fs.mkdirp('boards')
      await fs.writeFileAtomicB64(thumbPath(safeId), m[2])
      return true
    })
  }

  async function hasThumb (id) {
    const safeId = checkDocId(id)
    return q.run(async () => {
      await sweepTmpOnce()
      return fs.exists(thumbPath(safeId))
    })
  }

  const emptyScratch = () => ({
    version: 1,
    updatedAt: now().toISOString(),
    bg: { ...DEFAULT_BG },
    size: { ...DEFAULT_SIZE },
    strokes: []
  })

  function readScratch () {
    return q.run(async () => {
      await sweepTmpOnce()
      return readSidecarJson({
        fs,
        path: 'boards/scratch.json',
        dir: 'boards',
        docId: 'scratch',
        label: '临时草稿',
        empty: emptyScratch,
        validate: validateScratch
      })
    })
  }

  async function writeScratch (data) {
    const snap = JSON.parse(JSON.stringify(data))
    snap.version = 1
    snap.updatedAt = now().toISOString()
    validateScratch(snap)
    return q.run(async () => {
      await sweepTmpOnce()
      await fs.mkdirp('boards')
      await fs.writeFileAtomicText('boards/scratch.json', JSON.stringify(snap))
      return true
    })
  }

  function clearScratch () {
    return q.run(async () => {
      await sweepTmpOnce()
      if (!await fs.rm('boards/scratch.json')) throw new Error('删除临时草稿失败（文件可能被占用）')
      return true
    })
  }

  return {
    list,
    create,
    read,
    write,
    rename,
    remove,
    setThumb,
    hasThumb,
    readScratch,
    writeScratch,
    clearScratch,
    settled: () => q.settled()
  }
}
