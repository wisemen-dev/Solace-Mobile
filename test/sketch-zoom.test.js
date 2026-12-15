// 空白画板双指缩放与拖拽平移纯函数（mobile-web/js/mobile/sketch-zoom.mjs）单测
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SKETCH_ZOOM_MIN, SKETCH_ZOOM_MAX, SKETCH_MAX_RASTER_PX,
  clampSketchZoom, fitBoardRect, screenBoardSize, clampSketchPan, stepPinchPan, smoothSketchPinch,
  rasterDimensions, isNearDefaultView, remapViewOnResize, isPointNearRect
} from '../mobile-web/js/mobile/sketch-zoom.mjs'

test('clampSketchZoom 与 fitBoardRect 计算居中适应尺寸', () => {
  assert.equal(clampSketchZoom(0.1), SKETCH_ZOOM_MIN)
  assert.equal(clampSketchZoom(9.0), SKETCH_ZOOM_MAX)
  assert.equal(clampSketchZoom(2.5), 2.5)
  assert.equal(clampSketchZoom(NaN), 1)

  const r = fitBoardRect(1000, 1400, 1000, 1414, 16)
  assert.ok(r.baseW <= 968 && r.baseH <= 1368)
  assert.equal(r.centerX, Math.round((1000 - r.baseW) / 2))
  assert.equal(r.centerY, Math.round((1400 - r.baseH) / 2))
})

test('clampSketchPan 允许自由拖拽且不把画纸完全拖出视口', () => {
  const base = { baseW: 600, baseH: 848, hostW: 1000, hostH: 1000 }
  // 100% 倍率下仍允许上移/左移（例如把页底抬高方便书写）
  const dragged = clampSketchPan({ panX: 50, panY: -200, zoom: 1, ...base })
  assert.equal(dragged.panX, 50)
  assert.equal(dragged.panY, -200)

  // 极端越界会被拦在保留至少 keepX/keepY 可见边角的范围内
  const tooLeft = clampSketchPan({ panX: -5000, panY: -5000, zoom: 2, ...base })
  assert.ok(tooLeft.panX > -1200 && tooLeft.panX < 0)
  assert.ok(tooLeft.panY > -1696 && tooLeft.panY < 0)

  const tooRight = clampSketchPan({ panX: 5000, panY: 5000, zoom: 2, ...base })
  assert.ok(tooRight.panX < 1000 && tooRight.panX > 500)
})

test('stepPinchPan：中点下方内容锚定放大，并随两指中点同步平移', () => {
  const base = { baseW: 500, baseH: 700, hostW: 800, hostH: 900 }
  const panX0 = 150
  const panY0 = 100
  const m0 = { x: 400, y: 450 }
  const res = stepPinchPan({
    zoom0: 1,
    panX0,
    panY0,
    m0,
    d0: 100,
    p1: { x: 350, y: 500 },
    p2: { x: 550, y: 500 }, // 间距 100 → 200 (2x)，中点移至 (450, 500)
    ...base
  })
  assert.equal(res.zoom, 2)
  // 原先在 m0=(400,450) 下方的画纸相对坐标为 (250, 350)，放大 2 倍后应恰好落在新中点 (450, 500)
  assert.equal(Math.round(res.panX + 250 * 2), 450)
  assert.equal(Math.round(res.panY + 350 * 2), 500)
})

test('rasterDimensions 遵守像素上限预算且 isNearDefaultView 判据准确', () => {
  const small = rasterDimensions(600, 800, 2)
  assert.deepEqual(small, { W: 1200, H: 1600 })

  const huge = rasterDimensions(3000, 4200, 2)
  assert.ok(huge.W * huge.H <= SKETCH_MAX_RASTER_PX + 1000)

  assert.equal(isNearDefaultView({ zoom: 1, panX: 200, panY: 100, baseW: 600, baseH: 800, hostW: 1000, hostH: 1000 }), true)
  assert.equal(isNearDefaultView({ zoom: 1.5, panX: 200, panY: 100, baseW: 600, baseH: 800, hostW: 1000, hostH: 1000 }), false)
  assert.equal(isNearDefaultView({ zoom: 1, panX: 240, panY: 100, baseW: 600, baseH: 800, hostW: 1000, hostH: 1000 }), false)
})

test('非对称内距 fitBoardRect、旋屏重映射 remapViewOnResize 与工具栏邻近判定 isPointNearRect', () => {
  const portraitFit = fitBoardRect(800, 1200, 1000, 1414, { top: 16, right: 16, bottom: 68, left: 16 })
  const landscapeFit = fitBoardRect(1200, 800, 1000, 1414, { top: 16, right: 16, bottom: 68, left: 16 })
  assert.ok(landscapeFit.baseH < portraitFit.baseH, '旋成横屏后适应屏幕高度必须缩小以避开底栏')
  assert.equal(
    isNearDefaultView({ zoom: 1, panX: portraitFit.centerX, panY: portraitFit.centerY, ...portraitFit }),
    true,
    '非对称内距居中视图也应判为默认适应态'
  )

  // 放大到 2x 且把纸面中心对齐旧视口中心时，旋屏后新视口中心仍对应纸面中心
  const zoomedView = {
    zoom: 2,
    panX: portraitFit.hostW / 2 - portraitFit.baseW,
    panY: portraitFit.hostH / 2 - portraitFit.baseH
  }
  const remapped = remapViewOnResize({ view: zoomedView, oldFit: portraitFit, newFit: landscapeFit })
  assert.equal(remapped.zoom, 2)
  assert.ok(Math.abs((remapped.panX + landscapeFit.baseW) - landscapeFit.hostW / 2) <= 2)
  assert.ok(Math.abs((remapped.panY + landscapeFit.baseH) - landscapeFit.hostH / 2) <= 2)

  // isPointNearRect 邻近区判定
  const bar = { left: 200, top: 700, right: 600, bottom: 744, width: 400, height: 44 }
  assert.equal(isPointNearRect(400, 670, bar), true, '栏上方 48px 邻近带内命中')
  assert.equal(isPointNearRect(400, 300, bar), false, '画纸上方/中部远离工具栏不命中')
})

test('fitBoardRect fill-width 铺满模式与 screenBoardSize 全屏画幅尺寸', () => {
  // 横屏下打开竖版 A4：fill-width 铺满整个宽度（无左右黑边），纵向顶对齐
  const fw = fitBoardRect(1200, 740, 1000, 1414, 0, 'fill-width')
  assert.equal(fw.baseW, 1200)
  assert.equal(fw.centerX, 0)
  assert.equal(fw.centerY, 0)
  assert.ok(fw.baseH > 740)

  // screenBoardSize 生成与当前平板书写区等比的逻辑尺寸
  const sc = screenBoardSize(1200, 760, 56)
  assert.equal(sc.w, 1000)
  const scFit = fitBoardRect(1200, 704, sc.w, sc.h, 0, 'fill-width')
  assert.equal(scFit.baseW, 1200)
  assert.ok(Math.abs(scFit.baseH - 704) <= 2, '全屏版式应铺满整个书写区')

  // smoothSketchPinch 死区防抖与快速直通
  const p0 = smoothSketchPinch(null, { mx: 500, my: 400, dist: 180 })
  assert.equal(smoothSketchPinch(p0, { mx: 500.15, my: 400.1, dist: 180.2 }), p0)
  assert.deepEqual(smoothSketchPinch(p0, { mx: 520, my: 415, dist: 220 }), { mx: 520, my: 415, dist: 220 })
})
