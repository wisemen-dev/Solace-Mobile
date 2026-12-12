// 数据层移植版的回归测试：注入内存 fs，验证与桌面端对齐的关键行为。
// 对应桌面端 test/library.test.js 的核心用例子集 + 移植特有差异点。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLibrary } from '../bridge/library-core.mjs'
import { createNotes } from '../bridge/notes-core.mjs'
import { bytesToBase64, base64ToBytes } from '../bridge/base64.mjs'
import { createMemFs } from './mem-fs.mjs'

// 与 bridge/sha256.mjs 同实现（Node 24 的 webcrypto）
const realSha = async (bytes) => {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', arr)
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}
let uuidSeq = 0
const nextUuid = () => `00000000-0000-4000-8000-${String(++uuidSeq).padStart(12, '0')}`

// 可控时钟：按天立账的统计需要确定的时间
function createHarness ({ time = new Date('2026-09-26T10:00:00'), fs } = {}) {
  const store = fs || createMemFs()
  let tick = time.getTime()
  const lib = createLibrary({ fs: store, sha256: realSha, randomUUID: nextUuid, now: () => new Date(tick) })
  return {
    fs: store, lib,
    advanceDays (d) { tick += d * 86400000 }
  }
}

const PDF_A = new Uint8Array([0x25, 0x50, 0x44, 0x46, 1, 2, 3]) // %PDF..

test('删除落库失败后恢复内存，下一次保存和启动不得误删 PDF', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const a = await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  await lib.importFile({ fileName: 'B.pdf', bytes: new Uint8Array([9]) })
  await lib.setTextIndex(a.id, { pages: ['a'], ver: 2 })
  const write = fs.writeFileAtomicText
  let fail = true
  fs.writeFileAtomicText = async (p, text) => {
    if (p === 'library.json' && fail) { fail = false; throw new Error('EIO') }
    return write(p, text)
  }
  await assert.rejects(lib.removeDoc(a.id), /EIO/)
  assert.ok(lib.getData().documents.some(d => d.id === a.id))
  assert.equal((await lib.getTextIndexStatus())[a.id].ver, 2)
  await lib.updateSettings({ theme: 'paper' })
  const restarted = createHarness({ fs }).lib
  await restarted.init()
  assert.ok(restarted.getData().documents.some(d => d.id === a.id))
  assert.ok(await fs.exists(`files/${a.id}.pdf`))
})

test('index.json 读故障不得被当空表：init 照抛而非静默清空元数据', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const a = await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  await lib.setTextIndex(a.id, { pages: ['a'], ver: 2 })
  const read = fs.readFileText
  fs.readFileText = async (p) => {
    if (p === 'textindex/index.json') { const e = new Error('EIO'); e.code = 'EIO'; throw e }
    return read(p)
  }
  const reopened = createHarness({ fs }).lib
  await assert.rejects(reopened.init(), /EIO/)
  // 故障排除后重启：条目仍在，绝不能是空表覆盖后的状态
  fs.readFileText = read
  const ok = createHarness({ fs }).lib
  await ok.init()
  assert.equal((await ok.getTextIndexStatus())[a.id].ver, 2)
})

test('旧索引搬迁的 stat 故障不得永久缓存：下次调用可重试', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const exists = fs.exists
  let fail = true
  fs.exists = async (p) => {
    if (p === 'textindex.json' && fail) { fail = false; throw new Error('EIO') }
    return exists(p)
  }
  await assert.rejects(lib.getTextIndexStatus(), /EIO/)
  await lib.getTextIndexStatus() // 恢复后不得被缓存的 reject 卡死
})

test('分片读故障：搜索跳过本书而非删除其索引条目', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const a = await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  await lib.setTextIndex(a.id, { pages: ['hello world'], ver: 2 })
  const read = fs.readFileText
  fs.readFileText = async (p) => {
    if (p === `textindex/${a.id}.json`) { const e = new Error('EIO'); e.code = 'EIO'; throw e }
    return read(p)
  }
  assert.deepEqual(await lib.searchTextIndex('hello'), {})
  assert.equal((await lib.getTextIndexStatus())[a.id].ver, 2) // 条目未被故障删除
  fs.readFileText = read
  assert.equal((await lib.searchTextIndex('hello'))[a.id], 1) // 恢复后命中
})

for (const mode of ['importFile', 'importVia']) {
  test(`${mode} 失败与设置保存并发：不得登记缺少 PDF 的条目`, async () => {
    const { fs, lib } = createHarness()
    await lib.init()
    let enter, release
    const entered = new Promise(r => { enter = r })
    const released = new Promise(r => { release = r })
    const write = fs.writeFileAtomicText
    let once = true
    fs.writeFileAtomicText = async (p, text) => {
      if (p === 'library.json' && once) {
        once = false
        enter()
        await released
        throw new Error('EIO')
      }
      return write(p, text)
    }
    const importing = mode === 'importFile'
      ? lib.importFile({ fileName: '失败.pdf', bytes: PDF_A })
      : lib.importVia({ fileName: '失败.pdf' }, async staging => {
        await fs.writeB64(staging, bytesToBase64(PDF_A))
        return { size: PDF_A.length, hash: await realSha(PDF_A) }
      })
    const rejected = assert.rejects(importing, /EIO/)
    await entered
    const settings = lib.updateSettings({ theme: 'paper' })
    release()
    await rejected
    await settings
    assert.equal(lib.getData().documents.length, 0)
    assert.equal(JSON.parse(await fs.readFileText('library.json')).documents.length, 0)
    assert.equal((await fs.readdir('files')).length, 0)
  })
}

test('导入提交前 getData 不暴露未提交条目；普通变更失败同样回滚', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  let enter, release
  const entered = new Promise(r => { enter = r })
  const released = new Promise(r => { release = r })
  const write = fs.writeFileAtomicText
  fs.writeFileAtomicText = async (p, text) => {
    if (p === 'library.json') { enter(); await released }
    return write(p, text)
  }
  const importing = lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  await entered
  assert.equal(lib.getData().documents.length, 0)
  release()
  const doc = await importing
  fs.writeFileAtomicText = async () => { throw new Error('EIO') }
  await assert.rejects(lib.updateDoc(doc.id, { title: '失败标题' }), /EIO/)
  assert.equal(lib.getData().documents[0].title, 'A')
})

test('删书提交后索引清理失败不误报删除失败，重启可清掉孤儿元数据', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const doc = await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  await lib.setTextIndex(doc.id, { pages: ['a'], ver: 2 })
  const write = fs.writeFileAtomicText
  fs.writeFileAtomicText = (p, text) => {
    if (p === 'textindex/index.json') throw new Error('EIO')
    return write(p, text)
  }
  const result = await lib.removeDoc(doc.id)
  assert.ok(result.leftovers.includes('textindex/index.json'))
  assert.equal(lib.getData().documents.length, 0)
  assert.equal(await fs.exists(`files/${doc.id}.pdf`), false)
  fs.writeFileAtomicText = write
  const restarted = createHarness({ fs }).lib
  await restarted.init()
  assert.deepEqual(await restarted.getTextIndexStatus(), {})
})

/* ---- 生命周期与导入 ---- */

test('init 首次运行建立空库并落盘 library.json', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const data = lib.getData()
  assert.equal(data.documents.length, 0)
  assert.ok(await fs.exists('library.json'))
  assert.ok(await fs.exists('files'))
  assert.ok(await fs.exists('covers'))
  assert.ok(await fs.exists('textindex'))
  assert.equal(data.settings.theme, 'auto')
})

test('importWith：注入原生式复制（内容不过 JS）的去重、落库与串行化', async () => {
  const { lib } = createHarness()
  await lib.init()
  const hash = await realSha(PDF_A)
  const copies = []
  const perform = async (dest) => { copies.push(dest) }
  const doc = await lib.importWith({ fileName: '原生导入.pdf', size: PDF_A.length, hash }, perform)
  assert.equal(copies.length, 1)
  assert.equal(copies[0], `files/${doc.id}.pdf`, '复制目标必须是预分配的库内路径')
  assert.equal(doc.hash, hash)
  // 同内容再导入：命中去重，performCopy 不应被调用
  await assert.rejects(
    () => lib.importWith({ fileName: '再来.pdf', size: PDF_A.length, hash }, perform),
    (err) => err.duplicate && err.duplicate.docId === doc.id
  )
  assert.equal(copies.length, 1)
  // 非法输入拒绝
  await assert.rejects(() => lib.importWith({ fileName: 'a.pdf', size: 1 }, perform), /哈希/)
  await assert.rejects(() => lib.importWith({ fileName: 'a.txt', size: 1, hash }, perform), /仅支持 PDF/)
})

test('importVia：暂存管线——哈希与复制同源、去重删暂存、转正为正式副本', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const B = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])
  const hashOf = async (bytes) => {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
    const digest = await globalThis.crypto.subtle.digest('SHA-256', arr)
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
  }
  const simulate = async (staging, bytes) => {
    await fs.writeB64(staging, bytesToBase64(bytes))
    return { hash: await hashOf(bytes), size: bytes.length }
  }
  const doc = await lib.importVia({ fileName: '暂存.pdf' }, (staging) => simulate(staging, B))
  assert.ok(await fs.exists(`files/${doc.id}.pdf`), '暂存已转正为正式副本')
  assert.equal(doc.hash, await hashOf(B))
  assert.equal(doc.size, B.length)
  // 同内容再导入：暂存被删除，库内无残留
  await assert.rejects(
    () => lib.importVia({ fileName: '重复.pdf' }, (staging) => simulate(staging, B)),
    (err) => !!err.duplicate
  )
  let left = (await fs.readdir('files')).filter(e => APP_STAGING_NAME(e.name))
  assert.equal(left.length, 0, '去重路径不应留下暂存文件')
  // 崩溃残留的暂存副本由启动清扫回收（点前缀命名，用户文件不可能撞上）
  await fs.writeB64('files/.incoming-00000000-0000-4000-8000-000000000abc.pdf', 'AAAA')
  const lib2 = createLibrary({ fs, sha256: realSha, randomUUID: nextUuid, now: () => new Date() })
  await lib2.init()
  left = (await fs.readdir('files')).filter(e => APP_STAGING_NAME(e.name))
  assert.equal(left.length, 0, '启动清扫应清掉 .incoming- 残留')
})

test('importVia：0 字节文件拒绝入库（下载占位/空文件）', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const emptyHash = await realSha(new Uint8Array())
  await assert.rejects(
    () => lib.importVia({ fileName: '空.pdf' }, async (staging) => {
      await fs.writeB64(staging, '')
      return { size: 0, hash: emptyHash }
    }),
    /空|不完整/
  )
  const left = (await fs.readdir('files')).filter(e => APP_STAGING_NAME(e.name))
  assert.equal(left.length, 0, '零字节失败也要清掉暂存')
})

function APP_STAGING_NAME (name) {
  return /^\.incoming-[0-9a-f-]{36}\.pdf$/i.test(name)
}

test('导入落库失败：条目回滚、副本清除，不留半截状态给清扫', async () => {
  const base = createMemFs()
  let failLibraryWrites = false
  const fs = {
    ...base,
    async writeFileAtomicText (p, text) {
      if (failLibraryWrites && p === 'library.json') throw new Error('磁盘写入失败（模拟）')
      return base.writeFileAtomicText(p, text)
    }
  }
  const lib = createLibrary({ fs, sha256: realSha, randomUUID: nextUuid, now: () => new Date('2026-09-26T10:00:00') })
  await lib.init()
  failLibraryWrites = true
  await assert.rejects(
    () => lib.importFile({ fileName: '失败.pdf', size: PDF_A.length, bytes: PDF_A }),
    /磁盘写入失败/
  )
  assert.equal(lib.getData().documents.length, 0, '失败条目不得留在内存库')
  assert.equal((await base.readdir('files')).length, 0, '副本必须清掉（与桌面 importPdfLocked 同法）')
  failLibraryWrites = false
  const doc = await lib.importFile({ fileName: '重试.pdf', size: PDF_A.length, bytes: PDF_A })
  assert.ok(doc.id, '故障排除后可正常导入')
})

test('importFile 入库、去重、写副本；removeDoc 连带清理', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const doc = await lib.importFile({ fileName: 'Rust 程序设计.pdf', size: PDF_A.length, bytes: PDF_A })
  assert.equal(doc.title, 'Rust 程序设计')
  assert.equal(doc.originalPath, null)
  assert.ok(await fs.exists(`files/${doc.id}.pdf`))

  // 内容重复被拒，duplicate 信息齐全
  await assert.rejects(
    () => lib.importFile({ fileName: '另一本.pdf', size: PDF_A.length, bytes: PDF_A }),
    (err) => err.duplicate && err.duplicate.docId === doc.id
  )
  // 内容不同才算两本书
  const doc2 = await lib.importFile({ fileName: '别的书.pdf', size: 7, bytes: new Uint8Array([9, 9, 9, 9, 9, 9, 9]) })
  assert.equal(lib.getData().documents.length, 2)

  const out = await lib.removeDoc(doc2.id)
  assert.equal(out.title, '别的书')
  assert.deepEqual(out.leftovers, [])
  assert.equal(lib.getData().documents.length, 1)
  assert.equal(await fs.exists(`files/${doc2.id}.pdf`), false)
})

test('旧库条目缺 hash：导入同内容文件时现算回填并判重', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  // 先正常导入一本，再手工抹掉 hash 模拟桌面端 0.9.x 旧库
  const doc = await lib.importFile({ fileName: '旧书.pdf', size: PDF_A.length, bytes: PDF_A })
  const raw = JSON.parse(await fs.readFileText('library.json'))
  delete raw.documents[0].hash
  await fs.writeFileAtomicText('library.json', JSON.stringify(raw))

  const lib2 = createLibrary({ fs, sha256: realSha, randomUUID: nextUuid, now: () => new Date() })
  await lib2.init()
  await assert.rejects(
    () => lib2.importFile({ fileName: '重导.pdf', size: PDF_A.length, bytes: PDF_A }),
    (err) => !!err.duplicate
  )
  // 回填后的 hash 已落库
  assert.ok(lib2.getData().documents[0].hash)
})

test('library.json 损坏：改名留档重建空库，files/ 副本不被清扫', async () => {
  const fs = createMemFs()
  const make = (t) => createLibrary({ fs, sha256: realSha, randomUUID: nextUuid, now: () => t })
  const lib = make(new Date('2026-09-26T10:00:00'))
  await lib.init()
  const doc = await lib.importFile({ fileName: '书.pdf', size: PDF_A.length, bytes: PDF_A })
  // 写一份缺 documents 集合的「合法 JSON 坏库」
  await fs.writeFileAtomicText('library.json', JSON.stringify({ version: 1, tags: [] }))

  const second = make(new Date('2026-09-26T11:00:00'))
  await second.init()
  assert.equal(second.getData().documents.length, 0)
  assert.ok(second.getStartupNotice(), '应给出损坏告示')
  assert.ok(await fs.exists('library.json.corrupt'), '坏文件留档')
  assert.ok(await fs.exists(`files/${doc.id}.pdf`), '孤儿清扫被跳过，副本保留')
})

test('文档条目缺 id：按损坏处理，files/ 副本不被清扫', async () => {
  const fs = createMemFs()
  const make = (t) => createLibrary({ fs, sha256: realSha, randomUUID: nextUuid, now: () => t })
  const lib = make(new Date('2026-09-26T10:00:00'))
  await lib.init()
  const doc = await lib.importFile({ fileName: '书.pdf', size: PDF_A.length, bytes: PDF_A })
  // 手工抹掉条目 id（模拟人工编辑 / 半还原的备份）：合法 JSON 但清扫失去比对基准
  const raw = JSON.parse(await fs.readFileText('library.json'))
  delete raw.documents[0].id
  await fs.writeFileAtomicText('library.json', JSON.stringify(raw))

  const second = make(new Date('2026-09-26T11:00:00'))
  await second.init()
  assert.ok(second.getStartupNotice(), '缺 id 必须判为损坏（否则清扫会把副本全删）')
  assert.ok(await fs.exists('library.json.corrupt'), '坏库留档')
  assert.ok(await fs.exists(`files/${doc.id}.pdf`), '清扫被跳过，副本保留')
})

test('孤儿清扫不再自动删未登记 PDF；无主封面仍可清', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  const stray = '00000000-0000-4000-8000-0000000000ff'
  await fs.writeB64(`files/${stray}.pdf`, bytesToBase64(PDF_A))
  await fs.writeB64(`covers/${stray}.jpg`, bytesToBase64(new Uint8Array([1])))
  const restarted = createHarness({ fs }).lib
  await restarted.init()
  assert.ok(await fs.exists(`files/${stray}.pdf`), '未登记 PDF 必须保留（可能是唯一副本）')
  assert.equal(await fs.exists(`covers/${stray}.jpg`), false, '无主封面可重建，仍清扫')
})

test('损坏备份重名自动编号：第二次损坏不覆盖上一份', async () => {
  const fs = createMemFs()
  const make = () => createLibrary({ fs, sha256: realSha, randomUUID: nextUuid, now: () => new Date('2026-09-26T10:00:00') })
  await make().init()
  await fs.writeFileAtomicText('library.json', '{ 坏一次')
  await make().init()
  await fs.writeFileAtomicText('library.json', '{ 坏两次')
  await make().init()
  assert.ok(await fs.exists('library.json.corrupt'))
  assert.ok(await fs.exists('library.json.corrupt.1'), '重名时应顺延编号')
})

test('library.json 读取失败（瞬时错误）：init 上抛，不误判损坏', async () => {
  const base = createMemFs()
  await base.writeText('library.json', JSON.stringify({ version: 1, documents: [], categories: [], tags: [] }))
  const fs = {
    ...base,
    async readFileText (p) {
      if (p === 'library.json') throw new Error('EIO: 读取失败（模拟磁盘/权限异常）')
      return base.readFileText(p)
    }
  }
  const lib = createLibrary({ fs, sha256: realSha, randomUUID: nextUuid, now: () => new Date() })
  await assert.rejects(() => lib.init(), /EIO/)
  assert.ok(await base.exists('library.json'), '完好库文件不得被改名')
  assert.equal(await base.exists('library.json.corrupt'), false)
})

/* ---- 分类树 ---- */

test('分类树：建子分类、换父成环拦截、删除上移', async () => {
  const { lib } = createHarness()
  await lib.init()
  const a = await lib.addCategory('A')
  const b = await lib.addCategory('B')
  const a1 = await lib.addCategory('A1', a.id)
  await assert.rejects(() => lib.moveCategory(a.id, a1.id), /子分类/)
  await lib.moveCategory(b.id, a.id)
  assert.equal(lib.getData().categories.find(c => c.id === b.id).parentId, a.id)
  // 删除 A：A1 与 B 上移到顶级
  await lib.removeCategory(a.id)
  const data = lib.getData()
  assert.equal(data.categories.length, 2)
  for (const c of data.categories) assert.equal(c.parentId, null)
})

/* ---- 足迹与进度 ---- */

test('markOpened 按天立账，getOpenStats 窗口统计正确', async () => {
  const { lib, advanceDays } = createHarness()
  await lib.init()
  const doc = await lib.importFile({ fileName: '统计.pdf', size: PDF_A.length, bytes: PDF_A })
  await lib.markOpened(doc.id)
  await lib.markOpened(doc.id, 'read')
  advanceDays(3)
  await lib.markOpened(doc.id)
  advanceDays(10)
  await lib.markOpened(doc.id)
  const s = lib.getOpenStats()
  assert.equal(s.opens7d, 1)
  assert.equal(s.opens30d, 4) // +0d×2、+3d×1、+13d×1 全部落在 30 天窗口内
  const d = lib.getData().documents[0]
  assert.equal(d.openCount, 4)
  assert.ok(lib.getData().history.some(h => h.type === 'read'))
})

test('setProgress 记录并夹取越界页码', async () => {
  const { lib } = createHarness()
  await lib.init()
  const doc = await lib.importFile({ fileName: '进度.pdf', size: PDF_A.length, bytes: PDF_A })
  await lib.setProgress(doc.id, 5, 100)
  await lib.setProgress(doc.id, 999, 100)
  assert.equal(lib.getData().documents[0].progress.page, 100)
  await lib.setProgress(doc.id, 0, 100)
  assert.equal(lib.getData().documents[0].progress.page, 100, '非法页码不覆盖已有进度')
})

/* ---- 封面与全文索引 ---- */

test('封面：setCover 落盘、getCoverDataUrl 读回、非图片数据拒绝', async () => {
  const { lib } = createHarness()
  await lib.init()
  const doc = await lib.importFile({ fileName: '封面.pdf', size: PDF_A.length, bytes: PDF_A })
  const b64 = bytesToBase64(new Uint8Array([1, 2, 3, 4]))
  await lib.setCover(doc.id, `data:image/jpeg;base64,${b64}`)
  assert.ok(lib.getData().documents[0].hasCover)
  assert.equal(await lib.getCoverDataUrl(doc.id), `data:image/jpeg;base64,${b64}`)
  await assert.rejects(() => lib.setCover(doc.id, 'not-a-dataurl'), /无效的封面/)
})

test('封面：PNG dataURL 存 .jpg 容器，读回 MIME 按内容嗅探为 image/png', async () => {
  const { lib } = createHarness()
  await lib.init()
  const doc = await lib.importFile({ fileName: 'PNG封面.pdf', size: PDF_A.length, bytes: PDF_A })
  // PNG 魔数 \x89PNG\r\n\x1a\n → base64 iVBORw0KGgo...
  const pngB64 = bytesToBase64(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]))
  await lib.setCover(doc.id, `data:image/png;base64,${pngB64}`)
  assert.equal(await lib.getCoverDataUrl(doc.id), `data:image/png;base64,${pngB64}`)
})

test('setCover 落库失败：原本无封面的新文件立即清掉', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const doc = await lib.importFile({ fileName: '封面失败.pdf', size: PDF_A.length, bytes: PDF_A })
  const write = fs.writeFileAtomicText
  let fail = true
  fs.writeFileAtomicText = async (p, text) => {
    if (p === 'library.json' && fail) { fail = false; throw new Error('EIO') }
    return write(p, text)
  }
  const b64 = bytesToBase64(new Uint8Array([1, 2, 3, 4]))
  await assert.rejects(() => lib.setCover(doc.id, `data:image/jpeg;base64,${b64}`), /EIO/)
  assert.equal(await fs.exists(`covers/${doc.id}.jpg`), false, '回滚后不得留下未登记封面')
  assert.ok(!lib.getDocument(doc.id).hasCover)
})

test('全文索引：setTextIndex/searchTextIndex 命中首个页码；删书清 meta', async () => {
  const { lib } = createHarness()
  await lib.init()
  const doc = await lib.importFile({ fileName: '全文.pdf', size: PDF_A.length, bytes: PDF_A })
  await lib.setTextIndex(doc.id, {
    pages: ['目录', '第一章 rust 所有权', '第二章 生命周期'],
    ver: 2
  })
  const status = await lib.getTextIndexStatus()
  assert.equal(status[doc.id].ver, 2)
  const hits = await lib.searchTextIndex('生命周期')
  assert.equal(hits[doc.id], 3)
  // 归一化：带空格与大小写的关键词同样命中
  assert.equal((await lib.searchTextIndex('Rust  '))[doc.id], 2)
  await lib.removeDoc(doc.id)
  assert.equal((await lib.getTextIndexStatus())[doc.id], undefined)
})

test('index.json 条目为 null：过滤留档，状态与搜索不抛 TypeError', async () => {
  const { fs } = createHarness()
  const first = createHarness({ fs }).lib
  await first.init()
  const doc = await first.importFile({ fileName: '索引条目.pdf', size: PDF_A.length, bytes: PDF_A })
  const badId = '00000000-0000-4000-8000-000000000002'
  await fs.writeFileAtomicText('textindex/index.json', JSON.stringify({
    version: 1,
    entries: { [doc.id]: { ver: 2, failed: false, at: 'x' }, [badId]: null }
  }))
  const lib = createHarness({ fs }).lib
  await lib.init()
  const status = await lib.getTextIndexStatus()
  assert.deepEqual(Object.keys(status), [doc.id], '非法条目应被丢弃')
  assert.equal(status[doc.id].ver, 2)
  assert.ok(await fs.exists('textindex/index.json.corrupt'), '非法 meta 应留档')
  await lib.searchTextIndex('anything') // 不得抛 TypeError
})

test('桌面端旧版单文件索引自动搬迁为分片', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const doc = await lib.importFile({ fileName: '旧索引.pdf', size: PDF_A.length, bytes: PDF_A })
  // 模拟 0.15.x 桌面端的 textindex.json
  await fs.writeText('textindex.json', JSON.stringify({
    [doc.id]: { pages: ['老正文'], ver: 1, at: '2025-01-01T00:00:00Z' }
  }))
  const lib2 = createLibrary({ fs, sha256: realSha, randomUUID: nextUuid, now: () => new Date() })
  await lib2.init()
  const status = await lib2.getTextIndexStatus()
  assert.equal(status[doc.id].ver, 1)
  const hits = await lib2.searchTextIndex('老正文')
  assert.equal(hits[doc.id], 1)
  assert.equal(await fs.exists('textindex.json'), false)
  assert.ok(await fs.exists('textindex.json.migrated'))
})

test('旧版单文件索引搬迁：非法 id 键跳过，不写出库外路径', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const doc = await lib.importFile({ fileName: '合法.pdf', size: PDF_A.length, bytes: PDF_A })
  await fs.writeText('textindex.json', JSON.stringify({
    [doc.id]: { pages: ['正文'], ver: 1 },
    '../../evil': { pages: ['注入'] }
  }))
  const lib2 = createLibrary({ fs, sha256: realSha, randomUUID: nextUuid, now: () => new Date() })
  await lib2.init()
  const status = await lib2.getTextIndexStatus()
  assert.equal(Object.keys(status).length, 1, '非法 id 键应被跳过')
  assert.ok(status[doc.id])
  assert.equal([...fs.files.keys()].some(k => k.includes('..')), false, '不得通过 id 写出库外路径')
})

test('旧索引搬迁 rename 失败后重试不覆盖已重建的新分片', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const doc = await lib.importFile({ fileName: '迁移失败.pdf', size: PDF_A.length, bytes: PDF_A })
  await fs.writeText('textindex.json', JSON.stringify({ [doc.id]: { pages: ['老正文'], ver: 1 } }))
  const origRename = fs.rename
  let failOnce = true
  fs.rename = async (from, to) => {
    if (failOnce && from === 'textindex.json' && to === 'textindex.json.migrated') {
      failOnce = false
      throw new Error('EIO')
    }
    return origRename(from, to)
  }
  await assert.rejects(lib.getTextIndexStatus(), /EIO/)
  // 模拟用户已重建索引（新分片 + 新 meta）
  await fs.writeFileAtomicText(`textindex/${doc.id}.json`, JSON.stringify({
    pages: ['新正文'], failed: false, ver: 2, at: 'x'
  }))
  await fs.writeFileAtomicText('textindex/index.json', JSON.stringify({
    version: 1, entries: { [doc.id]: { ver: 2, failed: false, at: 'x' } }
  }))
  fs.rename = origRename
  const lib2 = createLibrary({ fs, sha256: realSha, randomUUID: nextUuid, now: () => new Date() })
  await lib2.init()
  const st = await lib2.getTextIndexStatus()
  assert.equal(st[doc.id].ver, 2, '旧 meta 不得覆盖新 meta')
  const shard = JSON.parse(await fs.readFileText(`textindex/${doc.id}.json`))
  assert.deepEqual(shard.pages, ['新正文'], '旧分片不得覆盖新分片')
  assert.equal(shard.ver, 2)
})

test('旧索引搬迁：读取 I/O 故障上抛可重试，不得当损坏隔离（第四轮审查）', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const doc = await lib.importFile({ fileName: '瞬断.pdf', size: PDF_A.length, bytes: PDF_A })
  await fs.writeText('textindex.json', JSON.stringify({ [doc.id]: { pages: ['老正文'], ver: 1 } }))
  const read = fs.readFileText
  fs.readFileText = async (p) => {
    if (p === 'textindex.json') { const e = new Error('EIO'); e.code = 'EIO'; throw e }
    return read(p)
  }
  const lib2 = createLibrary({ fs, sha256: realSha, randomUUID: nextUuid, now: () => new Date() })
  await lib2.init()
  await assert.rejects(lib2.getTextIndexStatus(), /EIO/)
  // 隔离改名后 exists 即假、永不重试——I/O 故障绝不允许走 .corrupt 途径
  assert.ok(await fs.exists('textindex.json'), 'I/O 故障不得隔离改名')
  fs.readFileText = read
  const st = await lib2.getTextIndexStatus() // 恢复后重试迁移成功
  assert.equal(st[doc.id].ver, 1)
  assert.ok(await fs.exists('textindex.json.migrated'))
})

test('旧索引搬迁：真损坏（解析失败）才隔离 .corrupt（第四轮审查分流）', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  await lib.importFile({ fileName: '坏索引.pdf', size: PDF_A.length, bytes: PDF_A })
  await fs.writeText('textindex.json', '{oops')
  const lib2 = createLibrary({ fs, sha256: realSha, randomUUID: nextUuid, now: () => new Date() })
  await lib2.init()
  const st = await lib2.getTextIndexStatus()
  assert.deepEqual(st, {})
  assert.ok(await fs.exists('textindex.json.corrupt'))
  assert.equal(await fs.exists('textindex.json'), false)
})

test('孤儿清扫：崩溃残留的分片 .tmp 半截文件随 init 清掉（第四轮审查）', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  await fs.writeText('textindex/00000000-0000-4000-8000-000000000099.json.tmp', '{"pages":[')
  const lib2 = createHarness({ fs }).lib
  await lib2.init()
  assert.equal(await fs.exists('textindex/00000000-0000-4000-8000-000000000099.json.tmp'), false)
})

test('孤儿清扫：notes/<id>/*.md.tmp 子目录残留随 init 清掉', async () => {
  const { fs } = createHarness()
  const notesDir = 'notes/00000000-0000-4000-8000-000000000001'
  await fs.mkdirp(notesDir)
  await fs.writeText(`${notesDir}/note.md.tmp`, 'half')
  const lib = createHarness({ fs }).lib
  await lib.init()
  assert.equal(await fs.exists(`${notesDir}/note.md.tmp`), false)
})

/* ---- 设置白名单 ---- */

test('updateSettings 白名单收敛：非法枚举拒绝、数值下界卡住', async () => {
  const { lib } = createHarness()
  await lib.init()
  const s = await lib.updateSettings({ theme: 'pink', viewMode: 'spine', dormantDays: 0, indexPageLimit: 300 })
  assert.equal(s.theme, 'auto', '非法枚举被拒，保留原值')
  assert.equal(s.viewMode, 'spine')
  assert.equal(s.dormantDays, undefined, '低于下界被拒')
  assert.equal(s.indexPageLimit, 300)
  // 库文件里同样没有非法值
  assert.equal(lib.getData().settings.viewMode, 'spine')
  assert.equal('theme' in lib.getData().settings && lib.getData().settings.theme, 'auto')
  // 平板端新增键（SAF 目录与 Olib 包名）按字符串白名单收纳入库
  const s2 = await lib.updateSettings({ watchTreeUri: 'content://tree/xyz', watchFolderName: 'olib', externalToolPackage: 'com.open_library.app' })
  assert.equal(s2.watchTreeUri, 'content://tree/xyz')
  assert.equal(s2.externalToolPackage, 'com.open_library.app')
  // 翻页表盘音效风格（枚举白名单：mechanical / classic / paper）
  const s3 = await lib.updateSettings({ dialTick: true, dialSound: 'paper' })
  assert.equal(s3.dialTick, true)
  assert.equal(s3.dialSound, 'paper')
  const s4 = await lib.updateSettings({ dialSound: 'laser' })
  assert.equal(s4.dialSound, 'paper', '非法 dialSound 枚举被拒，保留原值')
})

/* ---- 笔记 ---- */

test('笔记：create 模板/list 排序/write 读回/trash 删除与路径防御', async () => {
  const fs = createMemFs()
  const notes = createNotes({ fs, now: () => new Date('2026-09-26T09:08:07') })
  const id = '00000000-0000-4000-8000-000000000001'
  await notes.create(id, { title: '书名', page: 12, total: 300 })
  await new Promise(r => setTimeout(r, 5)) // 文件名含秒，隔 5ms 保证不撞名
  await notes.create(id, { title: '书名' })
  const { notes: list } = await notes.list(id)
  assert.equal(list.length, 2)
  assert.match(list[0].file, /\.md$/)
  const content = await notes.read(id, list[0].file)
  assert.match(content, /# 《书名》笔记/)
  assert.match(content, /第 12 \/ 300 页/)
  await notes.write(id, list[0].file, content + '\n追加')
  assert.match(await notes.read(id, list[0].file), /追加/)
  await notes.trash(id, list[0].file)
  assert.equal((await notes.list(id)).notes.length, 1)
  // 路径穿越防御
  await assert.rejects(() => notes.read(id, '../library.json'), /非法/)
  await assert.rejects(() => notes.list('bad/id'), /非法/)
})

test('笔记并发新建（同秒双击）：文件名顺延，不互相覆盖', async () => {
  const fs = createMemFs()
  const notes = createNotes({ fs, now: () => new Date('2026-09-26T09:08:07') }) // 固定时钟：两次同秒
  const id = '00000000-0000-4000-8000-000000000001'
  const [a, b] = await Promise.all([notes.create(id, { title: '书' }), notes.create(id, { title: '书' })])
  assert.notEqual(a.file, b.file, '同秒并发必须得到两个不同文件名')
  assert.equal((await notes.list(id)).notes.length, 2)
})

/* ---- base64 往返（桥内自实现，两端一致性关键） ---- */

test('base64：随机字节往返无损（与 WebView/native 传输链路同构）', async () => {
  const lens = [0, 1, 2, 3, 4, 5, 255, 4096, 65536]
  for (const len of lens) {
    const bytes = new Uint8Array(len)
    for (let i = 0; i < len; i++) bytes[i] = Math.floor(Math.random() * 256)
    const round = base64ToBytes(bytesToBase64(bytes))
    assert.equal(round.length, len)
    for (let i = 0; i < len; i++) assert.equal(round[i], bytes[i])
  }
})

/* ---- 批量写与轻量访问器（批量归档/删除的写放大优化） ---- */

test('updateDocs：一次落库、跳过失效 id，并返回逐项结果', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const a = await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  const b = await lib.importFile({ fileName: 'B.pdf', bytes: new Uint8Array([9]) })
  let libraryWrites = 0
  const write = fs.writeFileAtomicText
  fs.writeFileAtomicText = async (p, text) => {
    if (p === 'library.json') libraryWrites++
    return write(p, text)
  }
  const out = await lib.updateDocs([a.id, a.id, b.id, 'missing'], { categoryId: 'c1' })
  assert.equal(out.updated.length, 2)
  assert.deepEqual(out.skipped, ['missing'])
  assert.equal(libraryWrites, 1, '批量改必须只写一次 library.json')
  assert.equal(lib.getDocument(a.id).categoryId, 'c1')
  assert.equal(lib.getDocument(b.id).categoryId, 'c1')
})

test('removeDocs：一次落库、批量清理文件并逐项回报', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const a = await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  const b = await lib.importFile({ fileName: 'B.pdf', bytes: new Uint8Array([9]) })
  let libraryWrites = 0
  const write = fs.writeFileAtomicText
  fs.writeFileAtomicText = async (p, text) => {
    if (p === 'library.json') libraryWrites++
    return write(p, text)
  }
  const out = await lib.removeDocs([a.id, 'missing'], { keepNotes: false })
  assert.equal(out.removed.length, 1)
  assert.deepEqual(out.skipped, ['missing'])
  assert.equal(out.removed[0].id, a.id)
  assert.equal(libraryWrites, 1, '批量删必须只写一次 library.json')
  assert.equal(lib.hasDocument(a.id), false)
  assert.equal(lib.hasDocument(b.id), true)
  assert.equal(await fs.exists(`files/${a.id}.pdf`), false)
})

test('删除残留进入持久队列，重启重试并清掉侧车/corrupt 备份', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const a = await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  await fs.mkdirp('annotations')
  await fs.mkdirp('links')
  const sideAnno = `annotations/${a.id}.json`
  const sideLink = `links/${a.id}.json`
  const backup = `annotations/${a.id}.corrupt-1.json`
  await fs.writeFileAtomicText(sideAnno, '{}')
  await fs.writeFileAtomicText(sideLink, '{}')
  await fs.writeFileAtomicText(backup, '{}')

  const origRm = fs.rm
  const failOnce = new Set([sideAnno, sideLink, backup])
  fs.rm = async (p, opts) => {
    if (failOnce.has(p)) { failOnce.delete(p); return false }
    return origRm(p, opts)
  }
  const out = await lib.removeDoc(a.id, { keepNotes: false })
  assert.ok(out.leftovers.includes(`${a.id}.json`), '侧车失败应如实进 leftovers')
  assert.ok(await fs.exists('cleanup-queue.json'), '残留应持久化到清理队列')

  fs.rm = origRm
  const restarted = createHarness({ fs }).lib
  await restarted.init()
  assert.equal(await fs.exists(sideAnno), false, '重启应清掉注释侧车')
  assert.equal(await fs.exists(sideLink), false, '重启应清掉链接侧车')
  assert.equal(await fs.exists(backup), false, '重启应清掉 corrupt 备份')
  assert.equal(await fs.exists('cleanup-queue.json'), false, '队列清空后应删除队列文件')
})

test('removeDoc 在文件清理前调用 beforeFileCleanup（迟到写收口）', async () => {
  const fs = createMemFs()
  let calls = 0
  let aliveAtHook = null
  const lib = createLibrary({
    fs, sha256: realSha, randomUUID: nextUuid,
    beforeFileCleanup: async (ids) => {
      calls++
      aliveAtHook = lib.hasDocument(ids[0])
    }
  })
  await lib.init()
  const a = await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  await lib.removeDoc(a.id)
  assert.equal(calls, 1, '删书应调用一次清理前钩子')
  assert.equal(aliveAtHook, false, '钩子执行时逻辑删除必须已提交')
  assert.equal(await fs.exists(`files/${a.id}.pdf`), false)
})

test('hasDocument/getDocument/getSettings：轻量读取且不暴露内部引用', async () => {
  const { lib } = createHarness()
  await lib.init()
  const a = await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  assert.equal(lib.hasDocument(a.id), true)
  assert.equal(lib.hasDocument('missing'), false)
  const doc = lib.getDocument(a.id)
  doc.title = '外部改名'
  assert.equal(lib.getDocument(a.id).title, 'A', 'getDocument 必须返回克隆')
  const settings = lib.getSettings()
  settings.theme = 'paper'
  assert.equal(lib.getSettings().theme, 'auto', 'getSettings 必须返回浅拷贝')
})

/* ---- 第五轮审查批次 C 回归测试（R5-01 / R5-03 / R5-21 / R5-22 / R5-23 / P3） ---- */

test('R5-01 & R5-03：坏 JSON 与非字符串 pages 分片不中断搜索，且主动删坏分片完成自愈', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const badJson = await lib.importFile({ fileName: '坏JSON.pdf', bytes: new Uint8Array([1, 2, 3]) })
  const badElem = await lib.importFile({ fileName: '非字符串.pdf', bytes: new Uint8Array([4, 5, 6]) })
  const good = await lib.importFile({ fileName: '正常.pdf', bytes: new Uint8Array([7, 8, 9]) })
  await lib.setTextIndex(badJson.id, { pages: ['alpha'], ver: 2 })
  await lib.setTextIndex(badElem.id, { pages: ['alpha'], ver: 2 })
  await lib.setTextIndex(good.id, { pages: ['needle hit'], ver: 2 })

  // 破坏盘上两个分片（且清缓存通过重启实例模拟）
  await fs.writeFileAtomicText(`textindex/${badJson.id}.json`, '{broken json')
  await fs.writeFileAtomicText(`textindex/${badElem.id}.json`, JSON.stringify({ pages: [123, null] }))

  const lib2 = createHarness({ fs }).lib
  await lib2.init()
  const hits = await lib2.searchTextIndex('needle')
  assert.deepEqual(hits, { [good.id]: 1 }, '坏分片不得抛出 TypeError 中断其它书籍命中')

  // 等异步自愈 mutate 落盘（借 getTextIndexStatus 排在 mutationQ 后）
  const status = await lib2.getTextIndexStatus()
  assert.equal(status[badJson.id], undefined, '坏 JSON 分片必须从 meta 清除以便重建')
  assert.equal(status[badElem.id], undefined, '非字符串 pages 分片必须从 meta 清除以便重建')
  assert.equal(await fs.exists(`textindex/${badJson.id}.json`), false, '盘上坏 JSON 分片必须被删除')
  assert.equal(await fs.exists(`textindex/${badElem.id}.json`), false, '盘上非字符串分片必须被删除')
  assert.ok(status[good.id], '正常分片保留')
})

test('R5-21：部分损坏的 textindex/index.json 归档后应将幸存有效条目写回磁盘', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const a = await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  await lib.setTextIndex(a.id, { pages: ['hello'], ver: 2 })
  await fs.writeFileAtomicText('textindex/index.json', JSON.stringify({
    version: 1,
    entries: {
      [a.id]: { ver: 2, failed: false, at: '2026-10-01T00:00:00.000Z' },
      'not-a-uuid': { ver: 2 },
      '00000000-0000-4000-8000-000000000099': null
    }
  }))

  const lib2 = createHarness({ fs }).lib
  await lib2.init()
  assert.equal(await fs.exists('textindex/index.json.corrupt'), true, '损坏原件应归档留证')
  assert.equal(await fs.exists('textindex/index.json'), true, '幸存有效条目应写回 index.json')

  // 再次重启且期间无任何新写入，幸存条目仍应保留
  const lib3 = createHarness({ fs }).lib
  await lib3.init()
  const status = await lib3.getTextIndexStatus()
  assert.equal(status[a.id]?.ver, 2)
  assert.equal(Object.keys(status).length, 1)
})

test('R5-22：removeDoc 落盘失败窗口内 hasDocument/getDocument 只暴露已提交状态', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const a = await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })
  let aliveDuringSave = null
  const origWrite = fs.writeFileAtomicText
  fs.writeFileAtomicText = async (p, text) => {
    if (p === 'library.json') {
      aliveDuringSave = lib.hasDocument(a.id)
      throw new Error('ENOSPC')
    }
    return origWrite(p, text)
  }
  await assert.rejects(() => lib.removeDoc(a.id), /ENOSPC/)
  assert.equal(aliveDuringSave, true, 'save 尚未提交前 hasDocument 不得提前返回 false')
  assert.equal(lib.hasDocument(a.id), true, '失败回滚后文档仍在')
})

test('R5-23：importVia 在 mutationQ 外执行慢复制，不阻塞并发 setProgress', async () => {
  const { fs, lib } = createHarness()
  await lib.init()
  const a = await lib.importFile({ fileName: 'A.pdf', bytes: PDF_A })

  let releaseCopy
  const copyStarted = new Promise(r => { releaseCopy = r })
  let finishCopy
  const copyGate = new Promise(r => { finishCopy = r })

  const importing = lib.importVia({ fileName: 'Big.pdf' }, async (staging) => {
    releaseCopy()
    await copyGate
    await fs.writeB64(staging, bytesToBase64(new Uint8Array([9, 8, 7])))
    return { size: 3, hash: await realSha(new Uint8Array([9, 8, 7])) }
  })

  await copyStarted
  // 复制阻塞期间，setProgress 应能立即完成而不会被 mutationQ 队头阻塞
  const updated = await lib.setProgress(a.id, 3, 10)
  assert.equal(updated.progress.page, 3)

  finishCopy()
  const imported = await importing
  assert.equal(imported.fileName, 'Big.pdf')
})

test('M1 P3：getOpenStats 不原地修改 Date，setProgress/createNote 拦截 Infinity，base64 严格校验', async () => {
  const sharedMod = (await import('../bridge/library-shared.cjs')).default
  const d = new Date('2026-10-15T12:00:00Z')
  const before = d.getTime()
  sharedMod.getOpenStats({ '2026-10-15': 2 }, d)
  assert.equal(d.getTime(), before, 'getOpenStats 不得原地修改调用方 Date')

  const { fs, lib } = createHarness()
  await lib.init()
  const a = await lib.importFile({ fileName: 'ZeroSize.pdf', size: 0, bytes: PDF_A })
  assert.equal(a.size, PDF_A.length, 'size === 0 时应回退 bytes.length')
  await lib.setProgress(a.id, Infinity, 10)
  assert.equal(lib.getDocument(a.id).progress, undefined, 'Infinity 页码不得写入')
  await lib.updateDoc(a.id, null)
  assert.equal(lib.getDocument(a.id).title, 'ZeroSize', 'null patch 不得抛错')

  const notes = createNotes({ fs })
  const n = await notes.create(a.id, { title: '书', page: Infinity, total: 10 })
  const body = await notes.read(a.id, n.file)
  assert.ok(!body.includes('Infinity'), '笔记模板不得写入 Infinity 页码')

  assert.throws(() => base64ToBytes(null), /非法 base64/)
  assert.throws(() => base64ToBytes('QQ=A'), /非法 base64/)
  assert.throws(() => base64ToBytes('A'), /非法 base64/)
})
