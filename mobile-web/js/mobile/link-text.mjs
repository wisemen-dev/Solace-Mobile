// 页面文本构建 / 句子切分 / 偏移映射 / 重锚定查找（纯函数，node 可单测）。
// items = pdf.js getTextContent().items（[{ str, hasEOL }]）

export function buildPageText (items) {
  let text = ''
  const spans = []
  for (let i = 0; i < items.length; i++) {
    const s = String(items[i].str ?? '')
    const start = text.length
    text += s
    spans.push({ start, end: text.length })
    if (items[i].hasEOL) text += '\n'
  }
  return { text, spans }
}

export function offsetToItem (spans, off) {
  for (let i = 0; i < spans.length; i++) {
    if (off < spans[i].start) {
      return i > 0
        ? { item: i - 1, char: spans[i - 1].end - spans[i - 1].start }
        : { item: 0, char: 0 }
    }
    if (off < spans[i].end) return { item: i, char: off - spans[i].start }
  }
  const last = spans.length - 1
  return last >= 0 ? { item: last, char: spans[last].end - spans[last].start } : { item: 0, char: 0 }
}

const CLOSERS = '」』”’）】》»\')]'

export function splitSentences (text) {
  const out = []
  let start = 0
  const isEnd = (ch, next) => {
    if ('。！？；…!?;'.includes(ch)) return true
    if (ch === '\n') return true
    if (ch === '.' && (next === undefined || next === ' ' || next === '\n' || next === '\t')) return true
    return false
  }
  for (let i = 0; i < text.length; i++) {
    if (!isEnd(text[i], text[i + 1])) continue
    let end = i + 1
    while (end < text.length && CLOSERS.includes(text[end])) end++
    // 终止符后的空白归上一句：'.' 后跟空格才断句，那个空格属于本句；
    // 换行同理（'\n' 是终止符本身，已被包含）。不吸收会切出只含 '\n' 的
    // 垃圾句——归一化后为空，点上去毫无反应
    while (end < text.length && /\s/.test(text[end])) end++
    out.push({ start, end })
    start = end
    i = end - 1
  }
  if (start < text.length) out.push({ start, end: text.length })
  return out
}

export function sentenceAt (sentences, off) {
  for (let i = 0; i < sentences.length; i++) if (off < sentences[i].end) return i
  return sentences.length - 1
}

export function normalizeText (s) { return String(s ?? '').replace(/\s+/g, ' ').trim() }

// 自由选区（§6.6）：a/b 为页面文本偏移（方向不限，内部排序），返回与整句
// 选集同形的 { text, hint }——text 承载选区全部信息，hint 取起点供重锚定
// 消歧。空/纯空白返回 null（调用方丢弃，不出确认小条）
export function makeFreeSelection (pageText, spans, offA, offB) {
  const a = Math.max(0, Math.min(offA, offB))
  const b = Math.min(pageText.length, Math.max(offA, offB))
  const text = normalizeText(pageText.slice(a, b))
  if (!text) return null
  return { text, hint: offsetToItem(spans, a) }
}

// 端点步进（§6.6 确认小条 ‹/›）：向外移一字并跳过空白——落在空白上
// 视觉无变化。dir<0 左端外扩（a 左移），dir>0 右端外扩（b 右移）
export function stepEndpoint (pageText, off, dir) {
  if (dir < 0) {
    let a = off
    while (a > 0 && /\s/.test(pageText[a - 1])) a--
    return Math.max(0, a - 1)
  }
  let b = off
  while (b < pageText.length && /\s/.test(pageText[b])) b++
  return Math.min(pageText.length, b + 1)
}

// 兜底选行（2026-11-13 bug4 修订）：caret 落空（行间隙/页边空白/transform
// 缩放项怪癖）时的几何近似。旧版按「垂直距离，盒高」双键取最优——同垂直
// 距离时最矮盒胜：一行里有短文本项时，落在行首/行尾空白的指针会命中短项
// 的起/终点，端点整段错位（最左/最右字选不进的直接根因）。改为「垂直含 y
// （或最近）优先，水平距离最近次之」。boxes = [{ item, top, bottom, left,
// right }]（client 坐标），返回 { item, edge }——edge 按指针相对盒中线取
// 'start' | 'end'（盒外近侧自然成立）
export function pickRowBox (boxes, x, y) {
  let best = null
  let bestKey = Infinity
  for (const b of boxes) {
    const h = (b.bottom - b.top) || 1
    const dy = y < b.top ? b.top - y : (y > b.bottom ? y - b.bottom : 0)
    const dx = x < b.left ? b.left - x : (x > b.right ? x - b.right : 0)
    // 垂直 1px ≈ 水平 1000px：先锁视觉行；同行内水平最近者胜（盒内为 0）。
    // 末位挂盒高（矮盒指行更精确），权重压到千分之一——只在 dy/dx 全同分
    // 时起作用（多行大盒垂直罩住整段时的次优选）
    const key = dy * 1000 + Math.min(dx, 999) + Math.min(h, 200) / 1000
    if (key < bestKey) { bestKey = key; best = b }
  }
  if (!best) return null
  return { item: best.item, edge: x > (best.left + best.right) / 2 ? 'end' : 'start' }
}

// 行锚吸附半径（行高的倍数）：link.js 两处拖拽 move 的「垂直微偏不跳行」
// 与下方 crossRowStep 的「同行 hold」共用同一口径——常量绑定防三处字面量
// 漂移（审查 2026-11-22：注释称「同半径」却无常量，漂移即口径分裂）
export const ROW_SNAP = 0.6

// 行间隙兜底的跨行推进（2026-11-22 跟手修复）：拖选/手柄端点落在行间隙
// （caret 命中失败）时不再按行盒中线二选一跳行首/行尾（旧版让端点在间隙
// 里整行乱跳 = 「太灵敏不跟手」），改判与端点当前行的关系——
//   hold：命中行还是当前行（间隙在行内）→ 端点保持，行内定位只信 caret
//   start：命中行在当前行下方（向下跨行）→ 新行行首（原生选区语义）
//   end：命中行在当前行上方（向上跨行）→ 新行行尾
// 判据与 link.js 拖选的行锚吸附同半径（ROW_SNAP × 行高）：当前行锚
// (curY, curH)、命中盒中心 hitY。curY 无效（多行大盒无行锚）返回 null，
// 调用方退旧行为
export function crossRowStep (hitY, curY, curH) {
  if (curY == null || !curH || !Number.isFinite(hitY)) return null
  if (Math.abs(hitY - curY) < curH * ROW_SNAP) return 'hold'
  return hitY > curY ? 'start' : 'end'
}

export function buildSearchIndex (text) {
  let norm = ''
  const back = []
  let pendingSpace = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (/\s/.test(ch)) {
      if (norm.length && !pendingSpace) { norm += ' '; back.push(i) }
      pendingSpace = true
      continue
    }
    pendingSpace = false
    norm += ch
    back.push(i)
  }
  if (norm.endsWith(' ')) { norm = norm.slice(0, -1); back.pop() }
  back.push(text.length)
  return { norm, back }
}

export function findRangeByText (text, target, hintRaw = null) {
  const t = normalizeText(target)
  if (!t) return null
  const { norm, back } = buildSearchIndex(text)
  const hits = []
  let idx = norm.indexOf(t)
  while (idx >= 0) { hits.push(idx); idx = norm.indexOf(t, idx + 1) }
  if (!hits.length) return null
  let pick = hits[0]
  if (hits.length > 1 && hintRaw != null) {
    let best = Infinity
    for (const h of hits) {
      const d = Math.abs(back[h] - hintRaw)
      if (d < best) { best = d; pick = h }
    }
  }
  return { start: back[pick], end: back[pick + t.length] }
}

// 就近浮条定位（确认小条贴选区 / 色板贴确认小条）：
// anchor = { left, top, right, bottom }（相对 overlay 的坐标）
// size = { w, h }（浮条宽高）
// bounds = { w, h, topSafe, bottomSafe, margin }
// opts = { gapAbove, gapBelow }（下方通常留足圆手柄高度）
// 优先贴在锚点上方，上方空间不够切到下方，都放不下时回退到贴近底部安全区上缘；
// 水平方向按锚点中点居中并钳在左右边距内，绝不探出视口
export function placePopoverRect (anchor, size, bounds, opts = {}) {
  const margin = opts.margin ?? bounds.margin ?? 12
  const topSafe = bounds.topSafe ?? 60
  const bottomSafe = bounds.bottomSafe ?? 72
  const gapAbove = opts.gapAbove ?? 12
  const gapBelow = opts.gapBelow ?? 20
  const maxLeft = Math.max(margin, bounds.w - size.w - margin)
  const cx = (anchor.left + anchor.right) / 2
  const left = Math.max(margin, Math.min(maxLeft, cx - size.w / 2))

  const above = anchor.top - size.h - gapAbove
  const below = anchor.bottom + gapBelow
  const maxTop = Math.max(topSafe, bounds.h - bottomSafe - size.h)

  let top
  let side
  if (above >= topSafe && above <= maxTop) {
    top = above
    side = 'above'
  } else if (below >= topSafe && below <= maxTop) {
    top = below
    side = 'below'
  } else {
    top = maxTop
    side = 'fallback'
  }
  return { left: Math.round(left), top: Math.round(top), side }
}
