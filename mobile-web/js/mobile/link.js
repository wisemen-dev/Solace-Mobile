// 摘录链接（link.js）：把页面的隐藏文本层铺在 PDF 之上，供选句与标记。
// 文本层核心（懒建 + 代数作废 + 按页缓存）、选词模式、标记渲染、记录查看器
// （点标记先看后编）与记录编辑器；追加会话（§6.7）向已有记录二次添加摘录。
//
// 三个来源共同决定层内容：layout 事件（docId/页码/pageObj/viewport）、
// linksCache（本书的锚点记录）、textCache（按 doc:page 缓存的文本与区间映射）。
import pdfjsLib from '../pdfjs.js'
import { askConfirm } from '../dialog.js'
import { esc } from '../util.js'
import { closeNotes } from '../notespanel.js'
import { buildPageText, splitSentences, sentenceAt, normalizeText, offsetToItem, findRangeByText, makeFreeSelection, stepEndpoint, pickRowBox, crossRowStep, placePopoverRect, ROW_SNAP } from './link-text.mjs'
import { generateRecordMd, generateSummaryMd, parseRecordMd } from './link-md.mjs'
import { jumpPage } from './page-jump.mjs'
import { makeLru } from './lru-cache.mjs'
import { groupRectsToBands, itemBandRects } from './bands.mjs'

let host = null            // #previewBody（滚动容器，style.css 已 position:relative）
let pdfCanvas = null
let layer = null           // .ink-text-layer（懒建）
let lastLayout = null      // 最近一次 layout detail（含 pageObj/viewport）
let lastDocId = null       // 上一次 layout 的 docId（换书收口用）
let buildSeq = 0
// 每页 TextContent 数十 KB 级且无失效时机，LRU 封顶防长会话逐页翻多本书后
// 只增不减（移动 WebView 内存压力 → OOM）
const textCache = makeLru(24) // `${docId}:${page}` -> { tc, items, pageText, spans }
// 侧车记录缓存同样封顶（第四轮审查）：长会话逐书翻看只增不减（textCache 已
// LRU、此处漏网），条目小、16 本热集足够
const linksCache = makeLru(16)       // docId -> { records }
let selections = []                  // [{ page, text, hint }]（选词模式的整句选集）
let appendTarget = null              // 追加会话目标文件名（null = 新建会话，§6.7）
let tray = null                      // #linkTray（选词托盘，懒建）
let pendingFlash = null              // { docId, file, page }：跳回定位待闪标记（同页当场闪，异页等渲染）
let layerDown = null                 // 点按判定起点 { id, x, y, t }（与 mobile.js 同风格）
let pressTimer = null                // 长按定时器（自由拖选入口，§6.6）
let press = null                     // 长按观察中的按下 { id, x, y }
let dragSel = null                   // 进行中的拖选 { ptr, a, b }（页面文本偏移）
let dragPending = null               // 抬手/短点后待确认的选区 { page, a, b, text, hint, color }
let dragBar = null                   // 拖选确认小条（色点 ‹ › ✕ ✓ 圆钮）
// 摘录标记调色板（2026-11-13 bug2）：色号 0..4（0=琥珀缺省，旧数据无字段
// 同色）。色值定义在 mobile.css 的 --lnk-c0..4（功能性高亮色不跟主题）；
// 数据层校验上限同步硬编码于 bridge/links-core.mjs（LINK_COLOR_COUNT）
const LNK_COLORS = 5
let pickColor = 0                    // 会话默认色（色板选定后延续到后续选区）
let colorPop = null                  // 色板弹层（.link-color-pop，懒建）
let handleBox = null                 // 拖选两端手柄容器（.lnk-handles，每轮重查回写，见 D1 注释）
let handleDrag = null                // 手柄拖拽 { end:'a'|'b', ptr, docId, page }
let handleGrabDy = 0                 // 抓取偏移：落指 y − 手柄中心 y（D2，move 时还原手柄中心轨迹）
let dragRaf = 0                      // 拖选预览的 rAF 节流句柄
let dragRowY = null                  // 拖选行锚：最近有效命中项的中心 y（防垂直抖动跳行）
let dragRowH = 0                     // 行锚所在行高（吸附阈值 = 0.6 × 行高）
const selPtrs = new Map()            // 选词模式的活动指针 id -> {x,y}（双指滚动用）
let selScroll = null                 // 双指滚动锚点 {x,y}
let flick = null                     // 单指快滑观察 { id, x, y }
let flickScrolled = false            // 本次快滑是否真的滚动了（up 据此截断翻页语义）
let linkFailToastAt = 0   // 侧车读失败提示的节流时钟（翻页时每页都会加载，不刷屏）

window.linkSelecting = false

// 色号归一：非法/缺省一律回 0（琥珀）——旧数据无 color 字段与手改侧车都安全
function validColor (c) {
  return Number.isInteger(c) && c >= 0 && c < LNK_COLORS ? c : 0
}

function ensureDom () {
  if (host) return
  host = document.getElementById('previewBody')
  pdfCanvas = document.getElementById('previewCanvas')
}

// 懒建：本书有记录、或正在选词，才需要文本层；纯图形书不占 DOM
function shouldBuild () {
  const recs = lastLayout && linksCache.get(lastLayout.docId)
  return window.linkSelecting || !!(recs && Object.keys(recs.records).length)
}

// 返回 null = 读取失败（不缓存，下次重试），与「无记录」（records 空表）严格
// 分流（第四轮审查）：旧版失败也回空表，调用方会把 IO 故障当「记录不存在」
// ——查看器文案误导、併入作废整个选集、章总结绕过幂等匹配新建重复文件
async function loadLinks (docId) {
  if (!docId) return null
  if (linksCache.has(docId)) return linksCache.get(docId)
  try {
    const data = await window.solace.readNoteLinks(docId)
    if (data.notice) window.toast?.(data.notice)
    linksCache.set(docId, data)
    return data
  } catch (err) {
    // 读失败的原因要送达界面（第六轮审查）：「未来版本」是保护性拒绝、重试
    // 永远不会成功——吞成 null 后用户只会看到「记录读取失败，请重试」。
    // 翻页时每页都会经 buildLayer 调到这里，按 5 秒节流提示一次
    const now = Date.now()
    if (now - linkFailToastAt > 5000) {
      linkFailToastAt = now
      window.toast?.(`摘录记录读取失败：${(err && err.message) || err}`, 4000)
    }
    return null
  }
}

function ensureLayer () {
  ensureDom()
  if (layer || !host) return
  layer = document.createElement('div')
  layer.className = 'ink-text-layer'
  layer.hidden = true
  host.insertBefore(layer, document.getElementById('previewError'))
  // 点按/选择监听在模块底部统一绑定（见 onLayerTap；本函数只管图层 DOM）
}

// 页面画布在滚动内容里的位置（布局值）：取「容器内距 + 画布外边距」的计算值。
// offsetLeft/offsetTop 是取整的——页面居中落在半像素上时文本层会相对 PDF
// 字形偏出半个 CSS 像素（PORTING「页面位置取精确值」，与 ink.js 同口径）；
// 读不到计算样式（替身环境）才退回取整值
function pageOffset (axis) {
  try {
    const pad = parseFloat(getComputedStyle(host)[axis === 'x' ? 'paddingLeft' : 'paddingTop'])
    const margin = parseFloat(getComputedStyle(pdfCanvas)[axis === 'x' ? 'marginLeft' : 'marginTop'])
    if (Number.isFinite(pad) && Number.isFinite(margin)) return pad + margin
  } catch { /* 替身环境 */ }
  const o = axis === 'x' ? pdfCanvas.offsetLeft : pdfCanvas.offsetTop
  return Number.isFinite(o) ? o : 0
}

function applyLayout (d) {
  if (!layer || !d) return
  layer.style.left = pageOffset('x') + 'px'
  layer.style.top = pageOffset('y') + 'px'
  layer.style.width = d.cssW + 'px'
  layer.style.height = d.cssH + 'px'
  layer.style.transform = '' // 清掉沉浸过渡期间 follow 的临时缩放
  layer.style.transformOrigin = '0 0'
  // span 的字号与定位是 calc(var(--scale-factor)*…)：必须给 CSS 尺度而非
  // 设备像素尺度（dpr=1 时两者相同，平板上差一倍、文字会大一圈且错位）
  layer.style.setProperty('--scale-factor', String(d.cssW / d.baseW))
}

/* ---- 沉浸/内距过渡跟随（2026-11-13 bug1） ----
   进出沉浸、进出标注与选词时顶底栏让位，#previewBody 的上下内距走 280ms/240ms
   过渡（时长见 mobile.css），期间画布位置每帧都在动；而本层是静态绝对定位、
   只在重渲染完成后的 layout 事件里同步一次（重渲染是异步的）——中间数百毫秒
   标记带会漂离文字。跟随窗口内每帧按画布视觉盒重设层位置（带坐标是层内相对
   值，层贴住画布即全部对齐）；新 layout 落地（applyLayout 已给权威值）即停。
   solace-preview-follow 由 immersive.js（切换、resize）、ink.js（进出标注）与本
   模块的选词开关派发 */
let followRaf = 0
let followUntil = 0
function syncLayerToCanvas () {
  if (!layer || !pdfCanvas || !host) return
  // 双指捏合导航期间（ink.js 维护 body.ink-zooming）：文本层由手势变换接管，
  // 这里的内联 transform 会盖掉它——不跟（新 layout 落地时 applyLayout 归位）
  if (document.body.classList.contains('ink-zooming')) return
  const hr = host.getBoundingClientRect()
  const cr = pdfCanvas.getBoundingClientRect()
  layer.style.left = (cr.left - hr.left + host.scrollLeft) + 'px'
  layer.style.top = (cr.top - hr.top + host.scrollTop) + 'px'
  // 沉浸进出时画布的显示尺寸有一段过渡，而文本层宽/字体比例已跳到终值——只贴 left/top 会让摘录带右缘按终态比例绘制（真机可漂
  // ~36px）。把整层按 canvas 当前/终态尺寸临时缩放，带与文字一起跟手；
  // applyLayout 落地时清掉 transform
  const baseW = layer.offsetWidth
  if (baseW > 0 && cr.width > 0) {
    const k = cr.width / baseW
    layer.style.transform = Math.abs(k - 1) > 0.001 ? `scale(${k.toFixed(5)})` : ''
  }
}
function followStep (ts) {
  followRaf = 0
  syncLayerToCanvas()
  // 测试桩的同步 rAF 不传数字时间戳，单次同步后即停防递归爆栈
  if (typeof ts === 'number' && Date.now() < followUntil) followRaf = requestAnimationFrame(followStep)
}
window.addEventListener('solace-preview-follow', () => {
  syncLayerToCanvas()
  followUntil = Date.now() + 700
  if (!followRaf) followRaf = requestAnimationFrame(followStep)
})
function stopFollow () {
  followUntil = 0
  if (followRaf) { cancelAnimationFrame(followRaf); followRaf = 0 }
}

async function buildLayer (d) {
  const seq = ++buildSeq
  // 拖选确认与进行中的拖选都是单页模态：翻页/换书即丢弃（§6.6）。dragSel
  // 不对账时旧页偏移会画进新页、抬手混出跨页选区（第四轮审查，同 ink 的
  // 翻页对账：拖选中另一手点底栏翻页钮或目录跳页都不经过本模块的指针链）
  if (dragPending && (dragPending.docId !== d.docId || String(dragPending.page) !== String(d.page))) {
    dragPending = null
    handleDrag = null
    window.linkDragging = false
    dragRowY = null
    dragRowH = 0
    if (dragBar) dragBar.hidden = true
    if (handleBox) handleBox.hidden = true
    hideColorPop()
  }
  if (dragSel && (dragSel.docId !== d.docId || String(dragSel.page) !== String(d.page))) {
    dragSel = null
    window.linkDragging = false
    // 手指旁的「已选 N 字」浮标与边缘滚动随之收起：抬手事件可能很晚才到（另一只手
    // 点底栏翻页时，拖选的那根手指还按着），不收会一直挂在翻过去的新页上
    hideDragHud()
    stopEdgeScroll()
  }
  await loadLinks(d.docId)
  if (seq !== buildSeq) return
  if (!shouldBuild()) { layer.textContent = ''; layer.hidden = true; return }
  const key = `${d.docId}:${d.page}`
  let entry = textCache.get(key)
  if (!entry) {
    const tc = await d.pageObj.getTextContent()
    if (seq !== buildSeq) return
    const { text, spans } = buildPageText(tc.items)
    entry = { tc, items: tc.items, pageText: text, spans }
    textCache.set(key, entry)
  }
  // TextLayer 只会往容器里 append：不清空会逐页/逐次累积；同页重建前若在拖手柄先复位防断链
  if (handleDrag) {
    handleDrag = null
    window.linkDragging = false
    dragRowY = null
    dragRowH = 0
  }
  layer.textContent = ''
  const tl = new pdfjsLib.TextLayer({
    textContentSource: entry.tc,
    container: layer,
    viewport: d.pageObj.getViewport({ scale: d.cssW / d.baseW })
  })
  await tl.render()
  if (seq !== buildSeq) return
  // textDivs[i] 与 items[i] 一一对应（含 hasEOL 项；br 不在 textDivs 里）
  tl.textDivs.forEach((el, i) => { el.dataset.item = String(i) })
  // 必须先显示再渲染标记：renderBands 用 getBoundingClientRect 量文本层，
  // hidden（display:none）时拿到 0×0 会直接 return——首屏已有摘录时高亮带
  // 整页不绘制（span 仍在、可点），要等下一次 layout 才突然出现
  layer.hidden = false
  renderMarkers(d)
  // L10 降级：选词模式下遇到没有文字的页 → 提示；若已有跨页选集或追加目标
  // 则保留选词态（R5-38），允许用户继续点托盘 ‹/› 跳过纯图/空白页
  if (window.linkSelecting && !tl.textDivs.length) {
    window.toast?.('本页没有可选择的文字，翻到有文字的页面再试')
    if (!selections.length && !appendTarget) closeSelection(true)
  }
}

window.addEventListener('solace-ink-layout', async (e) => {
  const d = e.detail
  if (!d || !d.docId || !d.pageObj) return
  const docChanged = lastDocId != null && lastDocId !== d.docId
  lastDocId = d.docId
  ensureLayer()
  lastLayout = d
  applyLayout(d)
  // 换书（命令面板/其他不经 closePreview 的入口）：旧书的选集、追加目标、
  // 待确认选区、选词模式必须先作废，否则会写进新书。closeSelection 的
  // 重建交给本轮 buildLayer，避免重复建层
  if (docChanged) {
    pendingFlash = null
    closeSelection(true, false)
  }
  stopFollow() // 新布局已给权威位置，跟随循环退场（见 syncLayerToCanvas 注释）
  // catch 掉（全量审查 P3）：预览竞态关闭时 getTextContent 拒绝会成
  // unhandled rejection（纯噪音）；标记渲染失败下次翻页自然重试
  if (window.linkSelecting) trayUpdate()
  await buildLayer(d).catch(() => {})
})

window.addEventListener('solace-ink-close', () => {
  // 预览关闭 = 会话结束：统一走 closeSelection 收口（§6.7「预览关闭：会话作废，
  // appendTarget 清空」+ §6.6 拖选/确认小条清理）——此前只复位选词子集，追加
  // 目标与待确认选区会残留到同书重开后的新会话（第四轮审查 Spec-1）。
  // 先断布局再收口：closeSelection 的重建分支（buildLayer）随之自然跳过
  pendingFlash = null
  lastLayout = null
  lastDocId = null
  closeSelection(true)
  if (layer) { layer.textContent = ''; layer.hidden = true }
})

/* ================= 标记渲染（记录锚点 / 选词选中态） ================= */

// 把页面文本区间 [start,end) 拆到它覆盖的各个文本项上（存项内相对偏移）
function rangesToItems (entry, start, end, file, cls, byItem) {
  for (let i = 0; i < entry.spans.length; i++) {
    const s = entry.spans[i]
    const a = Math.max(start, s.start)
    const b = Math.min(end, s.end)
    if (a >= b) continue
    const list = byItem.get(i) || []
    list.push({ from: a - s.start, to: b - s.start, file, cls })
    byItem.set(i, list)
  }
}

// 按区间把某项文本切成 文本节点 + 标记 span（一遍重建，重叠段取先登记者）
function paintItem (el, list) {
  const text = el.textContent
  const cuts = [...new Set([0, text.length, ...list.flatMap(r => [r.from, r.to])])]
    .filter(n => n >= 0 && n <= text.length).sort((a, b) => a - b)
  el.textContent = ''
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a = cuts[k]
    const b = cuts[k + 1]
    if (a >= b) continue
    const seg = text.slice(a, b)
    const hit = list.find(r => r.from <= a && b <= r.to)
    if (hit) {
      const mk = document.createElement('span')
      mk.className = hit.cls
      mk.dataset.file = hit.file
      mk.textContent = seg
      el.appendChild(mk)
    } else {
      el.appendChild(document.createTextNode(seg))
    }
  }
}

// 沿文本项子节点（文本节点 + .lnk 标记 span）累计字符长度，把项内相对偏移
// [from, to] 定位成 DOM Range 端点；越界/落空返回 null（该项无字可选）
function locateOffsets (el, from, to) {
  let acc = 0
  let s = null
  let e = null
  const walk = (node) => {
    if (s && e) return
    if (node.nodeType === 3) {
      const len = node.data.length
      if (!s && from >= acc && from <= acc + len) s = { node, off: from - acc }
      if (!e && to >= acc && to <= acc + len) e = { node, off: to - acc }
      acc += len
    } else {
      for (const c of node.childNodes) { walk(c); if (s && e) return }
    }
  }
  walk(el)
  return s && e ? { s, e } : null
}

// 按行统一带渲染（拍板 2026-10-07）：拖选/入选不再做内联背景，而是层内
// .lnk-bands 容器上的等高带 div——容器插在层首，与文本项同为绝对定位按
// DOM 序绘制。2026-10-08 持久标记同样移交带渲染（用户实测：保存后标记按
// 文本项内联背景宽度不一、中英文项间露出断隔——拖选时等高带正常、落盘
// 标记回退旧内联即此根因）；span 仅保留为点击锚（dataset.file + 文字盒
// 命中），带补上项间隙的全宽命中。
// 2026-11-13 bug2 色板：groups = [{ map, cls, file?, color }]——每条摘录/
// 选区独立一组各自着色（lnk-c0..4，色号类给 --lnk-c 通道组），z 序即列表
// 序：持久带垫底 → 入选 → 拖选/待确认（动态反馈 > 既有状态，半透明叠加
// 仍透出下层）。几何用 DOM Range 的 getClientRects：字符级精确，多行文本
// 项自动逐行分片
function renderBands (groups) {
  if (!layer) return
  let box = layer.querySelector(':scope > .lnk-bands')
  if (!box) {
    box = document.createElement('div')
    box.className = 'lnk-bands'
    layer.insertBefore(box, layer.firstChild)
  }
  box.textContent = ''
  if (typeof document.createRange !== 'function') return // node 桩环境：带渲染跳过（断言不看 DOM）
  const layerRect = layer.getBoundingClientRect()
  if (!layerRect.width && !layerRect.height) return
  // 持久带带 lnk class + dataset.file：pointerup 的 closest('.lnk') 直接命中，
  // 点击开查看器零新增监听（容器 pointer-events:none，持久带在 CSS 单独放开）
  for (const { map, cls, file, color } of groups) {
    const rects = []
    for (const [i, list] of map || new Map()) {
      const el = layer.querySelector(`[data-item="${i}"]`)
      if (!el) continue
      for (const { from, to } of list) {
        const loc = locateOffsets(el, from, to)
        if (!loc) continue
        const range = document.createRange()
        try {
          range.setStart(loc.s.node, loc.s.off)
          range.setEnd(loc.e.node, loc.e.off)
          // pdf.js 文本项是「大字号 + transform 缩放」：Range 矩形的**高**按未缩放
          // 行盒计算（恒 ~39px 且不分字号），只有 X 是字符级可靠——X 取 Range、
          // Y/高取元素视觉盒（getBoundingClientRect 已含 transform，真机实测）。
          // 多行项由 itemBandRects 逐行分片，避免整盒并成跨行巨带
          const ir = el.getBoundingClientRect()
          const lineRects = typeof el.getClientRects === 'function' ? el.getClientRects() : null
          rects.push(...itemBandRects(
            [...range.getClientRects()], ir, lineRects ? lineRects.length : 1,
            layerRect.x, layerRect.y
          ))
        } catch { /* 端点落在非法节点边界：本项跳过，其余带照画 */ }
      }
    }
    for (const b of groupRectsToBands(rects)) {
      const div = document.createElement('div')
      div.className = `lnk-band ${cls} lnk-c${validColor(color)}` + (file ? ' lnk' : '')
      if (file) div.dataset.file = file
      div.style.left = b.x + 'px'
      div.style.top = b.y + 'px'
      div.style.width = b.w + 'px'
      div.style.height = b.h + 'px'
      box.appendChild(div)
    }
  }
}

// 记录锚点（.lnk，text 经 findRangeByText 重锚定）合并成**一遍**重建：
// 分两遍时后一遍会拿原文本重切，把前一遍的标记覆盖掉。
// 选词选中态/拖选高亮（拍板 2026-10-07）改为**按行统一带**（renderBands）——
// 旧内联背景随文本项字体盒高低错落，跨字号混排观感差
function renderMarkers (d) {
  const entry = textCache.get(`${d.docId}:${d.page}`)
  if (!entry) return
  const byItem = new Map()
  // 持久带按 file 分组（renderBands 约定）：span 锚与带视觉同源同区间。
  // 每条摘录（ex）独立成组——同记录同页多条摘录时各自聚类画带，中间
  // 未摘录的空档不被跨接（审查修复 2026-10-08：行聚类的 x 取组内 min→max，
  // 同组合并会把空档一并染色，旧 span 内联渲染无此问题）。色板（bug2）：
  // 每组带各自色号，ex.color 缺省/非法回 0（琥珀）
  const savedGroups = new Set()
  const docLinks = linksCache.get(d.docId)
  for (const [file, rec] of Object.entries((docLinks && docLinks.records) || {})) {
    for (const ex of (rec && rec.excerpts) || []) {
      if (ex.page !== d.page) continue
      const hint = ex.hint != null && entry.spans[ex.hint.item]
        ? entry.spans[ex.hint.item].start + ex.hint.char
        : null
      const r = findRangeByText(entry.pageText, ex.text, hint)
      if (r) {
        rangesToItems(entry, r.start, r.end, file, 'lnk', byItem)
        const seg = { map: new Map(), cls: 'lnk-band-lnk', file, color: validColor(ex.color) }
        savedGroups.add(seg)
        rangesToItems(entry, r.start, r.end, null, null, seg.map)
      }
    }
  }
  // 入选/拖选各选区独立成组（色板：入选即所见色）；z 序见 renderBands
  const selGroups = []
  const dragGroups = []
  if (window.linkSelecting) {
    for (const sel of selections) {
      if (sel.page !== d.page) continue
      const hint = entry.spans[sel.hint.item] ? entry.spans[sel.hint.item].start + sel.hint.char : null
      const r = findRangeByText(entry.pageText, sel.text, hint)
      if (r) {
        const seg = { map: new Map(), cls: 'lnk-band-sel', color: validColor(sel.color) }
        selGroups.push(seg)
        rangesToItems(entry, r.start, r.end, null, null, seg.map)
      }
    }
    // 自由拖选（§6.6）：进行中与待确认共用；offset 是页面文本偏移，无需重锚定
    // （dragSel 也要对账页码：buildLayer 异步窗口内旧页拖选可能尚未被清）
    const drag = dragPending && String(dragPending.page) === String(d.page)
      ? { a: dragPending.a, b: dragPending.b, color: dragPending.color, live: false }
      : (dragSel && String(dragSel.page) === String(d.page)
        ? { a: dragSel.a, b: dragSel.b, color: pickColor, live: true }
        : null)
    if (drag) {
      let lo = Math.min(drag.a, drag.b)
      let hi = Math.max(drag.a, drag.b)
      // 长按刚激活（a === b）时先在落点高亮 1 字作视觉锚点，避免无振动马达的平板上长按后毫无可见变化
      if (drag.live && lo === hi && entry.pageText.length > 0) {
        let p = Math.min(lo, entry.pageText.length - 1)
        if (/\s/.test(entry.pageText[p]) && p > 0 && !/\s/.test(entry.pageText[p - 1])) p--
        else if (/\s/.test(entry.pageText[p]) && p + 1 < entry.pageText.length) p++
        lo = p
        hi = Math.min(entry.pageText.length, p + 1)
      }
      const seg = { map: new Map(), cls: 'lnk-band-drag', color: validColor(drag.color) }
      dragGroups.push(seg)
      rangesToItems(entry, lo, hi, null, null, seg.map)
    }
  }
  // 上一轮画过标记的项也要重切：byItem 只含本轮有条目的项，不补则旧标记
  // 残留（真机实测残留 31 字）。空列表 = paintItem 重切回纯文本
  for (const mk of layer.querySelectorAll('.lnk')) {
    const itemEl = mk.closest && mk.closest('[data-item]')
    const i = itemEl && Number(itemEl.dataset.item)
    if (i !== undefined && !byItem.has(i)) byItem.set(i, [])
  }
  for (const [i, list] of byItem) {
    const el = layer.querySelector(`[data-item="${i}"]`)
    if (el) paintItem(el, list)
  }
  renderBands([...savedGroups, ...selGroups, ...dragGroups])
  placeHandles(d)
  if (dragBar && !dragBar.hidden) positionDragBar()
  // 跳回定位：目标页渲染完才闪（一次性消费；同页跳回在 jumpToExcerpt 直接闪）
  if (pendingFlash && pendingFlash.docId === d.docId && String(pendingFlash.page) === String(d.page)) {
    tryFlashNow()
  }
}

/* ---- 拖选两端手柄（2026-11-13 bug3，原生选区式端点调整） ----
   抬手待确认（dragPending）时在选区两端各挂一枚圆钮：拖左手柄改起点、
   右手柄改终点，可收可放（拖过头自动翻转），复用拖选的端点命中 + 行锚吸附
   管线。容器放在文本层内随滚动移动；手柄色环 = 选区颜色 */
/* D1（报告 FIX-VERIFY-REPORT-2026-11-13）：buildLayer 的 layer.textContent=''
   会摘除 .lnk-handles，模块变量持游离节点时旧版 ensureHandles 永久早退——
   翻页/退出重进后手柄整会话消失。改 renderBands 的 .lnk-bands 同款纪律：
   每轮重查当前节点并回写，游离变量只作当轮缓存 */
function ensureHandles () {
  if (!layer) return
  let box = layer.querySelector(':scope > .lnk-handles')
  if (!box) {
    box = document.createElement('div')
    box.className = 'lnk-handles'
    box.hidden = true
    box.innerHTML = '<div class="lnk-handle h-a" data-end="a"></div>' +
      '<div class="lnk-handle h-b" data-end="b"></div>'
    layer.appendChild(box)
  }
  handleBox = box
}

// 端点字符 [off, off+1) 的视觉矩形（client 坐标）：x0/x1 是字符级 X（Range
// 口径，renderBands 同源）；y/h 取所在**项**盒（多行项的 Range 高不可靠）；
// charY 是字符首矩形中心 y——仅作大项定行锚的提示值（D2 ②）。失败返回 null
function endpointCharRect (entry, off) {
  if (off < 0 || off >= entry.pageText.length) return null
  const it = offsetToItem(entry.spans, off)
  const itemEl = layer.querySelector(`[data-item="${it.item}"]`)
  if (!itemEl || typeof itemEl.getBoundingClientRect !== 'function' ||
      typeof document.createRange !== 'function') return null
  const loc = locateOffsets(itemEl, it.char, it.char + 1)
  if (!loc) return null
  const range = document.createRange()
  try {
    range.setStart(loc.s.node, loc.s.off)
    range.setEnd(loc.e.node, loc.e.off)
    let x0 = Infinity
    let x1 = -Infinity
    let charY = NaN
    for (const rr of range.getClientRects()) {
      if (rr.width <= 0) continue
      if (!Number.isFinite(charY)) charY = rr.y + rr.height / 2
      x0 = Math.min(x0, rr.x)
      x1 = Math.max(x1, rr.x + rr.width)
    }
    if (!(x1 > x0)) return null
    const ir = itemEl.getBoundingClientRect()
    return { x0, x1, y: ir.y, h: ir.height, charY }
  } catch {
    return null
  }
}

// 大项（height>30）的行锚兜底（D2 ②）：rowAnchorForOffset 对多行大盒返回
// null，抓手柄即无吸附——退用端点字符矩形中心定行（charY 不可靠，夹回
// 项盒内；h 取近似行高，只定吸附半径）。小项本就有常规行锚，不会走到这里
function charLineAnchorForOffset (off) {
  if (!lastLayout || !layer) return null
  const entry = textCache.get(`${lastLayout.docId}:${lastLayout.page}`)
  if (!entry) return null
  const rc = endpointCharRect(entry, off)
  if (!rc || !Number.isFinite(rc.charY) || rc.h < 24) return null
  const y = Math.min(Math.max(rc.charY, rc.y + 8), rc.y + rc.h - 8)
  return { y, h: 20 }
}

// 手柄位置 = 端点边界字符的视觉坐标（a 取首字左缘、b 取末字右缘），挂行
// 底边、中心对齐底边（D2 ①：transform -50%,-50%，中心距行锚中心恰 H/2，
// 对一切行高都在 0.6H 吸附半径内）。renderMarkers 每轮重画后调用（带/手柄
// 同源对齐）；无待确认选区即藏
function placeHandles (d) {
  ensureHandles()
  if (!handleBox || !layer) return
  if (!window.linkSelecting || !dragPending || String(dragPending.page) !== String(d.page)) {
    handleBox.hidden = true
    return
  }
  const entry = textCache.get(`${d.docId}:${d.page}`)
  const layerRect = layer.getBoundingClientRect()
  if (!entry || (!layerRect.width && !layerRect.height)) { handleBox.hidden = true; return }
  // R5-08：端点若落在 hasEOL 插入的 \n 或尾随空白上，向内收缩到首/末可见字，
  // 避免 locateOffsets 越界返回 null 导致两端手柄整组隐藏
  let offA = dragPending.a
  let offB = dragPending.b - 1
  const pt = entry.pageText || ''
  while (offA < offB && /\s/.test(pt[offA])) offA++
  while (offB > offA && /\s/.test(pt[offB])) offB--
  let ok = true
  for (const el of handleBox.children) {
    const end = el.dataset.end
    const off = end === 'a' ? offA : offB
    const rc = endpointCharRect(entry, off)
    if (!rc) { ok = false; break }
    el.style.left = ((end === 'a' ? rc.x0 : rc.x1) - layerRect.x) + 'px'
    el.style.top = (rc.y + rc.h - layerRect.y) + 'px'
    el.className = `lnk-handle ${end === 'a' ? 'h-a' : 'h-b'} lnk-c${validColor(dragPending.color)}`
  }
  handleBox.hidden = !ok
}

/* ================= 选词模式（整句点选 / 托盘 / 跨页 / 与墨水互斥） ========= */

function ensureTray () {
  if (tray) return
  tray = document.createElement('div')
  tray.id = 'linkTray'
  tray.className = 'link-tray'
  tray.hidden = true
  // 选词模式下底栏收起且禁单指横滑翻页（防误触）：托盘内置极简翻页步进，
  // 既消除底部双栏叠放遮挡，又保留跨页摘录入口
  tray.innerHTML = `
    <div class="link-tray-nav">
      <button id="btnLinkPrev" class="link-tray-pg" title="上一页" aria-label="上一页">‹</button>
      <span id="linkTrayPage" class="link-tray-page"></span>
      <button id="btnLinkNext" class="link-tray-pg" title="下一页" aria-label="下一页">›</button>
    </div>
    <span class="link-tray-sep"></span>
    <span id="linkTrayCount" class="link-tray-count"></span>
    <button id="btnLinkCancel" class="btn-ghost">取消</button>
    <button id="btnLinkDone" class="btn-primary" disabled>完成</button>`
  document.getElementById('previewOverlay').appendChild(tray)
  tray.querySelector('#btnLinkPrev')?.addEventListener('click', () => document.getElementById('btnPrevPage')?.click())
  tray.querySelector('#btnLinkNext')?.addEventListener('click', () => document.getElementById('btnNextPage')?.click())
  tray.querySelector('#btnLinkCancel').addEventListener('click', () => closeSelection(true))
  tray.querySelector('#btnLinkDone').addEventListener('click', () => {
    if (appendTarget) commitAppend().catch(() => {})
    else openEditor({ mode: 'create' })
  })
}

function trayUpdate () {
  if (!tray) return
  const pages = new Set(selections.map(s => s.page))
  tray.querySelector('#linkTrayCount').textContent = appendTarget
    ? `追加到「${appendTarget.replace(/\.md$/i, '')}」· 已选 ${selections.length} 处 · 跨 ${pages.size} 页`
    : `已选 ${selections.length} 处 · 跨 ${pages.size} 页`
  const curP = Number(lastLayout?.page) || Number(document.getElementById('pageJump')?.value) || 0
  const totP = Number(document.getElementById('pageTotal')?.textContent) || 0
  const pgEl = tray.querySelector('#linkTrayPage')
  if (pgEl) pgEl.textContent = curP && totP ? `${curP}/${totP}` : (curP ? `${curP}` : '')
  const prevBtn = tray.querySelector('#btnLinkPrev')
  const nextBtn = tray.querySelector('#btnLinkNext')
  const cancelBtn = tray.querySelector('#btnLinkCancel')
  if (prevBtn) prevBtn.disabled = appendSaving || !curP || curP <= 1
  if (nextBtn) nextBtn.disabled = appendSaving || !curP || (totP > 0 && curP >= totP)
  if (cancelBtn) cancelBtn.disabled = appendSaving
  const done = tray.querySelector('#btnLinkDone')
  done.disabled = appendSaving || selections.length === 0
  done.textContent = appendTarget ? '併入' : '完成'
}

async function openSelection (opts = {}) {
  // 已在选词：工具钮重复点按不应静默清空已选句集/追加目标；只有
  // 「追加到记录」显式换目标时才允许重入
  if (window.linkSelecting && !opts.appendTo) return
  // 进选词先收表盘（表盘 z7 会压住选词托盘；两者不同时工作）
  if (document.body.classList.contains('dial-open')) window.__dialClose?.()
  ensureDom(); ensureLayer(); ensureTray()
  clearDragState() // 旧拖选/待确认小条/手柄不能带进新会话
  // §6.5：进选词自动收起目录/笔记面板（preview.js 的「点正文收面板」只覆盖
  // 正文点击，从顶栏按钮进选词不经过它；留着面板会压住选词区与点按）
  const toc = document.getElementById('tocPanel')
  if (toc) toc.hidden = true
  closeNotes()
  // 与墨水互斥：选词中不叠标注模式（ink 的退出即冲刷保存）
  if (window.inkActive) window.dispatchEvent(new CustomEvent('solace-ink-exit-request'))
  window.linkSelecting = true
  appendTarget = opts.appendTo || null // 追加会话（§6.7）：目标记录在托盘文案示名
  selections = []
  trayUpdate()
  tray.hidden = false
  document.body.classList.add('link-selecting')
  // 底栏收起会触发 #previewBody padding-bottom 平滑过渡，启动跟随确保文本层与画布对齐
  window.dispatchEvent(new CustomEvent('solace-preview-follow'))
  if (lastLayout) await buildLayer(lastLayout)
}

function closeSelection (clear, rebuild = true) {
  if (clear) selections = []
  appendTarget = null // 会话结束（完成/取消/预览关闭/互斥退出）目标一并作废
  clearDragState() // 拖选/确认小条随模式退出一并清理（§6.6）
  window.linkSelecting = false
  document.body.classList.remove('link-selecting')
  if (rebuild && lastLayout) window.dispatchEvent(new CustomEvent('solace-preview-follow'))
  if (tray) tray.hidden = true
  buildSeq++
  if (rebuild && lastLayout) buildLayer(lastLayout).catch(() => {})
}

window.addEventListener('solace-link-cancel-request', () => { if (window.linkSelecting) closeSelection(true) })
// catch（全量审查 P3）：openSelection 内 getTextContent 在预览竞态关闭时拒绝，
// async 监听器的 rejection 无人接就成了 unhandled 噪音（openSelection 内部
// 已有 toast 提示真实故障，这里只防泄漏）
document.getElementById('btnLink')?.addEventListener('click', () => openSelection().catch(() => {}))

// 点按分流：记录标记优先（阅读模式也可点开，选中态标记不响应），其余走选词。
// 选词时命中判据用 [data-item] 反查文本项，再把项内字符偏移换算成页面文本偏移
// 坐标 → 页面文本偏移（§6.2 与 §6.6 共用：点选整句 / 长按拖选同一条命中链路）
function caretToOffset (x, y) {
  const caret = document.caretPositionFromPoint
    ? document.caretPositionFromPoint(x, y)
    : (document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null)
  if (!caret) return null
  const node = caret.offsetNode || caret.startContainer
  const el = node && node.nodeType === 1 ? node : node && node.parentElement
  const itemEl = el && el.closest('[data-item]')
  if (!itemEl || !layer.contains(itemEl)) return null
  const item = Number(itemEl.dataset.item)
  const entry = textCache.get(`${lastLayout.docId}:${lastLayout.page}`)
  if (!entry || !entry.spans[item]) return null
  // caret 偏移要相对**整个文本项**量：标记 span 把项文本切成了多个节点，
  // 直接取 caret.offset（相对所在文本节点）会算错
  let charInItem
  try {
    const range = document.createRange()
    range.selectNodeContents(itemEl)
    range.setEnd(node, caret.offset !== undefined ? caret.offset : caret.startOffset)
    charInItem = range.toString().length
  } catch { return null }
  const span = entry.spans[item]
  return span.start + Math.min(charInItem, span.end - span.start)
}

// caret 命中兜底（§6.6 修订；2026-11-13 bug4 改行感知选行）：caretPosition-
// FromPoint 在行间隙/段落间隙返回 null——拖选终点会冻结在最后一次命中上，
// 纵向拖动看起来「没反应」（真机实测 a=b=起点）。退化为几何近似：在层内找
// 指针所在（或最近）的文本行、水平最近的文本项，x 相对盒中线取起/终点。
// 选行判定下沉 pickRowBox（纯函数可单测）：旧版「同垂直距离取最矮盒」在
// 一行里有短文本项时会命中短项的起/终点，行首/行尾空白处端点整段错位
// ——最左/最右字选不进的直接根因
function caretToOffsetFallback (x, y, entry, curOff) {
  if (!layer) return null
  // 视觉盒（getBoundingClientRect）：pdf.js 文本项带 transform:scale
  // （--scale-factor ≈7.8），offsetTop/offsetHeight 是未缩放布局盒，与
  // clientY 混比坐标系错位（§6.6 真机实测）
  const boxes = []
  for (const el of layer.querySelectorAll('[data-item]')) {
    const item = Number(el.dataset.item)
    const sp = entry.spans[item]
    if (!sp) continue
    const r = el.getBoundingClientRect()
    boxes.push({ item, top: r.top, bottom: r.bottom, left: r.left, right: r.right })
  }
  const hit = pickRowBox(boxes, x, y)
  if (!hit) return null
  const sp = entry.spans[hit.item]
  // 行间隙跨行推进（2026-11-22 跟手修复；同日审查补注）：旧版按行盒中线
  // 二选一直接跳行首/行尾——手指在行间隙（caret 失败高发区）时端点整行
  // 乱跳且方向随 x 位置翻转，即「太灵敏、不跟手」。有当前端点（拖选/手
  // 柄）时改判与端点当前行的关系（crossRowStep）：同行保持不动，跨行按
  // 方向给新行行首/行尾（原生选区语义）。**与下述盒吸附的合成语义**：
  // 跨行给出的行首/行尾是「落进新行」的推进基点，随后 endpoint 层的盒
  // 吸附仍按指针 x 钳制——向下跨到短行而手指 x 停在长行行尾（超短行右
  // 缘 6px）时端点贴新行**行尾**（审查坐实的合成结果）：指针意图指向更
  // 远内容，与原生选区「行内位置按 x 钳制到行边界」一致。首次定位（长
  // 按起点）无当前端点走旧径
  if (curOff != null) {
    const cur = rowAnchorForOffset(curOff)
    if (cur && cur.h > 0) {
      const hitBox = boxes.find(b => b.item === hit.item)
      const step = hitBox ? crossRowStep((hitBox.top + hitBox.bottom) / 2, cur.y, cur.h) : null
      if (step === 'hold') return null
      if (step === 'start') return sp.start
      if (step === 'end') return sp.end
    }
  }
  return hit.edge === 'end' ? sp.end : sp.start
}

// 拖选/点选共用的命中入口：先精确 caret，失败走行几何兜底。curOff =
// 拖拽中移动端点的当前值（null = 首次定位），透传给兜底做跨行判定
function caretOffsetForDrag (x, y, curOff) {
  if (!lastLayout) return null
  const entry = textCache.get(`${lastLayout.docId}:${lastLayout.page}`)
  if (!entry) return null
  const off = caretToOffset(x, y)
  if (off != null) return off
  return caretToOffsetFallback(x, y, entry, curOff)
}

// 单字符视觉中心 x（项内相对偏移 from → [from, from+1) 的 Range 矩形中点）。
// 宽 0（空白/换行）或定位失败返回 null——调用方保持 caret 原值不动
function charCenterX (el, spanLen, from) {
  if (from < 0 || from >= spanLen) return null
  const loc = locateOffsets(el, from, from + 1)
  if (!loc || typeof document.createRange !== 'function') return null
  const range = document.createRange()
  try {
    range.setStart(loc.s.node, loc.s.off)
    range.setEnd(loc.e.node, loc.e.off)
    let x0 = Infinity
    let x1 = -Infinity
    for (const rr of range.getClientRects()) {
      if (rr.width <= 0) continue
      x0 = Math.min(x0, rr.x)
      x1 = Math.max(x1, rr.x + rr.width)
    }
    return x1 > x0 ? (x0 + x1) / 2 : null
  } catch {
    return null
  }
}

// 端点命中（2026-11-13 bug4；2026-11-22 跟手微调）：拖选/手柄的**移动端点**
// 专用——caret 给的是字符边界，手指落在边缘字的半边时边界落在字内侧，
// 首/尾字选不进来。规则：
// ① 指针已超出该项视觉盒 6px 缓冲带外 → 直接吸附到该项起/终点（行边缘
//    拖选的确定性，transform 缩放项上 caret 的边界怪癖不再影响端点）；
//    缓冲带内仍走字符粒度——旧版 1px 即吸附，行首/尾多一个字要精确压线
// ② 盒内比相邻两字符的中心：越过中心 ±2px 滞回带才把该字计入/剔除——
//    「过中心即覆盖」与原生选区手柄同语义，两端通用（不需知道在拖哪一
//    端）；±2px 死区吸收手抖的 ±1 字抖动，量级远小于字宽不影响跟手
function endpointOffsetForDrag (x, y, curOff) {
  const off = caretOffsetForDrag(x, y, curOff)
  if (off == null || !lastLayout || !layer) return off
  const entry = textCache.get(`${lastLayout.docId}:${lastLayout.page}`)
  if (!entry) return off
  const it = offsetToItem(entry.spans, off)
  const sp = entry.spans[it.item]
  const el = layer.querySelector(`[data-item="${it.item}"]`)
  if (!el || typeof el.getBoundingClientRect !== 'function') return off
  const r = el.getBoundingClientRect()
  if (x <= r.left - 6) return sp.start
  if (x >= r.right + 6) return sp.end
  const len = sp.end - sp.start
  const cPrev = charCenterX(el, len, it.char - 1)
  const cNext = charCenterX(el, len, it.char)
  if (cPrev != null && x < cPrev - 2) return Math.max(sp.start, off - 1)
  if (cNext != null && x > cNext + 2) return Math.min(sp.end, off + 1)
  return off
}

// 行锚（§6.6 三轮）：页面文本偏移 → 所在文本项的行几何（client 坐标）。
// 拖选期间据此把指针 y 吸附到当前行——垂直微偏（不足 0.6 行高）与快速
// 滑动的稀疏采样抖动不再把终点命中到相邻行；大位移跨行选择不受影响
function rowAnchorForOffset (off) {
  if (!lastLayout || !layer) return null
  const entry = textCache.get(`${lastLayout.docId}:${lastLayout.page}`)
  if (!entry) return null
  const it = offsetToItem(entry.spans, off)
  if (!it) return null
  const el = layer.querySelector(`[data-item="${it.item}"]`)
  if (!el) return null
  const r = el.getBoundingClientRect()
  // 多行文本项的盒子跨多个视觉行，中心 y 不指向具体行——不锚（保持上一
  // 个有效行锚），吸附半径也不会被百余 px 的大盒撑爆
  if (r.height > 30) return null
  return { y: r.top + r.height / 2, h: r.height || 14 }
}

function onLayerTap (e) {
  if (!lastLayout) return
  // 点按判定（§6.2，同 mobile.js 风格）：已由长按/拖选/手柄/滚动或圆环盘消费的事件
  // 绝不可回落为整句点选或打开摘录查看器；选词态点按上限严小于 LONG_PRESS_MS
  const d = layerDown
  layerDown = null
  if (e.__consumedByLink || e.__consumedByRadial) return
  if (!d || e.pointerId !== d.id) return
  const maxTapMs = window.linkSelecting ? Math.min(220, LONG_PRESS_MS - 20) : 300
  if (Date.now() - d.t >= maxTapMs || Math.hypot(e.clientX - d.x, e.clientY - d.y) >= 12) return
  const mk = e.target && e.target.closest && e.target.closest('.lnk')
  if (mk && mk.dataset.file !== '__sel__') {
    // §6.7：点标记先看后编——查看器（只读）里再进编辑/追加
    openViewer(lastLayout.docId, mk.dataset.file).catch(() => {})
    return
  }
  if (!window.linkSelecting) return
  // 点在手柄上：那是拖端点的抓取区（pointerdown 已接管），不当「取消选区」
  if (e.target && e.target.closest && e.target.closest('.lnk-handle')) return
  // 短点在待确认选区上 = 取消它（滚动不取消——那是查看操作；只有明确的
  // 点按意图才视为「不要这段了」）
  if (dragPending) { cancelDragPending(); return }
  const off = caretToOffset(e.clientX, e.clientY)
  if (off == null) return
  const entry = textCache.get(`${lastLayout.docId}:${lastLayout.page}`)
  if (!entry) return
  const sentences = splitSentences(entry.pageText)
  const si = sentenceAt(sentences, off)
  const r = sentences[si]
  if (!r) return
  const text = normalizeText(entry.pageText.slice(r.start, r.end))
  if (!text) return
  // R5-08：剥离句子首尾空白（含 hasEOL 的 \n），让待确认区间紧贴可见字符
  let a = r.start
  let b = r.end
  while (a < b && /\s/.test(entry.pageText[a])) a++
  while (b > a && /\s/.test(entry.pageText[b - 1])) b--
  const hint = offsetToItem(entry.spans, a)
  // 整句预选（§6.6 修订）：与自由选区同一条确认链（小条 + 步进 + 手柄 +
  // 入选/取消），不再直接入集——选词模式下不存在「无确认入集」，误点可反悔
  dragPending = { docId: lastLayout.docId, page: lastLayout.page, a, b, text, hint, color: pickColor }
  ensureDragBar()
  ensureHandles()
  dragBar.hidden = false
  syncDragColorUI()
  renderMarkers(lastLayout)
}

/* ================= 自由拖选（§6.6：长按起点 + 拖动 + 确认小条） ============ */

function ensureDragBar () {
  if (dragBar) return
  dragBar = document.createElement('div')
  dragBar.id = 'linkDragBar'
  dragBar.className = 'link-drag-bar'
  dragBar.hidden = true
  // §6.6 修订：无文字预览（页面高亮即所见），圆钮图标组与文字型托盘区分。
  // 色点钮（bug2）：点开上方 5 色小板，选定即改当前选区并作会话默认
  dragBar.innerHTML = `
    <button class="drag-color" title="标记颜色" aria-label="标记颜色"><i class="dot"></i></button>
    <button class="drag-step" title="左端向外一字" aria-label="扩左">‹</button>
    <button class="drag-step" title="右端向外一字" aria-label="扩右">›</button>
    <button title="取消" aria-label="取消">✕</button>
    <button class="primary" title="入选" aria-label="入选">✓</button>`
  document.getElementById('previewOverlay').appendChild(dragBar)
  const btnColor = dragBar.querySelector('.drag-color')
  const btnL = dragBar.querySelector('.drag-step[aria-label="扩左"]')
  const btnR = dragBar.querySelector('.drag-step[aria-label="扩右"]')
  const btnX = dragBar.querySelectorAll('button')[3]
  const btnOk = dragBar.querySelector('.primary')
  btnColor.addEventListener('click', () => toggleColorPop())
  btnL.addEventListener('click', () => stepDrag(-1))
  btnR.addEventListener('click', () => stepDrag(1))
  btnX.addEventListener('click', () => cancelDragPending())
  btnOk.addEventListener('click', () => commitDragPending())
}

/* ---- 色板弹层（bug2）：确认条上方 5 色小板；选定改当前选区 + 会话默认 ---- */

function ensureColorPop () {
  if (colorPop) return
  colorPop = document.createElement('div')
  colorPop.className = 'link-color-pop'
  colorPop.hidden = true
  colorPop.innerHTML = Array.from({ length: LNK_COLORS }, (_, i) =>
    `<button class="swatch lnk-c${i}" data-c="${i}" title="标记颜色 ${i + 1}" aria-label="标记颜色 ${i + 1}"></button>`).join('')
  document.getElementById('previewOverlay').appendChild(colorPop)
  colorPop.addEventListener('click', (e) => {
    const b = e.target && e.target.closest && e.target.closest('.swatch')
    if (!b) return
    pickColor = Number(b.dataset.c) || 0
    if (dragPending) dragPending.color = pickColor
    syncDragColorUI()
    hideColorPop()
    if (lastLayout) renderMarkers(lastLayout) // 带与手柄即时换色（所见即所得）
  })
  // 点在板外（含页面任意处）收起——capture 在最外层接，色板开着的窗口内
  // 任何落指都先走这里
  document.addEventListener('pointerdown', (e) => {
    if (colorPop.hidden) return
    const inPop = colorPop.contains && colorPop.contains(e.target)
    const inBar = dragBar && dragBar.contains && dragBar.contains(e.target)
    if (!inPop && !inBar) hideColorPop()
  }, true)
}

function overlayBounds () {
  const ov = document.getElementById('previewOverlay')
  if (!ov || typeof ov.getBoundingClientRect !== 'function') return null
  const ovR = ov.getBoundingClientRect()
  if (!(ovR.width > 0 && ovR.height > 0)) return null
  const head = ov.querySelector?.('.preview-head')
  const isImm = document.body.classList.contains('preview-immersive')
  const topSafe = isImm ? 16 : ((head && head.offsetHeight ? head.offsetHeight : 54) + 8)
  let bottomSafe = 72
  if (tray && !tray.hidden && typeof tray.getBoundingClientRect === 'function') {
    const tr = tray.getBoundingClientRect()
    if (tr.height > 0) bottomSafe = Math.max(64, ovR.height - (tr.top - ovR.top) + 10)
  }
  return { ovR, bounds: { w: ovR.width, h: ovR.height, topSafe, bottomSafe, margin: 12 } }
}

// 确认小条就近贴在待确认选区上方（上方空间不够则贴下方，远离圆手柄），
// 消除底部「托盘 + 确认条 + 色板」三层叠放遮挡页底正文的问题
function positionDragBar () {
  if (!dragBar || dragBar.hidden || !layer) return
  const ctx = overlayBounds()
  if (!ctx) return
  const bands = layer.querySelectorAll ? [...layer.querySelectorAll('.lnk-band-drag')] : []
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const b of bands) {
    if (typeof b.getBoundingClientRect !== 'function') continue
    const r = b.getBoundingClientRect()
    if (!(r.width > 0 || r.height > 0)) continue
    left = Math.min(left, r.left - ctx.ovR.left)
    top = Math.min(top, r.top - ctx.ovR.top)
    right = Math.max(right, r.left + r.width - ctx.ovR.left)
    bottom = Math.max(bottom, r.top + r.height - ctx.ovR.top)
  }
  if (!(right > left && bottom > top)) {
    // 测试替身或几何未就绪：回退 CSS 默认定位（贴托盘上方居中）
    dragBar.style.left = ''
    dragBar.style.top = ''
    dragBar.style.bottom = ''
    dragBar.style.transform = ''
    return
  }
  const barW = dragBar.offsetWidth || 214
  const barH = dragBar.offsetHeight || 46
  const pos = placePopoverRect(
    { left, top, right, bottom },
    { w: barW, h: barH },
    ctx.bounds,
    { gapAbove: 12, gapBelow: 24 }
  )
  dragBar.style.left = pos.left + 'px'
  dragBar.style.top = pos.top + 'px'
  dragBar.style.bottom = 'auto'
  dragBar.style.transform = 'none'
  if (colorPop && !colorPop.hidden) positionColorPop()
}

function positionColorPop () {
  if (!colorPop || colorPop.hidden || !dragBar || dragBar.hidden) return
  const ctx = overlayBounds()
  if (!ctx || typeof dragBar.getBoundingClientRect !== 'function') return
  const br = dragBar.getBoundingClientRect()
  if (!(br.width > 0 && br.height > 0)) return
  const anchor = {
    left: br.left - ctx.ovR.left,
    top: br.top - ctx.ovR.top,
    right: br.left + br.width - ctx.ovR.left,
    bottom: br.top + br.height - ctx.ovR.top
  }
  const popW = colorPop.offsetWidth || 182
  const popH = colorPop.offsetHeight || 44
  const pos = placePopoverRect(anchor, { w: popW, h: popH }, ctx.bounds, { gapAbove: 8, gapBelow: 8 })
  colorPop.style.left = pos.left + 'px'
  colorPop.style.top = pos.top + 'px'
  colorPop.style.bottom = 'auto'
  colorPop.style.transform = 'none'
}

function toggleColorPop () {
  ensureColorPop()
  if (!colorPop.hidden) { hideColorPop(); return }
  colorPop.hidden = false
  const cur = validColor(dragPending && dragPending.color)
  colorPop.querySelectorAll('.swatch').forEach(el => {
    el.classList.toggle('on', Number(el.dataset.c) === cur)
  })
  positionColorPop()
}

function hideColorPop () {
  if (colorPop) colorPop.hidden = true
}

// 确认条色点跟随当前选区颜色（无待确认选区时显示会话默认色）
function syncDragColorUI () {
  if (!dragBar) return
  const dot = dragBar.querySelector('.dot')
  if (dot) dot.className = `dot lnk-c${validColor(dragPending ? dragPending.color : pickColor)}`
}

// 端点步进后重算选区：text/hint 跟随端点变化（hint 恒为当前起点）
function stepDrag (dir) {
  if (!dragPending || !lastLayout) return
  const entry = textCache.get(`${lastLayout.docId}:${lastLayout.page}`)
  if (!entry) return
  if (dir < 0) dragPending.a = stepEndpoint(entry.pageText, dragPending.a, -1)
  else dragPending.b = stepEndpoint(entry.pageText, dragPending.b, 1)
  const made = makeFreeSelection(entry.pageText, entry.spans, dragPending.a, dragPending.b)
  if (!made) return
  dragPending.text = made.text
  dragPending.hint = made.hint
  renderMarkers(lastLayout)
}

// 归属独占（设计书 §2 决策 6 / §7.4：一句只属一条记录）：待入选区间与本书
// 其它记录在该页的摘录区间求交，有交即拒绝。不查的话同一句会同属两条记录
// ——重叠段只渲染先登记者的标记，点字形与点带留边打开不同记录（第六轮审查
// P2）。追加会话的目标记录自身不算冲突：同记录内的重叠是同一条带，无歧义
function overlapsForeignExcerpt (docId, page, a, b, exceptFile) {
  const entry = textCache.get(`${docId}:${page}`)
  const docLinks = linksCache.get(docId)
  if (!entry || !docLinks) return null
  for (const [file, rec] of Object.entries(docLinks.records || {})) {
    if (file === exceptFile) continue
    for (const ex of (rec && rec.excerpts) || []) {
      if (ex.page !== page) continue
      const hint = ex.hint != null && entry.spans[ex.hint.item]
        ? entry.spans[ex.hint.item].start + ex.hint.char
        : null
      const r = findRangeByText(entry.pageText, ex.text, hint)
      if (r && r.start < b && a < r.end) return { file, rec }
    }
  }
  return null
}

function commitDragPending () {
  if (!dragPending) return
  const p = dragPending
  // 与整句「再点取消」对称：完全相同的选区（页+文字+起点）再入 = 移除
  const idx = selections.findIndex(s => s.page === p.page && s.text === p.text &&
    s.hint.item === p.hint.item && s.hint.char === p.hint.char)
  if (idx >= 0) {
    selections.splice(idx, 1)
    window.toast?.('已移除该选区')
  } else if (lastLayout && overlapsForeignExcerpt(lastLayout.docId, p.page, p.a, p.b, appendTarget)) {
    // 保留待确认选区：用户可以收窄两端，或取消后去原记录移除那条摘录
    window.toast?.('选中内容与其它记录的摘录重叠，未入选：一句只属一条记录，请调整选区，或先在原记录中移除那条摘录', 4000)
    return
  } else {
    selections.push({ page: p.page, text: p.text, hint: p.hint, color: validColor(p.color) })
  }
  dragPending = null
  dragBar.hidden = true
  hideColorPop()
  trayUpdate()
  renderMarkers(lastLayout)
}

function cancelDragPending () {
  if (!dragPending) return
  dragPending = null
  dragBar.hidden = true
  hideColorPop()
  if (lastLayout) renderMarkers(lastLayout)
}

// 手柄调整收尾（D3，报告 FIX-VERIFY-2026-11-13）：正常抬手、双指打断、
// pointercancel 三个出口统一走这里——拖拽中 a/b 已变，旧 text/hint 不重算
// 就落盘会与高亮区错位（hint 陈旧还把重锚定拉回旧区间）。拖空（<2 字）
// 整段取消，与「拖空即取消」语义对齐
function settleHandleAdjust () {
  handleDrag = null
  window.linkDragging = false
  dragRowY = null
  dragRowH = 0
  if (!lastLayout || !dragPending) return
  const entry = textCache.get(`${lastLayout.docId}:${lastLayout.page}`)
  const made = entry && makeFreeSelection(entry.pageText, entry.spans, dragPending.a, dragPending.b)
  if (!made || made.text.length < 2) { cancelDragPending(); return }
  dragPending.text = made.text
  dragPending.hint = made.hint
  renderMarkers(lastLayout) // 重画带 + 重放手柄
}

let preRingTimer = null
let armedRingTimer = null
let pressRingEl = null
let dragHudEl = null
let edgeScrollRaf = 0
let dragLastPtr = null
let lastRowTickAt = 0
const LONG_PRESS_MS = 250
const PRE_RING_DELAY_MS = 90
const PRESS_SLOP_PX = 14
const EDGE_SCROLL_ZONE_PX = 48

function ensurePressRing () {
  const ov = document.getElementById('previewOverlay')
  if (pressRingEl || !ov) return pressRingEl
  pressRingEl = document.createElement('div')
  pressRingEl.className = 'lnk-press-ring'
  pressRingEl.hidden = true
  ov.appendChild(pressRingEl)
  return pressRingEl
}

function showPressRing (x, y, armed = false) {
  const el = ensurePressRing()
  if (!el) return
  clearTimeout(armedRingTimer)
  armedRingTimer = null
  el.style.left = x + 'px'
  el.style.top = y + 'px'
  el.classList.toggle('armed', armed)
  el.hidden = false
}

function hidePressRing () {
  clearTimeout(preRingTimer)
  preRingTimer = null
  clearTimeout(armedRingTimer)
  armedRingTimer = null
  if (!pressRingEl) return
  pressRingEl.classList.remove('armed')
  pressRingEl.hidden = true
}

function ensureDragHud () {
  const ov = document.getElementById('previewOverlay')
  if (dragHudEl || !ov) return dragHudEl
  dragHudEl = document.createElement('div')
  dragHudEl.className = 'lnk-drag-hud'
  dragHudEl.hidden = true
  ov.appendChild(dragHudEl)
  return dragHudEl
}

function showDragHudText (x, y, label) {
  const el = ensureDragHud()
  if (!el) return
  if (!label) { el.hidden = true; return }
  el.textContent = label
  const vw = window.innerWidth || 800
  const clampedX = Math.max(64, Math.min(vw - 64, x))
  const clampedY = Math.max(54, y - 54)
  el.style.left = clampedX + 'px'
  el.style.top = clampedY + 'px'
  el.hidden = false
}

function updateDragHud (x, y, count) {
  if (!(count >= 1)) { showDragHudText(x, y, '拖动选字'); return }
  showDragHudText(x, y, `已选 ${count} 字`)
}

// 拖选浮标的实时字数：选中区间里不计空白字符的个数（手动拖动与边缘滚动自动
// 续选共用）。按偏移差直接数会把换行、词间空白也算进去，滚动续选时字数会跳
function dragCharCount (a, b) {
  const entry = lastLayout && textCache.get(`${lastLayout.docId}:${lastLayout.page}`)
  const lo = Math.min(a, b)
  const hi = Math.max(a, b)
  return entry ? entry.pageText.slice(lo, hi).replace(/\s+/g, '').length : hi - lo
}

function hideDragHud () {
  if (dragHudEl) dragHudEl.hidden = true
}

function stopEdgeScroll () {
  if (edgeScrollRaf) {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(edgeScrollRaf)
    edgeScrollRaf = 0
  }
  dragLastPtr = null
}

function maybeEdgeScroll (clientX, clientY) {
  if (!bodyEl || typeof requestAnimationFrame !== 'function') return
  const r = bodyEl.getBoundingClientRect?.()
  if (!r || !(r.height > 0)) return
  const topDist = clientY - r.top
  const botDist = r.bottom - clientY
  let speed = 0
  if (topDist < EDGE_SCROLL_ZONE_PX && bodyEl.scrollTop > 0) {
    speed = -Math.max(3, Math.round(((EDGE_SCROLL_ZONE_PX - Math.max(0, topDist)) / EDGE_SCROLL_ZONE_PX) * 12))
  } else if (botDist < EDGE_SCROLL_ZONE_PX && bodyEl.scrollTop < bodyEl.scrollHeight - bodyEl.clientHeight) {
    speed = Math.max(3, Math.round(((EDGE_SCROLL_ZONE_PX - Math.max(0, botDist)) / EDGE_SCROLL_ZONE_PX) * 12))
  }
  if (!speed) { stopEdgeScroll(); return }
  dragLastPtr = { x: clientX, y: clientY, speed }
  if (edgeScrollRaf) return
  const step = (ts) => {
    edgeScrollRaf = 0
    // 测试桩的同步 rAF 不传数字时间戳，直接退出防死循环
    if (typeof ts !== 'number' || !dragLastPtr || (!dragSel && !handleDrag) || !lastLayout) {
      dragLastPtr = null
      return
    }
    const before = bodyEl.scrollTop
    bodyEl.scrollTop += dragLastPtr.speed
    if (bodyEl.scrollTop === before) { dragLastPtr = null; return }
    const cur = dragLastPtr
    if (dragSel) {
      const off = endpointOffsetForDrag(cur.x, cur.y, dragSel.b)
      if (off != null && off !== dragSel.b) {
        dragSel.b = off
        const anchor = rowAnchorForOffset(off)
        if (anchor) { dragRowY = anchor.y; dragRowH = anchor.h }
        renderMarkers(lastLayout)
        updateDragHud(cur.x, cur.y, dragCharCount(dragSel.a, dragSel.b))
      }
    }
    edgeScrollRaf = requestAnimationFrame(step)
  }
  edgeScrollRaf = requestAnimationFrame(step)
}

function clearDragState () {
  clearTimeout(pressTimer)
  pressTimer = null
  hidePressRing()
  hideDragHud()
  stopEdgeScroll()
  press = null
  dragSel = null
  dragRowY = null
  dragRowH = 0
  dragPending = null
  handleDrag = null
  window.linkDragging = false
  hideColorPop()
  if (handleBox) handleBox.hidden = true
  cancelAnimationFrame(dragRaf)
  dragRaf = 0
  selPtrs.clear()
  selScroll = null
  flick = null
  flickScrolled = false
  if (dragBar) dragBar.hidden = true
}

// 选词手势主权（§6.6 修订）：文本层 touch-action:none（见 mobile.css），浏览器
// pan 不再参与——单指三态（快滑滚动 / 长按拖选 / 短点预选）+ 双指滚动全部
// 由本模块分发。滚动为应用自实现（跟手、无 fling 惯性，同墨迹层手感）
const bodyEl = document.getElementById('previewBody')
let dragBarScrollRaf = 0
bodyEl?.addEventListener('scroll', () => {
  if (!dragBar || dragBar.hidden || dragBarScrollRaf) return
  dragBarScrollRaf = requestAnimationFrame(() => {
    dragBarScrollRaf = 0
    positionDragBar()
  })
}, { passive: true })
const twoMid = () => {
  let x = 0, y = 0
  for (const p of selPtrs.values()) { x += p.x; y += p.y }
  return { x: x / selPtrs.size, y: y / selPtrs.size }
}

bodyEl?.addEventListener('pointerdown', (e) => {
  if (!window.linkSelecting) return
  // 按下不取消待确认选区：滚动（快滑/双指）是查看操作，不该破坏它——
  // 取消只发生在「真正开新选择」时（短点 onLayerTap / 长按 timer 回调）
  selPtrs.set(e.pointerId, { x: e.clientX, y: e.clientY })
  // 第二指落下：单指状态作废（拖选/长按/快滑/手柄拖拽），进入双指滚动
  // （同墨迹层惯例）；手柄只拖到一半时选区保持当前态，抬手后可再抓
  if (selPtrs.size >= 2) {
    clearTimeout(pressTimer); pressTimer = null; press = null
    hidePressRing()
    hideDragHud()
    stopEdgeScroll()
    if (dragSel) { dragSel = null; window.linkDragging = false; if (lastLayout) renderMarkers(lastLayout) }
    if (handleDrag) settleHandleAdjust() // D3：打断也要重算 text/hint，防落盘错位
    flick = null; flickScrolled = false
    selScroll = twoMid()
    return
  }
  // 手柄抓取（bug3）：拖待确认选区的端点——绕开长按/快滑判定，直接进入
  // 端点调整（linkDragging 让位标记同拖选，mobile.js/墨迹层不抢手势）。
  // D2 抓取偏移：手指落在手柄圆钮的任意位置（含 ::after 扩展命中区）都记
  // 下与中心的偏移，move 时还原成「手柄中心」的轨迹——否则 17px 行高下
  // 吸附半径（0.6H≈10px）盖不住半颗圆钮的抓偏，抓中心也会跳行
  const hEl = e.target && e.target.closest && e.target.closest('.lnk-handle')
  if (hEl && dragPending && lastLayout &&
      String(dragPending.page) === String(lastLayout.page)) {
    handleDrag = {
      end: hEl.classList.contains('h-a') ? 'a' : 'b',
      ptr: e.pointerId,
      docId: lastLayout.docId,
      page: String(lastLayout.page)
    }
    const hr = hEl.getBoundingClientRect()
    handleGrabDy = Number.isFinite(hr.height) ? e.clientY - (hr.top + hr.height / 2) : 0
    const movingOff = handleDrag.end === 'a' ? dragPending.a : Math.max(dragPending.a, dragPending.b - 1)
    // 行锚：常规项走行锚；大项（height>30 无行锚）退端点字符矩形定行（D2 ②）
    const anchor = rowAnchorForOffset(movingOff) || charLineAnchorForOffset(movingOff)
    dragRowY = anchor ? anchor.y : null
    dragRowH = anchor ? anchor.h : 0
    window.linkDragging = true
    try { layer.setPointerCapture?.(e.pointerId) } catch { /* 合成事件无真实指针 */ }
    try { navigator.vibrate?.(8) } catch { /* 无振动模块忽略 */ }
    return
  }
  if (press || dragSel) return
  const { x, y } = { x: e.clientX, y: e.clientY }
  const pid = e.pointerId
  // 记下按下时的布局：长按窗口内翻了页或改了缩放（另一指点托盘 ‹/›、底栏
  // 缩放钮不经本容器的 pointerdown，清不掉这个定时器），250ms 后的坐标属于
  // 旧布局，不得拿去新页上建拖选（第六轮审查 P3）
  const layoutAtPress = lastLayout
  press = { id: pid, x, y }
  // 90ms（PRE_RING_DELAY_MS）起展示预备光环，250ms（LONG_PRESS_MS）点亮激活并加强振动反馈
  clearTimeout(preRingTimer)
  preRingTimer = setTimeout(() => {
    preRingTimer = null
    if (press && press.id === pid && lastLayout && lastLayout === layoutAtPress) {
      showPressRing(x, y, false)
    }
  }, PRE_RING_DELAY_MS)
  pressTimer = setTimeout(() => {
    pressTimer = null
    press = null
    if (!lastLayout || lastLayout !== layoutAtPress) { hidePressRing(); return }
    const entry = textCache.get(`${lastLayout.docId}:${lastLayout.page}`)
    if (!entry) { hidePressRing(); return }
    const off = caretOffsetForDrag(x, y)
    if (off == null) { hidePressRing(); return }
    cancelDragPending() // 长按开新段：此刻才替换待确认选区
    layerDown = null // 长按已接管：抬手绝不触发 onLayerTap 整句点选
    dragSel = { ptr: pid, a: off, b: off, page: String(lastLayout.page), docId: lastLayout.docId }
    const anchor = rowAnchorForOffset(off)
    dragRowY = anchor ? anchor.y : null
    dragRowH = anchor ? anchor.h : 0
    window.linkDragging = true
    showPressRing(x, y, true)
    armedRingTimer = setTimeout(() => { armedRingTimer = null; if (!press) hidePressRing() }, 280)
    showDragHudText(x, y, '拖动选字')
    try { navigator.vibrate?.(14) } catch { /* 无振动模块忽略 */ }
    try { layer.setPointerCapture?.(pid) } catch { /* 合成事件无真实指针 */ }
    renderMarkers(lastLayout)
  }, LONG_PRESS_MS)
}, true)
bodyEl?.addEventListener('pointermove', (e) => {
  const p = selPtrs.get(e.pointerId)
  if (p) { p.x = e.clientX; p.y = e.clientY }
  // 双指滚动（跟手，横向纵向都滚）
  if (selScroll && selPtrs.size >= 2) {
    const m = twoMid()
    const b = bodyEl
    b.scrollTop -= m.y - selScroll.y
    b.scrollLeft -= m.x - selScroll.x
    selScroll = m
    return
  }
  // 手柄拖拽（bug3）：调整待确认选区的对应端点，行锚吸附与拖选同款。
  // 页码对账：拖拽中翻页/跳页 → 本次调整作废（手柄留在半调状态，不混页）
  if (handleDrag && e.pointerId === handleDrag.ptr) {
    if (!lastLayout || !dragPending ||
        handleDrag.docId !== lastLayout.docId || String(handleDrag.page) !== String(lastLayout.page)) {
      handleDrag = null
      window.linkDragging = false
      return
    }
    // D2：还原手柄中心轨迹（落指偏移见 pointerdown），再叠加行锚吸附
    let cy = e.clientY - handleGrabDy
    if (dragRowY != null && dragRowH > 0 && Math.abs(cy - dragRowY) < dragRowH * ROW_SNAP) {
      cy = dragRowY
    }
    const off = endpointOffsetForDrag(e.clientX, cy, dragPending[handleDrag.end])
    if (off != null) {
      dragPending[handleDrag.end] = off
      // 端点拖过头（越过另一端）即翻转选区——与原生手柄同语义
      if (dragPending.a > dragPending.b) {
        const t = dragPending.a
        dragPending.a = dragPending.b
        dragPending.b = t
        handleDrag.end = handleDrag.end === 'a' ? 'b' : 'a'
      }
      const anchorOff = handleDrag.end === 'a' ? dragPending.a : Math.max(dragPending.a, dragPending.b - 1)
      const anchor = rowAnchorForOffset(anchorOff)
      if (anchor) { dragRowY = anchor.y; dragRowH = anchor.h }
      if (!dragRaf) {
        dragRaf = requestAnimationFrame(() => {
          dragRaf = 0
          if (dragPending && lastLayout) renderMarkers(lastLayout)
        })
      }
    }
    return
  }
  // 长按拖选（页码对账：拖选中翻页/跳页后的旧指针事件，不得把新页偏移混进旧页选区）
  if (dragSel && e.pointerId === dragSel.ptr) {
    if (dragSel.docId !== lastLayout.docId || String(dragSel.page) !== String(lastLayout.page)) {
      dragSel = null
      window.linkDragging = false
      hideDragHud()
      stopEdgeScroll()
      return
    }
    // 行锚吸附：垂直位移不足 0.6 行高时用行锚 y 命中（微偏/快滑不跳行），
    // 超过则放行真实 y——跨行纵向拖选照常
    let cy = e.clientY
    if (dragRowY != null && dragRowH > 0 && Math.abs(cy - dragRowY) < dragRowH * ROW_SNAP) {
      cy = dragRowY
    }
    const off = endpointOffsetForDrag(e.clientX, cy, dragSel.b)
    if (off != null && off !== dragSel.b) {
      const prevRowY = dragRowY
      dragSel.b = off
      const anchor = rowAnchorForOffset(off)
      if (anchor) {
        dragRowY = anchor.y
        dragRowH = anchor.h
        // 跨行微振动反馈（50ms 节流防连续抖动）
        if (prevRowY != null && Math.abs(anchor.y - prevRowY) > 4) {
          const now = Date.now()
          if (now - lastRowTickAt >= 50) {
            lastRowTickAt = now
            try { navigator.vibrate?.(6) } catch { /* 忽略 */ }
          }
        }
      }
      // 手指旁实时浮显「已选 N 字」
      updateDragHud(e.clientX, e.clientY, dragCharCount(dragSel.a, dragSel.b))
      // rAF 节流：renderMarkers 重切 span 足够轻，但不随 move 事件频率跑
      if (!dragRaf) {
        dragRaf = requestAnimationFrame(() => {
          dragRaf = 0
          if (dragSel && lastLayout) renderMarkers(lastLayout)
        })
      }
    } else if (dragHudEl && !dragHudEl.hidden) {
      // 尚未跨字时浮标仍跟手微移，保持明确处于拖选态
      updateDragHud(e.clientX, e.clientY, dragCharCount(dragSel.a, dragSel.b))
    }
    maybeEdgeScroll(e.clientX, e.clientY)
    return
  }
  // 长按窗口内位移超限 = 快滑开始，取消定时器转入跟手滚动
  if (press && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) >= PRESS_SLOP_PX) {
    clearTimeout(pressTimer)
    pressTimer = null
    hidePressRing()
    flick = { id: e.pointerId, x: e.clientX, y: e.clientY }
    flickScrolled = false
    press = null
  }
  if (flick && e.pointerId === flick.id) {
    const b = bodyEl
    const before = b.scrollTop + b.scrollLeft
    b.scrollTop -= e.clientY - flick.y
    b.scrollLeft -= e.clientX - flick.x
    flick.x = e.clientX; flick.y = e.clientY
    // 实际滚了才记（横向无溢出时 scrollLeft 不动，纵滚也可能已在边界）
    if (b.scrollTop + b.scrollLeft !== before) flickScrolled = true
  }
}, true)
bodyEl?.addEventListener('pointerup', (e) => {
  clearTimeout(pressTimer)
  pressTimer = null
  hidePressRing()
  hideDragHud()
  stopEdgeScroll()
  press = null
  selPtrs.delete(e.pointerId)
  if (selScroll) {
    if (selPtrs.size < 2) selScroll = null
    e.__consumedByLink = true
    return
  }
  // 手柄拖拽收尾（bug3，D3）：统一 settleHandleAdjust（三出口同一条链）
  if (handleDrag && e.pointerId === handleDrag.ptr) {
    settleHandleAdjust()
    e.__consumedByLink = true
    return
  }
  if (dragSel && e.pointerId === dragSel.ptr) {
    const sel = dragSel
    dragSel = null
    window.linkDragging = false
    // 标记消费而非 stopPropagation：截断会让 mobile.js 的 activePtrs 账本
    // 残留（它只在自收的 up 里 delete），残留一枚指针后其单指手势判定
    // 永久失效、横滑翻页失灵（真机实测）。见 mobile.js 的对应让位
    e.__consumedByLink = true
    if (!lastLayout) return
    // 页码对账（第四轮审查）：拖选中翻页/跳页 → 本笔作废（旧页偏移对新页文本无意义）
    if (sel.docId !== lastLayout.docId || String(sel.page) !== String(lastLayout.page)) {
      renderMarkers(lastLayout)
      return
    }
    const entry = textCache.get(`${lastLayout.docId}:${lastLayout.page}`)
    const made = entry && makeFreeSelection(entry.pageText, entry.spans, sel.a, sel.b)
    // 空/微选区（<2 字，拖回起点附近）静默丢弃，不出小条——「拖空即取消」
    if (!made || made.text.length < 2) { renderMarkers(lastLayout); return }
    dragPending = {
      docId: lastLayout.docId,
      page: lastLayout.page,
      a: Math.min(sel.a, sel.b),
      b: Math.max(sel.a, sel.b),
      text: made.text,
      hint: made.hint,
      color: pickColor
    }
    ensureDragBar()
    ensureHandles()
    dragBar.hidden = false
    syncDragColorUI()
    renderMarkers(lastLayout)
    return
  }
  if (flick && e.pointerId === flick.id) {
    flick = null
    flickScrolled = false
    // 选词模式下彻底禁止单指滑动翻页（跨页由托盘 ‹/›、目录或表盘触发）：
    // 统一消费掉，避免划词未满长按或拖手柄稍偏时误触翻页并丢失选区
    e.__consumedByLink = true
    return
  }
}, true)
const onSelCancel = (e) => {
  clearTimeout(pressTimer)
  pressTimer = null
  hidePressRing()
  hideDragHud()
  stopEdgeScroll()
  press = null
  selPtrs.delete(e.pointerId)
  if (selPtrs.size < 2) selScroll = null
  if (flick && e.pointerId === flick.id) { flick = null; flickScrolled = false }
  if (handleDrag && e.pointerId === handleDrag.ptr) {
    settleHandleAdjust() // D3：系统取消/捕获丢失同样重算，半调状态收尾 + 重放手柄
  }
  if (dragSel && e.pointerId === dragSel.ptr) {
    dragSel = null
    window.linkDragging = false
    if (lastLayout) renderMarkers(lastLayout)
  }
}
bodyEl?.addEventListener('pointercancel', onSelCancel, true)
// 触屏落指时 Chromium 默认把隐式指针捕获挂在落点子元素（如文本项 SPAN）上；
// 长按 250ms 期间手指但凡有 1px 微抖就会坐实 SPAN 的隐式捕获，随后定时器调
// layer.setPointerCapture(pid) 把捕获移交给 layer，首次滑动前浏览器会先在旧目标
// SPAN 上派发 lostpointercapture。此类「子项 → layer」的内部捕获交接并非丢失捕获，
// 绝不可走 onSelCancel 清掉 dragSel（真机一滑动发光条就消失的直接根因）
const onLostCapture = (e) => {
  if (layer?.hasPointerCapture?.(e.pointerId)) return
  if (e.target && layer && e.target !== layer && layer.contains?.(e.target) &&
      ((dragSel && e.pointerId === dragSel.ptr) || (handleDrag && e.pointerId === handleDrag.ptr))) {
    return
  }
  onSelCancel(e)
}
bodyEl?.addEventListener('lostpointercapture', onLostCapture, true)

// 失焦兜底（第七轮审查 P3）：长按 / 拖选 / 手柄拖拽 / 双指滚动进行中切后台、拉下
// 通知栏、切分屏，指针事件可能不再送达（没有 up / cancel）。残留的 linkDragging
// 让位标记会让 mobile.js 一直不翻页，selPtrs 里的残指会让下一根手指被当成第二指
// 进双指滚动。与 onSelCancel 同语义：进行中的手势作废，待确认选区与选集保留
// （与 ink.js / sketch-surface 的失焦兜底对齐）
function resetGestures () {
  clearTimeout(pressTimer)
  pressTimer = null
  hidePressRing()
  hideDragHud()
  stopEdgeScroll()
  press = null
  selPtrs.clear()
  selScroll = null
  flick = null
  flickScrolled = false
  if (handleDrag) settleHandleAdjust() // D3：被打断同样重算，半调状态收尾 + 重放手柄
  if (dragSel) {
    dragSel = null
    window.linkDragging = false
    if (lastLayout) renderMarkers(lastLayout)
  }
}
window.addEventListener('blur', resetGestures)
document.addEventListener?.('visibilitychange', () => { if (document.hidden) resetGestures() })
// 系统长按菜单（复制/分享）：选词与拖选期间全部抑制
bodyEl?.addEventListener('contextmenu', (e) => {
  if (window.linkSelecting || window.linkDragging) e.preventDefault()
})

/* ================= 记录查看器（§6.7：点标记先看后编 + 追加入口） ========= */

let viewDlg = null
let viewCtx = null       // { docId, file, degraded }
let viewOpening = false  // openViewer 的 await 窗口防重入（同 edOpening 风格）
let viewDeleting = false // 删除链防重入（确认框与 trashNote 的 await 窗口）

function ensureViewer () {
  if (viewDlg) return
  const wrap = document.createElement('div')
  wrap.innerHTML = `
    <dialog id="linkViewDialog" class="dialog note-editor-dialog link-view-dialog">
      <div class="stats-head"><h3 id="linkViewTitle">摘录记录</h3>
        <button id="btnLinkViewClose" class="btn-ghost" title="关闭">✕</button></div>
      <div id="linkViewChips" class="link-chips"></div>
      <div id="linkViewBody" class="link-view-body"></div>
      <div class="dialog-foot">
        <button id="btnLinkViewDelete" class="btn-ghost" title="删除" aria-label="删除">🗑</button>
        <button id="btnLinkViewAppend" class="btn-ghost" title="追加摘录" aria-label="追加摘录">＋</button>
        <button id="btnLinkViewEdit" class="btn-primary" title="编辑" aria-label="编辑">✎</button>
      </div>
    </dialog>`
  document.body.appendChild(wrap.firstElementChild)
  viewDlg = document.getElementById('linkViewDialog')
  viewDlg.querySelector('#btnLinkViewClose').addEventListener('click', () => { if (!viewDeleting) viewDlg.close() })
  viewDlg.addEventListener('solace-close-request', (e) => { if (viewDeleting) e.preventDefault() })
  viewDlg.querySelector('#btnLinkViewEdit').addEventListener('click', () => {
    if (!viewCtx || viewDeleting) return
    const { docId, file } = viewCtx
    viewDlg.close()
    openEditor({ mode: 'edit', docId, file, fromViewer: true }).catch(() => {})
  })
  viewDlg.querySelector('#btnLinkViewAppend').addEventListener('click', () => {
    if (!viewCtx || viewDeleting) return
    const { docId, file } = viewCtx
    viewDlg.close()
    if (lastLayout && lastLayout.docId === docId) openSelection({ appendTo: file }).catch(() => {})
  })
  // 删除整条记录（§6.7 生命线补全）：确认 → trashNote（桥内同链清侧车）→
  // 复用 notespanel 删除钩子的清理链（清缓存 + 防抖重绘标记）→ 通知列表刷新
  viewDlg.querySelector('#btnLinkViewDelete').addEventListener('click', async () => {
    if (!viewCtx || viewDeleting) return
    const { docId, file } = viewCtx
    viewDeleting = true
    const btns = [...viewDlg.querySelectorAll('button')]
    btns.forEach(b => { b.disabled = true })
    try {
      const ok = await askConfirm({ title: '删除这条摘录记录？', text: '摘录引用与批注将一并删除，正文标记随之消失。', okText: '删除' })
      if (!ok) return
      await window.solace.trashNote(docId, file)
      viewCtx = null
      viewDlg.close()
      window.__linkNoteDeleted(docId, file)
      window.dispatchEvent(new CustomEvent('solace-note-saved', { detail: { docId } }))
      window.toast?.('记录已删除')
    } catch (err) {
      window.toast?.(`删除失败：${err.message || err}`) // 查看器留在原地可重试
    } finally {
      viewDeleting = false
      btns.forEach(b => { b.disabled = false })
    }
  })
}

// 只读 chips：点按 = 关查看器 + 跳到该条摘录所在页并闪烁（定位语义同列表行）。
// 章总结记录：唯一 chip = 章锚点，点按跳章首页（无正文标记可闪）
// chip 主文字（查看器/编辑器共用，审查四轮 Standards-3 去重）：页码 + 截断文本
const chipLabel = (x) => `<b>第 ${x.page} 页</b> ${esc(x.text.slice(0, 40))}`

function renderViewerChips () {
  const docLinks = linksCache.get(viewCtx.docId)
  const rec = docLinks && docLinks.records[viewCtx.file]
  const box = viewDlg.querySelector('#linkViewChips')
  const chips = rec && rec.summary
    ? `<span class="link-chip link-view-chip" data-k="s"><b>第 ${rec.summary.page} 页</b> ${esc(rec.summary.chapter)}<i class="chip-go">›</i></span>`
    : ((rec && rec.excerpts) || []).map((x, i) =>
      `<span class="link-chip link-view-chip" data-k="${i}">${chipLabel(x)}<i class="chip-go">›</i></span>`).join('')
  box.innerHTML = (viewCtx.degraded
    ? '<span class="link-chip-degraded">正文格式已被外部修改；编辑将按原样保存，追加仅入锚点</span>'
    : '') + chips
  box.querySelectorAll('.link-view-chip').forEach(el =>
    el.addEventListener('click', () => {
      if (!viewCtx) return
      const { docId, file } = viewCtx
      const r = linksCache.get(docId) && linksCache.get(docId).records[file]
      viewDlg.close()
      if (r && r.summary) { closeNotes(); jumpPage(r.summary.page); return }
      jumpToExcerpt(docId, file, Number(el.dataset.k))
    }))
}

// 读取并解析一份记录 md（查看器/编辑器/追加三处共用；审查四轮 Standards-3 去重）。
// 读取失败返回 { error }（调用方各自 toast/退出），成功返回 { raw, parsed, degraded }
async function loadRecordMd (docId, file) {
  let raw = ''
  try {
    raw = await window.solace.readNote(docId, file)
  } catch (err) {
    return { error: err }
  }
  const parsed = parseRecordMd(raw)
  return { raw, parsed, degraded: !parsed.ok }
}

async function openViewer (docId, file) {
  if (viewOpening) return
  viewOpening = true
  try {
    ensureViewer()
    if (!linksCache.has(docId)) await loadLinks(docId)
    const cache = linksCache.get(docId)
    // null = 读取故障（第四轮审查）：提示重试，不再误报「记录已不存在」
    if (!cache) { window.toast?.('记录读取失败，请重试'); return }
    const rec = cache.records[file]
    if (!rec || (!rec.excerpts.length && !rec.summary)) { window.toast?.('记录已不存在'); return }
    const ld = await loadRecordMd(docId, file)
    if (ld.error) { window.toast?.(`读取失败：${ld.error.message || ld.error}`); return }
    // R5-34：读取期间关预览/换书或查看器已打开则放弃弹出
    if (!lastLayout || lastLayout.docId !== docId) return
    if (viewDlg.open && viewDlg.dataset?.leaving !== '1') return
    const { raw, parsed, degraded } = ld
    viewCtx = { docId, file, degraded }
    viewDlg.querySelector('#linkViewTitle').textContent = rec.summary
      ? `章节总结 · ${rec.summary.chapter.slice(0, 24)}`
      : `摘录记录 · ${file.replace(/\.md$/i, '')}`
    viewDlg.querySelector('#linkViewBody').textContent = parsed.ok ? parsed.body : raw
    // 总结记录无摘录可追加（§5.2），追加钮整条隐藏
    viewDlg.querySelector('#btnLinkViewAppend').hidden = !!rec.summary
    renderViewerChips()
    viewDlg.showModal()
  } finally {
    viewOpening = false
  }
}

/* ================= 追加会话（§6.7：「併入」直接保存，不过编辑器） ========= */

// 每句已经过确认小条，併入即保存；改正文走查看器的「编辑」专路
let appendSaving = false

// 两段写的后半（md）失败时，把侧车回滚到写前状态：盘面与内存缓存、md
// 三者一致地停在旧态，「保存失败」名副其实，原样重试也幂等（缓存仍是写前
// 的基底）。回滚自身也失败（磁盘满等）时保持现状，由下次成功保存重建一致
async function restoreEntry (docId, file, prev) {
  try {
    const has = prev && ((Array.isArray(prev.excerpts) && prev.excerpts.length) || prev.summary)
    const entry = has
      ? {
          excerpts: prev.excerpts.map(x => ({ ...x })),
          body0: prev.body0 || '',
          ...(prev.summary ? { summary: { ...prev.summary } } : {})
        }
      : null
    await window.solace.setNoteLinkEntry(docId, file, entry)
  } catch { /* 回滚失败：保持现状，见函数头 */ }
}

async function commitAppend () {
  if (appendSaving || !appendTarget || !lastLayout) return
  const docId = lastLayout.docId
  const file = appendTarget
  appendSaving = true
  // 存储等待期间冻结托盘按钮（防重复併入并发写）
  const trayBtns = tray
    ? ['#btnLinkPrev', '#btnLinkNext', '#btnLinkCancel', '#btnLinkDone']
        .map(s => tray.querySelector(s)).filter(Boolean)
    : []
  trayBtns.forEach(b => { b.disabled = true })
  try {
    if (!linksCache.has(docId)) await loadLinks(docId)
    const cache = linksCache.get(docId)
    // 读失败 ≠ 记录已不存在（第四轮审查）：留在选词可重试，不作废整个选集
    if (!cache) { window.toast?.('记录读取失败，请重试'); return }
    const rec = cache.records[file]
    if (!rec || !rec.excerpts || !rec.excerpts.length) {
      window.toast?.('记录已不存在')
      closeSelection(true)
      return
    }
    // 查重：与本记录现有摘录完全相同（页+文字+起点 hint）的选区跳过
    const same = (a, b) => a.page === b.page && a.text === b.text &&
      a.hint && b.hint && a.hint.item === b.hint.item && a.hint.char === b.hint.char
    const fresh = selections.filter(s => !rec.excerpts.some(e => same(e, s)))
    if (!fresh.length) {
      window.toast?.('所选摘录均已在该记录中')
      return // 留在选词：可取消或换选，不写盘
    }
    const merged = [
      ...rec.excerpts.map(x => ({ ...x })),
      ...fresh.map(s => ({ page: s.page, text: s.text, hint: s.hint, color: validColor(s.color) }))
    ]
    const ld = await loadRecordMd(docId, file)
    if (ld.error) { window.toast?.(`读取失败：${ld.error.message || ld.error}`); return }
    const { parsed } = ld
    // 两段写的顺序：先侧车后 md，md 失败即回滚侧车（第六轮审查）。孤儿剪除
    // 只按「.md 是否存在」整条剪，剪不掉单条摘录——此前后半失败会留下
    // 「侧车新、md 旧」的半截状态。md 由 generateRecordMd 整重建，重试幂等
    // body0 是行显示快照（§7.2），併入只动摘录——原快照必须随行保留
    await window.solace.setNoteLinkEntry(docId, file, { excerpts: merged, body0: rec.body0 || '' })
    // 降级（正文被外部改过）→ md 原样不动、仅写侧车：与编辑器「降级按原样
    // 保存」语义一致，不重建摘录区
    if (parsed.ok) {
      try {
        await window.solace.writeNote(docId, file, generateRecordMd(merged, parsed.body))
      } catch (err) {
        // md 没写成：把侧车回滚到追加前。孤儿剪除只按 .md 是否存在整条剪，
        // 剪不掉「侧车新、md 旧」的半截——不回滚的话内存缓存与 md 都是旧态、
        // 盘上侧车却已是新态，重开书后「追加失败」的条目反而出现
        await restoreEntry(docId, file, rec)
        throw err
      }
    }
    window.toast?.(`已追加 ${fresh.length} 处摘录`)
    closeSelection(true)
    linksCache.delete(docId)
    await loadLinks(docId)
    // 数据已落盘，标记渲染失败不该把追加报成失败（fire-and-forget）
    if (lastLayout && lastLayout.docId === docId) buildLayer(lastLayout).catch(() => {})
    window.dispatchEvent(new CustomEvent('solace-note-saved', { detail: { docId } }))
    if (lastLayout && lastLayout.docId === docId && !window.inkActive) openViewer(docId, file).catch(() => {})
  } catch (err) {
    window.toast?.(`追加失败：${err.message || err}`) // 留在选词，重试幂等（合并结果一致）
  } finally {
    appendSaving = false
    trayUpdate()
  }
}

// 记录编辑器：创建（整理本次选集）与编辑（回读 .md 正文）两条入口
let edDlg = null
let edCtx = null       // { mode, docId, file?, title, total, excerpts, degraded }
let edDirty = false
let edExcerptsTouched = false // 本次编辑是否动过摘录 chips（降级时据此决定是否写侧车）
let edSaving = false
let edOpening = false   // openEditor 的 await 窗口防重入（二次 showModal 会抛 InvalidStateError）
let edClosing = false   // requestEditorClose 的 await 窗口防重入（连按返回会叠开确认框）

function ensureEditor () {
  if (edDlg) return
  const wrap = document.createElement('div')
  wrap.innerHTML = `
    <dialog id="linkRecordDialog" class="dialog note-editor-dialog link-edit-dialog" data-cancel-guard>
      <div class="stats-head"><h3 id="linkRecordTitle">摘录记录</h3>
        <button id="btnLinkEdClose" class="btn-ghost" title="关闭">✕</button></div>
      <div id="linkChips" class="link-chips"></div>
      <textarea id="linkRecordText" class="note-editor-text" spellcheck="false" placeholder="写点什么…"></textarea>
      <div class="dialog-foot">
        <button id="btnLinkEdCancel" class="btn-ghost">取消</button>
        <button id="btnLinkEdSave" class="btn-primary">保存</button>
      </div>
    </dialog>`
  document.body.appendChild(wrap.firstElementChild)
  edDlg = document.getElementById('linkRecordDialog')
  edDlg.querySelector('#linkRecordText').addEventListener('input', () => { edDirty = true })
  edDlg.querySelector('#btnLinkEdSave').addEventListener('click', saveEditor)
  edDlg.querySelector('#btnLinkEdCancel').addEventListener('click', requestEditorClose)
  edDlg.querySelector('#btnLinkEdClose').addEventListener('click', requestEditorClose)
  // 返回键：boot.mjs 先给最上层对话框一次拦截机会（未保存或已建空骨架待清理时走 requestEditorClose）
  edDlg.addEventListener('solace-close-request', (e) => { if (edSaving || edDirty || edCtx?.createdHere) { e.preventDefault(); requestEditorClose() } })
  edDlg.addEventListener('cancel', (e) => { e.preventDefault(); requestEditorClose() })
}

function renderChips () {
  const box = edDlg.querySelector('#linkChips')
  // 章总结：唯一 chip = 章锚点，不可移除（移除即失去记录身份）
  if (edCtx.summary) {
    box.innerHTML = `<span class="link-chip"><b>第 ${edCtx.summary.page} 页</b> ${esc(edCtx.summary.chapter)} · 章锚点</span>`
    return
  }
  // 色点（bug2 生命周期补全）：chip 前的小色钮点击循环 5 色——改色即
  // edExcerptsTouched（降级记录也写侧车，否则新色只在内存里看不见）
  const chips = edCtx.excerpts.map((x, i) =>
    `<span class="link-chip"><button class="chip-dot lnk-c${validColor(x.color)}" data-i="${i}" title="标记颜色（点击换色）" aria-label="标记颜色"></button>${chipLabel(x)}<button class="chip-x" data-i="${i}" title="移除">✕</button></span>`).join('')
  // 降级（正文被外部改过）时正文按原样保存、不重建摘录区，但摘录条目仍要
  // 可移除——归属释放（§6.2）与「全移除退化为普通笔记」（§6.3）都靠它
  box.innerHTML = (edCtx.degraded
    ? '<span class="link-chip-degraded">正文格式已被外部修改，将按原样保存；摘录仍可在此移除</span>'
    : '') + chips
  box.querySelectorAll('.chip-dot').forEach(b => b.addEventListener('click', () => {
    if (edSaving) return
    const x = edCtx.excerpts[Number(b.dataset.i)]
    if (!x) return
    x.color = (validColor(x.color) + 1) % LNK_COLORS
    edDirty = true
    edExcerptsTouched = true
    renderChips()
  }))
  box.querySelectorAll('.chip-x').forEach(b => b.addEventListener('click', () => {
    if (edSaving) return
    edCtx.excerpts.splice(Number(b.dataset.i), 1)
    edDirty = true
    edExcerptsTouched = true
    renderChips()
  }))
}

async function openEditor (opts = {}) {
  if (edSaving || edOpening) return
  edOpening = true
  try {
    ensureEditor()
    if (opts.mode === 'edit') {
      const docLinks = linksCache.get(opts.docId)
      const rec = docLinks && docLinks.records[opts.file]
      if (!rec) { window.toast?.('记录已不存在'); return }
      const ld = await loadRecordMd(opts.docId, opts.file)
      if (ld.error) { window.toast?.(`读取失败：${ld.error.message || ld.error}`); return }
      if (edSaving) return // 读笔记期间另一条编辑流程可能已经开始保存
      if (!lastLayout || lastLayout.docId !== opts.docId) return
      if (edDlg.open && edDlg.dataset?.leaving !== '1') return
      const { parsed, degraded } = ld
      // 正文被外部改过（无【摘录】/【总结】头）→ 降级：按普通笔记保存，锚点保留不动
      edCtx = {
        mode: 'edit', flow: 'edit', docId: opts.docId, file: opts.file,
        excerpts: rec.excerpts.map(x => ({ ...x })),
        summary: rec.summary ? { ...rec.summary } : null,
        degraded, fromViewer: !!opts.fromViewer,
        // 写前快照：md 写失败时回滚侧车的兜底基准（正常取保存时的缓存条目，
        // 缓存若在编辑期间重载失败就退回这里——否则会把回滚做成删条目）
        prevRec: {
          excerpts: rec.excerpts.map(x => ({ ...x })),
          body0: rec.body0 || '',
          ...(rec.summary ? { summary: { ...rec.summary } } : {})
        }
      }
      edDlg.querySelector('#linkRecordText').value = parsed.body
      edDlg.querySelector('#linkRecordTitle').textContent = rec.summary ? '章节总结' : '摘录记录'
    } else if (opts.mode === 'summary') {
      // 新建章总结（§5.2）：来自跨章小条或面板 📝 钮；同章已有记录的路径
      // 在 __linkOpenSummary 里已分流到 edit，到这里一定是新建
      edCtx = {
        mode: 'create',
        flow: 'summary', // 建文件后 mode 转 edit，flow 保持标记总结流
        docId: opts.docId,
        title: opts.chapter.title,
        total: Number((document.getElementById('pageTotal') || {}).textContent) || 0,
        excerpts: [],
        summary: { page: opts.chapter.page, chapter: opts.chapter.title },
        degraded: false
      }
      edDlg.querySelector('#linkRecordText').value = ''
      edDlg.querySelector('#linkRecordTitle').textContent = `写总结 · ${opts.chapter.title.slice(0, 20)}`
    } else {
      if (!lastLayout) return
      edCtx = {
        mode: 'create',
        flow: 'create', // 流程来源（mode 会在建文件后转 edit 防重复建，flow 不变）
        docId: lastLayout.docId,
        title: (document.getElementById('previewTitle') || {}).textContent || '摘录',
        total: Number((document.getElementById('pageTotal') || {}).textContent) || 0,
        excerpts: selections.map(s => ({ ...s })),
        degraded: false
      }
      edDlg.querySelector('#linkRecordText').value = ''
      edDlg.querySelector('#linkRecordTitle').textContent = '新建摘录记录'
    }
    edDirty = false
    edExcerptsTouched = false
    if (edDlg.open && edDlg.dataset?.leaving !== '1') return
    renderChips()
    edDlg.showModal()
    setTimeout(() => edDlg.querySelector('#linkRecordText').focus(), 60)
  } finally {
    edOpening = false
  }
}

async function requestEditorClose () {
  if (edSaving || edClosing) return
  edClosing = true
  try {
    if (edDirty) {
      const r = await askConfirm({ title: '放弃未保存的修改？', text: '关闭后这些内容将丢失。', okText: '放弃修改' })
      if (!r) return
    }
    edDirty = false
    edDlg.close()
    // 新建流在本次编辑器里建了骨架文件却始终没保存成功：关闭即把这份没有
    // 内容的笔记清掉，否则笔记列表里多出一条空笔记（第六轮审查 P3）
    if (edCtx && edCtx.createdHere) {
      const { docId, file } = edCtx
      edCtx.createdHere = false
      window.solace.trashNote(docId, file)
        .then(() => {
          window.__linkNoteDeleted?.(docId, file)
          window.dispatchEvent(new CustomEvent('solace-note-saved', { detail: { docId } }))
        })
        .catch(() => {})
    }
    // 创建流取消：选集保留、仍在选词模式（spec §6.3），无需额外动作。
    // 编辑流取消（放弃修改）：来源是查看器则回看旧内容（§6.7）
    if (edCtx && edCtx.fromViewer) openViewer(edCtx.docId, edCtx.file).catch(() => {})
  } finally {
    edClosing = false
  }
}

async function saveEditor () {
  if (edSaving || !edCtx) return
  edSaving = true
  // 存储等待期间冻结编辑与关闭，保存的正文和侧车保持同一个快照。
  edDlg.querySelectorAll('textarea, button').forEach(el => { el.disabled = true })
  try {
    if (edCtx.mode === 'create') {
      // 总结流建文件落在章起页；摘录流落在首条摘录页
      const page = edCtx.summary ? edCtx.summary.page : (edCtx.excerpts[0]?.page || 1)
      const { file } = await window.solace.createNote(edCtx.docId, { title: edCtx.title, page, total: edCtx.total })
      edCtx.file = file
      edCtx.mode = 'edit' // 失败重试时不再重复建文件（幂等）
      edCtx.createdHere = true // 骨架是本次编辑器建的：始终没保存成功就关闭时清掉
    }
    const body = edDlg.querySelector('#linkRecordText').value
    // body0：正文首个非空行快照（列表行内容优先显示用；§7.2 侧车镜像字段）
    const body0 = (body.split('\n').map(s => s.trim()).find(Boolean) || '').slice(0, 40)
    const content = edCtx.summary
      ? (edCtx.degraded ? body : generateSummaryMd(edCtx.summary, body))
      : (edCtx.degraded ? body : generateRecordMd(edCtx.excerpts, body))
    // 写前侧车条目：两段写后半（md）失败时的回滚基准。本次编辑器新建的记录
    // 没有「写前」；编辑已有记录取缓存里的现条目，缓存不可用时退回打开编辑器
    // 时的快照
    const prevRec = edCtx.createdHere ? null
      : (recordEntry(edCtx.docId, edCtx.file) || edCtx.prevRec || null)
    // 降级记录只改正文时锚点本不动，但 body0（列表主行快照）变了仍要写侧车，
    // 否则列表行一直显示旧首行
    const body0Changed = !!prevRec && !prevRec.summary && prevRec.excerpts.length > 0 &&
      prevRec.body0 !== body0
    // 摘录全移除 → entry 传 null 即删条目（.md 退化成普通笔记/外改格式原样）；
    // 降级时仅在摘录被改动过才写侧车（未动则承诺「锚点保留不动」）；
    // 总结流锚点恒在（章锚点即记录身份），总是写
    let sidecarWritten = false
    if (edCtx.summary || !edCtx.degraded || edExcerptsTouched || body0Changed) {
      const entry = edCtx.summary
        ? { excerpts: [], summary: edCtx.summary, body0 }
        : (edCtx.excerpts.length ? { excerpts: edCtx.excerpts, body0 } : null)
      // 两段写：先侧车后 md，md 失败即回滚侧车（见 restoreEntry）
      await window.solace.setNoteLinkEntry(edCtx.docId, edCtx.file, entry)
      sidecarWritten = true
    }
    try {
      await window.solace.writeNote(edCtx.docId, edCtx.file, content)
    } catch (err) {
      if (sidecarWritten) await restoreEntry(edCtx.docId, edCtx.file, prevRec)
      throw err
    }
    edCtx.createdHere = false
    const { docId } = edCtx
    edDirty = false
    edDlg.close()
    window.toast?.('记录已保存')
    window.dispatchEvent(new CustomEvent('solace-note-saved', { detail: { docId } }))
    // 仅创建流程完成才退出选词（skip rebuild，由下方唯一一次 buildLayer 统一重建，R5-32）
    if (edCtx.flow === 'create' && window.linkSelecting) closeSelection(true, false)
    linksCache.delete(docId)
    await loadLinks(docId) // 失败不 reject：原因已在 loadLinks 内提示
    // 数据已落盘，后续标记重建失败不得反过来报「保存失败」
    if (lastLayout && lastLayout.docId === docId) buildLayer(lastLayout).catch(() => {})
    // 来源是查看器的编辑：保存后回看最新内容（§6.7）；摘录被全删则记录已
    // 退化为普通笔记——无内容可看，说明后不重开（总结记录锚点恒在，恒回看）
    if (edCtx.fromViewer) {
      if (edCtx.summary || edCtx.excerpts.length) openViewer(edCtx.docId, edCtx.file).catch(() => {})
      else window.toast?.('摘录已全部移除，记录已退化为普通笔记')
    }
  } catch (err) {
    window.toast?.(`保存失败：${err.message || err}`) // 留在编辑器，重试幂等（同一 file）
  } finally {
    edSaving = false
    edDlg.querySelectorAll('textarea, button').forEach(el => { el.disabled = false })
  }
}

/* ================= 笔记列表整合（记录行 / 新建入口 / 跳回定位） ============ */

// 记录条目（有摘录锚点或章锚点皆算）；普通笔记返回 null
function recordEntry (docId, file) {
  const rec = docId && linksCache.get(docId) && linksCache.get(docId).records[file]
  return (rec && ((rec.excerpts && rec.excerpts.length) || rec.summary)) ? rec : null
}

// 行内容优先（READING-RECORDS-DESIGN §6）：主行 = 批注正文首行（body0
// 显示快照，免逐文件 IO）→ 摘录文字 → 章名；次行 = 类型 · 章/页 · 相对
// 时间。返回 null = 普通笔记，走桌面默认行（时间戳文件名只在默认行出现）
window.__linkNoteMain = (file, relWhen) => {
  const docId = lastLayout && lastLayout.docId
  const rec = recordEntry(docId, file)
  if (!rec) return null
  const when = esc(relWhen || '')
  if (rec.summary) {
    const main = (rec.body0 || '').trim() || `《${rec.summary.chapter}》总结`
    return `<span class="note-name">${esc(main.slice(0, 48))}</span>` +
      `<span class="note-when">📝 ${esc(rec.summary.chapter.slice(0, 20))} · ${when}</span>`
  }
  const x = rec.excerpts[0]
  const main = (rec.body0 || '').trim() || x.text
  return `<span class="note-name">${esc(main.slice(0, 48))}</span>` +
    `<span class="note-when">🔗 第 ${x.page} 页 · ${when}</span>`
}

// 页序排序（§6）：锚点页升序（总结取章起页、摘录取首条页），同页按修改
// 时间；自由笔记无锚点排尾部按时间倒序。缓存缺席（读失败等）原样返回
window.__linkNoteSort = (notes) => {
  const docId = lastLayout && lastLayout.docId
  const cache = docId && linksCache.get(docId)
  if (!cache || !Array.isArray(notes)) return notes
  const pageOf = (file) => {
    const r = cache.records[file]
    if (!r) return null
    if (r.summary) return r.summary.page
    return r.excerpts && r.excerpts[0] ? r.excerpts[0].page : null
  }
  const anchored = []
  const plain = []
  for (const n of notes) {
    const p = pageOf(n.file)
    if (p == null) plain.push(n)
    else anchored.push({ n, p })
  }
  anchored.sort((a, b) => a.p - b.p || String(a.n.mtime).localeCompare(String(b.n.mtime)))
  plain.sort((a, b) => String(b.n.mtime).localeCompare(String(a.n.mtime)))
  return anchored.map(x => x.n).concat(plain)
}

// 章总结状态（chapter-prompt 小条用）：known=false 表示缓存未就绪（按未
// 知处理，小条按未总结展示，点开仍会正确建/续写）
window.__linkSummaryState = (docId, chapterTitle) => {
  const cache = docId && linksCache.get(docId)
  if (!cache) return { known: false, exists: false }
  for (const r of Object.values(cache.records)) {
    if (r.summary && r.summary.chapter === chapterTitle) return { known: true, exists: true }
  }
  return { known: true, exists: false }
}

// 打开章总结：该章已有（按章名精确匹配）→ 编辑续写；没有 → 新建（§5.2）
window.__linkOpenSummary = async (docId, chapter) => {
  if (!docId || !chapter || !chapter.title) return false
  if (!linksCache.has(docId)) await loadLinks(docId)
  const cache = linksCache.get(docId)
  // 读失败 ≠ 无记录（第四轮审查）：绕过章名幂等匹配直接新建会产出同章第二份总结
  if (!cache) {
    window.toast?.('记录读取失败，请稍后重试')
    return false
  }
  for (const [f, r] of Object.entries(cache.records)) {
    if (r.summary && r.summary.chapter === chapter.title) {
      openEditor({ mode: 'edit', docId, file: f }).catch(() => {})
      return true
    }
  }
  openEditor({ mode: 'summary', docId, chapter }).catch(() => {})
  return true
}

// 「＋新建」入口替换：在预览里新建笔记 = 从选句开始（返回 true = 已接管）
window.__linkNewOverride = (session) => {
  if (!session || !lastLayout || session.id !== lastLayout.docId) return false
  closeNotes()
  openSelection().catch(() => {})
  return true
}

// 记录行点击：摘录 → 跳回原文定位；总结 → 打开查看器（章锚点无正文标记
// 可闪）。返回 true = 已接管，不再打开笔记编辑器
window.__linkRecordTap = (docId, file) => {
  const rec = recordEntry(docId, file)
  if (!rec) return false
  if (rec.summary) {
    openViewer(docId, file).catch(() => {})
    return true
  }
  jumpToExcerpt(docId, file)
  return true
}

// 记录被删（notespanel 补丁回调，单条与批量两条路径都调）：清缓存 + 重绘
// 标记，否则标记要等下次保存/重开预览才消失。批量删除会连续回调，重绘合并
// 到一次（每个文件都重建文本层太浪费）
let relinkTimer = 0
window.__linkNoteDeleted = (docId, file) => {
  const cache = linksCache.get(docId)
  if (cache && cache.records) delete cache.records[file]
  clearTimeout(relinkTimer)
  relinkTimer = setTimeout(() => {
    if (lastLayout && lastLayout.docId === docId) buildLayer(lastLayout).catch(() => {})
  }, 30)
}

// 待闪标记消费：滚动到目标 + 闪烁。目标页已是当前页时当场消费——同页跳回
// 不触发翻页重渲染，不直接闪就会一直挂在 pendingFlash 上，下次本页任意
// 重渲染才乱闪
function tryFlashNow () {
  if (!pendingFlash || !lastLayout || !layer) return false
  if (pendingFlash.docId !== lastLayout.docId) return false
  if (String(pendingFlash.page) !== String(lastLayout.page)) return false
  // 优先闪带；带缺位（极端：几何全部落空）退回 span 兜底——span 背景
  // 已透明化，兜底分支只保证滚动定位，闪烁视觉需带存在（审查修正注释）
  const t = layer.querySelector(`.lnk-band-lnk[data-file="${CSS.escape(pendingFlash.file)}"]`)
    || layer.querySelector(`.lnk[data-file="${CSS.escape(pendingFlash.file)}"]`)
  pendingFlash = null
  if (!t) return false
  t.scrollIntoView({ block: 'center' })
  t.classList.add('lnk-flash')
  setTimeout(() => t.classList.remove('lnk-flash'), 1100)
  return true
}

// 跳回：借页码输入框回车跳页，目标页渲染完成后由 pendingFlash 滚动 + 闪烁。
// k 指定跳到第几处摘录（查看器 chip 跳转用，§6.7；列表行默认第一处）。
// 顺手收起笔记面板——不然跳过去也被面板挡着，看不见闪烁的目标
function jumpToExcerpt (docId, file, k = 0) {
  const rec = linksCache.get(docId) && linksCache.get(docId).records[file]
  if (!rec || !rec.excerpts.length) return false
  const ex = rec.excerpts[k] || rec.excerpts[0]
  closeNotes()
  pendingFlash = { docId, file, page: ex.page }
  if (!tryFlashNow()) jumpPage(ex.page) // 异页：借页码回车跳页
  return true
}

// 点按监听绑在 #previewBody（静态 HTML，模块求值时已在）。文本层默认
// pointer-events:none，选词模式下由 CSS 放开，事件冒泡到 body 层最稳
document.getElementById('previewBody')?.addEventListener('pointerdown', (e) => {
  // 单指仲裁：第二指落下不能覆盖起点（双指轻点/双指滚动收尾会误开
  // 查看器或误生成整句预选）；超时兜底防 up 丢失后永久占位
  if (layerDown) return
  const down = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now() }
  layerDown = down
  setTimeout(() => { if (layerDown === down) layerDown = null }, 1000)
}, { passive: true })
document.getElementById('previewBody')?.addEventListener('pointercancel', (e) => {
  if (layerDown && e.pointerId === layerDown.id) layerDown = null
}, { passive: true })
document.getElementById('previewBody')?.addEventListener('lostpointercapture', (e) => {
  if (layerDown && e.pointerId === layerDown.id) layerDown = null
}, { passive: true })
document.getElementById('previewBody')?.addEventListener('pointerup', onLayerTap)
