// LRU 缓存（mobile-web/js/mobile/lru-cache.mjs）单测：命中/未命中口径、
// 容量驱逐、重插刷新时序、假值不误判 miss（第四轮审查 Standards-5 抽取）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeLru } from '../mobile-web/js/mobile/lru-cache.mjs'

test('miss 返回 undefined，命中返回值（含空串假值）', () => {
  const lru = makeLru(3)
  assert.equal(lru.get('a'), undefined)
  lru.set('a', '')
  assert.equal(lru.get('a'), '')        // 空串是缓存值不是 miss
  assert.equal(lru.has('a'), true)
  assert.equal(lru.size, 1)
})

test('超容量驱逐最旧', () => {
  const lru = makeLru(2)
  lru.set('a', 1); lru.set('b', 2); lru.set('c', 3)
  assert.equal(lru.has('a'), false)
  assert.equal(lru.get('b'), 2)
  assert.equal(lru.get('c'), 3)
})

test('get 重插刷新使用时序：旧键被访问后不被驱逐', () => {
  const lru = makeLru(2)
  lru.set('a', 1); lru.set('b', 2)
  lru.get('a')                          // a 变为最近使用
  lru.set('c', 3)                       // 驱逐的应是 b
  assert.equal(lru.has('b'), false)
  assert.equal(lru.get('a'), 1)
})

test('set 已存在键 = 更新且刷新时序', () => {
  const lru = makeLru(2)
  lru.set('a', 1); lru.set('b', 2)
  lru.set('a', 9)                       // 更新并置为最近
  lru.set('c', 3)
  assert.equal(lru.get('a'), 9)
  assert.equal(lru.has('b'), false)
})

test('delete 移除条目且不占容量（linksCache 换用 LRU 需要，第四轮审查）', () => {
  const lru = makeLru(2)
  lru.set('a', 1); lru.set('b', 2)
  lru.delete('a')
  assert.equal(lru.has('a'), false)
  assert.equal(lru.get('b'), 2)
  assert.equal(lru.size, 1)
  lru.set('c', 3) // 容量 2：b、c 共存——已删的 a 不占驱逐名额
  assert.equal(lru.has('b'), true)
  assert.equal(lru.has('c'), true)
})

test('onEvict 回调与 clear：超容驱逐、同键覆写、delete、clear 均准确触发', () => {
  const evicted = []
  const lru = makeLru(2, (val, key) => evicted.push([key, val]))
  lru.set('a', 1)
  lru.set('b', 2)
  lru.set('a', 10)          // 同键覆写：释放旧值 1
  lru.set('c', 3)           // 超容驱逐最旧键 b
  lru.delete('a')           // 主动删除 a
  lru.delete('missing')     // 不存在的键不触发
  lru.clear()               // 清空剩余键 c
  assert.deepEqual(evicted, [
    ['a', 1],
    ['b', 2],
    ['a', 10],
    ['c', 3]
  ])
  assert.equal(lru.size, 0)
})
