import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  RADIAL_OUTER_RADIUS,
  RADIAL_INNER_RADIUS,
  RADIAL_EDGE_MARGIN,
  RADIAL_ARM_SLOP_PX,
  clampRadialCenter,
  angleToSector,
  resolveRadialSector
} from '../mobile-web/js/mobile/radial-core.mjs'

test('clampRadialCenter：屏幕中央保持原位，四边与四角严格钳制在安全视口内', () => {
  const vw = 1120
  const vh = 708
  const minX = RADIAL_EDGE_MARGIN + RADIAL_OUTER_RADIUS
  const maxX = vw - RADIAL_EDGE_MARGIN - RADIAL_OUTER_RADIUS
  const minY = RADIAL_EDGE_MARGIN + RADIAL_OUTER_RADIUS
  const maxY = vh - RADIAL_EDGE_MARGIN - RADIAL_OUTER_RADIUS

  const center = clampRadialCenter(560, 354, vw, vh)
  assert.equal(center.cx, 560)
  assert.equal(center.cy, 354)
  assert.equal(center.shifted, false)

  // 左上角贴边
  const tl = clampRadialCenter(12, 16, vw, vh)
  assert.equal(tl.cx, minX)
  assert.equal(tl.cy, minY)
  assert.equal(tl.shifted, true)
  assert.ok(tl.cx - RADIAL_OUTER_RADIUS >= RADIAL_EDGE_MARGIN)
  assert.ok(tl.cy - RADIAL_OUTER_RADIUS >= RADIAL_EDGE_MARGIN)

  // 右下角贴边 + Android 安全区
  const br = clampRadialCenter(1110, 700, vw, vh, { right: 20, bottom: 24 })
  assert.equal(br.cx, maxX - 20)
  assert.equal(br.cy, maxY - 24)
  assert.equal(br.shifted, true)

  // 极端窄屏分屏（不足以放下完整直径 + 边距）退化为视口居中
  const narrow = clampRadialCenter(20, 30, 180, 180)
  assert.equal(narrow.cx, 90)
  assert.equal(narrow.cy, 90)
})

test('angleToSector：四象限映射准确且在 45° 边界带 ±6° 滞回防抖', () => {
  assert.equal(angleToSector(0, -80), 'top')
  assert.equal(angleToSector(80, 0), 'right')
  assert.equal(angleToSector(0, 80), 'bottom')
  assert.equal(angleToSector(-80, 0), 'left')

  // 从 top(-90°) 越过 -45° 到 -41°（差 4° < 6° 滞回带）：保持 top 不抖动
  const rad41 = -41 * Math.PI / 180
  assert.equal(angleToSector(Math.cos(rad41) * 80, Math.sin(rad41) * 80, 'top'), 'top')

  // 继续滑到 -36°（差 9° > 6° 滞回带）：切换为 right
  const rad36 = -36 * Math.PI / 180
  assert.equal(angleToSector(Math.cos(rad36) * 80, Math.sin(rad36) * 80, 'top'), 'right')

  // left(±180°) 跨过 -135° / +135° 回绕无符号跳变
  const radNeg132 = -132 * Math.PI / 180
  assert.equal(angleToSector(Math.cos(radNeg132) * 80, Math.sin(radNeg132) * 80, 'left'), 'left')
  const radNeg125 = -125 * Math.PI / 180
  assert.equal(angleToSector(Math.cos(radNeg125) * 80, Math.sin(radNeg125) * 80, 'left'), 'top')
})

test('resolveRadialSector：贴边未滑不误触、滑向可见图标命中、滑回中心死区取消', () => {
  // 贴最左缘长按：落点 P=(18, 350)，圆心内移至 C=(104, 350)
  const px = 18
  const py = 350
  const { cx, cy } = clampRadialCenter(px, py, 1120, 708)

  // 1. 刚唤出原地微抖 6px（<12px 起滑门槛）：尽管 P 相对 C 在左扇区内，未过门槛必须保持 null
  const r0 = resolveRadialSector({ x: px + 6, y: py, px, py, cx, cy, armed: false })
  assert.equal(r0.armed, false)
  assert.equal(r0.sector, null)

  // 2. 向右滑到屏幕上可见的左侧图标位置（位移 41px，已过一个死区半径）：命中 left
  const rLeftIcon = resolveRadialSector({ x: 59, y: 350, px, py, cx, cy, armed: false })
  assert.equal(rLeftIcon.armed, true)
  assert.equal(rLeftIcon.sector, 'left')

  // 3. 滑进中心取消圆（r < 32px）：取消高亮
  const rCancel = resolveRadialSector({ x: cx - 10, y: cy + 8, px, py, cx, cy, armed: true, prevSector: 'left' })
  assert.equal(rCancel.armed, true)
  assert.equal(rCancel.sector, null)
  assert.ok(rCancel.distFromCenter < RADIAL_INNER_RADIUS)

  // 4. 滑到上图标上方并超出外圈 (cx, cy - 170)：仍稳定锁定 top
  const rOuter = resolveRadialSector({ x: cx, y: cy - 170, px, py, cx, cy, armed: true })
  assert.equal(rOuter.sector, 'top')

  // 5. 屏幕中央长按滑满 ARM_SLOP 但仍在中心圆内：armed=true 但 sector=null
  const rMidHub = resolveRadialSector({
    x: 500 + RADIAL_ARM_SLOP_PX + 2,
    y: 350,
    px: 500,
    py: 350,
    cx: 500,
    cy: 350,
    armed: false
  })
  assert.equal(rMidHub.armed, true)
  assert.equal(rMidHub.sector, null)
})

test('resolveRadialSector：贴边长按后的小幅漂移不预选，且滑到最左缘可见图标中心（26px）即精准命中（第七轮审查 P2）', () => {
  // 角落长按：按下点 P=(20,20) 被钳到圆心 C=(104,104)，P 离 C 已有 118.8px（远在死区之外）
  const px = 20
  const py = 20
  const { cx, cy } = clampRadialCenter(px, py, 1120, 708)
  assert.equal(cx, 104)
  assert.equal(cy, 104)

  // 漂移 12~19px：armed，但不预选扇区（挡住贴边落指微抖）
  const r12 = resolveRadialSector({ x: px, y: py - 12.1, px, py, cx, cy, armed: false })
  assert.equal(r12.armed, true)
  assert.equal(r12.sector, null)
  assert.equal(resolveRadialSector({ x: px - 19, y: py, px, py, cx, cy, armed: true }).sector, null)

  // 滑出 20px（RADIAL_EDGE_MOVE_MIN）即按圆心方位命中；且贴最左缘 P=(20,350) 滑到左图标中心 (46,350)（26px）准确命中 left
  assert.equal(resolveRadialSector({ x: px - 20, y: py, px, py, cx, cy, armed: true }).sector, 'left')
  const edgeLeft = clampRadialCenter(20, 350, 1120, 708)
  assert.equal(resolveRadialSector({ x: edgeLeft.cx - 58, y: 350, px: 20, py: 350, cx: edgeLeft.cx, cy: edgeLeft.cy, armed: true }).sector, 'left')

  // 已选中后滑回按下点附近（<20px）：取消
  assert.equal(resolveRadialSector({ x: px - 15, y: py, px, py, cx, cy, armed: true, prevSector: 'left' }).sector, null)

  // 居中长按的行为不变：12.5px 起滑不选，25px 仍在 32px 中心取消圆内不选，滑出 32px 才选
  const c = { px: 560, py: 354, cx: 560, cy: 354 }
  assert.equal(resolveRadialSector({ ...c, x: 572.5, y: 354, armed: false }).sector, null)
  assert.equal(resolveRadialSector({ ...c, x: 585, y: 354, armed: true }).sector, null)
  assert.equal(resolveRadialSector({ ...c, x: 592.1, y: 354, armed: false }).sector, 'right')
})
