// 下拉临时草稿纯函数（mobile-web/js/mobile/scratch-core.mjs）单测
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SNAP_RATIOS, DEFAULT_RATIO,
  shouldOpenFromPull, snapScratchRatio, scratchSheetSize,
  defaultScratchPaper, formatScratchTitle
} from '../mobile-web/js/mobile/scratch-core.mjs'

test('shouldOpenFromPull：须同时满足下拉位移 ≥24px 且露出比例 ≥30%', () => {
  assert.equal(shouldOpenFromPull(20, 0.35), false)
  assert.equal(shouldOpenFromPull(30, 0.25), false)
  assert.equal(shouldOpenFromPull(24, 0.30), true)
  assert.equal(shouldOpenFromPull(80, 0.50), true)
})

test('snapScratchRatio：三档停靠吸附、上推收起与甩动偏置', () => {
  assert.deepEqual(SNAP_RATIOS, [0.4, 0.6, 0.9])
  assert.equal(DEFAULT_RATIO, 0.6)
  assert.equal(snapScratchRatio(0.14, 0), 0)
  assert.equal(snapScratchRatio(0.42, -0.8), 0)
  assert.equal(snapScratchRatio(0.38, 0), 0.4)
  assert.equal(snapScratchRatio(0.58, 0), 0.6)
  assert.equal(snapScratchRatio(0.82, 0), 0.9)
  // 向下甩动偏置到更高档
  assert.equal(snapScratchRatio(0.45, 1.0), 0.6)
})

test('scratchSheetSize / defaultScratchPaper / formatScratchTitle', () => {
  assert.deepEqual(scratchSheetSize(1000, 1400), { w: 1000, h: 1400 })
  assert.deepEqual(scratchSheetSize(1200, 600), { w: 1000, h: 600 })

  assert.equal(defaultScratchPaper('ink'), 'slate')
  assert.equal(defaultScratchPaper('paper'), 'ivory')
  assert.equal(defaultScratchPaper('dusk'), 'ivory')

  const t = new Date(2026, 11, 12, 15, 30)
  assert.equal(formatScratchTitle('数学分析', 12, t), '《数学分析》P.12 草稿 · 12-12 15:30')
  assert.equal(formatScratchTitle('', 0, t), '草稿 · 12-12 15:30')
})
