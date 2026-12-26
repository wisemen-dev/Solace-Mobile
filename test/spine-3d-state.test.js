import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSpine3dState } from '../mobile-web/js/mobile/spine-3d-state.mjs'
import { groupSpines } from '../mobile-web/js/mobile/spine-group.mjs'

const cats = [
  { id: 'c1', name: '物理', parentId: null },
  { id: 'c1a', name: '量子', parentId: 'c1' },
  { id: 'c2', name: '数学', parentId: null }
]

const makeDoc = (id, categoryId = 'c1', title = `书 ${id}`) => ({
  id, title, categoryId, size: 2 * 1048576, progress: { page: 5, totalPages: 100 }
})

const payloadOf = (docs, categories = cats, keyword = '') => ({
  categories,
  keyword,
  res: groupSpines(docs, categories, keyword)
})

test('1 本未分类与子分类单组：准确标签且不崩', () => {
  const s = createSpine3dState({ theme: 'paper' })
  s.applyLayout(payloadOf([makeDoc('u1', null)], []), { nextTheme: 'paper', reduced: true })
  const m1 = s.deriveHudModel()
  assert.equal(m1.col.name, '未分类')
  assert.equal(m1.totalBooks, 1)

  s.applyLayout(payloadOf([makeDoc('p1', 'c1'), makeDoc('p2', 'c1a')]), { nextTheme: 'ink', reduced: true })
  const m2 = s.deriveHudModel()
  assert.equal(m2.col.name, '物理')
  assert.equal(m2.col.items.length, 2)
})

test('500 本深滚搜 3 本瞬移防空屏，N→0→N 搜索状态彻底复位', () => {
  const s = createSpine3dState({ theme: 'ink' })
  // 附带第二分类避免单组 flat 自动拆成 3 列，确保 c1 列保持 500 本深滚
  const docs500 = [
    ...Array.from({ length: 500 }, (_, i) => makeDoc(`b${i}`, 'c1')),
    makeDoc('other-0', 'c2')
  ]
  s.applyLayout(payloadOf(docs500), { reduced: true })
  s.jumpToRow(450)
  for (let i = 0; i < 40; i++) s.stepFrame(0.016, { reduced: true })
  assert.ok(s.getCamTarget().z > 120)

  const res = s.applyLayout(payloadOf(docs500.slice(0, 3), cats, '量子'), { reduced: false })
  assert.equal(res.teleported, true, '深滚搜窄结果应瞬移避免空屏飞入')
  assert.ok(s.getCamTarget().z < 2)

  s.setUserOrbited(true)
  s.clearForEmpty()
  assert.equal(s.isUserOrbited(), false)
  assert.equal(s.getElevatedId(), null)
})

test('检视非当前列书后同步 activeCol 与 focus，stepBook 保持检视无缝切邻书', () => {
  const s = createSpine3dState({ theme: 'ink' })
  const docs = [
    ...Array.from({ length: 4 }, (_, i) => makeDoc(`p${i}`, 'c1')),
    ...Array.from({ length: 4 }, (_, i) => makeDoc(`m${i}`, 'c2'))
  ]
  s.applyLayout(payloadOf(docs), { reduced: false })
  assert.equal(s.elevateBook('m2'), true)
  assert.equal(s.getActiveCol(), 1)
  assert.equal(s.deriveHudModel().inspected.id, 'm2')

  // 检视态 stepBook 保持检视打开并平滑交接
  assert.equal(s.stepBook(1), true)
  assert.equal(s.getElevatedId(), 'm3')
  assert.equal(s.getInspection().handoff, true)

  // selectColumn 从当前检视列 m3 向左切回物理列，不跳回旧列
  assert.equal(s.selectColumn(0, false), 'switched')
  assert.equal(s.getElevatedId(), null)
  assert.equal(s.getActiveCol(), 0)
})

test('快速放回再抬起不产生 returnSpin 螺旋桨爆炸，连续 A→B 交接零停顿', () => {
  const s = createSpine3dState({ theme: 'ink' })
  const docs = [makeDoc('a', 'c1'), makeDoc('b', 'c1')]
  s.applyLayout(payloadOf(docs), { reduced: false })
  s.elevateBook('a')
  for (let i = 0; i < 45; i++) s.stepFrame(0.016, { reduced: false })
  s.startBookSpin()
  s.moveBookSpin(260, 100) // ~π 旋转到封底
  s.endBookSpin(true, 120, false)
  s.stepFrame(0.016, { reduced: false })

  s.lowerBook()
  for (let i = 0; i < 15; i++) s.stepFrame(0.016, { reduced: false })
  // 重新抬起：旋角必须有界在 [-π, π]，严禁除以微小 spinFraction 爆炸
  s.elevateBook('a')
  assert.ok(Math.abs(s.getSpin().angle) <= Math.PI + 0.01, `spin.angle=${s.getSpin().angle}`)

  // A → B 交接首帧 B 立即开始抬升（无 250ms 全局冻结）
  s.elevateBook('b')
  s.stepFrame(0.016, { reduced: false })
  assert.ok(s.getExtractions().get('b').amount > 0)
})

test('点触急刹吞掉 tap；垂直上拉/下拉状态正确结算；idxEl 不跳闪', () => {
  const s = createSpine3dState({ theme: 'ink' })
  const docs = [
    ...Array.from({ length: 20 }, (_, i) => makeDoc(`k${i}`, 'c1')),
    makeDoc('m0', 'c2')
  ]
  s.applyLayout(payloadOf(docs), { reduced: false })
  s.jumpToRow(15)
  s.stepFrame(0.016, { reduced: false })
  // 正在从 0 往 15 滑行，displayRow 跟随 current 而非瞬跳到 15
  assert.ok(s.deriveHudModel().displayRow < 15)
  assert.equal(s.deriveHudModel().targetRow, 15)

  // 滑行中点触急刹
  s.getFocus().velocity = 10
  assert.equal(s.onPointerDownBrake(), true)
  assert.deepEqual(s.handleTap('k3', 100, 100, 200), { action: 'braked', docId: null })

  // 检视态下拉回弹与提交
  s.elevateBook('k1')
  for (let i = 0; i < 45; i++) s.stepFrame(0.016, { reduced: false })
  const pullRes = s.updateVerticalPull({ pullDismiss: 0.6, pullOpen: 0 })
  assert.equal(pullRes.dismissArmedNow, true)
  s.stepFrame(0.016, { reduced: false })
  assert.ok(s.getExtractions().get('k1').amount < 0.99)
  assert.equal(s.endVerticalPull('dismiss'), true)
  assert.equal(s.getElevatedId(), null)
})

test('updateLayoutColors 就地换色不清空波浪与旋书速度', () => {
  const s = createSpine3dState({ theme: 'ink' })
  s.applyLayout(payloadOf([makeDoc('x1', 'c1'), makeDoc('x2', 'c2')]), { reduced: false })
  s.stepFrame(0.016, { reduced: false })
  const beforeColor = s.getLayout().columns[0].color
  s.updateLayoutColors(cats, 'paper')
  assert.notEqual(s.getLayout().columns[0].color, beforeColor)
  assert.ok(s.getBookWaves().size > 0)
})

test('camPose 首帧前即已就绪，滑行中 targetItem 与 targetRow 对齐，已删 setTheme', () => {
  const s = createSpine3dState({ theme: 'ink' })
  assert.equal('setTheme' in s, false, '无效空操作 setTheme 应移除')
  const docs = [
    ...Array.from({ length: 20 }, (_, i) => makeDoc(`t${i}`, 'c1')),
    makeDoc('other', 'c2')
  ]
  s.applyLayout(payloadOf(docs), { reduced: false })
  assert.ok(s.getCamPose().position.z > 1, 'applyLayout 后无需首帧 stepFrame 即可用于射线拾取')
  s.jumpToRow(14)
  s.stepFrame(0.016, { reduced: false })
  const m = s.deriveHudModel()
  assert.equal(m.targetRow, 14)
  assert.equal(m.targetItem.id, 't14')
  assert.ok(m.displayRow < 14)
  assert.equal(m.item.id, `t${m.displayRow}`)
})

test('A→B 交接高度门控防穿模、入场/搜索波不穿地、检视态 triggerEntrance 不改 orbit、updateVerticalPull 返回 armed 态', () => {
  const s = createSpine3dState({ theme: 'ink' })
  const docs = [makeDoc('a', 'c1'), makeDoc('b', 'c1'), makeDoc('c', 'c2')]
  s.applyLayout(payloadOf(docs), { reduced: false })
  // 入场波期间全部波浪 lift >= 0（不压穿地板）
  for (let i = 0; i < 6; i++) {
    s.stepFrame(0.016, { reduced: false })
    for (const w of s.getBookWaves().values()) assert.ok(w.lift >= -1e-6, `入场波 lift 不应穿地: ${w.lift}`)
  }

  // 搜索波同样不得压穿地板
  s.applyLayout(payloadOf([makeDoc('a', 'c1'), makeDoc('b', 'c1')], cats, 'a'), { reduced: false })
  for (let i = 0; i < 6; i++) {
    s.stepFrame(0.016, { reduced: false })
    for (const w of s.getBookWaves().values()) assert.ok(w.lift >= -1e-6, `搜索波 lift 不应穿地: ${w.lift}`)
  }

  // A 抬升并旋转后切 B：A 在下落旋转时 B 顶高须始终低于 A 抬升高度（零穿模）
  s.applyLayout(payloadOf(docs), { reduced: true })
  s.elevateBook('a')
  for (let i = 0; i < 5; i++) s.stepFrame(0.016, { reduced: true })
  const savedOrbit = { ...s.getOrbit() }
  s.triggerEntrance(false)
  assert.deepEqual({ ...s.getOrbit() }, savedOrbit, '检视态 triggerEntrance 不得覆盖 orbit')

  s.startBookSpin()
  s.moveBookSpin(260, 100)
  s.endBookSpin(true, 120, false)
  s.stepFrame(0.016, { reduced: false })
  s.elevateBook('b')
  for (let i = 0; i < 15; i++) {
    s.stepFrame(0.016, { reduced: false })
    const extA = s.getExtractions().get('a')
    const extB = s.getExtractions().get('b')
    if (extA && extB && Math.abs(extA.pose.spin) > 0.12) {
      assert.ok(extB.amount <= 0.185 + 1e-6, `旋转遮挡期间 B.amount=${extB.amount} 不得突破安全门限`)
      assert.ok(1.62 + extB.pose.lift < extA.pose.lift + 1e-4, 'B 顶高须低于下落中 A')
    }
  }

  const pull = s.updateVerticalPull({ pullDismiss: 0.5, pullOpen: 0.6 })
  assert.equal(pull.armedDismiss, true)
  assert.equal(pull.armedOpen, true)
})
