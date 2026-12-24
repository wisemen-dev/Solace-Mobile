// 空白画板与草稿数据层（bridge/boards-core.mjs）单测
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBoards, MAX_BOARD_PAGES, MAX_PAGE_STROKES } from '../bridge/boards-core.mjs'
import {
  normalizeBoardTitle, hasBoardTitleConflict, dedupeBoardTitle, promptBoardRename
} from '../mobile-web/js/mobile/board-title.mjs'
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
  const pressureStroke = { ...sampleStroke('#e03131'), pressure: 1, pressureCurve: 1, pts: [10, 20, 0.031, 30, 40, 0.152] }
  b1.pages.push({ strokes: [pressureStroke] })
  await boards.write(ID1, b1)
  assert.deepEqual((await boards.read(ID1)).pages[1].strokes, [pressureStroke])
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

test('删画板一并清掉它的损坏留档；其它画板的留档与索引留档不动（第六轮审查）', async () => {
  const { fs, boards } = harness()
  const b1 = await boards.create({ title: '坏过两次的板' })
  await boards.create({ title: '另一块板' })
  await fs.writeText(`boards/${b1.id}.json`, 'not json')
  await boards.read(b1.id) // 损坏 → 留档 corrupt-1（文件被挪走）
  await fs.writeText(`boards/${b1.id}.json`, 'still not json')
  await boards.read(b1.id) // 再坏 → corrupt-2
  await fs.writeText(`boards/${ID2}.corrupt-1.json`, '{}')
  await fs.writeText('boards/index.corrupt-1.json', '{}')
  assert.equal(await fs.exists(`boards/${b1.id}.corrupt-2.json`), true)
  await boards.remove(b1.id)
  assert.equal(await fs.exists(`boards/${b1.id}.corrupt-1.json`), false, '删画板应清掉它的损坏留档')
  assert.equal(await fs.exists(`boards/${b1.id}.corrupt-2.json`), false, '多份留档全清')
  assert.equal(await fs.exists(`boards/${ID2}.corrupt-1.json`), true, '其它画板的留档不动')
  assert.equal(await fs.exists('boards/index.corrupt-1.json'), true, '索引的留档不属于任何画板')
  assert.equal((await boards.list()).length, 1)
})

test('删画板：缩略图删不掉就中止，本体与索引原样保留可重试（第六轮审查）', async () => {
  const { fs, boards } = harness()
  const b1 = await boards.create({ title: '缩略图被占用的板' })
  await boards.setThumb(b1.id, 'data:image/jpeg;base64,' + Buffer.from('jpgbytes').toString('base64'))
  const origRm = fs.rm.bind(fs)
  fs.rm = async (p, opt) => (String(p).endsWith('.thumb.jpg') ? false : origRm(p, opt))
  await assert.rejects(() => boards.remove(b1.id), /缩略图/)
  assert.equal(await fs.exists(`boards/${b1.id}.json`), true, '本体未动')
  assert.equal(await boards.hasThumb(b1.id), true, '缩略图仍在')
  assert.equal((await boards.list()).length, 1, '索引未动')
  fs.rm = origRm
  assert.equal(await boards.remove(b1.id), true, '占用解除后重试成功')
  assert.equal((await boards.list()).length, 0)
  assert.equal(await fs.exists(`boards/${b1.id}.thumb.jpg`), false)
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

test('board-title：规范化、大小写不敏感重名检测、自动递增后缀与截断', () => {
  assert.equal(normalizeBoardTitle('  '), '未命名画板')
  assert.equal(normalizeBoardTitle('笔记').length, 2)
  assert.equal(normalizeBoardTitle('a'.repeat(100)).length, 80)

  const existing = [
    { id: ID1, title: '数学草稿' },
    { id: ID2, title: '未命名画板' },
    { id: 'id3', title: '未命名画板 (2)' }
  ]
  assert.equal(hasBoardTitleConflict('数学草稿', existing), true)
  assert.equal(hasBoardTitleConflict('数学草稿', existing, ID1), false, '排除自身后不冲突')
  assert.equal(hasBoardTitleConflict('英语笔记', existing), false)

  assert.equal(dedupeBoardTitle('英语笔记', existing), '英语笔记')
  assert.equal(dedupeBoardTitle('数学草稿', existing), '数学草稿 (2)')
  assert.equal(dedupeBoardTitle('', existing), '未命名画板 (3)', '跳过已占用的 (2) 并避免 (2) (2)')
  assert.equal(dedupeBoardTitle('未命名画板 (2)', existing), '未命名画板 (3)')

  // 80 字符边界截断后再拼后缀，总长不超过 80
  const longBase = '长'.repeat(80)
  const longNext = dedupeBoardTitle(longBase, [{ id: ID1, title: longBase }])
  assert.ok(longNext.length <= 80 && longNext.endsWith(' (2)'))
})

test('boards.create 自动追加序号后缀防重名，boards.rename 冲突拒改并给建议名', async () => {
  const { boards } = harness()
  const a = await boards.create({ title: '' })
  const b = await boards.create({ title: '' })
  const c = await boards.create({ title: '未命名画板' })
  assert.equal(a.title, '未命名画板')
  assert.equal(b.title, '未命名画板 (2)')
  assert.equal(c.title, '未命名画板 (3)')

  const d = await boards.create({ title: '高数错题' })
  const e = await boards.create({ title: '高数错题' })
  assert.equal(d.title, '高数错题')
  assert.equal(e.title, '高数错题 (2)')

  // 自身保留或改成唯一名允许
  await boards.rename(d.id, '高数错题精简版')
  assert.equal((await boards.read(d.id)).title, '高数错题精简版')

  // 重命名为已存在名称抛出 BOARD_TITLE_CONFLICT 并附带建议名
  await assert.rejects(
    () => boards.rename(d.id, '高数错题 (2)'),
    err => err.code === 'BOARD_TITLE_CONFLICT' && err.suggestedTitle === '高数错题 (3)'
  )
})

test('promptBoardRename：冲突时支持一键使用编号后缀或返回重新输入', async () => {
  const list = [{ id: ID1, title: '草稿A' }, { id: ID2, title: '草稿B' }]
  // 1. 冲突后选择 suffix
  const r1 = await promptBoardRename({
    currentTitle: '草稿A',
    excludeId: ID1,
    askText: async () => '草稿B',
    askChoice: async (opt) => {
      assert.match(opt.title, /草稿B/)
      return 'suffix'
    },
    listBoards: async () => list
  })
  assert.deepEqual(r1, { title: '草稿B (2)', autoSuffixed: true })

  // 2. 冲突后选择 retry，第二次输入唯一名
  const answers = ['草稿B', '草稿C']
  const r2 = await promptBoardRename({
    currentTitle: '草稿A',
    excludeId: ID1,
    askText: async () => answers.shift(),
    askChoice: async () => 'retry',
    listBoards: async () => list
  })
  assert.deepEqual(r2, { title: '草稿C', autoSuffixed: false })

  // 3. 取消返回 null
  const r3 = await promptBoardRename({
    currentTitle: '草稿A',
    excludeId: ID1,
    askText: async () => null,
    askChoice: async () => 'cancel',
    listBoards: async () => list
  })
  assert.equal(r3, null)
})

test('rebuildIndex 遇到未来版本画板文件时跳过并原地保留，不中止其它合法画板重建', async () => {
  const { fs, boards } = harness()
  await boards.create({ title: '正常画板' })
  // 写入一个 version=2 的未来版本画板文件，并删除 index.json 触发重建
  await fs.writeText(`boards/${ID2}.json`, JSON.stringify({ version: 2, id: ID2, title: '未来版' }))
  await fs.rm('boards/index.json')

  const list = await boards.list()
  assert.equal(list.length, 1, '合法 v1 画板应正常入索引')
  assert.equal(list[0].id, ID1)
  assert.equal(await fs.exists(`boards/${ID2}.json`), true, '未来版本文件必须原地保留')
  assert.equal(await fs.exists(`boards/${ID2}.corrupt-1.json`), false, '未来版本不得当作损坏文件留档')
  await assert.rejects(() => boards.read(ID2), err => err.futureVersion === true)
})

test('rename 遇损坏文件留档并清理索引后抛中文错误，遇未来版本拒绝且原地保留', async () => {
  const { fs, boards } = harness()
  await boards.create({ title: '待改名板' })
  await fs.writeText(`boards/${ID1}.json`, '{broken json')

  await assert.rejects(() => boards.rename(ID1, '新标题'), /画板文件已损坏/)
  assert.equal(await fs.exists(`boards/${ID1}.corrupt-1.json`), true, '损坏画板应留档备份')
  assert.equal((await boards.list()).length, 0, '损坏条目应从索引清理')

  await fs.writeText(`boards/${ID2}.json`, JSON.stringify({ version: 2, id: ID2 }))
  await assert.rejects(() => boards.rename(ID2, '再改名'), err => err.futureVersion === true)
  assert.equal(await fs.exists(`boards/${ID2}.json`), true)
  assert.equal(await fs.exists(`boards/${ID2}.corrupt-1.json`), false)
})

test('promptBoardRename：重名选项不自带「取消」（askChoice 已统一追加，避免出现两个取消按钮）', async () => {
  const { promptBoardRename } = await import('../mobile-web/js/mobile/board-title.mjs')
  let seen = null
  await promptBoardRename({
    currentTitle: 'A', excludeId: 'x', askText: async () => 'B',
    askChoice: async (o) => { seen = o.choices; return null },
    listBoards: async () => [{ id: 'y', title: 'B' }]
  })
  assert.deepEqual(seen.map(c => c.value), ['suffix', 'retry'])
})

test('sweepTmpOnce 遇瞬时 I/O 故障不烧毁清扫标志，setThumb 对已删画板拒绝写孤儿缩略图', async () => {
  const fs = createMemFs()
  await fs.mkdirp('boards')
  await fs.writeText('boards/stale.json.tmp', 'half')
  let failOnce = true
  const origReaddir = fs.readdir.bind(fs)
  fs.readdir = async (dir) => {
    if (failOnce && dir === 'boards') {
      failOnce = false
      throw new Error('EIO temporary')
    }
    return origReaddir(dir)
  }
  const boards = createBoards({ fs, randomUUID: () => ID1 })
  await assert.rejects(() => boards.list(), /EIO/)
  // 恢复后再次访问应仍会清扫残留 .tmp
  const list = await boards.list()
  assert.deepEqual(list, [])
  assert.equal(await fs.exists('boards/stale.json.tmp'), false, '瞬时故障恢复后应清扫 .tmp 残留')

  // 创建后删除，再迟到调用 setThumb：应返回 false 且不落盘孤儿 .thumb.jpg
  const created = await boards.create({ title: '临时板' })
  await boards.remove(created.id)
  const ok = await boards.setThumb(created.id, 'data:image/jpeg;base64,AA==')
  assert.equal(ok, false, '已删画板迟到写缩略图应返回 false')
  assert.equal(await fs.exists(`boards/${created.id}.thumb.jpg`), false, '不得遗留孤儿缩略图')
})
