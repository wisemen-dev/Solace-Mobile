// 下拉临时草稿纯函数（mobile-web/js/mobile/scratch-core.mjs）单测
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SNAP_RATIOS, DEFAULT_RATIO,
  shouldOpenFromPull, shouldOpenFromTwoFingerSwipe, snapScratchRatio, magneticSnapRatio, isMagnetHit, scratchSheetSize,
  defaultScratchPaper, formatScratchTitle
} from '../mobile-web/js/mobile/scratch-core.mjs'

test('shouldOpenFromPull：下拉位移 ≥24px 或快速下甩即可展开，不再强求拉满 30%', () => {
  assert.equal(shouldOpenFromPull(18, 0.20, 0), false)
  assert.equal(shouldOpenFromPull(24, 0.16, 0), true, '拉出 ≥24px 即使露出不足 30% 也应展开')
  assert.equal(shouldOpenFromPull(14, 0.12, 0.6), true, '快速下甩应直接展开')
  assert.equal(shouldOpenFromPull(80, 0.50, 0), true)
  // 快甩的两个门槛：位移 ≥12px、速度 ≥0.45 px/ms（第七轮审查后控制器真的会走到这里）
  assert.equal(shouldOpenFromPull(12, 0.05, 0.45), true, '12px + 0.45 px/ms 刚好算甩')
  assert.equal(shouldOpenFromPull(11.9, 0.05, 3), false, '不足 12px 不算甩')
  assert.equal(shouldOpenFromPull(14, 0.12, 0.44), false, '速度不够不算甩')
  assert.equal(shouldOpenFromPull(NaN, 0.1, 3), false)
})

test('shouldOpenFromTwoFingerSwipe：双指明显向下滑触发，排除短点、横滑与捏合缩放', () => {
  assert.equal(shouldOpenFromTwoFingerSwipe(60, 10, 5), true)
  assert.equal(shouldOpenFromTwoFingerSwipe(30, 0, 0), false, '位移不足 48px 不触发')
  assert.equal(shouldOpenFromTwoFingerSwipe(60, 60, 0), false, '斜向偏横不触发')
  assert.equal(shouldOpenFromTwoFingerSwipe(60, 5, 65), false, '两指间距变化过大属于捏合缩放，不误触小画板')
  assert.equal(shouldOpenFromTwoFingerSwipe(-60, 0, 0), false, '上滑不触发')
})

test('snapScratchRatio：自由高度保持（22%~94%）、±3% 轻微磁吸与上推收起', () => {
  assert.deepEqual(SNAP_RATIOS, [0.4, 0.6, 0.9])
  assert.equal(DEFAULT_RATIO, 0.6)
  assert.equal(snapScratchRatio(0.11, 0), 0, '推到 <12% 收起')
  assert.equal(snapScratchRatio(0.28, -0.8), 0, '低位快速上推收起')
  assert.equal(snapScratchRatio(0.16, 0), 0.22, '低于 22% 但未收起时兜底 22% 最小高度')
  assert.equal(snapScratchRatio(0.51, 0), 0.51, '非磁吸区保持自由拖拽高度')
  assert.equal(snapScratchRatio(0.75, 0), 0.75, '75% 自由停留不被强吸走')
  assert.equal(snapScratchRatio(0.38, 0), 0.4, '贴近 40% ±3% 轻磁吸')
  assert.equal(snapScratchRatio(0.58, 0), 0.6, '贴近 60% ±3% 轻磁吸')
  assert.equal(snapScratchRatio(0.88, 0), 0.9, '贴近 90% ±3% 轻磁吸')
})

test('磁吸判定只有一处定义：恰在 ±3% 边界上也吸（浮点尾差不算出界），非停靠档不算磁吸（第七轮审查 P3）', () => {
  // 六个边界（0.37/0.43/0.57/0.63/0.87/0.93）在双精度里都差出 2.8e-17：不留余量的话，
  // 恰在边界上的位置（如 1000px 高的屏上 370px）会漏吸
  for (const r of SNAP_RATIOS) {
    for (const s of [-1, 1]) {
      const b = r + s * 0.03
      assert.ok(Math.abs(b - r) > 0.03, `前提：${b} 带浮点尾差`)
      assert.equal(magneticSnapRatio(b), r, `${b} 恰在边界上也吸`)
      assert.equal(isMagnetHit(b, r), true)
    }
  }
  assert.equal(magneticSnapRatio(0.4301), 0.43, '出界一个步长就不吸')
  assert.equal(magneticSnapRatio(0.369), 0.369)
  assert.equal(isMagnetHit(0.4301, 0.43), false, '没吸到停靠档')
  assert.equal(isMagnetHit(0.22, 0.22), false, '最小高度不是停靠档')
  assert.equal(isMagnetHit(0.94, 0.94), false, '最大高度不是停靠档')
  assert.equal(isMagnetHit(0.925, 0.9), true)
  assert.equal(isMagnetHit(0.97, 0.94), false, '夹到上限的 0.94 不贴任何停靠档')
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
