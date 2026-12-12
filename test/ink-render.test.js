// 笔迹纯渲染模块（mobile-web/js/mobile/ink-render.mjs）单测
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getStroke } from 'perfect-freehand'
import { decodePts, encodeStroke, strokeOpts, strokeBox, createInkRenderer } from '../mobile-web/js/mobile/ink-render.mjs'

test('encodeStroke / decodePts：均匀压感省空间与真实压感往返一致', () => {
  const uniform = encodeStroke({
    tool: 'pen',
    color: '#212529',
    width: 2.5,
    pts: [{ x: 10, y: 20, p: 0.5 }, { x: 30, y: 40, p: 0.5 }]
  })
  assert.equal(uniform.pressure, 0)
  assert.deepEqual(uniform.pts, [10, 20, 30, 40])
  assert.deepEqual(decodePts(uniform), [{ x: 10, y: 20, p: 0.5 }, { x: 30, y: 40, p: 0.5 }])

  const varied = encodeStroke({
    tool: 'pen',
    color: '#e03131',
    width: 2.5,
    pts: [{ x: 1, y: 2, p: 0.25 }, { x: 3, y: 4, p: 0.75 }]
  })
  assert.equal(varied.pressure, 1)
  assert.deepEqual(varied.pts, [1, 2, 0.25, 3, 4, 0.75])
  assert.deepEqual(decodePts(varied), [{ x: 1, y: 2, p: 0.25 }, { x: 3, y: 4, p: 0.75 }])
})

test('strokeOpts 与 strokeBox：荧光笔恒宽且包围盒含笔宽余量', () => {
  const hl = { tool: 'hl', color: '#fff00a', width: 12, pressure: 0, pts: [10, 20, 50, 20] }
  assert.equal(strokeOpts(hl).thinning, 0)
  assert.equal(strokeOpts(hl).simulatePressure, false)
  const box = strokeBox(hl)
  assert.deepEqual(box, { x0: 3, y0: 13, x1: 57, y1: 27 })
})

test('createInkRenderer.paintStrokes：普通笔直绘与荧光笔离屏 multiply 合成', () => {
  const calls = []
  const makeCtx = (tag) => ({
    fillStyle: '',
    globalCompositeOperation: 'source-over',
    setTransform: (...a) => calls.push([tag, 'setTransform', ...a]),
    clearRect: (...a) => calls.push([tag, 'clearRect', ...a]),
    beginPath: () => calls.push([tag, 'beginPath']),
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    fill: () => calls.push([tag, 'fill', tag]),
    save: () => calls.push([tag, 'save']),
    restore: () => calls.push([tag, 'restore']),
    drawImage: () => calls.push([tag, 'drawImage'])
  })

  const mainCtx = makeCtx('main')
  const offCtx = makeCtx('off')
  const offCanvas = { width: 0, height: 0, getContext: () => offCtx }
  const { paintStrokes } = createInkRenderer(getStroke)

  const strokes = [
    { tool: 'pen', color: '#212529', width: 2.5, pressure: 0, pts: [10, 10, 20, 20, 30, 30] },
    { tool: 'hl', color: '#fff00a', width: 12, pressure: 0, pts: [15, 15, 40, 15] }
  ]

  paintStrokes(mainCtx, 2, { x: 0, y: 0, w: 200, h: 200 }, strokes, true, (w, h) => {
    offCanvas.width = w
    offCanvas.height = h
    return offCanvas
  })

  assert.equal(offCanvas.width, 200)
  assert.equal(offCanvas.height, 200)
  assert.ok(calls.some(c => c[0] === 'main' && c[1] === 'fill'))
  assert.ok(calls.some(c => c[0] === 'off' && c[1] === 'fill'))
  assert.ok(calls.some(c => c[0] === 'main' && c[1] === 'drawImage'))
})
