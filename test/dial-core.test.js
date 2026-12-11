import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PX_PER_STEP, gearForPull, applyCrownDelta, tickUnitForGear,
  visibleTicks, stepMomentum, crossedChapter, tickCrossed
} from '../mobile-web/js/mobile/dial-core.mjs'

test('gearForPull：三档变速齿轮与短书倍率裁剪', () => {
  // 400 页长书
  assert.deepEqual(gearForPull(0, 400), { level: 0, step: 1, label: '1×', name: '精调' })
  assert.deepEqual(gearForPull(40, 400), { level: 0, step: 1, label: '1×', name: '精调' })
  const g1 = gearForPull(70, 400)
  assert.equal(g1.level, 1)
  assert.equal(g1.step, 5)
  const g2 = gearForPull(140, 400)
  assert.equal(g2.level, 2)
  assert.equal(g2.step, 20)
  // 1000 页超长书：快翻封顶 10×、飞跃封顶 40×
  assert.equal(gearForPull(70, 1000).step, 10)
  assert.equal(gearForPull(140, 1000).step, 40)
  // 短书（10 页）不进加速档，避免一滑飞出书外
  assert.equal(gearForPull(160, 10).level, 0)
  assert.equal(gearForPull(160, 10).step, 1)
})

test('applyCrownDelta：向上拨翻后页、向下拨翻前页、边界钳位', () => {
  // 向上滑动一个步距（dy = +14px）→ +1 页（精调）或 +5 页（快翻）
  assert.equal(applyCrownDelta(50, PX_PER_STEP, 1, 200), 51)
  assert.equal(applyCrownDelta(50, PX_PER_STEP, 5, 200), 55)
  assert.equal(applyCrownDelta(50, -PX_PER_STEP * 2, 1, 200), 48)
  // 钳在 [1, total]
  assert.equal(applyCrownDelta(2, -100, 5, 200), 1)
  assert.equal(applyCrownDelta(199, 100, 5, 200), 200)
  assert.equal(applyCrownDelta(1, 50, 1, 1), 1)
})

test('visibleTicks：圆柱透视投影（中心最疏最亮、两端压缩渐隐）且必含章首页', () => {
  const chaps = new Set([1, 50, 134, 210])
  const list = visibleTicks(137, 412, 1, chaps, 8)
  assert.ok(list.length > 0)
  // 137 恰在中心（yNorm=0, persp=1）
  const cur = list.find(t => t.page === 137)
  assert.ok(cur)
  assert.equal(cur.yNorm, 0)
  assert.equal(cur.persp, 1)
  // 章首页 134 必在窗口内且带 isChapter 标记
  const ch = list.find(t => t.page === 134)
  assert.ok(ch && ch.isChapter)
  assert.ok(ch.yNorm < 0, '更小页码在滚轮上方（yNorm < 0）')
  // 更大页码在滚轮下方（yNorm > 0），且越远 persp 越小
  const p140 = list.find(t => t.page === 140)
  const p144 = list.find(t => t.page === 144)
  assert.ok(p140.yNorm > 0 && p144.yNorm > p140.yNorm)
  assert.ok(p144.persp < p140.persp)
  // 高档位下步进拉大，但窗口内章首仍强制保留
  assert.equal(tickUnitForGear(1), 1)
  assert.equal(tickUnitForGear(5), 5)
  assert.equal(tickUnitForGear(20), 10)
  const fastList = visibleTicks(137, 412, 5, chaps, 8)
  assert.ok(fastList.some(t => t.page === 134 && t.isChapter))
})

test('stepMomentum：指数衰减、撞边界即停、低速吸附整数页', () => {
  const r1 = stepMomentum(100, 60, 0.016, 400)
  assert.equal(r1.done, false)
  assert.ok(r1.page > 100 && r1.velocity < 60 && r1.velocity > 0)
  // 撞到首页或末页立即停稳
  assert.deepEqual(stepMomentum(1.1, -50, 0.05, 400), { page: 1, velocity: 0, done: true })
  assert.deepEqual(stepMomentum(399.8, 50, 0.05, 400), { page: 400, velocity: 0, done: true })
  // 低速吸附到最近整数页
  assert.deepEqual(stepMomentum(42.6, 0.5, 0.016, 400), { page: 43, velocity: 0, done: true })
})

test('crossedChapter：双向跨章检测', () => {
  const chapters = [{ title: '一', page: 1 }, { title: '二', page: 50 }, { title: '三', page: 120 }]
  assert.equal(crossedChapter(48, 50, chapters), true)
  assert.equal(crossedChapter(52, 49, chapters), true)
  assert.equal(crossedChapter(51, 60, chapters), false)
  assert.equal(crossedChapter(50, 50, chapters), false)
  assert.equal(crossedChapter(10, 80, []), false)
})

test('tickCrossed：跨刻度计数与主刻度命中', () => {
  assert.deepEqual(tickCrossed(137, 137, 10, 50), { crossed: 0, major: false })
  assert.deepEqual(tickCrossed(137, 142, 10, 50), { crossed: 1, major: false })
  assert.deepEqual(tickCrossed(137, 152, 10, 50), { crossed: 2, major: true })
  assert.deepEqual(tickCrossed(148, 137, 10, 50), { crossed: 1, major: false })
  assert.deepEqual(tickCrossed(137, 139, 1, 50), { crossed: 2, major: false })
})
