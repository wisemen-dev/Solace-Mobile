// 空白画板与草稿数据层（bridge/boards-core.mjs）单测
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBoards, MAX_BOARD_PAGES, MAX_PAGE_STROKES } from '../bridge/boards-core.mjs'
import { createMemFs } from './mem-fs.mjs'

const ID1 = '00000000-0000-4000-8000-000000000001'
const ID2 = '00000000-0000-4000-8000-000000000002'

function harness () {
  const fs = createMemFs()
  let seq = 0
  let t = 1700000000000
  const ids = [ID1, ID2]
  const boards = createBoards({
    fs,
    randomUUID: () => ids[seq++] || `00000000-0000-4000-8000-00000000000${seq}`,
    now: () => new Date(t += 1000)
  })
  return { fs, boards }
}

const sampleStroke = (color = '#212529') => ({
  tool: 'pen', color, width: 2.5, pressure: 0, pts: [10, 20, 30, 40]
})

test('list：空目录返回空数组且不报错', async () => {
  const { boards } = harness()
  assert.deepEqual(await boards.list(), [])
})

test('create / read / write / rename / remove 全链路与索引同步', async () => {
  const { fs, boards } = harness()
  const b1 = await boards.create({
    title: '  草稿本一  ',
    bg: { pattern: 'grid', paper: 'white', spacing: 24 },
    size: { w: 1000, h: 1414 },
    origin: { docId: ID2, docTitle: '数学分析', page: 12 },
    pages: [{ strokes: [sampleStroke()] }]
  })
  assert.equal(b1.id, ID1)
  assert.equal(b1.title, '草稿本一')
  assert.equal(b1.origin.page, 12)
  assert.equal(await fs.exists(`boards/${ID1}.json`), true)
  assert.equal(await fs.exists('boards/index.json'), true)

  const b2 = await boards.create({ title: '' })
  assert.equal(b2.id, ID2)
  assert.equal(b2.title, '未命名画板')

  let list = await boards.list()
  assert.equal(list.length, 2)
  assert.equal(list[0].id, ID2, '按 updatedAt 倒序排列')

  // write 更新内容与时间顺序
  b1.pages.push({ strokes: [sampleStroke('#e03131')] })
  await boards.write(ID1, b1)
  list = await boards.list()
  assert.equal(list[0].id, ID1)
  assert.equal(list[0].pageCount, 2)

  // rename 同步文件与索引
  await boards.rename(ID1, '改名画板')
  assert.equal((await boards.read(ID1)).title, '改名画板')
  assert.equal((await boards.list())[0].title, '改名画板')

  // 缩略图写入与删板联动清理
  await boards.setThumb(ID1, 'data:image/jpeg;base64,' + Buffer.from('jpgbytes').toString('base64'))
  assert.equal(await boards.hasThumb(ID1), true)
  await boards.remove(ID1)
  assert.equal(await fs.exists(`boards/${ID1}.json`), false)
  assert.equal(await boards.hasThumb(ID1), false)
  assert.equal((await boards.list()).length, 1)
})

test('index.json 损坏或缺失时自动留档并扫描 boards/<uuid>.json 重建', async () => {
  const { fs, boards } = harness()
  await boards.create({ title: '测试板' })
  await fs.writeText('boards/index.json', '{bad json')
  const list = await boards.list()
  assert.equal(list.length, 1)
  assert.equal(list[0].id, ID1)
  assert.equal(list[0].title, '测试板')
  assert.equal(await fs.exists('boards/index.corrupt-1.json'), true)
})

test('单个画板 JSON 损坏时留档 corrupt-1 并返回带 notice 的空结构', async () => {
  const { fs, boards } = harness()
  await boards.create({ title: '完好板' })
  await fs.writeText('boards/' + ID1 + '.json', 'not json')
  const res = await boards.read(ID1)
  assert.equal(res.pages.length, 1)
  assert.equal(res.pages[0].strokes.length, 0)
  assert.match(res.notice, /损坏/)
  assert.equal(await fs.exists(`boards/${ID1}.corrupt-1.json`), true)
})

test('未来版本（version > 1）拒绝读取并原地保留（画板 / 索引 / 草稿）', async () => {
  const { fs, boards } = harness()
  await fs.mkdirp('boards')
  await fs.writeText(`boards/${ID1}.json`, JSON.stringify({ version: 2, id: ID1 }))
  await assert.rejects(() => boards.read(ID1), err => err.futureVersion === true)
  assert.equal(await fs.exists(`boards/${ID1}.corrupt-1.json`), false)

  await fs.writeText('boards/index.json', JSON.stringify({ version: 2, boards: [] }))
  await assert.rejects(() => boards.list(), err => err.futureVersion === true)

  await fs.writeText('boards/scratch.json', JSON.stringify({ version: 3 }))
  await assert.rejects(() => boards.readScratch(), err => err.futureVersion === true)
})

test('docId 白名单拒绝路径穿越，体量上限拒绝超限写盘', async () => {
  const { boards } = harness()
  await assert.rejects(() => boards.read('../escape'), /非法文档标识/)
  await assert.rejects(() => boards.remove('a/b'), /非法文档标识/)

  const b = await boards.create({ title: '上限测试' })
  const tooManyPages = Array.from({ length: MAX_BOARD_PAGES + 1 }, () => ({ strokes: [] }))
  await assert.rejects(() => boards.write(b.id, { ...b, pages: tooManyPages }), /超出上限/)

  const tooManyStrokes = Array.from({ length: MAX_PAGE_STROKES + 1 }, () => sampleStroke())
  await assert.rejects(() => boards.write(b.id, { ...b, pages: [{ strokes: tooManyStrokes }] }), /超出上限/)
})

test('首次访问清理 boards/*.tmp 崩溃残留；并发写串行落最终态', async () => {
  const { fs, boards } = harness()
  await fs.mkdirp('boards')
  await fs.writeText(`boards/${ID1}.json.tmp`, 'leftover')
  await fs.writeText(`boards/${ID1}.thumb.jpg.tmp`, 'leftover')
  await boards.list()
  assert.equal(await fs.exists(`boards/${ID1}.json.tmp`), false)
  assert.equal(await fs.exists(`boards/${ID1}.thumb.jpg.tmp`), false)

  const b = await boards.create({ title: '并发' })
  await Promise.all([
    boards.write(b.id, { ...b, title: '一' }),
    boards.write(b.id, { ...b, title: '二' }),
    boards.write(b.id, { ...b, title: '三' })
  ])
  assert.equal((await boards.read(b.id)).title, '三')
})

test('scratch：读空、写读回环、损坏留档与清空删除', async () => {
  const { fs, boards } = harness()
  const empty = await boards.readScratch()
  assert.deepEqual(empty.strokes, [])
  assert.equal(await fs.exists('boards/scratch.json'), false)

  await boards.writeScratch({
    bg: { pattern: 'dot', paper: 'slate', spacing: 24 },
    size: { w: 1000, h: 1200 },
    strokes: [sampleStroke('#f1f3f5')]
  })
  const got = await boards.readScratch()
  assert.equal(got.strokes.length, 1)
  assert.equal(got.bg.paper, 'slate')

  await boards.clearScratch()
  assert.equal(await fs.exists('boards/scratch.json'), false)

  await fs.writeText('boards/scratch.json', '{broken')
  const recovered = await boards.readScratch()
  assert.deepEqual(recovered.strokes, [])
  assert.match(recovered.notice, /损坏/)
  assert.equal(await fs.exists('boards/scratch.corrupt-1.json'), true)
})
