import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  pageToDeg, degToPage, quartilePages, tickSteps, majorSeg,
  tickPages, fadeOf, tickCrossed,
} from '../mobile-web/js/mobile/dial-core.mjs'

test('pageToDeg/degToPage：两端点、中点与往返闭合', () => {
  assert.equal(pageToDeg(1, 445), 180)
  assert.equal(pageToDeg(445, 445), 0)
  assert.equal(Math.round(pageToDeg(223, 445)), 90) // 中点贴顶
  assert.equal(pageToDeg(1, 1), 90)                  // 单页书
  assert.equal(degToPage(180, 445), 1)
  assert.equal(degToPage(0, 445), 445)
  assert.equal(degToPage(-30, 445), 445) // 右端外 → 钳末页
  assert.equal(degToPage(250, 445), 1)   // 左端外 → 钳首页
  assert.equal(degToPage(1, 1), 1)
  // 往返：页→角→页 对整页集合闭合
  for (const p of [1, 2, 111, 137, 223, 334, 444, 445]) {
    assert.equal(degToPage(pageToDeg(p, 445), 445), p)
  }
})

test('quartilePages：按总页数计算的内部分点', () => {
  assert.deepEqual(quartilePages(445), [111, 223, 334])
  assert.deepEqual(quartilePages(160), [40, 80, 120])
  assert.deepEqual(quartilePages(4), [2, 3]) // 1 与首端重合被滤
  // 退化：2 页书四分点全部落在端点外（0.5/1/1.5 → 1 或 2），无内部分点
  assert.deepEqual(quartilePages(2), [])
})

test('tickSteps：200 页阈值两档密度', () => {
  assert.deepEqual(tickSteps(445), { micro: 5, mid: 10, major: 50 })
  assert.deepEqual(tickSteps(201), { micro: 5, mid: 10, major: 50 })
  assert.deepEqual(tickSteps(200), { micro: 2, mid: 10, major: 25 })
  assert.deepEqual(tickSteps(160), { micro: 2, mid: 10, major: 25 })
})

test('majorSeg：边界落在 major 刻度线上（与第一层级贯通对齐）', () => {
  assert.deepEqual(majorSeg(137, 445), { a: 100, b: 150 })
  assert.deepEqual(majorSeg(50, 445), { a: 50, b: 100 })    // 边界页属下一段
  assert.deepEqual(majorSeg(442, 445), { a: 400, b: 445 })  // 末段钳到 total
  assert.deepEqual(majorSeg(1, 445), { a: 1, b: 50 })       // 首段左界=1
  assert.deepEqual(majorSeg(53, 160), { a: 50, b: 75 })
  assert.deepEqual(majorSeg(160, 160), { a: 150, b: 160 })
  // 不变式：内段落点所在段的两边界都是 major 倍数（首末段除外）
  for (const p of [51, 100, 137, 250, 399]) {
    const { a, b } = majorSeg(p, 445)
    assert.ok(a % 50 === 0, `左界 ${a} 应为 50 倍数`)
    assert.ok(b % 50 === 0, `右界 ${b} 应为 50 倍数`)
    assert.ok(p >= a && p <= b, `落点 ${p} 应在段内`)
  }
})

test('tickPages：微刻度序列 ∪ 四等分 ∪ 末页（升序去重）', () => {
  const t445 = tickPages(445)
  // 四等分点全部并入（223/334 不是 5 的倍数——旧版只按步进循环会漏）
  for (const q of [111, 223, 334]) assert.ok(t445.includes(q), `四等分 ${q} 缺失`)
  assert.ok(t445.includes(445) && t445.includes(1))
  assert.equal(new Set(t445).size, t445.length) // 去重
  for (let i = 1; i < t445.length; i++) assert.ok(t445[i] > t445[i - 1], '升序')
  const t160 = tickPages(160)
  for (const q of [40, 80, 120]) assert.ok(t160.includes(q), `四等分 ${q} 缺失`)
})

test('fadeOf：焦点=1、二次衰减、下限 .06', () => {
  assert.equal(fadeOf(0, 24), 1)
  const half = 24
  assert.ok(Math.abs(fadeOf(half / 2, half) - (1 - .25 * .94)) < 1e-9) // 半半距：1-.235
  assert.ok(fadeOf(half, half) < .07 && fadeOf(half, half) >= .06)     // 段端近隐没
  assert.equal(fadeOf(999, 24), .06) // 下限
})

test('tickCrossed：跨刻度计数与主刻度命中', () => {
  assert.deepEqual(tickCrossed(137, 137, 10, 50), { crossed: 0, major: false }) // 同页不响
  assert.deepEqual(tickCrossed(137, 142, 10, 50), { crossed: 1, major: false }) // 跨 140
  assert.deepEqual(tickCrossed(137, 152, 10, 50), { crossed: 2, major: true })  // 跨 140,150
  assert.deepEqual(tickCrossed(148, 137, 10, 50), { crossed: 1, major: false }) // 反向同样计数（只跨 140）
  assert.deepEqual(tickCrossed(137, 139, 1, 50), { crossed: 2, major: false })  // 逐页档（精调层）
})
