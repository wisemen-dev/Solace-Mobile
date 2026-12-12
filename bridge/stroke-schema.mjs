// 手写笔迹（stroke）的共用校验：annotations-core 与 boards-core 共用同一形状。
// 坐标系为页面单位空间（左上原点），pts 为扁平数组 [x, y, ...] 或 [x, y, p, ...]。
export function validateStroke (s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('非法笔迹')
  if (s.tool !== 'pen' && s.tool !== 'hl') throw new Error('非法笔迹工具')
  if (typeof s.color !== 'string' || !s.color) throw new Error('非法笔迹颜色')
  if (!(Number.isFinite(s.width) && s.width > 0)) throw new Error('非法笔迹宽度')
  if (s.pressure !== 0 && s.pressure !== 1) throw new Error('非法压感标记')
  if (!Array.isArray(s.pts)) throw new Error('非法点集')
}
