// 画板背景纹样（mobile-web/js/mobile/sketch-bg.mjs）单测
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BG_PATTERNS, BG_PAPER_IDS, BG_SPACINGS, DEFAULT_BG,
  normalizeBg, paperMeta, paperPalette, adaptPenColorForPaper,
  computePatternGeometry, drawBackground
} from '../mobile-web/js/mobile/sketch-bg.mjs'

test('枚举常量与 normalizeBg 兜底', () => {
  assert.equal(BG_PATTERNS.length, 5)
  assert.equal(BG_PAPER_IDS.length, 4)
  assert.deepEqual(BG_SPACINGS, [18, 24, 32])
  assert.deepEqual(normalizeBg(null), DEFAULT_BG)
  assert.deepEqual(normalizeBg({ pattern: 'unknown', paper: 'slate', spacing: 99 }), {
    pattern: 'dot',
    paper: 'slate',
    spacing: 24
  })
})

test('深色纸板与浅色纸张调色板及默认笔色自适应', () => {
  assert.equal(paperMeta('slate').dark, true)
  assert.equal(paperPalette('slate')[0], '#f1f3f5')
  assert.equal(paperPalette('ivory')[0], '#212529')
  assert.equal(adaptPenColorForPaper('#212529', 'slate'), '#f1f3f5')
  assert.equal(adaptPenColorForPaper('#f1f3f5', 'white'), '#212529')
  assert.equal(adaptPenColorForPaper('#2f9e44', 'slate'), '#69db7c')
})

test('五种纹样几何与康奈尔笔记比例正确', () => {
  const size = { w: 1000, h: 1414 }
  const blank = computePatternGeometry({ pattern: 'blank', paper: 'white', spacing: 24 }, size)
  assert.equal(blank.lines.length, 0)
  assert.equal(blank.dots.length, 0)

  const lined = computePatternGeometry({ pattern: 'lined', paper: 'ivory', spacing: 24 }, size)
  assert.ok(lined.lines.length > 50)
  assert.equal(lined.lines[0].y1, 24)
  assert.equal(lined.lines[0].x2, 1000)

  const grid = computePatternGeometry({ pattern: 'grid', paper: 'green', spacing: 32 }, size)
  assert.ok(grid.lines.some(l => l.x1 === l.x2 && l.x1 === 32))
  assert.ok(grid.lines.some(l => l.y1 === l.y2 && l.y1 === 32))

  const dot = computePatternGeometry({ pattern: 'dot', paper: 'slate', spacing: 24 }, size)
  assert.ok(dot.dots.length > 1000)
  assert.equal(dot.dots[0].x, 24)
  assert.equal(dot.dots[0].y, 24)

  const cornell = computePatternGeometry({ pattern: 'cornell', paper: 'ivory', spacing: 24 }, size)
  const accents = cornell.lines.filter(l => l.accent)
  assert.equal(accents.length, 3)
  const cueLine = accents.find(l => l.x1 === l.x2)
  assert.equal(cueLine.x1, 280) // 28% 线索栏
  const sumLine = accents.find(l => l.y1 === l.y2 && l.y1 > 1000)
  assert.equal(sumLine.y1, Math.round(1414 * 0.82))
})

test('drawBackground 按 k 缩放并调用 Canvas 绘制路径', () => {
  const ops = []
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    setTransform: (...a) => ops.push(['setTransform', ...a]),
    fillRect: (...a) => ops.push(['fillRect', ...a]),
    beginPath: () => ops.push('beginPath'),
    moveTo: () => {},
    lineTo: () => {},
    arc: () => ops.push('arc'),
    stroke: () => ops.push('stroke'),
    fill: () => ops.push('fill')
  }
  drawBackground(ctx, { pattern: 'cornell', paper: 'ivory', spacing: 24 }, { w: 1000, h: 1414 }, 0.5)
  assert.ok(ops.some(o => Array.isArray(o) && o[0] === 'fillRect' && o[3] === 500 && o[4] === 707))
  assert.ok(ops.includes('stroke'))
})
