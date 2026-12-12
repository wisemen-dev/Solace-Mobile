// 画板与草稿背景纹样（纯函数，零 DOM，可单测）。
// 纹样绘制全部在页面单位坐标系下计算，配合 k（设备像素 / 页面单位）缩放输出。

export const BG_PATTERNS = Object.freeze(['blank', 'lined', 'grid', 'dot', 'cornell'])
export const BG_PATTERN_LABELS = Object.freeze({
  blank: '空白',
  lined: '横线',
  grid: '方格',
  dot: '点阵',
  cornell: '康奈尔'
})

export const BG_PAPERS = Object.freeze({
  white: Object.freeze({
    id: 'white',
    label: '白纸',
    fill: '#ffffff',
    line: 'rgba(33, 37, 41, 0.12)',
    accentLine: 'rgba(25, 113, 194, 0.28)',
    dark: false,
    defaultPen: '#212529'
  }),
  ivory: Object.freeze({
    id: 'ivory',
    label: '米黄',
    fill: '#f6f0e1',
    line: 'rgba(68, 52, 34, 0.13)',
    accentLine: 'rgba(156, 43, 44, 0.28)',
    dark: false,
    defaultPen: '#212529'
  }),
  green: Object.freeze({
    id: 'green',
    label: '护眼绿',
    fill: '#e6f0e2',
    line: 'rgba(38, 66, 44, 0.13)',
    accentLine: 'rgba(47, 122, 83, 0.30)',
    dark: false,
    defaultPen: '#212529'
  }),
  slate: Object.freeze({
    id: 'slate',
    label: '深板',
    fill: '#1e242c',
    line: 'rgba(241, 243, 245, 0.12)',
    accentLine: 'rgba(140, 165, 212, 0.36)',
    dark: true,
    defaultPen: '#f1f3f5'
  })
})

export const BG_PAPER_IDS = Object.freeze(['white', 'ivory', 'green', 'slate'])
export const BG_SPACINGS = Object.freeze([18, 24, 32])
export const DEFAULT_BG = Object.freeze({ pattern: 'dot', paper: 'ivory', spacing: 24 })

const LIGHT_PEN_PALETTE = Object.freeze(['#212529', '#e03131', '#1971c2', '#2f9e44', '#868e96'])
const DARK_PEN_PALETTE = Object.freeze(['#f1f3f5', '#ff6b6b', '#74c0fc', '#69db7c', '#adb5bd'])

export function normalizeBg (bg) {
  const src = bg && typeof bg === 'object' ? bg : {}
  return {
    pattern: BG_PATTERNS.includes(src.pattern) ? src.pattern : DEFAULT_BG.pattern,
    paper: BG_PAPER_IDS.includes(src.paper) ? src.paper : DEFAULT_BG.paper,
    spacing: BG_SPACINGS.includes(src.spacing) ? src.spacing : DEFAULT_BG.spacing
  }
}

export function paperMeta (paper) {
  return BG_PAPERS[BG_PAPER_IDS.includes(paper) ? paper : DEFAULT_BG.paper]
}

export function paperPalette (paper) {
  return paperMeta(paper).dark ? DARK_PEN_PALETTE : LIGHT_PEN_PALETTE
}

// 切换浅色↔深色纸张时自动翻转默认黑/白笔色，并映射到对应主题调色板同索引色
export function adaptPenColorForPaper (color, paper) {
  const toDark = paperMeta(paper).dark
  const fromList = toDark ? LIGHT_PEN_PALETTE : DARK_PEN_PALETTE
  const toList = toDark ? DARK_PEN_PALETTE : LIGHT_PEN_PALETTE
  const idx = fromList.indexOf(color)
  if (idx >= 0) return toList[idx]
  if (toList.includes(color)) return color
  return color || toList[0]
}

// 计算页面单位坐标系下的背景线与点阵几何（供绘制与单测断言）
export function computePatternGeometry (rawBg, rawSize) {
  const bg = normalizeBg(rawBg)
  const meta = paperMeta(bg.paper)
  const w = Math.max(1, Number(rawSize?.w) || 1000)
  const h = Math.max(1, Number(rawSize?.h) || 1414)
  const sp = bg.spacing
  const lines = []
  const dots = []

  if (bg.pattern === 'lined') {
    for (let y = sp; y <= h - sp * 0.4; y += sp) {
      lines.push({ x1: 0, y1: y, x2: w, y2: y, accent: false })
    }
  } else if (bg.pattern === 'grid') {
    for (let y = sp; y <= h - sp * 0.4; y += sp) {
      lines.push({ x1: 0, y1: y, x2: w, y2: y, accent: false })
    }
    for (let x = sp; x <= w - sp * 0.4; x += sp) {
      lines.push({ x1: x, y1: 0, x2: x, y2: h, accent: false })
    }
  } else if (bg.pattern === 'dot') {
    const r = Math.max(1, Math.round(sp * 0.045 * 100) / 100)
    for (let y = sp; y <= h - sp * 0.4; y += sp) {
      for (let x = sp; x <= w - sp * 0.4; x += sp) {
        dots.push({ x, y, r })
      }
    }
  } else if (bg.pattern === 'cornell') {
    const headerY = Math.min(Math.round(h * 0.2), sp * 3)
    const cueX = Math.round(w * 0.28)
    const summaryY = Math.round(h * 0.82)
    lines.push({ x1: 0, y1: headerY, x2: w, y2: headerY, accent: true })
    lines.push({ x1: 0, y1: summaryY, x2: w, y2: summaryY, accent: true })
    lines.push({ x1: cueX, y1: headerY, x2: cueX, y2: summaryY, accent: true })
    const noteLeft = cueX + sp * 0.4
    const noteRight = w - sp * 0.4
    for (let y = headerY + sp; y <= summaryY - sp * 0.4; y += sp) {
      lines.push({ x1: noteLeft, y1: y, x2: noteRight, y2: y, accent: false })
    }
    const sumLeft = sp * 0.6
    const sumRight = w - sp * 0.6
    for (let y = summaryY + sp; y <= h - sp * 0.4; y += sp) {
      lines.push({ x1: sumLeft, y1: y, x2: sumRight, y2: y, accent: false })
    }
  }

  return {
    fill: meta.fill,
    lineColor: meta.line,
    accentColor: meta.accentLine,
    lines,
    dots
  }
}

export function drawBackground (ctx, bg, size, k) {
  const w = Math.max(1, Number(size?.w) || 1000)
  const h = Math.max(1, Number(size?.h) || 1414)
  const geom = computePatternGeometry(bg, { w, h })

  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.fillStyle = geom.fill
  ctx.fillRect(0, 0, Math.ceil(w * k), Math.ceil(h * k))
  ctx.setTransform(k, 0, 0, k, 0, 0)

  const normalLines = geom.lines.filter(l => !l.accent)
  if (normalLines.length) {
    ctx.strokeStyle = geom.lineColor
    ctx.lineWidth = Math.max(0.75, 1 / Math.max(0.5, k))
    ctx.beginPath()
    for (const l of normalLines) {
      ctx.moveTo(l.x1, l.y1)
      ctx.lineTo(l.x2, l.y2)
    }
    ctx.stroke()
  }

  const accentLines = geom.lines.filter(l => l.accent)
  if (accentLines.length) {
    ctx.strokeStyle = geom.accentColor
    ctx.lineWidth = Math.max(1.2, 1.8 / Math.max(0.5, k))
    ctx.beginPath()
    for (const l of accentLines) {
      ctx.moveTo(l.x1, l.y1)
      ctx.lineTo(l.x2, l.y2)
    }
    ctx.stroke()
  }

  if (geom.dots.length) {
    ctx.fillStyle = geom.lineColor
    ctx.beginPath()
    for (const d of geom.dots) {
      ctx.moveTo(d.x + d.r, d.y)
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2)
    }
    ctx.fill()
  }

  ctx.restore()
}
