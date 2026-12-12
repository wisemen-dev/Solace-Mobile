import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWatch } from '../bridge/olib-watch.mjs'
import { createMemFs } from './mem-fs.mjs'

const file = { uri: 'content://book', name: 'book.pdf', size: 1, mtime: 1 }
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }

test('停用监视使稳定等待中的旧扫描失效', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let settings = { watchTreeUri: 'content://tree', watchEnabled: true }
  let imports = 0
  const watch = createWatch({
    fs: createMemFs(), getSettings: () => settings,
    listFiles: async () => [file],
    lib: { importVia: async () => { imports++ } }
  })
  const scan = watch.scan({ force: true })
  await settle()
  settings = { ...settings, watchEnabled: false }
  await watch.scan({ force: true })
  t.mock.timers.tick(1500)
  await scan
  assert.equal(imports, 0)
})

test('已排队的导入在复制开始前再核对停用，不复制且不报失败', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let settings = { watchTreeUri: 'content://tree', watchEnabled: true }
  let copy, copies = 0, errors = 0
  let release
  const wait = new Promise(r => { release = r })
  const watch = createWatch({
    fs: createMemFs(), getSettings: () => settings,
    listFiles: async () => [file], copyFileAndHash: async () => { copies++ },
    lib: { importVia: async (_meta, performCopy) => { copy = performCopy; await wait; return copy('staging') } }
  })
  watch.init({ onError: () => { errors++ } })
  const scan = watch.scan({ force: true })
  await settle()
  t.mock.timers.tick(1500)
  await settle()
  assert.equal(typeof copy, 'function')
  settings = { ...settings, watchEnabled: false }
  await watch.scan({ force: true })
  release()
  await scan
  assert.equal(copies, 0)
  assert.equal(errors, 0)
})

test('force 补扫不与在途扫描并发：等它结算后再进（第四轮审查）', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let settings = { watchTreeUri: 'content://tree', watchEnabled: true }
  let listCalls = 0
  let inList = 0
  let maxInList = 0
  const watch = createWatch({
    fs: createMemFs(), getSettings: () => settings,
    listFiles: async () => {
      listCalls++
      inList++
      maxInList = Math.max(maxInList, inList)
      await settle()
      inList--
      return [file]
    },
    lib: { importVia: async () => {} }
  })
  const first = watch.scan({ force: true })
  await settle() // 首轮已枚举完，正等 1.5s 稳定窗（在途未结算）
  assert.equal(listCalls, 1)
  const second = watch.scan({ force: true }) // 旧实现：force 直接放行，与在途并发
  const third = watch.scan({ force: true }) // 两个 force 同时等同一轮：必须继续串行
  await settle()
  assert.equal(listCalls, 1, 'force 不得在在途扫描结算前进入枚举')
  t.mock.timers.tick(1500)
  await settle()
  await Promise.all([first, second, third])
  assert.ok(listCalls >= 3, '结算后两个 force 都应照常执行')
  assert.ok(maxInList <= 1, `listFiles 不得并发重入（实测峰值 ${maxInList}）——并发会互相 ++scanSeq 作废对方、掐断导入批次`)
})

test('loadState 异常不会让 scanning 永久卡死', async () => {
  const base = createMemFs()
  let fail = true
  const fs = {
    ...base,
    async rm (p, opts) {
      if (fail && p === 'watch-state.json.tmp') { fail = false; throw new Error('EIO') }
      return base.rm(p, opts)
    }
  }
  let listCalls = 0
  const errors = []
  const watch = createWatch({
    fs,
    getSettings: () => ({ watchTreeUri: 'content://tree', watchEnabled: true }),
    listFiles: async () => { listCalls++; return [] },
    lib: { importVia: async () => {} }
  })
  watch.init({ onError: m => errors.push(m) })
  await watch.scan({ force: true })
  assert.equal(errors.length, 1, 'loadState 异常应被报告')
  assert.equal(listCalls, 0)
  await watch.scan({ force: true })
  assert.equal(listCalls, 1, 'finally 必须复位 scanning，下一次扫描可进入')
})

test('元数据缺失（size/mtime≤0）不自动入库，同一文件只提示一次', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let imports = 0
  const errors = []
  const unknown = { uri: 'content://unknown', name: 'unknown.pdf', size: 0, mtime: 0 }
  const watch = createWatch({
    fs: createMemFs(),
    getSettings: () => ({ watchTreeUri: 'content://tree', watchEnabled: true }),
    listFiles: async () => [unknown],
    lib: { importVia: async () => { imports++ } }
  })
  watch.init({ onError: m => errors.push(m) })
  await watch.scan({ force: true })
  assert.equal(imports, 0, '元数据缺失不得当稳定文件导入')
  assert.equal(errors.length, 1, '应提示一次')
  await watch.scan({ force: true })
  assert.equal(errors.length, 1, '同一文件不重复提示')
})

test('R5-25：扫描瞬时失败不消耗 30s 节流窗，下一次非 force 扫描可立即重试', async () => {
  let fail = true
  let listCalls = 0
  const errors = []
  const watch = createWatch({
    fs: createMemFs(),
    getSettings: () => ({ watchTreeUri: 'content://tree', watchEnabled: true }),
    listFiles: async () => {
      listCalls++
      if (fail) { fail = false; throw new Error('SAF transient') }
      return []
    },
    lib: { importVia: async () => {} }
  })
  watch.init({ onError: m => errors.push(m) })
  await watch.scan()
  assert.equal(listCalls, 1)
  assert.equal(errors.length, 1)
  // 紧接着非 force 调用不应被 30s 节流挡住
  await watch.scan()
  assert.equal(listCalls, 2, '失败扫描不得刷新 lastScanAt 烧掉节流窗')
})
