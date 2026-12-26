// 运行真实界面控制器，仅替换浏览器 DOM/计时器和外部依赖；不改写业务函数。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { createAnnotations } from '../bridge/annotations-core.mjs'
import { createMemFs } from './mem-fs.mjs'
import { generateRecordMd, parseRecordMd } from '../mobile-web/js/mobile/link-md.mjs'
import { makeFreeSelection, findRangeByText, placePopoverRect, buildPageText, splitSentences, offsetToItem } from '../mobile-web/js/mobile/link-text.mjs'
import { splitStroke } from '../mobile-web/js/mobile/ink-erase.mjs'
import { makeLru } from '../mobile-web/js/mobile/lru-cache.mjs'
import { groupRectsToBands } from '../mobile-web/js/mobile/bands.mjs'
import * as inkLive from '../mobile-web/js/mobile/ink-live.mjs'
import * as strokeInput from '../mobile-web/js/mobile/stroke-input.mjs'
import * as writingPanel from '../mobile-web/js/mobile/writing-panel.mjs'
import * as inkRender from '../mobile-web/js/mobile/ink-render.mjs'
import * as inkZoom from '../mobile-web/js/mobile/ink-zoom.mjs'
import * as chapPrompt from '../mobile-web/js/mobile/chapter-prompt.mjs'
import * as sketchBg from '../mobile-web/js/mobile/sketch-bg.mjs'
import * as sketchZoom from '../mobile-web/js/mobile/sketch-zoom.mjs'
import * as scratchCore from '../mobile-web/js/mobile/scratch-core.mjs'
import * as radialCore from '../mobile-web/js/mobile/radial-core.mjs'
import * as boardTitle from '../mobile-web/js/mobile/board-title.mjs'

const ID = '00000000-0000-4000-8000-000000000001'
const layout = { docId: ID, page: 1, w: 100, h: 100, cssW: 100, cssH: 100, baseW: 100, baseH: 100 }
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

// 桩上的 classList / style：真实语义的最小实现（类名集合、属性表），双指导航
// 的类与 CSS 变量断言靠它
const stubClassList = () => {
  const set = new Set()
  return {
    add: (...names) => names.forEach(n => set.add(n)),
    remove: (...names) => names.forEach(n => set.delete(n)),
    toggle: (n, force) => { const on = force === undefined ? !set.has(n) : !!force; on ? set.add(n) : set.delete(n); return on },
    contains: n => set.has(n)
  }
}
const stubStyle = () => {
  const props = {}
  return {
    setProperty: (k, v) => { props[k] = String(v) },
    removeProperty: (k) => { delete props[k] },
    getPropertyValue: (k) => props[k] || ''
  }
}

function uiHarness (name, expose, solace, sourceOverride) {
  const elements = new Map()
  class Element {
    constructor (id = '') {
      this.id = id
      this.style = stubStyle()
      this.dataset = {}
      this.value = ''
      this.hidden = false
      this.disabled = false
      this.open = false
      this.listeners = new Map()
      this.classList = stubClassList()
      // 滚动窗口与布局属性的默认值（ink 的视口化/导航会读；业务桩此前是 undefined）
      this.scrollLeft = 0; this.scrollTop = 0; this.scrollWidth = 1000; this.scrollHeight = 1000
      this.clientWidth = 100; this.clientHeight = 100; this.clientLeft = 0; this.clientTop = 0
      this.offsetLeft = 0; this.offsetTop = 0
    }
    remove () {}
    setAttribute () {}
    addEventListener (type, fn) {
      const list = this.listeners.get(type) || []
      list.push(fn)
      this.listeners.set(type, list)
    }
    dispatchEvent (event) {
      event.target ||= this
      for (const fn of this.listeners.get(event.type) || []) fn(event)
      return !event.defaultPrevented
    }
    querySelector (selector) {
      if (selector.startsWith('#')) return element(selector.slice(1))
      if (selector.startsWith('.')) return element(`${this.id || 'el'}:${selector}`)
      return null
    }
    querySelectorAll (selector) {
      if (selector === 'textarea, button') {
        const ids = this.id === 'linkRecordDialog'
          ? ['linkRecordText', 'btnLinkEdSave', 'btnLinkEdCancel', 'btnLinkEdClose', 'chipX']
          : ['noteEditorText', 'btnNoteEdSave', 'btnNoteEdCancel', 'btnNoteEdClose']
        return ids.map(element)
      }
      return []
    }
    append () {}
    appendChild (child) { return child }
    // D3 回归（2026-11-21）首次把 renderMarkers 全链跑进桩：renderBands 的
    // insertBefore/firstChild 与 placeHandles 的 children 在此补齐（真 DOM 语义
    // 的最小子集，其余用例不感知）
    insertBefore (node) { return node }
    get firstChild () { return null }
    get children () { return [] }
    get firstElementChild () { return new Element() }
    getContext () { return new Proxy({}, { get: () => () => {} }) }
    getBoundingClientRect () { return { left: 0, top: 0, width: 100, height: 100 } }
    closest () { return null }
    contains () { return false }
    focus () {}
    showModal () { this.open = true }
    close () { this.open = false }
    input (text) {
      if (this.disabled) return
      this.value = text
      this.dispatchEvent({ type: 'input' })
    }
  }
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element(id))
    return elements.get(id)
  }
  const window = new Element()
  window.solace = solace
  window.toast = () => {}
  window.matchMedia = () => ({ matches: false, addEventListener () {} })
  const document = {
    body: new Element(), getElementById: element, createElement: () => new Element(),
    createElementNS: () => new Element(), addEventListener () {},
    querySelector: selector => selector.startsWith('#') ? element(selector.slice(1)) : null
  }
  let timerSeq = 0
  const timers = new Map()
  const context = {
    window, document, console, generateRecordMd, parseRecordMd, splitStroke, makeLru, groupRectsToBands,
    makeFreeSelection, findRangeByText, placePopoverRect, buildPageText, splitSentences, offsetToItem, ...radialCore, ...inkLive, ...strokeInput, ...writingPanel, ...inkRender, ...inkZoom, ...chapPrompt,
    pdfjsLib: {
      TextLayer: class {
        constructor ({ textContentSource }) {
          const items = textContentSource?.items || []
          this.textDivs = items.map(it => { const el = new Element(); el.textContent = it.str || ''; return el })
        }
        async render () {}
      }
    },
    MutationObserver: class { observe () {} disconnect () {} },
    getStroke: () => [], askConfirm: async () => true, jumpPage () {}, closeNotes () {},
    esc: text => String(text), localStorage: { getItem: () => null, setItem () {} },
    setTimeout: fn => { timers.set(++timerSeq, fn); return timerSeq },
    clearTimeout: id => timers.delete(id), requestAnimationFrame: fn => fn(),
    cancelAnimationFrame: () => {},
    CustomEvent: class {
      constructor (type, options = {}) { this.type = type; Object.assign(this, options) }
      preventDefault () { this.defaultPrevented = true }
    },
    Event: class { constructor (type) { this.type = type } }
  }
  // sourceOverride：模块的 import 不是单行时（通用剥离规则只认单行），由调用方先剥好再传入
  const source = (sourceOverride ?? readFileSync(new URL(`../mobile-web/js/mobile/${name}.js`, import.meta.url), 'utf8'))
    .replace(/^import .+\r?\n/gm, '')
  const api = runInNewContext(`${source}\n;(${expose})`, context)
  return { api, element, context, timers }
}

function inkHarness (solace) {
  return uiHarness('ink', `({
    setup(d) {
      // 等价于真实的 solace-ink-layout 已到达：lastLayout 属于当前预览会话
      lastLayout = d; layoutLive = true; active = true;
      layer = document.createElement('div');
      host = document.getElementById('previewBody');
      pdfCanvas = document.createElement('canvas');
      pdfCanvas.offsetLeft = 18; pdfCanvas.offsetTop = 18; // .preview-body 的内距
      staticCv = document.createElement('canvas');
      liveCv = document.createElement('canvas');
      gestureCv = document.createElement('canvas');
      toolbar = document.createElement('div');
      applyLayout(d);
      syncBookToDoc(d.docId);
    },
    draw() {
      const e = {pointerId:1, pointerType:'pen', button:0, clientX:10, clientY:10, pressure:0.5, preventDefault(){}};
      onDown(e); onUp(e);
    },
    down(e) { onDown(e) }, move(e) { onMove(e) }, up(e) { onUp(e) },
    hostDown(e) { onHostSettleDown(e) }, hostMove(e) { onHostSettleMove(e) }, hostUp(e) { onHostSettleUp(e) },
    pick(t) { setTool(t) },
    undo() { doUndo() }, redo() { doRedo() },
    stack() { return [undoStack.length, redoStack.length] },
    strokes(p = 1) { return ((book.pages[p] || {}).strokes || []) },
    turn(d) { lastLayout = d },
    live() { return liveCv }, scratch() { return scratchCv }, layerEl() { return layer }, place() { placeLayer(inkMetrics()) }, stroke() { return drawing }, window() { return window },
    jump() { return document.getElementById('pageJump') },
    host() { return host }, body: document.body, region() { return region },
    nav() { return nav && { mode: nav.mode, r: nav.r, dx: nav.dx, dy: nav.dy, scale: nav.scale, anchor: nav.anchor } },
    settling() { return settling }, settle() { return settle }, snap() { return snapCv }, layout() { return lastLayout },
    gesture() { return gestureCv }, canvas() { return pdfCanvas }, staticCv() { return staticCv },
    relayout() { applyLayout(lastLayout); redrawStatic() }, scrolled() { onScroll() }, fire(type, detail) { window.dispatchEvent(new CustomEvent(type, { detail })) },
    flushSave, retry() {syncBookToDoc(lastLayout.docId)}, enter() { setActive(true) }, exit() { setActive(false) },
    state() { return {book, dirty, pendingWrite, loadedDoc} }
  })`, solace)
}

const oldStroke = { tool: 'pen', color: '#000000', width: 2, pressure: 0, pts: [1, 1] }
async function annotationStore () {
  const fs = createMemFs()
  const annotations = createAnnotations({ fs })
  await annotations.write(ID, { version: 1, pages: { 1: { w: 100, h: 100, strokes: [oldStroke] } } })
  return { fs, annotations }
}

test('慢读墨迹期间不落笔、不覆盖旧笔，读完后正常追加且不重复', async () => {
  const { annotations } = await annotationStore()
  const gate = deferred()
  let writes = 0
  const { api } = inkHarness({
    readAnnotations: async id => { await gate.promise; return annotations.read(id) },
    writeAnnotations: async (...args) => { writes++; return annotations.write(...args) }
  })
  api.setup(layout)
  await settle()
  api.draw()
  await api.flushSave()
  assert.equal(writes, 0)
  assert.equal((await annotations.read(ID)).pages[1].strokes.length, 1)
  gate.resolve()
  await settle()
  api.draw()
  await api.flushSave()
  const strokes = (await annotations.read(ID)).pages[1].strokes
  assert.equal(strokes.length, 2)
  assert.equal(strokes[0].color, '#000000')
  assert.equal(api.state().book.pages[1].strokes.length, 2)
  assert.equal(api.state().pendingWrite, null)
})

test('墨迹读失败后禁止覆盖，恢复读取并重试后保留旧笔迹', async () => {
  const { annotations } = await annotationStore()
  let fail = true, writes = 0
  const { api } = inkHarness({
    readAnnotations: id => { if (fail) throw new Error('EIO'); return annotations.read(id) },
    writeAnnotations: async (...args) => { writes++; return annotations.write(...args) }
  })
  api.setup(layout)
  await settle()
  api.draw()
  await settle()
  await api.flushSave()
  assert.equal(writes, 0)
  assert.equal((await annotations.read(ID)).pages[1].strokes[0].color, '#000000')
  fail = false
  api.retry()
  await settle()
  api.draw()
  await api.flushSave()
  assert.equal((await annotations.read(ID)).pages[1].strokes.length, 2)
})

test('落笔后未抬手翻页：该笔作废，不得把旧页坐标提交进新页', async () => {
  const { api } = inkHarness({
    readAnnotations: async () => ({ version: 1, pages: {} }),
    writeAnnotations: async () => {}
  })
  api.setup(layout)
  await settle()
  const pen = (x, y) => ({ pointerId: 1, pointerType: 'pen', button: 0, clientX: x, clientY: y, pressure: 0.5, preventDefault () {} })
  api.down(pen(10, 10))
  api.move(pen(15, 15))
  api.turn({ ...layout, page: 2 }) // 另指点底栏翻页：layout 已切新页
  api.move(pen(20, 20))            // 旧代码会把新页坐标混进旧页笔画
  api.up(pen(20, 20))              // 旧代码会把整笔提交进第 2 页
  const st = api.state()
  assert.ok(!st.book.pages[2] || st.book.pages[2].strokes.length === 0)
  assert.ok(!st.dirty) // 作废的笔画不触发保存
})

test('活动笔画（INK-V2 §4）：落笔即有墨点画布、合并采样逐个进笔画、按屏幕半像素抽稀、活动画布只盖包围盒、抬手释放', async () => {
  const { api } = inkHarness({
    readAnnotations: async () => ({ version: 1, pages: {} }),
    writeAnnotations: async () => {}
  })
  api.setup(layout) // 100×100：1 页面单位 = 1 设备像素 = 1 CSS 像素
  await settle()
  const touch = (x, y) => ({ pointerId: 1, pointerType: 'touch', button: 0, clientX: x, clientY: y, pressure: 0.5, preventDefault () {} })
  api.pick('hl')
  api.down(touch(10, 10))
  const live = api.live()
  assert.ok(live.width > 0 && live.height > 0, '落笔即铺活动画布（首点墨点）')
  // 这张测试页只有 100 设备像素宽高：余量下限（96）直接铺满整页。
  // 「只盖笔画」见下一个用例（真实尺寸的页面）
  assert.deepEqual([live.width, live.height], [100, 100])
  assert.equal(api.stroke().model, null) // 荧光笔不用线宽模型
  // 「装得下就不重铺」在这张测试页上看不出区别（只有 100 设备像素宽高，重铺也
  // 被裁回同一尺寸）——数 width 的赋值次数才看得出来
  let lays = 0
  let liveW = live.width
  Object.defineProperty(live, 'width', { get: () => liveW, set: (v) => { liveW = v; lays++ }, configurable: true })
  // 一次 pointermove 带回两个子采样 + 事件自身：三个都进笔画
  const ev = touch(40, 30)
  ev.getCoalescedEvents = () => [touch(20, 14), touch(30, 22)]
  api.move(ev)
  const xy = () => [...api.stroke().pts].flatMap(p => [p.x, p.y].map(v => Math.round(v * 1e6) / 1e6)) // 矩形换算有浮点尾差；展开成测试域数组（vm 里的数组原型不同）
  assert.deepEqual(xy(), [10, 10, 20, 14, 30, 22, 40, 30])
  assert.equal(lays, 0, '装得下就不重铺')
  // 抽稀：屏上移动不足半个 CSS 像素的不采
  api.move(touch(40.2, 30.1))
  assert.equal(api.stroke().pts.length, 4)
  api.move(touch(45, 30))
  assert.equal(api.stroke().pts.length, 5)
  api.up(touch(45, 30))
  assert.equal(live.width, 0, '抬手即释放活动画布')
  assert.deepEqual([...api.strokes()[0].pts].map(v => Math.round(v * 1e6) / 1e6), [10, 10, 20, 14, 30, 22, 40, 30, 45, 30])
  // 手指的笔：有线宽模型；首点压感已定
  api.pick('pen')
  api.down(touch(10, 10))
  assert.ok(api.stroke().model)
  assert.equal(typeof api.stroke().pts[0].sp, 'number')
  api.up(touch(10, 10))
  assert.equal(api.strokes().length, 2)
})

// 同一份设备像素下的盒子（100×100 的页面、栅格 1200×1200、每单位 12 设备像素），两种
// 显示尺寸：u = cssW / W 是每个设备像素占的 CSS 尺寸，画布的位置与尺寸都要乘上它。
// 钢笔按当前缩放（cssW/baseW）折算页面线宽，外扩 pad 随之不同，均按 u 映射到 CSS 像素
for (const [name, cssW, dpr, u, expLeft, expTop, expW, expH] of [
  ['u = 1', 1200, 1, 1, 260, 260, 560, 380],
  ['u = 0.4（dpr 2.5）', 480, 2.5, 0.4, 258, 258, 564, 384]
]) {
  test(`活动画布的盒子按设备像素算（${name}）：画布位置与尺寸都按设备像素定、按 CSS 尺寸显示`, async () => {
    const { api } = inkHarness({ readAnnotations: async () => ({ version: 1, pages: {} }), writeAnnotations: async () => {} })
    api.window().devicePixelRatio = dpr // 墨迹栅格 W = round(cssW × dpr) = 1200
    api.setup({ ...layout, w: 1200, h: 1200, cssW, cssH: cssW })
    await settle()
    // 桩的画布矩形宽高恒为 100，客户端坐标即页面单位：页面 (30,30)→(60,45) 单位 = 设备 (360,360)→(720,540)
    const t = (x, y) => ({ pointerId: 1, pointerType: 'touch', button: 0, clientX: x, clientY: y, pressure: 0.5, preventDefault () {} })
    api.down(t(30, 30))
    api.move(t(60, 45))
    const live = api.live()
    assert.equal(live.width, expW)
    assert.equal(live.height, expH)
    const px = (v) => parseFloat(v)
    assert.ok(Math.abs(px(live.style.left) - expLeft * u) < 1e-9, live.style.left)
    assert.ok(Math.abs(px(live.style.top) - expTop * u) < 1e-9, live.style.top)
    assert.ok(Math.abs(px(live.style.width) - expW * u) < 1e-9, live.style.width)
    assert.ok(Math.abs(px(live.style.height) - expH * u) < 1e-9, live.style.height)
    api.up(t(60, 45))
  })
}

test('活动画布重铺：旧位图搬进新盒子、不清空、只补画新段；盒子不超出页面；抬笔释放暂存画布', async () => {
  // 100×100 的页面显示成 1000×1000（每单位 10 设备像素）；荧光笔宽 12 → 半线宽 6 单位 = 60 像素
  const { api } = inkHarness({ readAnnotations: async () => ({ version: 1, pages: {} }), writeAnnotations: async () => {} })
  api.setup({ ...layout, w: 1000, h: 1000, cssW: 1000, cssH: 1000 })
  await settle()
  api.pick('hl')
  const calls = []
  const record = tag => new Proxy({}, { get: (_, name) => (...args) => { calls.push([tag, name, ...args]) } })
  const mute = () => new Proxy({}, { get: () => () => {} })
  let recording = false
  const live = api.live()
  live.getContext = () => (recording ? record('live') : mute())
  const t = (x, y) => ({ pointerId: 1, pointerType: 'touch', button: 0, clientX: x, clientY: y, pressure: 0.5, preventDefault () {} })
  const boxOf = () => [live.style.left, live.style.top, live.width, live.height]
  api.down(t(30, 30))
  // 落笔：首点 + 半线宽 62 像素，余量取下限 96 → (142,142) 起 316×316
  assert.deepEqual(boxOf(), ['142px', '142px', 316, 316])
  api.move(t(60, 30))
  // 第一次重铺：需求 (238,238) 起 424×124；横向余量 424×25% = 106、纵向取下限 96 → (132,142) 起 636×316
  assert.deepEqual(boxOf(), ['132px', '142px', 636, 316])
  const scratch = api.scratch()
  assert.ok(scratch, '重铺用了暂存画布')
  scratch.getContext = () => (recording ? record('scratch') : mute())
  recording = true
  api.move(t(90, 30))
  recording = false
  // 第二次重铺：需求 (238,238) 起 724×124，右缘探出页边 → 裁到 1000：横向余量 724×25% = 181
  // → 左缘 238 − 181 = 57；纵向不变
  assert.deepEqual(boxOf(), ['57px', '142px', 943, 316])
  const pick = tag => calls.filter(c => c[0] === tag).map(c => [c[1], ...c.slice(2)])
  // 暂存画布：收下旧位图（先清出自己的区域）
  assert.ok(pick('scratch').some(c => c[0] === 'clearRect' && c.slice(1).join() === '0,0,636,316'), '暂存画布先清空')
  assert.ok(pick('scratch').some(c => c[0] === 'drawImage' && c[1] === live && c[2] === 0 && c[3] === 0), '旧位图挪到暂存画布')
  // 新画布：按两个盒子的原点差把旧位图搬回来（132 − 57 = 75）；不清空、只补画新增的一段
  const liveCalls = pick('live')
  assert.ok(liveCalls.some(c => c[0] === 'drawImage' && c[1] === scratch && c.slice(2).join() === '0,0,636,316,75,0,636,316'), '旧位图按原点差平移搬进新盒子')
  assert.ok(!liveCalls.some(c => c[0] === 'clearRect'), '不清空（从头补画才会清空）')
  assert.equal(liveCalls.filter(c => c[0] === 'stroke').length, 1, '只补画新增的一段')
  api.up(t(90, 30))
  assert.equal(scratch.width, 0, '抬笔释放暂存画布')
  // 手指的笔：起笔阶段压感链还会整条改写（dirty），重铺只能从头补画，不搬位图
  api.pick('pen')
  calls.length = 0
  api.down(t(10, 50))
  calls.length = 0
  recording = true
  api.move(t(46, 50))
  recording = false
  const penCalls = pick('live')
  assert.ok(penCalls.some(c => c[0] === 'clearRect' && c[3] > 300), '从头补画：先清空新画布')
  assert.ok(!penCalls.some(c => c[0] === 'drawImage'), '不搬位图')
  api.up(t(46, 50))
})

test('页面位置取亚像素精确值：居中在半像素上的页面，墨迹层按「内距 + auto 外边距」摆，不用取整的 offsetLeft', async () => {
  const h = inkHarness({ readAnnotations: async () => ({ version: 1, pages: {} }), writeAnnotations: async () => {} })
  h.api.setup({ ...layout, w: 400, h: 400, cssW: 400, cssH: 400 }) // 400×400 的页面在 100 宽的滚动窗口里（桩）
  await settle()
  // 没有 getComputedStyle（替身环境）：退回 offsetLeft（setup 里设的 18）
  assert.equal(h.api.layerEl().style.left, '18px')
  // 页面比窗口窄、靠 auto 外边距居中在半像素上：offsetLeft 取整成 141，精确值是 140.512
  h.api.canvas().offsetLeft = 141
  h.context.getComputedStyle = el => el === h.api.host()
    ? { paddingLeft: '18px', paddingTop: '18px', paddingRight: '18px', paddingBottom: '18px' }
    : { marginLeft: '122.512px', marginTop: '0px', marginRight: '122.512px', marginBottom: '0px' }
  h.api.place()
  assert.equal(h.api.layerEl().style.left, '140.512px')
  assert.equal(h.api.layerEl().style.top, '18px')
})

/* ---- 双指导航：平移 + 捏合缩放（INK-V2 §6）、静态层视口化（§7） ---- */

const finger = (id, x, y) => ({ pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: y, pressure: 0.5, preventDefault () {} })

// 桩上的画布矩形：跟着滚动走（真实布局里滚动就是这样一个效果）；变换模式的手势
// 期间再套上 CSS 变换——真实浏览器里 getBoundingClientRect 给的是变换后的盒子
function canvasRectOf (api, host) {
  const d = api.layout()
  const n = api.nav()
  const st = api.body.style
  const num = (k) => parseFloat(st.getPropertyValue(k)) || 0
  const zooming = !!n && n.mode === 'transform'
  const r = zooming ? num('--pz-r') || 1 : 1
  const o = zooming && n.anchor ? n.anchor : { x: 0, y: 0 } // 切换的那一瞬间锚点还没写入
  return {
    left: 18 - host.scrollLeft + num('--pz-dx') + (1 - r) * o.x,
    top: 18 - host.scrollTop + num('--pz-dy') + (1 - r) * o.y,
    width: d.cssW * r, height: d.cssH * r
  }
}

// 导航用例的环境。两件事按真实浏览器来：
// ① rAF 排队、手动「过帧」——两指的指针事件在同一帧内逐个派发完才轮到 rAF，
//    捏合判定在帧末做。同步执行的 rAF 会让它退化成逐事件判定（决策 17 之前的
//    语义），用例锁住的就是替身时序而不是真机时序
// ② 滚动位置被钳在滚动范围内——浏览器就是这样，「折算成滚动不出界才免重渲染」
//    与「快照按想要的位置摆」都依赖它
async function navHarness (opts = {}) {
  const zooms = []
  const h = inkHarness({ readAnnotations: async () => ({ version: 1, pages: {} }), writeAnnotations: async () => {} })
  h.context.window.__previewZoomTo = (scale) => { zooms.push(scale); return true }
  h.api.setup(layout) // 100×100：1 页面单位 = 1 设备像素 = 1 CSS 像素，当前比例 1
  await settle()
  const host = h.api.host()
  let sx = 0
  let sy = 0
  const clamp = (v, size, client) => Math.max(0, Math.min(Math.max(0, size - client), v))
  Object.defineProperty(host, 'scrollLeft', { get: () => sx, set: (v) => { sx = clamp(v, host.scrollWidth, host.clientWidth) }, configurable: true })
  Object.defineProperty(host, 'scrollTop', { get: () => sy, set: (v) => { sy = clamp(v, host.scrollHeight, host.clientHeight) }, configurable: true })
  h.api.canvas().getBoundingClientRect = () => canvasRectOf(h.api, host)
  const frames = []
  let seq = 0
  h.context.requestAnimationFrame = (fn) => { frames.push({ id: ++seq, fn }); return seq }
  h.context.cancelAnimationFrame = (id) => { const i = frames.findIndex(f => f.id === id); if (i >= 0) frames.splice(i, 1) }
  const frame = () => { const due = frames.splice(0); for (const f of due) f.fn() }
  if (!opts.blank) {
    // 先画一笔，让页面有墨迹（手势画布要建）。抬笔即提交，不依赖过帧
    h.api.pick('pen')
    h.api.down(finger(1, 10, 10)); h.api.move(finger(1, 60, 60)); h.api.up(finger(1, 60, 60))
    frame() // 活动层排着的帧在这里空转掉（笔画已提交）
    assert.equal(h.api.strokes().length, 1)
  }
  return { api: h.api, zooms, host, context: h.context, frame, timers: h.timers }
}

test('PDF 捏合落定时立即用笔，布局到达后按新页面坐标提交短笔', async () => {
  const { api, frame } = await navHarness({ blank: true })
  api.down(finger(1, 30, 50))
  api.down(finger(2, 70, 50))
  api.move(finger(1, 10, 50))
  api.move(finger(2, 110, 50))
  frame()
  api.move(finger(1, -10, 60))
  api.move(finger(2, 190, 60))
  frame()
  api.up(finger(1, -10, 60))
  api.up(finger(2, 190, 60))
  assert.equal(api.settling(), true)
  const pen = (type, x, t) => ({
    type, pointerType: 'pen', pointerId: 7, button: 0, clientX: x, clientY: 60,
    timeStamp: t, pressure: 0.06, preventDefault () {}
  })
  api.down(pen('pointerdown', 50, 100))
  api.move(pen('pointerrawupdate', 52, 108))
  api.up(pen('pointerup', 54, 116))
  assert.equal(api.strokes().length, 0, '旧页布局不能提交新笔')
  api.fire('solace-ink-layout', { ...layout, w: 150, h: 150, cssW: 150, cssH: 150 })
  assert.equal(api.strokes().length, 1, '落定期间的实体笔手势完整提交')
  assert.equal(api.strokes()[0].pts.length, 9)
  assert.equal(api.settling(), false)
})

test('双指纯平移：直接改滚动（横竖都能走），不进变换模式、不触发重渲染', async () => {
  const { api, zooms, host, frame } = await navHarness()
  host.scrollLeft = 100
  host.scrollTop = 300
  api.down(finger(1, 300, 300))
  api.down(finger(2, 500, 300)) // 第二指落下：进入导航（间距 200）
  frame()
  assert.equal(api.nav().mode, 'pan')
  api.move(finger(1, 310, 280))
  api.move(finger(2, 510, 280)) // 两指同帧同向上移 20、右移 10：间距仍是 200
  frame()
  assert.equal(api.nav().mode, 'pan')
  assert.equal(host.scrollTop, 320) // 内容跟着手指走：上移 20 → 滚动增大 20
  assert.equal(host.scrollLeft, 90)
  assert.ok(!api.body.classList.contains('ink-zooming'))
  api.up(finger(1, 310, 280)) // 任一指抬起即结束
  assert.equal(api.nav(), null)
  assert.equal(api.settling(), false)
  assert.equal(zooms.length, 0)
})

test('双指捏合：帧末切到变换模式；抬指后按比例重渲染，新布局按锚点恢复滚动，首次渲染后撤快照', async () => {
  const { api, zooms, host, frame } = await navHarness()
  host.scrollLeft = 40
  api.down(finger(1, 30, 50))
  api.down(finger(2, 70, 50)) // 间距 40，中点 (50, 50)
  // 平移阶段：两指同帧左移 10，间距不变 → 帧末仍是平移；内容跟着手指走（滚动 40 → 50）
  api.move(finger(1, 20, 50))
  api.move(finger(2, 60, 50))
  frame()
  assert.equal(api.nav().mode, 'pan')
  assert.equal(host.scrollLeft, 50)
  // 同帧张开到间距 100（越过阈值 max(16px, 5%)）且中点右移 20：这一帧先按平移滚了
  // （50 → 30，切换前的滚动保留），帧末才切到变换模式，基线取帧末位置
  api.move(finger(1, 10, 50))
  api.move(finger(2, 110, 50))
  assert.equal(api.nav().mode, 'pan', '帧末之前不切')
  frame()
  assert.equal(api.nav().mode, 'transform')
  assert.equal(api.body.style.getPropertyValue('--pz-r'), '1') // 切换瞬间变换是恒等
  assert.equal(host.scrollLeft, 30)
  // 张到间距 200（×2），中点右移 30、下移 10（vsync 合帧后生效）
  api.move(finger(1, -10, 60))
  api.move(finger(2, 190, 60))
  frame()
  const n = api.nav()
  assert.ok(Math.abs(n.r - 2) < 1e-9)
  assert.ok(Math.abs(n.scale - 2) < 1e-9)
  assert.ok(api.body.classList.contains('ink-zooming'))
  assert.ok(Math.abs(Number(api.body.style.getPropertyValue('--pz-r')) - 2) < 1e-9)
  // 锚点 = 切换时中点相对画布 (60 + 12, 50 − 18) = (72, 32)，页面盒子 (18 − 30, 18) = (−12, 18)：
  // 前缘 = −12 + 30 − 72 = −54，在可滚范围 [−118, 18] 内 → 不约束
  assert.equal(n.dx, 30)
  assert.equal(n.dy, 10)
  assert.equal(api.body.style.getPropertyValue('--pz-dx'), '30px')
  assert.equal(api.body.style.getPropertyValue('--pz-dy'), '10px')
  assert.ok(api.gesture().width > 0, '有墨迹的页建整页手势画布')
  assert.equal(host.scrollTop, 0, '变换模式不再动滚动条')
  // 抬指：提交
  api.up(finger(1, -10, 60))
  assert.equal(api.nav(), null)
  assert.equal(zooms.length, 1) // __previewZoomTo(起始比例 × 倍率)
  assert.ok(Math.abs(zooms[0] - 2) < 1e-9)
  assert.equal(api.settling(), true)
  assert.ok(api.snap(), '快照盖住滚动窗口')
  assert.ok(!api.body.classList.contains('ink-zooming'))
  assert.equal(api.body.style.getPropertyValue('--pz-r'), '')
  assert.equal(api.gesture().width, 0, '手势画布已释放')
  // 新布局到达（×2）：锚点此刻在滚动窗口 (−12 + 72 + 30, 18 + 32 + 10) = (90, 60)；
  // 新布局下 2 × (72, 32) 仍要落在那里 → 滚动 = (18 + 144 − 90, 18 + 64 − 60) = (72, 22)。
  // 手势期间的页面左缘 −12 + 30 − 72 = −54，落定后 18 − 72 = −54：不跳
  api.fire('solace-ink-layout', { ...layout, w: 200, h: 200, cssW: 200, cssH: 200 })
  assert.equal(host.scrollLeft, 72)
  assert.equal(host.scrollTop, 22)
  assert.equal(api.settling(), true, '首次渲染前快照继续盖着')
  assert.equal(api.staticCv().width, 200, '放大后整页仍在预算内：静态层是整页')
  api.fire('solace-page-rendered', { page: 1, ok: true, cssW: 200 })
  assert.equal(api.settling(), false)
  assert.equal(api.snap(), null, '渲染完成即撤快照')
})

test('捏合后比例回到切换时的值：只算平移，折算成滚动、不重渲染', async () => {
  const { api, zooms, host, frame } = await navHarness()
  host.scrollLeft = 20
  host.scrollTop = 30
  api.down(finger(1, 130, 50))
  api.down(finger(2, 170, 50)) // 间距 40
  api.move(finger(1, 100, 50))
  api.move(finger(2, 200, 50)) // 同帧张开到间距 100，中点不动：帧末切到变换模式
  frame()
  assert.equal(api.nav().mode, 'transform')
  api.move(finger(1, 95, 50))
  api.move(finger(2, 245, 50)) // 间距 150（×1.5），中点右移 20
  frame()
  api.move(finger(1, 120, 60))
  api.move(finger(2, 220, 60)) // 间距合回 100（×1），相对切换时右移 20、下移 10
  frame()
  assert.ok(Math.abs(api.nav().r - 1) < 1e-9)
  api.up(finger(1, 120, 60))
  assert.equal(zooms.length, 0)
  assert.equal(api.settling(), false)
  assert.equal(api.snap(), null)
  assert.ok(!api.body.classList.contains('ink-zooming'))
  assert.equal(host.scrollLeft, 0) // 切换时在 20；内容跟着手指右移 20 → 0
  assert.equal(host.scrollTop, 20) // 跟着下移 10 → 滚动减小 10
})

test('捏合判定在帧末：两指逐个到达造成的间距瞬变不算捏合；帧末间距仍变才切换；没等到帧末就抬指不再判', async () => {
  const { api, zooms, host, frame } = await navHarness()
  host.scrollLeft = 200
  api.down(finger(1, 300, 300))
  api.down(finger(2, 600, 300)) // 间距 300，两指横向排开
  // 沿两指连线方向的快速平移：第一指先到（间距瞬时 270，越过阈值 max(16, 15)）……
  api.move(finger(1, 330, 300))
  assert.equal(api.nav().mode, 'pan', '逐事件不判定')
  // ……第二指同帧跟上，间距回到 300
  api.move(finger(2, 630, 300))
  assert.equal(api.nav().mode, 'pan', '帧末之前不切')
  frame()
  assert.equal(api.nav().mode, 'pan', '帧末间距没变：仍是平移，不是捏合')
  assert.equal(host.scrollLeft, 170) // 内容跟着手指右移 30
  assert.ok(!api.body.classList.contains('ink-zooming'))
  // 真捏合：两指同帧张开到 460，帧末间距变了才切；基线取帧末位置
  api.move(finger(1, 250, 300))
  api.move(finger(2, 710, 300))
  assert.equal(api.nav().mode, 'pan', '帧末之前不切')
  frame()
  assert.equal(api.nav().mode, 'transform')
  assert.ok(Math.abs(api.nav().r - 1) < 1e-9, '切换瞬间变换是恒等')
  assert.equal(host.scrollLeft, 170, '切换不动滚动')
  api.up(finger(1, 250, 300)) // 比例没变：折算成滚动，不重渲染
  assert.equal(zooms.length, 0)
  assert.equal(api.nav(), null)
  assert.ok(!api.body.classList.contains('ink-zooming'))
  // 没等到帧末就抬指：平移模式直接结束，排队的检查作废（不切换、不报错）
  host.scrollLeft = 200
  api.down(finger(1, 300, 300))
  api.down(finger(2, 600, 300))
  api.move(finger(1, 0, 300)) // 一指张开 300
  assert.equal(api.nav().mode, 'pan')
  api.up(finger(2, 600, 300))
  assert.equal(api.nav(), null)
  frame()
  assert.ok(!api.body.classList.contains('ink-zooming'))
  assert.equal(zooms.length, 0)
})

test('导航被取消（退出标注）：还原到手势前——摘类、清变量、释放手势画布、滚回原位，不提交缩放', async () => {
  const { api, zooms, host, frame } = await navHarness()
  host.scrollTop = 200
  api.down(finger(1, 30, 50))
  api.down(finger(2, 70, 50))
  api.move(finger(1, 10, 50))
  api.move(finger(2, 110, 50)) // 同帧张开到间距 100
  frame()
  api.move(finger(1, -40, 50))
  api.move(finger(2, 160, 50)) // ×2
  assert.equal(api.nav().mode, 'transform')
  host.scrollTop = 260 // 手势期间任何滚动改动都不算数
  api.fire('solace-ink-exit-request', {}) // 返回键：退出标注
  assert.equal(api.nav(), null)
  assert.equal(api.settling(), false)
  assert.equal(zooms.length, 0)
  assert.ok(!api.body.classList.contains('ink-zooming'))
  assert.equal(api.body.style.getPropertyValue('--pz-r'), '')
  assert.equal(api.gesture().width, 0)
  assert.equal(host.scrollTop, 200)
})

test('手写笔落下：导航立即结束并提交；落定期间不起笔、不进入新的导航', async () => {
  const { api, zooms, frame } = await navHarness()
  api.down(finger(1, 30, 50))
  api.down(finger(2, 70, 50))
  api.move(finger(1, 10, 50))
  api.move(finger(2, 110, 50)) // 同帧张开到间距 100
  frame()
  api.move(finger(1, -40, 50))
  api.move(finger(2, 160, 50)) // ×2
  assert.equal(api.nav().mode, 'transform')
  const pen = { pointerId: 9, pointerType: 'pen', button: 0, clientX: 10, clientY: 10, pressure: 0.5, preventDefault () {} }
  api.down(pen)
  assert.equal(api.nav(), null)
  assert.equal(zooms.length, 1) // 捏合已提交
  assert.equal(api.settling(), true)
  // 落定期间：新的双指不进入导航，落笔也不起
  api.up(pen)
  api.down(finger(3, 100, 100))
  api.down(finger(4, 300, 300))
  assert.equal(api.nav(), null)
  assert.equal(api.stroke(), null)
})

test('缩放钩子缺席：按取消处理（撤快照、滚回手势前）', async () => {
  const { api, host, frame } = await navHarness()
  api.window().__previewZoomTo = undefined
  host.scrollTop = 200
  api.down(finger(1, 30, 50))
  api.down(finger(2, 70, 50))
  api.move(finger(1, 10, 50))
  api.move(finger(2, 110, 50)) // 同帧张开到间距 100
  frame()
  api.move(finger(1, -40, 50))
  api.move(finger(2, 160, 50)) // ×2
  api.up(finger(1, -40, 50))
  assert.equal(api.settling(), false)
  assert.equal(api.snap(), null)
  assert.ok(!api.body.classList.contains('ink-zooming'))
  assert.equal(host.scrollTop, 200)
})

test('静态层视口化：放大后只画可见区域加余量；滚动进到余量内半区时帧末重铺区域', async () => {
  const { api, host, frame } = await navHarness()
  // 放大到整页 6000×8000（4800 万像素，远超 1000 万预算）
  api.turn({ ...layout, w: 6000, h: 8000, cssW: 6000, cssH: 8000, baseW: 600, baseH: 800 })
  api.relayout()
  let r = api.region()
  // 可见区域在页面局部 −18..82（页面左上有 18 的内距），裁到页边 0..82，四周余量 25 → 0..107
  assert.deepEqual([r.x, r.y, r.w, r.h], [0, 0, 107, 107])
  assert.equal(api.staticCv().width, 107)
  // 滚到离区域下缘不足一半余量：帧末重铺（区域随新的可见区域下移）
  host.scrollTop = 30
  api.scrolled()
  assert.deepEqual([api.region().y, api.region().h], [0, 107], '帧末之前不重铺')
  frame()
  r = api.region()
  assert.deepEqual([r.x, r.y, r.w, r.h], [0, 0, 107, 137]) // 可见 12..112，余量 25 → 0..137
  assert.equal(api.staticCv().height, 137)
})

// 视口化的静态层（整页 6000×8000，超预算）停在滚动 (300, 500)：可见区域在页面局部
// 282..382 × 482..582，区域 = 可见区域 + 四周 25 的余量 = (257, 457) 起 150×150
const BIG = { ...layout, w: 6000, h: 8000, cssW: 6000, cssH: 8000, baseW: 600, baseH: 800 }
const layerBox = (api) => [api.layerEl().style.left, api.layerEl().style.top, api.layerEl().style.width, api.layerEl().style.height]
const WINDOWED_BOX = ['275px', '475px', '150px', '150px']
const WHOLE_PAGE_BOX = ['18px', '18px', '6000px', '8000px']
async function windowedHarness () {
  const h = await navHarness()
  h.api.turn(BIG)
  h.host.scrollLeft = 300
  h.host.scrollTop = 500
  h.api.relayout()
  assert.deepEqual([h.api.region().x, h.api.region().y], [257, 457])
  assert.deepEqual(layerBox(h.api), WINDOWED_BOX)
  // 记录静态画布上的调用。桩里的 getStroke 给空轮廓、画不出笔画，所以「补画过」
  // 以整幅重画的清空动作为准（redrawStatic 先清后画）
  const calls = []
  h.api.staticCv().getContext = () => new Proxy({}, { get: (_, name) => (...args) => { calls.push(name) } })
  return { ...h, calls, repainted: () => calls.includes('clearRect') }
}

// 两指同帧张开（间距 40 → 60），帧末切到变换模式
function enterTransform (api, frame, second = finger(2, 110, 60)) {
  api.down(finger(1, 60, 60))
  api.down(finger(2, 100, 60)) // 间距 40
  api.move(finger(1, 50, 60))
  api.move(second)
  frame()
  assert.equal(api.nav().mode, 'transform')
}

test('视口化的静态层：平移途中带一次捏合又合回——收尾时换了区域，必须补画（否则整层空白）', async () => {
  const { api, host, frame, calls, repainted } = await windowedHarness()
  api.down(finger(1, 60, 60))
  api.down(finger(2, 100, 60)) // 间距 40
  // 平移阶段：两指同帧左上移 (200, 300) → 滚动到 (500, 800)，间距不变
  api.move(finger(1, -140, -240))
  api.move(finger(2, -100, -240))
  frame()
  assert.equal(api.nav().mode, 'pan')
  assert.deepEqual([host.scrollLeft, host.scrollTop], [500, 800])
  // 同帧张开到间距 60：切到变换模式（图层盒子被撑成整页）
  api.move(finger(1, -150, -240))
  api.move(finger(2, -90, -240))
  frame()
  assert.equal(api.nav().mode, 'transform')
  assert.deepEqual(layerBox(api), WHOLE_PAGE_BOX)
  calls.length = 0
  api.up(finger(1, -150, -240)) // 比例没变：折算成滚动，不重渲染
  assert.equal(api.settling(), false)
  assert.deepEqual([host.scrollLeft, host.scrollTop], [500, 800])
  // 可见区域挪到了 482..582 × 782..882，区域跟着换：画布被重设过（位图清空），必须补画
  assert.deepEqual([api.region().x, api.region().y], [457, 757])
  assert.deepEqual(layerBox(api), ['475px', '775px', '150px', '150px'], '图层盒子回到区域盒子')
  assert.ok(repainted(), '收尾补画静态层')
})

test('视口化的静态层：导航被取消——区域没换，图层盒子也要摆回区域盒子', async () => {
  const { api, host, frame, repainted } = await windowedHarness()
  enterTransform(api, frame)
  assert.deepEqual(layerBox(api), WHOLE_PAGE_BOX, '手势期间盒子是整页')
  api.fire('solace-ink-exit-request', {}) // 返回键：取消
  assert.equal(api.nav(), null)
  assert.deepEqual(layerBox(api), WINDOWED_BOX)
  assert.deepEqual([host.scrollLeft, host.scrollTop], [300, 500])
  assert.equal(api.staticCv().style.visibility, '')
  assert.ok(repainted(), '收尾补画，静态层可见且带着墨迹')
})

test('变换手势进行中来了新布局（在途渲染这时才开始、旋转）：只记下，不碰图层；收尾时按最新布局铺', async () => {
  const { api, host, frame, calls, repainted } = await windowedHarness()
  enterTransform(api, frame)
  api.move(finger(1, -40, 60))
  api.move(finger(2, 200, 60)) // ×3：画布此刻带着手势变换
  calls.length = 0
  api.fire('solace-ink-layout', { ...BIG, w: 3000, h: 4000, cssW: 3000, cssH: 4000 })
  assert.deepEqual(layerBox(api), WHOLE_PAGE_BOX, '手势期间图层盒子不动（按变换后的画布矩形算出来的区域是错的）')
  assert.equal(calls.length, 0, '不白画')
  assert.equal(api.layout().cssW, 3000, '新布局已记下')
  api.up(finger(1, -40, 60)) // 比例没变 → 折算成滚动；收尾按最新布局铺
  assert.deepEqual(layerBox(api), WINDOWED_BOX)
  assert.ok(repainted(), '收尾补画')
})

test('布局事件落在沉浸过渡窗口里：画布盒子还在变，按它算的区域不作数——盒子稳定后按终态重铺', async () => {
  const { api, host, timers, calls } = await windowedHarness()
  // 进/出沉浸后的 900ms 里画布尺寸走 CSS 过渡：布局事件那一刻读到的是旧盒子
  let transitional = true
  api.canvas().getBoundingClientRect = () => (transitional ? { left: 326, top: 72, width: 459, height: 594 } : canvasRectOf(api, host))
  calls.length = 0
  api.fire('solace-ink-layout', { ...BIG })
  assert.deepEqual([api.region().x, api.region().w], [0, 25], '过渡中的盒子把区域算成了窄条')
  transitional = false // 过渡结束：画布到了终态位置
  for (const fn of [...timers.values()]) fn() // 400ms 后的复查
  assert.deepEqual([api.region().x, api.region().y], [257, 457], '稳定后按终态盒子重算区域')
  assert.deepEqual(layerBox(api), WINDOWED_BOX)
  assert.equal(calls.filter((c) => c === 'clearRect').length, 2, '布局时画一遍，稳定后重铺一遍')
})

test('画布盒子没变过的布局不重铺：400ms 后的复查是空操作', async () => {
  const { api, timers, calls } = await windowedHarness()
  calls.length = 0
  api.fire('solace-ink-layout', { ...BIG })
  assert.equal(calls.filter((c) => c === 'clearRect').length, 1)
  for (const fn of [...timers.values()]) fn()
  assert.equal(calls.filter((c) => c === 'clearRect').length, 1)
})

test('布局事件落在沉浸过渡窗口里：跟随循环不退场，墨迹层继续贴着过渡中的画布走', async () => {
  const { api, frame } = await navHarness()
  let rect = { left: 18, top: 18, width: 100, height: 100 }
  api.canvas().getBoundingClientRect = () => rect
  api.fire('solace-preview-follow', {}) // immersive.js 的过渡跟随脉冲：ink.js 起一段逐帧跟随（700ms 窗口）
  api.fire('solace-ink-layout', { ...layout })
  assert.equal(api.layerEl().style.top, '18px')
  rect = { left: 18, top: 0, width: 100, height: 100 } // 内距过渡中：画布上移 18
  frame()
  frame()
  assert.equal(api.layerEl().style.top, '0px', '跟随循环还在：图层贴着画布')
})

test('平移约束：缩到比滚动窗口窄时，页面按落定后的摆法（横纵均居中对齐 margin:auto）走，落定后位置不变', async () => {
  const { api, zooms, host, frame } = await navHarness()
  host.scrollWidth = 136 // 桩的滚动范围跟着布局走：100×100 的页面 + 两侧内距
  host.scrollHeight = 136
  api.down(finger(1, 30, 50))
  api.down(finger(2, 70, 50)) // 间距 40，中点 (50, 50)
  api.move(finger(1, 40, 50))
  api.move(finger(2, 60, 50)) // 同帧合拢到间距 20
  frame()
  assert.equal(api.nav().mode, 'transform') // 锚点 = 中点相对画布 (32, 32)
  // 合到一半（×0.5），中点想往右下走 (30, 20)：页面比窗口的可用区（100 − 2×18）窄了，
  // 落定后横纵均靠 margin:auto 居中——手势期间就按那个位置摆
  api.move(finger(1, 75, 70))
  api.move(finger(2, 85, 70))
  frame()
  const n = api.nav()
  assert.ok(Math.abs(n.r - 0.5) < 1e-9)
  assert.ok(Math.abs(n.dx + 9) < 1e-9) // 想走 +30，被约束到 −9：页面左缘 = 18 + (64 − 50) / 2 = 25
  assert.ok(Math.abs(n.dy + 9) < 1e-9) // 想走 +20，被约束到 −9：页面上缘 = 18 + (64 − 50) / 2 = 25
  const edgeDuring = [18 + n.dx + (1 - n.r) * 32, 18 + n.dy + (1 - n.r) * 32]
  api.up(finger(1, 75, 70))
  assert.ok(Math.abs(zooms[0] - 0.5) < 1e-9)
  // 新布局（50×50）装进窗口：滚动被钳到 0，页面横纵均居中在 25
  host.scrollWidth = 86
  host.scrollHeight = 86
  api.canvas().offsetLeft = 25
  api.canvas().offsetTop = 25
  api.fire('solace-ink-layout', { ...layout, w: 50, h: 50, cssW: 50, cssH: 50 })
  assert.deepEqual([host.scrollLeft, host.scrollTop], [0, 0])
  assert.deepEqual([25 - host.scrollLeft, 25 - host.scrollTop], edgeDuring, '落定不跳：页面左上角与手势中重合')
})

test('页面居中在半像素上：合回基线后图层按精确位置摆；放大到上限落定，页面位置与手势中一致（不跳）', async () => {
  const { api, zooms, host, frame, context } = await navHarness()
  // 1001×301 的滚动窗口（内距 18）：400×400 的页面横向靠 auto 外边距居中在
  // 18 + (965 − 400) / 2 = 300.5（offsetLeft 把它取整成 301），纵向高出窗口、可滚 135
  api.turn({ ...layout, w: 400, h: 400, cssW: 400, cssH: 400 })
  host.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1001, height: 301 })
  host.clientWidth = 1001
  host.clientHeight = 301
  const pageLeft = () => 18 + Math.max(0, (965 - api.layout().cssW) / 2) // 溢出时 auto 外边距为 0
  context.getComputedStyle = (el) => el !== host
    ? { marginLeft: (pageLeft() - 18) + 'px', marginTop: '0px', marginRight: '0px', marginBottom: '0px' }
    : { paddingLeft: '18px', paddingTop: '18px', paddingRight: '18px', paddingBottom: '18px' }
  api.canvas().offsetLeft = 301 // 浏览器给的取整值，不该被用到
  api.canvas().getBoundingClientRect = () => ({ left: pageLeft() - host.scrollLeft, top: 18 - host.scrollTop, width: api.layout().cssW, height: api.layout().cssH })
  host.scrollWidth = 1001 // 横向装得下（scrollWidth 不小于 clientWidth）
  host.scrollHeight = 436 // 纵向：页面 + 两侧内距
  // 合回基线：折算成滚动，收尾时图层盒子按精确位置摆回
  api.down(finger(1, 400, 150))
  api.down(finger(2, 440, 150)) // 间距 40
  api.move(finger(1, 390, 150))
  api.move(finger(2, 450, 150)) // 同帧张开到间距 60，中点 (420, 150)
  frame()
  api.move(finger(1, 390, 140))
  api.move(finger(2, 450, 140)) // 间距不变，中点上移 10
  api.up(finger(1, 390, 140))
  api.up(finger(2, 450, 140))
  assert.equal(zooms.length, 0)
  assert.deepEqual([host.scrollLeft, host.scrollTop], [0, 10])
  assert.equal(api.layerEl().style.left, '300.5px')
  // 放大到上限（400% × 1.5 = 600%）：落定。锚点 = 切换时中点相对画布 (420 − 300.5, 150 − 8) = (119.5, 142)
  api.down(finger(1, 400, 150))
  api.down(finger(2, 440, 150))
  api.move(finger(1, 390, 150))
  api.move(finger(2, 450, 150)) // 同帧张开到间距 60
  frame()
  api.move(finger(1, 375, 140))
  api.move(finger(2, 465, 140)) // 间距 90（×1.5），中点上移 10
  frame()
  const n = api.nav()
  // 横向：放大后仍装得进可用区，按落定后的居中位置摆（页面左缘 = 18 + (965 − 600) / 2 = 200.5）；纵向跟手
  assert.ok(Math.abs(n.dx + 40.25) < 1e-9)
  assert.equal(n.dy, -10)
  const edgeDuring = [300.5 + n.dx + (1 - n.r) * 119.5, 8 + n.dy + (1 - n.r) * 142]
  api.up(finger(1, 375, 140))
  assert.equal(zooms[0], 6) // 绝对比例 600%
  host.scrollWidth = 636
  host.scrollHeight = 636
  api.fire('solace-ink-layout', { ...layout, w: 600, h: 600, cssW: 600, cssH: 600 })
  // 1.5 × 锚点仍落在手势结束时的位置 (379.75, 140) → 滚动 = (0, 18 + 213 − 140) = (0, 91)
  assert.deepEqual([host.scrollLeft, host.scrollTop], [0, 91])
  assert.deepEqual([pageLeft() - host.scrollLeft, 18 - host.scrollTop], edgeDuring, '落定不跳')
  assert.equal(api.snap().style.top, '91px', '快照按想要的滚动位置摆')
})

test('落定期间翻了页：旧页的帧不按锚点恢复滚动、也不算渲染完成；目标页渲染完成才撤快照', async () => {
  const { api, host, frame } = await navHarness()
  enterTransform(api, frame)
  api.move(finger(1, -40, 60))
  api.move(finger(2, 200, 60)) // ×3
  api.up(finger(1, -40, 60))
  assert.equal(api.settling(), true)
  const snap = api.snap()
  // 抬指后 0.5 秒内点了下一页：页码指示同步更新为目标页，翻页链路把滚动归零
  api.jump().value = '2'
  host.scrollTop = 0
  // 时序一：缩放那一帧（旧页）的渲染先完成。页码对得上，但用户已经翻走了
  api.fire('solace-ink-layout', { ...layout, w: 300, h: 300, cssW: 300, cssH: 300 })
  assert.deepEqual([host.scrollLeft, host.scrollTop], [0, 0], '旧页的帧不按锚点恢复滚动')
  api.fire('solace-page-rendered', { page: 1, ok: true, cssW: 300 })
  assert.equal(api.settling(), true, '旧页的帧不算渲染完成：快照继续盖着')
  assert.equal(api.snap(), snap)
  // 时序二：目标页的帧到了，渲染完成即撤
  api.fire('solace-ink-layout', { ...layout, page: 2, w: 300, h: 300, cssW: 300, cssH: 300 })
  assert.deepEqual([host.scrollLeft, host.scrollTop], [0, 0], '不拿旧页的锚点盖掉新页的滚动位置')
  api.fire('solace-page-rendered', { page: 2, ok: true, cssW: 300 })
  assert.equal(api.settling(), false)
  assert.equal(api.snap(), null)
})

test('落定后新布局迟迟不到：1.5 秒超时也撤快照，不留永久遮罩；关闭预览时同样立即撤', async () => {
  let h = await navHarness()
  enterTransform(h.api, h.frame)
  h.api.move(finger(1, -40, 60))
  h.api.move(finger(2, 200, 60)) // ×3
  h.api.up(finger(1, -40, 60))
  const snap = h.api.snap()
  assert.ok(snap, '快照盖住滚动窗口')
  for (const fn of [...h.timers.values()]) fn() // 定时器到点
  assert.equal(h.api.settling(), false)
  assert.equal(h.api.snap(), null)
  assert.ok(snap.classList.contains('ink-snap-out'), '淡出后才移除')
  h = await navHarness()
  enterTransform(h.api, h.frame)
  h.api.move(finger(1, -40, 60))
  h.api.move(finger(2, 200, 60))
  h.api.up(finger(1, -40, 60))
  assert.ok(h.api.snap())
  h.api.fire('solace-ink-close', {})
  assert.equal(h.api.settling(), false)
  assert.equal(h.api.snap(), null, '快照不残留到下一本')
})

test('手写笔在屏期间触摸不进入导航（防手掌误触）；没有笔迹的页不建手势画布', async () => {
  const { api, frame } = await navHarness()
  const pen = { pointerId: 9, pointerType: 'pen', button: 0, clientX: 10, clientY: 10, pressure: 0.5, preventDefault () {} }
  api.down(pen) // 笔尖在屏：本会话后续的触摸一律忽略
  api.down(finger(1, 30, 50))
  api.down(finger(2, 70, 50))
  api.move(finger(1, 10, 50))
  api.move(finger(2, 110, 50))
  frame()
  assert.equal(api.nav(), null)
  api.up(pen) // 抬笔后恢复
  api.up(finger(1, 10, 50))
  api.up(finger(2, 110, 50))
  const blank = await navHarness({ blank: true })
  enterTransform(blank.api, blank.frame)
  assert.ok(!blank.api.gesture().width, '没有笔迹的页不建手势画布')
})

/* ---- 橡皮局部擦拭（矢量切割，拍板 2026-10-07） ---- */

// 页 1 放一条横线（x=0..150 步进 10，y=50，16 点）与一条不受影响的竖线（x=50, y=10..30）。
// 橡皮默认 14 + 笔宽 1 = 有效半径 15：一刀圆心在线上恰抹掉相邻 3 点
const lineStroke = { tool: 'pen', color: '#000000', width: 2, pressure: 0, pts: Array.from({ length: 16 }, (_, i) => [i * 10, 50]).flat() }
const crossStroke = { tool: 'pen', color: '#111111', width: 2, pressure: 0, pts: [50, 10, 50, 20, 50, 30] }
async function eraseStore () {
  const fs = createMemFs()
  const annotations = createAnnotations({ fs })
  await annotations.write(ID, { version: 1, pages: { 1: { w: 100, h: 100, strokes: [lineStroke, crossStroke] } } })
  return { fs, annotations }
}
const eraserEv = (x, y) => ({ pointerId: 2, pointerType: 'touch', button: 0, clientX: x, clientY: y, preventDefault () {} })

test('橡皮局部擦拭：中段切割成两段、邻笔不受影响、一次手势一条撤销、落盘段数正确', async () => {
  const { annotations } = await eraseStore()
  const { api } = inkHarness({
    readAnnotations: id => annotations.read(id),
    writeAnnotations: (...a) => annotations.write(...a)
  })
  api.setup(layout)
  await settle()
  api.pick('eraser')
  api.down(eraserEv(80, 50)) // 一刀抹掉 x=70/80/90
  api.move(eraserEv(80, 50))
  api.up(eraserEv(80, 50))
  const strokes = api.strokes()
  assert.equal(strokes.length, 3) // 横线切两段 + 竖线原样
  assert.deepEqual(strokes[0].pts, Array.from({ length: 7 }, (_, i) => [i * 10, 50]).flat())      // 0..60
  assert.deepEqual(strokes[1].pts, Array.from({ length: 6 }, (_, i) => [(i + 10) * 10, 50]).flat()) // 100..150
  assert.deepEqual(strokes[2].pts, crossStroke.pts)
  assert.equal(api.stack()[0], 1); assert.equal(api.stack()[1], 0)
  await api.flushSave()
  assert.equal((await annotations.read(ID)).pages[1].strokes.length, 3)
})

test('切割可撤销复原整笔、可重做恢复切割（modify op 引用定位）', async () => {
  const { annotations } = await eraseStore()
  const { api } = inkHarness({
    readAnnotations: id => annotations.read(id),
    writeAnnotations: (...a) => annotations.write(...a)
  })
  api.setup(layout)
  await settle()
  api.pick('eraser')
  api.down(eraserEv(80, 50))
  api.up(eraserEv(80, 50))
  assert.equal(api.strokes().length, 3)
  api.undo()
  const strokes = api.strokes()
  assert.equal(strokes.length, 2)
  assert.deepEqual(strokes[0].pts, lineStroke.pts) // 整笔按原采样复原
  assert.deepEqual(strokes[1].pts, crossStroke.pts)
  api.redo()
  assert.equal(api.strokes().length, 3)
})

test('一次手势多刀只记一条撤销；逐刀撤销回到上一刀结果', async () => {
  const { annotations } = await eraseStore()
  const { api } = inkHarness({
    readAnnotations: id => annotations.read(id),
    writeAnnotations: (...a) => annotations.write(...a)
  })
  api.setup(layout)
  await settle()
  api.pick('eraser')
  api.down(eraserEv(80, 50))  // 第一刀：横线 → 两段（0..60 / 100..150）
  api.move(eraserEv(30, 50))  // 第二刀切左段中部（抹 20/30/40）→ 左段再分两段（同一手势）
  api.up(eraserEv(30, 50))
  assert.equal(api.strokes().length, 4) // 横线三段 + 竖线
  assert.equal(api.stack()[0], 1); assert.equal(api.stack()[1], 0)
  api.undo()
  assert.equal(api.strokes().length, 2) // 整笔复原（一条撤销回到手势前）
})

test('擦除手势中途翻页：已切割保持并补齐记录，新页不再受擦', async () => {
  const { annotations } = await eraseStore()
  const { api } = inkHarness({
    readAnnotations: id => annotations.read(id),
    writeAnnotations: (...a) => annotations.write(...a)
  })
  api.setup(layout)
  await settle()
  api.pick('eraser')
  api.down(eraserEv(80, 50)) // 切了一刀
  api.turn({ ...layout, page: 2 })
  api.move(eraserEv(80, 50)) // 中途翻页：手势中止，已切保持
  api.up(eraserEv(80, 50))
  assert.equal(api.strokes(1).length, 3)
  assert.ok(!api.strokes(2).length)
  assert.equal(api.stack()[0], 1); assert.equal(api.stack()[1], 0) // 补齐一条记录
})

for (const kind of ['mobile', 'link']) {
  function editorHarness (solace) {
    const expose = kind === 'mobile'
      ? '({save:saveEditor,close:requestEditorClose,open(){window.currentPreviewId="doc";window.openNoteEditor("doc","note.md","书","原正文")}})'
      : '({save:saveEditor,close:requestEditorClose,open(){ensureEditor();edCtx={mode:"edit",flow:"edit",docId:"doc",file:"note.md",excerpts:[],degraded:false};edDirty=true;edDlg.querySelector("#linkRecordText").value="原正文";edDlg.showModal()}})'
    const harness = uiHarness(kind, expose, solace)
    harness.api.open()
    return { ...harness,
      dlg: harness.element(kind === 'mobile' ? 'noteEditorDialog' : 'linkRecordDialog'),
      text: harness.element(kind === 'mobile' ? 'noteEditorText' : 'linkRecordText')
    }
  }

  test(`${kind} 编辑器保存等待时冻结输入，拦截关闭及重复保存`, async () => {
    const gate = deferred()
    let writes = 0, saved
    const { api, dlg, text } = editorHarness({
      writeNote: async (_id, _file, content) => { writes++; saved = content; await gate.promise },
      setNoteLinkEntry: async () => {}, readNoteLinks: async () => ({ version: 1, records: {} })
    })
    const saving = api.save()
    await settle()
    assert.equal(text.disabled, true)
    text.input('保存期间继续输入')
    assert.equal(text.value, '原正文')
    await api.close()
    assert.equal(dlg.open, true)
    for (const type of ['solace-close-request', 'cancel']) {
      const event = new uiEvent(type)
      assert.equal(dlg.dispatchEvent(event), false)
      assert.equal(dlg.open, true)
    }
    await api.save()
    assert.equal(writes, 1)
    gate.resolve()
    await saving
    assert.equal(saved, '原正文')
    assert.equal(dlg.open, false)
    assert.equal(text.disabled, false)
  })

  test(`${kind} 编辑器写失败保留文本并恢复编辑，可再次保存`, async () => {
    let fail = true, saved
    const { api, dlg, text } = editorHarness({
      writeNote: async (_id, _file, content) => { if (fail) throw new Error('EIO'); saved = content },
      setNoteLinkEntry: async () => {}, readNoteLinks: async () => ({ version: 1, records: {} })
    })
    await api.save()
    assert.equal(dlg.open, true)
    assert.equal(text.disabled, false)
    text.input('重试新正文')
    fail = false
    await api.save()
    assert.equal(saved, '重试新正文')
    assert.equal(dlg.open, false)
  })
}

class uiEvent {
  constructor (type) { this.type = type; this.defaultPrevented = false }
  preventDefault () { this.defaultPrevented = true }
}

/* ===== 摘录记录查看器 + 追加会话（§6.7）===== */

// 追加/查看 harness：直接驱动 link.js 的会话状态（lastLayout/appendTarget/
// selections），绕开选词手势——手势链已有真机验证，这里测数据与流程面
function linkFlowHarness (solace, toasts = []) {
  const harness = uiHarness('link', `({
    setup(d, file) {
      lastLayout = d
      appendTarget = file || null
      window.linkSelecting = true
      ensureTray(); tray.hidden = false
    },
    select(list) { selections = list; trayUpdate() },
    run() { return commitAppend() },
    open(file) { return openViewer(lastLayout.docId, file) },
    state() { return { appendTarget, selecting: window.linkSelecting, saving: appendSaving } }
  })`, solace)
  harness.context.window.toast = (m) => toasts.push(m)
  return harness
}

const OLD = { page: 2, text: '旧句一', hint: { item: 3, char: 0 } }

test('追加会话併入：查重合并 excerpts、重建 md 头、退出选词并重开查看器', async () => {
  const toasts = []
  const a = { page: 3, text: '新句甲', hint: { item: 5, char: 2 } }
  const b = { page: 4, text: '新句乙', hint: { item: 7, char: 1 } }
  let entry = null, wrote = null
  const { api, element } = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: { 'r.md': { excerpts: [OLD] } } }),
    readNote: async () => generateRecordMd([OLD], '原有批注'),
    writeNote: async (_id, _file, text) => { wrote = text },
    setNoteLinkEntry: async (_id, _file, e) => { entry = e }
  }, toasts)
  api.setup({ docId: 'doc', page: 1 }, 'r.md')
  api.select([a, b])
  await api.run()
  await settle()
  assert.equal(entry.excerpts.length, 3)
  assert.equal(entry.excerpts[1].page, a.page)
  assert.equal(entry.excerpts[1].text, a.text)
  assert.equal(entry.excerpts[1].hint.item, a.hint.item)
  assert.equal(entry.excerpts[2].text, b.text)
  assert.equal(wrote, generateRecordMd([OLD, a, b], '原有批注'))
  const st = api.state()
  assert.equal(st.appendTarget, null) // 会话结束
  assert.equal(st.selecting, false)
  assert.equal(element('linkViewDialog').open, true) // 併入后重开查看器
  assert.ok(toasts.some(t => t.includes('已追加 2 处')))
})

test('追加查重：相同选区（页+文字+起点）跳过；全重复不写盘且留在选词', async () => {
  const dup = { page: 2, text: '旧句一', hint: { item: 3, char: 0 } }
  const novo = { page: 9, text: '全新句', hint: { item: 1, char: 0 } }
  let wrote = 0, entry = null
  const { api } = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: { 'r.md': { excerpts: [OLD] } } }),
    readNote: async () => generateRecordMd([OLD], ''),
    writeNote: async () => { wrote++ },
    setNoteLinkEntry: async (_id, _file, e) => { entry = e }
  })
  api.setup({ docId: 'doc', page: 1 }, 'r.md')
  api.select([dup, novo])
  await api.run()
  assert.equal(entry.excerpts.length, 2) // 旧 + 仅新句（dup 跳过）
  assert.equal(wrote, 1)

  const toasts2 = []
  let wrote2 = 0, entry2 = null
  const h2 = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: { 'r.md': { excerpts: [OLD] } } }),
    readNote: async () => generateRecordMd([OLD], ''),
    writeNote: async () => { wrote2++ },
    setNoteLinkEntry: async (_id, _file, e) => { entry2 = e }
  }, toasts2)
  h2.api.setup({ docId: 'doc', page: 1 }, 'r.md')
  h2.api.select([dup])
  await h2.api.run()
  assert.equal(wrote2, 0)
  assert.equal(entry2, null)
  assert.equal(h2.api.state().appendTarget, 'r.md') // 留在选词可换选
  assert.ok(toasts2.some(t => t.includes('均已在该记录中')))
})

test('降级追加：md 被外部改过则原样不动，仅写侧车（新旧合并）', async () => {
  const novo = { page: 8, text: '降级新句', hint: { item: 2, char: 0 } }
  let wrote = 0, entry = null
  const { api } = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: { 'r.md': { excerpts: [OLD] } } }),
    readNote: async () => '# 被桌面手改的全文',
    writeNote: async () => { wrote++ },
    setNoteLinkEntry: async (_id, _file, e) => { entry = e }
  })
  api.setup({ docId: 'doc', page: 1 }, 'r.md')
  api.select([novo])
  await api.run()
  assert.equal(wrote, 0) // md 不重写
  assert.equal(entry.excerpts.length, 2) // 侧车仍合并
  assert.equal(entry.excerpts[1].text, novo.text)
  assert.equal(entry.excerpts[1].hint.item, novo.hint.item)
})

test('追加目标记录消失：不写盘、toast 说明并退出会话', async () => {
  const toasts = []
  let wrote = 0, entry = null
  const { api } = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: {} }),
    readNote: async () => '',
    writeNote: async () => { wrote++ },
    setNoteLinkEntry: async (_id, _file, e) => { entry = e }
  }, toasts)
  api.setup({ docId: 'doc', page: 1 }, 'r.md')
  api.select([{ page: 1, text: '句', hint: { item: 0, char: 0 } }])
  await api.run()
  assert.equal(wrote, 0)
  assert.equal(entry, null)
  assert.equal(api.state().appendTarget, null)
  assert.ok(toasts.some(t => t.includes('记录已不存在')))
})

test('追加保存等待期间托盘冻结；写失败留在选词，重试幂等成功', async () => {
  const gate = deferred()
  const toasts = []
  const novo = { page: 6, text: '失败重试句', hint: { item: 4, char: 0 } }
  let fail = true, entry = null
  const { api, element } = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: { 'r.md': { excerpts: [OLD] } } }),
    readNote: async () => generateRecordMd([OLD], ''),
    writeNote: async () => { if (fail) throw new Error('EIO'); await gate.promise },
    setNoteLinkEntry: async (_id, _file, e) => { entry = e }
  }, toasts)
  api.setup({ docId: 'doc', page: 1 }, 'r.md')
  api.select([novo])
  await api.run() // 首次：写失败
  assert.ok(toasts.some(t => t.includes('追加失败')))
  assert.equal(api.state().appendTarget, 'r.md') // 留在选词
  assert.equal(element('btnLinkDone').disabled, false) // 按钮已恢复（可重试）
  fail = false
  const ran = api.run() // 重试：writeNote 挂在 gate 上 → 冻结窗口打开
  await settle()
  assert.equal(element('btnLinkDone').disabled, true)
  assert.equal(element('btnLinkCancel').disabled, true)
  gate.resolve()
  await ran
  assert.equal(entry.excerpts.length, 2) // 重试合并成功
  assert.equal(api.state().appendTarget, null)
})

test('查看器：填标题/只读 chips/正文；降级显示提示与原文', async () => {
  const ex = [{ page: 3, text: '查看句一' }, { page: 5, text: '查看句二' }]
  const { api, element } = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: { 'v.md': { excerpts: ex } } }),
    readNote: async () => generateRecordMd(ex, '查看正文')
  })
  api.setup({ docId: 'doc', page: 1 })
  await api.open('v.md')
  assert.equal(element('linkViewDialog').open, true)
  assert.ok(element('linkViewTitle').textContent.includes('v'))
  assert.equal(element('linkViewBody').textContent, '查看正文')
  assert.ok(element('linkViewChips').innerHTML.includes('第 3 页'))
  assert.ok(element('linkViewChips').innerHTML.includes('查看句二'))

  const h2 = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: { 'v.md': { excerpts: ex } } }),
    readNote: async () => '# 手改过的全文'
  })
  h2.api.setup({ docId: 'doc', page: 1 })
  await h2.api.open('v.md')
  assert.equal(h2.element('linkViewBody').textContent, '# 手改过的全文')
  assert.ok(h2.element('linkViewChips').innerHTML.includes('已被外部修改'))
})

test('查看器打开期间记录被删（cache 刷新后无条目）：toast 不开窗', async () => {
  const toasts = []
  const { api, element } = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: {} }),
    readNote: async () => ''
  }, toasts)
  api.setup({ docId: 'doc', page: 1 })
  await api.open('gone.md')
  assert.equal(element('linkViewDialog').open, false)
  assert.ok(toasts.some(t => t.includes('记录已不存在')))
})

test('查看器删除：确认后 trashNote + 关窗 + toast（§6.7 生命线）', async () => {
  const ex = [{ page: 3, text: '待删句' }]
  const toasts = []
  let trashed = null
  const { api, element } = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: { 'r.md': { excerpts: ex } } }),
    readNote: async () => generateRecordMd(ex, '正文'),
    trashNote: async (id, file) => { trashed = { id, file } }
  }, toasts)
  api.setup({ docId: 'doc', page: 1 })
  await api.open('r.md')
  assert.equal(element('linkViewDialog').open, true)
  element('btnLinkViewDelete').dispatchEvent({ type: 'click' })
  await settle()
  assert.deepEqual(trashed, { id: 'doc', file: 'r.md' })
  assert.equal(element('linkViewDialog').open, false)
  assert.ok(toasts.some(t => t.includes('记录已删除')))
})

test('查看器删除：确认框取消则不动数据、查看器留在原地', async () => {
  const ex = [{ page: 3, text: '保留句' }]
  const { api, element, context } = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: { 'r.md': { excerpts: ex } } }),
    readNote: async () => generateRecordMd(ex, '正文'),
    trashNote: async () => { throw new Error('不应被调用') }
  })
  context.askConfirm = async () => null // 用户取消确认
  api.setup({ docId: 'doc', page: 1 })
  await api.open('r.md')
  element('btnLinkViewDelete').dispatchEvent({ type: 'click' })
  await settle()
  assert.equal(element('linkViewDialog').open, true)
  assert.equal(element('btnLinkViewDelete').disabled, false)
})

/* ---- 第四轮全量审查修复回归 ---- */

test('预览关闭统一收口追加会话：appendTarget 作废、选词退出（§6.7 审查 Spec-1）', async () => {
  const { api, context } = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: {} }),
    readNote: async () => '> 【摘录】第 1 页\n> 原文\n\n正文',
    writeNote: async () => {}
  })
  api.setup(layout, 'r.md')
  await settle()
  assert.equal(api.state().appendTarget, 'r.md')
  assert.equal(api.state().selecting, true)
  context.window.dispatchEvent({ type: 'solace-ink-close' })
  await settle()
  const st = api.state()
  assert.equal(st.appendTarget, null)       // 旧实现残留：同书重开后新选区併入失效目标
  assert.equal(st.selecting, false)
})

/* ---- 第四轮审查修复的回归（拖选对账 / 两段写序 / 读失败分流） ---- */

test('编辑器保存两段写：先侧车后 md（与併入同序；第四轮审查统一）', async () => {
  const toasts = []
  const order = []
  let entry = null
  const h = uiHarness('link', `({
    setup(d) { lastLayout = d; layer = document.createElement('div') },
    async create(list) { selections = list; await openEditor({ mode: 'create' }) },
    async save() { await saveEditor() }
  })`, {
    readNoteLinks: async () => ({ version: 1, records: {} }),
    readNote: async () => '',
    createNote: async () => { order.push('createNote'); return { file: 'n.md' } },
    setNoteLinkEntry: async (_i, _f, e) => { order.push('setNoteLinkEntry'); entry = e },
    writeNote: async () => { order.push('writeNote') }
  })
  h.context.window.toast = m => toasts.push(m)
  h.api.setup({ docId: 'doc', page: 1 })
  await h.api.create([{ page: 1, text: '编辑句', hint: { item: 0, char: 0 } }])
  h.element('linkRecordText').input('批注正文')
  await h.api.save()
  await settle()
  // 先建文件（拿文件名）→ 侧车 → md：md 失败时按写前状态回滚侧车（见文末
  // 第六轮回滚用例；孤儿剪除只按 .md 是否存在整条剪，救不了单条摘录）；
  // 反向会留下剪不掉的 md 头（全量审查 P2-5 的方向，本处统一）
  assert.deepEqual(order, ['createNote', 'setNoteLinkEntry', 'writeNote'])
  assert.equal(entry.excerpts.length, 1)
  assert.ok(toasts.some(t => t.includes('已保存')))
})

test('拖选中翻页/换书：旧页 dragSel 作废，move/up 不再产出跨页选区（第四轮审查）', async () => {
  const h = uiHarness('link', `({
    setup(d) {
      lastLayout = d
      layer = document.createElement('div')
      window.linkSelecting = true
      ensureTray(); tray.hidden = false
    },
    beginDrag(ptr, page, docId) { dragSel = { ptr, a: 2, b: 8, page: String(page), docId } },
    sel() { return dragSel },
    pending() { return dragPending },
    flip(d) { lastLayout = d },
    rebuild(d) { return buildLayer(d) }
  })`, {
    readNoteLinks: async () => ({ version: 1, records: {} }),
    readNote: async () => ''
  })
  h.api.setup({ docId: 'doc', page: 1 })
  // ① buildLayer 对账：翻页触发重建 → 同步前缀即作废旧页拖选
  h.api.beginDrag(1, 1, 'doc')
  await h.api.rebuild({ docId: 'doc', page: 2, pageObj: {} }).catch(() => {})
  assert.equal(h.api.sel(), null, '翻页重建应作废旧页拖选')
  // ② move 对账：buildLayer 异步窗口内（尚未清）旧指针事件不得把新页偏移混入
  h.api.beginDrag(2, 1, 'doc')
  h.api.flip({ docId: 'doc', page: 3, pageObj: {} })
  h.element('previewBody').dispatchEvent({ type: 'pointermove', pointerId: 2, clientX: 50, clientY: 50 })
  assert.equal(h.api.sel(), null, '页码不符的 move 应作废拖选')
  // ③ up 对账：页/书已变则本笔不落 dragPending（不产出跨页混入的选区）
  h.api.beginDrag(3, 1, 'doc')
  h.api.flip({ docId: 'other', page: 1, pageObj: {} })
  h.element('previewBody').dispatchEvent({ type: 'pointerup', pointerId: 3, clientX: 50, clientY: 50 })
  assert.equal(h.api.pending(), null, '换书后的 up 不得产出待确认选区')
})

test('手柄调整被双指打断/系统取消：text/hint 按 a/b 重算，入选不吃旧文字（D3）', async () => {
  // 复验报告 D3：旧实现双指打断与 pointercancel 只清 handleDrag 不重算
  // dragPending.text/hint——之后点 ✓ 落盘的是拖拽前快照，与高亮区错位
  const mk = () => uiHarness('link', `({
    setup(d, entry) {
      lastLayout = d
      layer = document.createElement('div')
      dragBar = document.createElement('div')
      window.linkSelecting = true
      ensureTray(); tray.hidden = false
      textCache.set(d.docId + ':' + d.page, entry)
      // 旧 text/hint 是拖拽前快照；a/b 已被手柄拖到新位置（2..8 → cdefgh）
      dragPending = { page: d.page, a: 2, b: 8, text: '旧文字', hint: { item: 0, char: 0 }, color: 0 }
      handleDrag = { end: 'b', ptr: 1, docId: d.docId, page: String(d.page) }
    },
    pending() { return dragPending },
    dragging() { return !!handleDrag },
    commit() { commitDragPending() },
    sels() { return selections }
  })`, {
    readNoteLinks: async () => ({ version: 1, records: {} }),
    readNote: async () => ''
  })
  const entry = { pageText: 'abcdefgh', spans: [{ start: 0, end: 8 }] }
  // ① 双指打断：第一指已在（直接置 handleDrag），第二指落下触发收尾
  const a = mk()
  a.api.setup({ docId: 'doc', page: 1 }, entry)
  a.element('previewBody').dispatchEvent({ type: 'pointerdown', pointerId: 1, clientX: 10, clientY: 10 })
  a.element('previewBody').dispatchEvent({ type: 'pointerdown', pointerId: 2, clientX: 20, clientY: 10 })
  assert.equal(a.api.dragging(), false, '双指打断应结束手柄拖拽')
  assert.equal(a.api.pending().text, 'cdefgh', 'text 应按 a/b=2..8 重算')
  assert.deepEqual(a.api.pending().hint, { item: 0, char: 2 }, 'hint 应取新起点')
  a.api.commit()
  assert.equal(a.api.sels()[0].text, 'cdefgh', '入选不得存入打断前的旧文字')
  // ② pointercancel（系统手势打断）同口径
  const b = mk()
  b.api.setup({ docId: 'doc', page: 1 }, entry)
  b.element('previewBody').dispatchEvent({ type: 'pointercancel', pointerId: 1, clientX: 10, clientY: 10 })
  assert.equal(b.api.dragging(), false)
  assert.equal(b.api.pending().text, 'cdefgh')
})

test('查看器打开时记录读取失败（IO）：toast 真实原因，不误报「已不存在」（第四轮审查）', async () => {
  const toasts = []
  const { api, element } = linkFlowHarness({
    readNoteLinks: async () => { throw new Error('EIO') },
    readNote: async () => '',
    writeNote: async () => {},
    setNoteLinkEntry: async () => {}
  }, toasts)
  api.setup({ docId: 'doc', page: 1 })
  await api.open('r.md')
  assert.equal(element('linkViewDialog').open, false)
  assert.ok(toasts.some(t => t.includes('记录读取失败')))
  assert.ok(!toasts.some(t => t.includes('已不存在')))
})

test('併入时记录读取失败（IO）：留在选词可重试，不作废选集（第四轮审查）', async () => {
  const toasts = []
  const { api } = linkFlowHarness({
    readNoteLinks: async () => { throw new Error('EIO') },
    readNote: async () => '',
    writeNote: async () => {},
    setNoteLinkEntry: async () => {}
  }, toasts)
  api.setup({ docId: 'doc', page: 1 }, 'r.md')
  api.select([{ page: 1, text: '句', hint: { item: 0, char: 0 } }])
  await api.run()
  assert.equal(api.state().appendTarget, 'r.md', '读失败 ≠ 记录不存在，不退出会话')
  assert.ok(toasts.some(t => t.includes('记录读取失败')))
})

test('章总结入口：记录读取失败（IO）不得绕过幂等匹配新建重复文件（第四轮审查）', async () => {
  const toasts = []
  let created = 0
  const h = uiHarness('link', `({
    openSummary(d, c) { return window.__linkOpenSummary(d, c) }
  })`, {
    readNoteLinks: async () => { throw new Error('EIO') },
    readNote: async () => '',
    createNote: async () => { created++; return { file: 'x.md' } },
    writeNote: async () => {},
    setNoteLinkEntry: async () => {}
  })
  h.context.window.toast = m => toasts.push(m)
  const ok = await h.api.openSummary('doc', { title: '第 1 章', page: 1 })
  assert.equal(ok, false)
  assert.equal(created, 0, '读失败不得走新建（旧实现会产出同章第二份总结）')
  assert.ok(toasts.some(t => t.includes('记录读取失败')))
})

/* ---- 沉浸式阅读（immersive.js，2026-11-07）：状态机与中心区判定 ---- */

function immersiveHarness () {
  const h = uiHarness('immersive', `({
    open() {
      overlay.hidden = false
      window.dispatchEvent({ type: 'solace-ink-layout', detail: { page: 12 } })
    },
    closePreview() {
      overlay.hidden = true
      window.dispatchEvent({ type: 'solace-ink-close' })
    },
    // 与 3s timer 到点回调同体（vm 桩的 setTimeout 不自动执行）
    enterNow() { if (previewOpen() && !working()) setImmersive(true) },
    setBarWorking(v) { document.getElementById('tocPanel').hidden = !v; onStatesChanged() },
    setInkWorking(v) { window.inkActive = v; onStatesChanged() },
    setLinkWorking(v) { window.linkSelecting = v; onStatesChanged() },
    isOn: () => immersive,
    barWidth: () => bar && bar.style.width,
    tap(fx, fy) {
      const r = host.getBoundingClientRect()
      const x = r.left + fx * r.width
      const y = r.top + fy * r.height
      host.dispatchEvent({ type: 'pointerdown', clientX: x, clientY: y })
      host.dispatchEvent({ type: 'pointerup', clientX: x, clientY: y })
    }
  })`, {})
  h.element('pageTotal').textContent = '138'
  h.element('tocPanel').hidden = true // 桩的 hidden 默认 false 会被 working() 当「面板开着」
  h.element('notesPanel').hidden = true
  return h
}

test('沉浸状态机：到点进入、进度线随页码、关预览清态', () => {
  const h = immersiveHarness()
  h.api.open()
  h.api.enterNow() // 3s 到点
  assert.equal(h.api.isOn(), true)
  assert.equal(h.api.barWidth(), '8.70%') // 12/138
  h.api.closePreview()
  assert.equal(h.api.isOn(), false)
  assert.equal(h.api.barWidth(), '0%')
})

test('工作状态互斥：需顶栏态出现即唤出；沉浸创作态（标注/摘录）在沉浸下保持全屏且不自动切入', () => {
  const h = immersiveHarness()
  h.api.open()
  h.api.enterNow()
  assert.equal(h.api.isOn(), true)
  // 沉浸态下通过圆环进入手写标注或摘录链接：保持全屏沉浸不弹顶栏
  h.api.setInkWorking(true)
  assert.equal(h.api.isOn(), true, '沉浸态下进手写标注应维持全屏沉浸不弹顶栏')
  h.api.setInkWorking(false)
  h.api.setLinkWorking(true)
  assert.equal(h.api.isOn(), true, '沉浸态下进摘录链接应维持全屏沉浸不弹顶栏')
  h.api.setLinkWorking(false)

  // 需要顶栏配合的工作态（如目录/笔记侧栏）：立即唤出并阻止到点进入沉浸
  h.api.setBarWorking(true)
  assert.equal(h.api.isOn(), false, '目录/笔记侧栏等工作状态出现必须立即唤出顶/底栏')
  h.api.enterNow()
  assert.equal(h.api.isOn(), false, '工作状态在场到点不得进入沉浸')
  h.api.setBarWorking(false)

  // 非沉浸态下进入标注/摘录：同样阻断 3s 自动进沉浸，全部退出后可再进
  h.api.setInkWorking(true)
  h.api.enterNow()
  assert.equal(h.api.isOn(), false, '非沉浸态下标注进行中不得自动切入沉浸')
  h.api.setInkWorking(false)
  h.api.enterNow()
  assert.equal(h.api.isOn(), true, '全部退出后可再进沉浸')
})

test('中心区点按切换：中心切换、边缘（翻页热区）不响应', () => {
  const h = immersiveHarness()
  h.api.open()
  h.api.tap(0.5, 0.5)
  assert.equal(h.api.isOn(), true, '中心点按进入沉浸')
  h.api.tap(0.5, 0.5)
  assert.equal(h.api.isOn(), false, '再点中心唤出')
  h.api.tap(0.1, 0.5) // 左缘 20% 是点按翻页热区
  assert.equal(h.api.isOn(), false, '边缘点按不得触发切换')
  h.api.tap(0.5, 0.05) // 顶缘（栏区域）
  assert.equal(h.api.isOn(), false)
})

/* ---- 笔迹缩放折算 + 工具栏收折与落笔淡隐 ---- */

test('放大 300% 落笔：钢笔按缩放折算存入更细的页面宽度，荧光笔维持原页面宽度', async () => {
  const { api } = inkHarness({
    readAnnotations: async () => ({ version: 1, pages: {} }),
    writeAnnotations: async () => {}
  })
  api.setup({ ...layout, w: 300, h: 300, cssW: 300, cssH: 300, baseW: 100, baseH: 100 })
  await settle()
  api.pick('pen')
  api.draw()
  api.pick('hl')
  api.draw()
  const list = api.strokes()
  assert.equal(list.length, 2)
  assert.equal(list[0].width, 0.933) // 默认 2.8 / 3
  assert.equal(list[1].width, 12)    // 荧光笔保持纸面单位
})

test('标注工具栏：落笔自动淡隐、抬笔定时恢复；收折切至角落圆钮，退出标注复位', async () => {
  const h = uiHarness('ink', `({
    setup(d) {
      // 等价于真实的 solace-ink-layout 已到达：lastLayout 属于当前预览会话
      lastLayout = d; layoutLive = true; active = true;
      layer = document.createElement('div');
      host = document.getElementById('previewBody');
      pdfCanvas = document.createElement('canvas');
      staticCv = document.createElement('canvas');
      liveCv = document.createElement('canvas');
      gestureCv = document.createElement('canvas');
      toolbar = document.createElement('div');
      toolbarFab = document.createElement('button');
      applyLayout(d);
      syncBookToDoc(d.docId);
      syncToolbarVisibility();
    },
    down(e) { onDown(e) }, up(e) { onUp(e) },
    collapse(v) { setToolbarCollapsed(v) },
    exit() { setActive(false) },
    ui() { return { barHidden: toolbar.hidden, fabHidden: toolbarFab.hidden, barFaded: toolbar.classList.contains('ink-faded'), fabFaded: toolbarFab.classList.contains('ink-faded') } }
  })`, { readAnnotations: async () => ({ version: 1, pages: {} }), writeAnnotations: async () => {} })
  h.api.setup(layout)
  await settle()
  assert.deepEqual({ ...h.api.ui() }, { barHidden: false, fabHidden: true, barFaded: false, fabFaded: false })
  const ev = { pointerId: 1, pointerType: 'pen', button: 0, clientX: 20, clientY: 20, pressure: 0.5, preventDefault () {} }
  h.api.down(ev)
  assert.equal(h.api.ui().barFaded, true, '落笔瞬间工具栏应淡隐')
  h.api.up(ev)
  for (const fn of h.timers.values()) fn() // 触发 100ms 恢复定时器
  assert.equal(h.api.ui().barFaded, false, '抬笔后应恢复不透明')
  h.api.collapse(true)
  assert.deepEqual({ ...h.api.ui() }, { barHidden: true, fabHidden: false, barFaded: false, fabFaded: false })
  h.api.exit()
  assert.deepEqual({ ...h.api.ui() }, { barHidden: true, fabHidden: true, barFaded: false, fabFaded: false })
})

/* ---- 摘录防误触翻页（mobile.js 指针 + pan-x touch 双通道守卫） ---- */

test('摘录模式禁用单指滑动与 pan-x 边界翻页；非选词态点/划摘录标记不翻页', () => {
  let prevClicks = 0
  let nextClicks = 0
  const h = uiHarness('mobile', `({
    body: previewBody,
    win: window
  })`, {})
  const body = h.element('previewBody')
  body.scrollWidth = 300
  body.clientWidth = 100
  body.scrollLeft = 200 // 贴右边界（atRight = true）
  body.classList.add('pan-x')
  h.element('btnPrevPage').click = () => { prevClicks++ }
  h.element('btnNextPage').click = () => { nextClicks++ }

  // 1. 选词模式下横滑：指针通道与 pan-x touch 通道均不得翻页
  h.context.window.linkSelecting = true
  body.dispatchEvent({ type: 'pointerdown', pointerId: 1, clientX: 90, clientY: 50 })
  body.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 10, clientY: 50 })
  body.dispatchEvent({ type: 'touchstart', touches: [{ identifier: 1, clientX: 90, clientY: 50 }] })
  body.dispatchEvent({ type: 'pointercancel', pointerId: 1 })
  body.dispatchEvent({ type: 'touchend', changedTouches: [{ identifier: 1, clientX: 10, clientY: 50 }] })
  assert.equal(nextClicks, 0, '选词模式下横滑不得翻页')
  assert.equal(prevClicks, 0)

  // 2. 非选词模式下起点落在 .lnk 摘录标记上：点按边缘或轻滑均不得翻页
  h.context.window.linkSelecting = false
  const lnkTarget = { closest: (sel) => (sel.includes('.lnk') ? {} : null) }
  body.dispatchEvent({ type: 'pointerdown', pointerId: 2, clientX: 95, clientY: 50, target: lnkTarget })
  body.dispatchEvent({ type: 'pointerup', pointerId: 2, clientX: 95, clientY: 50, target: lnkTarget })
  body.dispatchEvent({ type: 'pointerdown', pointerId: 3, clientX: 90, clientY: 50, target: lnkTarget })
  body.dispatchEvent({ type: 'pointerup', pointerId: 3, clientX: 10, clientY: 50 }) // 即使抬手已移出标记
  assert.equal(nextClicks, 0, '起点在摘录标记上时不得翻页')

  // 3. 普通阅读态横滑正常翻页（确认没有把正常翻页误伤）
  body.dispatchEvent({ type: 'pointerdown', pointerId: 4, clientX: 90, clientY: 50 })
  body.dispatchEvent({ type: 'pointerup', pointerId: 4, clientX: 10, clientY: 50 })
  assert.equal(nextClicks, 1, '普通阅读态横滑应正常翻下一页')
})

/* ---- 侧边表冠滚轮：关闭态防拦截、变速拨动、出发页回跳与沉浸直呼 ---- */

test('侧边表冠滚轮：关闭态不跳页；左拉变速翻页；收起后浮现回跳胶囊并可一键回原页；右缘直呼挂 dial-quick', () => {
  const jumped = []
  const source = readFileSync(new URL('../mobile-web/js/mobile/dial.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
  const dialCore = readFileSync(new URL('../mobile-web/js/mobile/dial-core.mjs', import.meta.url), 'utf8')
    .replace(/^export /gm, '')
  const dialSound = readFileSync(new URL('../mobile-web/js/mobile/dial-sound.mjs', import.meta.url), 'utf8')
    .replace(/^export /gm, '')
  const chapCore = readFileSync(new URL('../mobile-web/js/mobile/chapter-prompt.mjs', import.meta.url), 'utf8')
    .replace(/^export /gm, '')

  const byId = new Map()
  const makeNode = (tag = '', id = '') => {
    const attrs = new Map()
    const listeners = new Map()
    const children = []
    const node = {
      tag,
      id,
      hidden: false,
      textContent: '',
      value: '',
      dataset: {},
      children,
      classList: stubClassList(),
      style: stubStyle(),
      setAttribute (k, v) { attrs.set(k, String(v)) },
      getAttribute (k) { return attrs.get(k) ?? null },
      appendChild (c) { children.push(c); if (c.id) byId.set(c.id, c); return c },
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) { for (const fn of listeners.get(ev.type) || []) fn(ev) },
      querySelector (s) {
        if (s === 'svg') return svgNode
        if (s === '.dial-ticks') return ticksNode
        if (s === '.dial-rail-thumb') return thumbNode
        if (s === '.dial-rail-chaps') return chapsNode
        if (s.startsWith('#')) return byId.get(s.slice(1)) || null
        return null
      },
      getBoundingClientRect () { return { left: 462, top: 76, width: 38, height: 268 } },
      contains () { return false },
      closest () { return null },
      set innerHTML (_) {}
    }
    if (id) byId.set(id, node)
    return node
  }
  const overlay = makeNode('div', 'previewOverlay')
  const svgNode = makeNode('svg')
  const ticksNode = makeNode('g')
  const thumbNode = makeNode('rect')
  const chapsNode = makeNode('g')
  const crownNode = makeNode('div', 'dialCrown')
  const hudPage = makeNode('span', 'dialHudPage')
  const hudTotal = makeNode('span', 'dialHudTotal')
  const hudGear = makeNode('span', 'dialHudGear')
  const hudChap = makeNode('div', 'dialHudChap')
  const hudProg = makeNode('i', 'dialHudProg')
  const btnBack = makeNode('button', 'btnDialBack')
  const btnReturnGo = makeNode('button', 'btnDialReturnGo')
  const btnReturnX = makeNode('button', 'btnDialReturnX')
  const pageTotal = makeNode('span', 'pageTotal'); pageTotal.textContent = '400'
  const pageJump = makeNode('input', 'pageJump'); pageJump.value = '137'
  const selDialSound = makeNode('select', 'setDialSound'); selDialSound.value = 'paper'
  const btnDialSoundPreview = makeNode('button', 'btnDialSoundPreview')
  const foot = makeNode('div')
  const docBody = makeNode('body')
  const doc = {
    body: docBody,
    getElementById: (id) => byId.get(id) || null,
    querySelector: (s) => (s === '.preview-foot' ? foot : null),
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag)
  }
  const win = makeNode('window')
  win.currentPreviewId = 'doc1'
  win.solace = { isMobile: true, getLibrary: async () => ({ settings: {} }) }
  win.matchMedia = () => ({ matches: true }) // reduce=true 跳过惯性便于精确断言
  const ctx = {
    window: win, document: doc, console,
    setTimeout: () => 1, clearTimeout () {}, requestAnimationFrame: () => 1, cancelAnimationFrame () {},
    performance: { now: () => 100 },
    CustomEvent: class { constructor (type, opts = {}) { this.type = type; Object.assign(this, opts) } },
    jumpPage: (p) => { pageJump.value = String(p); jumped.push(p) }
  }
  runInNewContext(`${chapCore}\n${dialCore}\n${dialSound}\n${source}`, ctx)

  // 注入大纲与首次布局（触发右缘把手就位）
  win.dispatchEvent({ type: 'solace-outline', detail: { items: [{ title: '第三章', page: 130, depth: 0 }, { title: '第四章', page: 160, depth: 0 }] } })
  win.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'doc1', page: 137 } })
  const edge = byId.get('dialEdge')
  assert.ok(edge && !edge.hidden, '多页书应挂载右缘微光把手')

  // 1. 右缘把手纵向划动：直呼表冠滚轮（挂 dial-quick 不炸开顶底栏），向左拉切入 5× 快翻档
  const pe = (x, y) => ({ pointerId: 1, clientX: x, clientY: y, preventDefault () {}, stopPropagation () {} })
  edge.dispatchEvent({ type: 'pointerdown', ...pe(495, 220) })
  edge.dispatchEvent({ type: 'pointermove', ...pe(495, 206) }) // dy=+14 → 138（精调）
  assert.equal(docBody.classList.contains('dial-open'), true)
  assert.equal(docBody.classList.contains('dial-quick'), true, '右缘直呼应挂 dial-quick 保持沉浸')
  assert.equal(hudPage.textContent, '138')
  assert.equal(hudChap.textContent, '第三章')
  // 向左拉 75px 切入 5× 快翻档，再往上滑 70px（5 格 × 5 页 = +25 页 → 163，跨进第四章）
  edge.dispatchEvent({ type: 'pointermove', ...pe(420, 136) })
  assert.equal(hudGear.dataset.level, '1')
  assert.equal(hudPage.textContent, '163')
  assert.equal(hudChap.textContent, '第四章')
  assert.equal(btnBack.hidden, false, '离开出发页 ≥2 页应亮出内嵌回跳按钮')
  edge.dispatchEvent({ type: 'pointerup', ...pe(420, 136) })
  assert.equal(jumped[jumped.length - 1], 163)

  // 2. 关闭滚轮：收起后右下角浮现「回到 P.137」迷你胶囊，且关闭后滚轮不再响应指针
  assert.equal(win.__dialClose(), true)
  const ret = byId.get('dialReturn')
  assert.ok(ret && !ret.hidden, '收起滚轮后应浮现出发页回跳胶囊')
  const countBefore = jumped.length
  crownNode.dispatchEvent({ type: 'pointerdown', ...pe(480, 200) })
  crownNode.dispatchEvent({ type: 'pointermove', ...pe(480, 120) })
  crownNode.dispatchEvent({ type: 'pointerup', ...pe(480, 120) })
  assert.equal(jumped.length, countBefore, '表盘关闭后落在滚轮上的指针事件不得触发跳页')

  // 3. 点回跳胶囊：一键飞回出发页 137 并收起胶囊
  btnReturnGo.dispatchEvent({ type: 'click', stopPropagation () {} })
  assert.equal(jumped[jumped.length - 1], 137)
  assert.equal(ret.hidden, true)

  // 4. 设置页音效切换与试听不抛错（无 AudioContext 环境下静默降级）
  selDialSound.value = 'classic'
  selDialSound.dispatchEvent({ type: 'change' })
  btnDialSoundPreview.dispatchEvent({ type: 'click' })
  win.dispatchEvent({ type: 'solace-settings', detail: { dialTick: true, dialSound: 'paper' } })

  // 5. R5-11：关书再开第二本书，翻到第 2 页不得把新书章节清零；直切无大纲新书不得串用旧书章节
  win.dispatchEvent({ type: 'solace-ink-close' })
  win.currentPreviewId = 'doc2'
  pageJump.value = '1'
  win.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'doc2', page: 1 } })
  win.dispatchEvent({ type: 'solace-outline', detail: { items: [{ title: '新书第一章', page: 1, depth: 0 }, { title: '新书第二章', page: 20, depth: 0 }] } })
  win.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'doc2', page: 2 } })
  pageJump.value = '2'
  edge.dispatchEvent({ type: 'pointerdown', ...pe(495, 220) })
  edge.dispatchEvent({ type: 'pointerup', ...pe(495, 220) }) // 短点把手常驻展开
  assert.equal(hudChap.hidden, false, '第二本书翻页后章节不得被旧 dialDocId 清零')
  assert.equal(hudChap.textContent, '新书第一章')
  assert.equal(win.__dialClose(), true)
  // 直接切到无大纲第三本书（无 solace-ink-close）
  win.currentPreviewId = 'doc3'
  win.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'doc3', page: 1 } })
  pageJump.value = '1'
  edge.dispatchEvent({ type: 'pointerdown', ...pe(495, 220) })
  edge.dispatchEvent({ type: 'pointerup', ...pe(495, 220) })
  assert.equal(hudChap.hidden, true, '无大纲新书不得沿用上一本书的章节')
  assert.equal(win.__dialClose(), true)
  void hudTotal; void hudProg; void btnReturnX
})

test('R5-13：immersive.js 手写笔划离正文区抬起或关预览后，down 不残留、中心点按仍可切沉浸', () => {
  const h = immersiveHarness()
  h.api.open()
  const host = h.element('previewBody')
  // 模拟手写笔在正文按下，拖到顶栏外抬起（host 收不到 pointerup，冒泡到 window）
  host.dispatchEvent({ type: 'pointerdown', pointerId: 7, clientX: 200, clientY: 200 })
  h.context.window.dispatchEvent({ type: 'pointerup', pointerId: 7, clientX: 200, clientY: 10 })
  h.api.tap(0.5, 0.5)
  assert.equal(h.api.isOn(), true, 'window 兜底清空 down 后中心点按必须正常进入沉浸')
  // 按下期间关预览再重开
  host.dispatchEvent({ type: 'pointerdown', pointerId: 8, clientX: 200, clientY: 200 })
  h.api.closePreview()
  h.api.open()
  h.api.tap(0.5, 0.5)
  assert.equal(h.api.isOn(), true, 'solace-ink-close 必须清空 down 防止跨书卡死')
})

test('R5-14：mobile.js 手写笔划出 #previewBody 抬起后，window 兜底清空 activePtrs 不锁死后续翻页', () => {
  let nextClicks = 0
  const h = uiHarness('mobile', '({})', {})
  const body = h.element('previewBody')
  const btnNext = h.element('btnNextPage')
  btnNext.click = () => { nextClicks++ }
  body.dispatchEvent({ type: 'pointerdown', pointerId: 11, clientX: 300, clientY: 200 })
  h.context.window.dispatchEvent({ type: 'pointerup', pointerId: 11, clientX: 300, clientY: 5 })
  // 新单指左滑应正常翻下一页（若 activePtrs 残留 11，size > 1 会吃掉手势）
  body.dispatchEvent({ type: 'pointerdown', pointerId: 12, clientX: 300, clientY: 200 })
  body.dispatchEvent({ type: 'pointerup', pointerId: 12, clientX: 180, clientY: 202 })
  assert.equal(nextClicks, 1)
})

test('R5-12 / R5-15：dialog-motion 双击关闭与退场重开不强关新弹窗；toast 跳过退场中 dialog', () => {
  const dmSource = readFileSync(new URL('../mobile-web/js/mobile/dialog-motion.js', import.meta.url), 'utf8')
    .replace(/^export /gm, '')
  const timers = new Map()
  let tid = 0
  let nativeClosed = 0
  class FakeDialog {
    constructor () {
      this.open = false
      this.isConnected = true
      this.dataset = {}
      this.classList = stubClassList()
      this._ls = new Map()
    }
    addEventListener (t, fn) { const l = this._ls.get(t) || []; l.push(fn); this._ls.set(t, l) }
    removeEventListener (t, fn) { const l = this._ls.get(t) || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1) }
    showModal () {
      if (this.open) throw new Error('InvalidStateError')
      this.open = true
    }
    close () {
      nativeClosed++
      this.open = false
    }
  }
  const doc = { addEventListener () {} }
  const win = { matchMedia: () => ({ matches: false }) }
  runInNewContext(dmSource, {
    HTMLDialogElement: FakeDialog,
    window: win,
    document: doc,
    setTimeout: (fn) => { const id = ++tid; timers.set(id, fn); return id },
    clearTimeout: (id) => { timers.delete(id) }
  })

  // 1. 双击 close() 后立刻重开，残留定时器已被清除、不会强关新弹窗
  const dlg = new FakeDialog()
  dlg.showModal()
  dlg.close()
  assert.equal(dlg.dataset.leaving, '1')
  assert.equal(dlg.open, true, '退场动画期间暂保持 open')
  dlg.close() // 第二次 close 同步冲刷收尾并清掉定时器
  assert.equal(dlg.open, false)
  assert.equal(dlg.dataset.leaving, undefined)
  assert.equal(dlg.classList.contains('dlg-leave'), false)
  dlg.showModal()
  for (const fn of [...timers.values()]) fn()
  assert.equal(dlg.open, true, '旧 160ms 定时器不得强关重开后的弹窗')

  // 2. 单次退场期内直接 showModal()：先同步冲刷旧 close，再顺利 showModal 不抛 InvalidStateError
  dlg.close()
  assert.equal(dlg.dataset.leaving, '1')
  dlg.showModal()
  assert.equal(dlg.open, true)
  assert.equal(dlg.dataset.leaving, undefined)
  for (const fn of [...timers.values()]) fn()
  assert.equal(dlg.open, true)
  assert.ok(nativeClosed >= 2)

  // 3. R5-12：mobile.js toast 桥接运行时必须跳过 dataset.leaving === '1' 的退场弹窗
  const pageToasts = []
  const mh = uiHarness('mobile', '({ installToastBridge })', {})
  let mountedInDlg = 0
  const leavingDlg = {
    open: true, isConnected: true, dataset: { leaving: '1' },
    querySelector: () => null,
    appendChild () { mountedInDlg++ }
  }
  mh.context.document.querySelectorAll = () => [leavingDlg]
  mh.context.window.toast = (msg) => pageToasts.push(msg)
  assert.equal(mh.api.installToastBridge(), true)
  mh.context.window.toast('笔记已保存')
  assert.deepEqual(pageToasts, ['笔记已保存'], '退场弹窗不应吞掉保存 toast，必须落回页面级 toast')
  assert.equal(mountedInDlg, 0)
})

test('R5-16/17/18/46/49：mobile.css 视觉回归与 44px 触控哨兵', () => {
  const css = readFileSync(new URL('../mobile-web/css/mobile.css', import.meta.url), 'utf8')
  assert.match(css, /\.doc-info-chip:not\(\.doc-info-tag\):not\(\.doc-info-num\)/, 'R5-16: 简介卡标签/统计胶囊不得被强调色覆盖')
  assert.match(css, /\.doc-card:not\(\.pile-card\)/, 'R5-17: 书架透明书堆不得挂矩形阴影')
  assert.match(css, /#pageDial \.dial-hud-gear\[data-level='2'\]\s*\{[^}]*color:\s*var\(--btn-primary-text\)/, 'R5-18: 飞跃档徽标字色须走 --btn-primary-text 保 AA 对比度')
  assert.match(css, /\.preview-head\s*\{[^}]*z-index:\s*8/, 'R5-46: 预览顶栏 z-index 须高于目录/笔记面板(6)')
  assert.match(css, /\.preview-zoom \.btn-ghost\s*\{[^}]*min-height:\s*44px;\s*min-width:\s*44px;/, 'R5-49: 缩放分段胶囊按钮须保持 ≥44px 触控区')
  assert.match(css, /@media \(max-width:\s*500px\)\s*\{[^}]*\.ink-toolbar/, 'R5-37: 窄屏下标注工具栏须有紧凑断点')
})

test('R5-09 / R5-36：ink 落定态落笔不泄漏 penDown；关预览释放 staticCv/hlOff 位图', async () => {
  const h = uiHarness('ink', `({
    setActive,
    onDown,
    onUp,
    state: () => ({ penDown, ptrs: pointers.size, settling, faded: toolbar?.classList.contains('ink-faded'), staticW: staticCv?.width, hlW: hlOff?.width }),
    setSettling: (v) => { settling = v },
    seedOffscreen: () => {
      if (staticCv) { staticCv.width = 400; staticCv.height = 600 }
      hlOff = document.createElement('canvas'); hlOff.width = 400; hlOff.height = 600
    }
  })`, {
    readAnnotations: async () => null,
    writeAnnotations: async () => true
  })
  h.context.window.dispatchEvent({
    type: 'solace-ink-layout',
    detail: { docId: 'd1', page: 1, cssW: 400, cssH: 600, baseW: 400, baseH: 600 }
  })
  await new Promise(r => setTimeout(r, 0))
  h.api.setActive(true)
  h.api.setSettling(true)
  h.api.onDown({ pointerId: 21, pointerType: 'pen', button: 0, clientX: 50, clientY: 50, preventDefault () {} })
  assert.equal(h.api.state().penDown, false, 'settling 期间落笔不得提前置 penDown = true')
  assert.equal(h.api.state().ptrs, 0)
  h.api.setSettling(false)
  h.api.seedOffscreen()
  h.context.window.dispatchEvent({ type: 'solace-ink-close' })
  await new Promise(r => setTimeout(r, 0))
  assert.equal(h.api.state().staticW, 0, '关预览须释放 staticCv 位图')
  assert.equal(h.api.state().hlW, 0, '关预览须释放 hlOff 位图')
})

test('R5-31：link.js commitAppend 失败/重复返回后经 trayUpdate 保持第 1 页上一页按钮禁用', async () => {
  const h = uiHarness('link', `({
    openSelection,
    seed: () => {
      lastLayout = { docId: 'd1', page: 1, cssW: 400, cssH: 600, baseW: 400, baseH: 600, pageObj: { getTextContent: async () => ({ items: [] }), getViewport: () => ({}) } }
      selections.push({ page: 1, text: '已有摘录', hint: { item: 0, char: 0 }, color: 0 })
      trayUpdate()
    },
    commitAppend,
    prevDisabled: () => tray?.querySelector('#btnLinkPrev')?.disabled,
    doneDisabled: () => tray?.querySelector('#btnLinkDone')?.disabled
  })`, {
    readNoteLinks: async () => ({ version: 2, records: { 'n1.md': { excerpts: [{ page: 1, text: '已有摘录', hint: { item: 0, char: 0 }, color: 0 }] } } }),
    readNote: async () => '正文'
  })
  h.element('pageTotal').textContent = '10'
  h.element('pageJump').value = '1'
  await h.api.openSelection({ appendTo: 'n1.md' })
  h.api.seed()
  assert.equal(h.api.prevDisabled(), true, '第 1 页上一页按钮初始禁用')
  await h.api.commitAppend() // 全重复早退，走 finally
  assert.equal(h.api.prevDisabled(), true, 'commitAppend finally 不得把第 1 页上一页按钮误启用')
  assert.equal(h.api.doneDisabled(), false)
})

test('R5-39 / R5-41：chapter-prompt 守卫期间忽略在途旧页跨章，显示时广播让位事件', () => {
  let yieldEvents = 0
  const h = uiHarness('chapter-prompt', `({
    shown: () => !!(bar && !bar.hidden)
  })`, {})
  h.element('previewOverlay').hidden = false
  h.context.window.addEventListener('solace-chapter-prompt-show', () => { yieldEvents++ })
  h.context.window.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'd1', page: 1 } })
  h.context.window.dispatchEvent({
    type: 'solace-outline',
    detail: { items: [{ title: '第一章', page: 1, depth: 0 }, { title: '第二章', page: 11, depth: 0 }, { title: '第三章', page: 21, depth: 0 }] }
  })
  // 表盘关闭宣告跳到第 25 页，但第 15 页的在途旧渲染先落地：不得误弹「读完第一章」
  h.context.window.dispatchEvent({ type: 'solace-dial-close', detail: { page: 25 } })
  h.context.window.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'd1', page: 15 } })
  assert.equal(h.api.shown(), false, '守卫期间在途旧页不得误弹章节总结')
  h.context.window.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'd1', page: 25 } })
  assert.equal(h.api.shown(), false, '目标页落地同样只更新基线')
  // 真实再向前翻页跨出第一章（从第 1 页跳回后正常读到第 11 页）触发显示并广播让位
  h.context.window.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'd1', page: 10 } })
  h.context.window.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'd1', page: 11 } })
  assert.equal(h.api.shown(), true)
  assert.equal(yieldEvents, 1, '显示章节总结胶囊时须通知表盘回跳胶囊让位')
})

/* ---- 第五轮审查批次 D 回归测试与哨兵（R5-52） ---- */

test('R5-52：dial.js 惯性滑行、轻触刹停、多指互斥（R5-44）、回跳重排自动收起（R5-43）与让位（R5-40/41）', () => {
  const jumped = []
  const dialCloseEvents = []
  const source = readFileSync(new URL('../mobile-web/js/mobile/dial.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
  const dialCore = readFileSync(new URL('../mobile-web/js/mobile/dial-core.mjs', import.meta.url), 'utf8')
    .replace(/^export /gm, '')
  const dialSound = readFileSync(new URL('../mobile-web/js/mobile/dial-sound.mjs', import.meta.url), 'utf8')
    .replace(/^export /gm, '')
  const chapCore = readFileSync(new URL('../mobile-web/js/mobile/chapter-prompt.mjs', import.meta.url), 'utf8')
    .replace(/^export /gm, '')

  const byId = new Map()
  const makeNode = (tag = '', id = '') => {
    const attrs = new Map()
    const listeners = new Map()
    const children = []
    const node = {
      tag, id, hidden: false, textContent: '', value: '', dataset: {}, children,
      classList: stubClassList(), style: stubStyle(),
      setAttribute (k, v) { attrs.set(k, String(v)) },
      getAttribute (k) { return attrs.get(k) ?? null },
      appendChild (c) { children.push(c); if (c.id) byId.set(c.id, c); return c },
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) { for (const fn of listeners.get(ev.type) || []) fn(ev) },
      querySelector (s) {
        if (s === 'svg') return svgNode
        if (s === '.dial-ticks') return ticksNode
        if (s === '.dial-rail-thumb') return thumbNode
        if (s === '.dial-rail-chaps') return chapsNode
        if (s.startsWith('#')) return byId.get(s.slice(1)) || null
        return null
      },
      getBoundingClientRect () { return { left: 462, top: 76, width: 38, height: 268 } },
      contains () { return false },
      closest () { return null },
      set innerHTML (_) {}
    }
    if (id) byId.set(id, node)
    return node
  }
  const overlay = makeNode('div', 'previewOverlay')
  const svgNode = makeNode('svg')
  const ticksNode = makeNode('g')
  const thumbNode = makeNode('rect')
  const chapsNode = makeNode('g')
  const crownNode = makeNode('div', 'dialCrown')
  const hudPage = makeNode('span', 'dialHudPage')
  makeNode('span', 'dialHudTotal')
  makeNode('span', 'dialHudGear')
  makeNode('div', 'dialHudChap')
  makeNode('i', 'dialHudProg')
  const btnBack = makeNode('button', 'btnDialBack')
  const btnReturnGo = makeNode('button', 'btnDialReturnGo')
  makeNode('button', 'btnDialReturnX')
  const pageTotal = makeNode('span', 'pageTotal'); pageTotal.textContent = '400'
  const pageJump = makeNode('input', 'pageJump'); pageJump.value = '50'
  const foot = makeNode('div')
  const docBody = makeNode('body')
  const doc = {
    body: docBody,
    getElementById: (id) => byId.get(id) || null,
    querySelector: (s) => (s === '.preview-foot' ? foot : null),
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag)
  }
  const win = makeNode('window')
  win.currentPreviewId = 'doc-m'
  win.solace = { isMobile: true, getLibrary: async () => ({ settings: { dialTick: false, dialSound: 'paper' } }) }
  win.matchMedia = () => ({ matches: false }) // 启用真实惯性
  win.addEventListener('solace-dial-close', (e) => dialCloseEvents.push(e.detail?.page))

  let nowMs = 1000
  let tid = 0
  let rid = 0
  const timers = new Map()
  const rafs = new Map()
  const runRaf = (dtMs = 16) => {
    nowMs += dtMs
    const cur = [...rafs.entries()]
    rafs.clear()
    for (const [, fn] of cur) fn(nowMs)
  }
  const advanceTimers = (ms) => {
    nowMs += ms
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.at <= nowMs) {
        timers.delete(id)
        entry.fn()
      }
    }
  }
  const ctx = {
    window: win, document: doc, console,
    setTimeout: (fn, ms = 0) => { const id = ++tid; timers.set(id, { fn, at: nowMs + ms }); return id },
    clearTimeout: (id) => { timers.delete(id) },
    requestAnimationFrame: (fn) => { const id = ++rid; rafs.set(id, fn); return id },
    cancelAnimationFrame: (id) => { rafs.delete(id) },
    performance: { now: () => nowMs },
    CustomEvent: class { constructor (type, opts = {}) { this.type = type; Object.assign(this, opts) } },
    jumpPage: (p) => { pageJump.value = String(p); jumped.push(p) }
  }
  runInNewContext(`${chapCore}\n${dialCore}\n${dialSound}\n${source}`, ctx)
  win.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'doc-m', page: 50 } })

  const edge = byId.get('dialEdge')
  const pe = (id, x, y) => ({ pointerId: id, clientX: x, clientY: y, preventDefault () {}, stopPropagation () {} })

  // 1. 快甩产生惯性滑行，随后轻触表冠立即刹停
  edge.dispatchEvent({ type: 'pointerdown', ...pe(1, 495, 250) })
  nowMs += 15
  edge.dispatchEvent({ type: 'pointermove', ...pe(1, 495, 200) })
  nowMs += 15
  edge.dispatchEvent({ type: 'pointermove', ...pe(1, 495, 110) }) // 140px in 30ms → 高速
  const pageAtRelease = Number(hudPage.textContent)
  edge.dispatchEvent({ type: 'pointerup', ...pe(1, 495, 110) })
  assert.ok(rafs.size > 0, '快甩松手应启动惯性 rAF')
  runRaf(16)
  runRaf(16)
  const pageMidInertia = Number(hudPage.textContent)
  assert.ok(pageMidInertia > pageAtRelease, `惯性应继续向前滑行：${pageAtRelease} → ${pageMidInertia}`)

  // 轻触滚轮刹停惯性（同时验证多指碰 #dialEdge 不劫持当前 crown 拖动：R5-44）
  crownNode.dispatchEvent({ type: 'pointerdown', ...pe(2, 480, 180) })
  assert.equal(rafs.size, 0, '轻触滚轮应立刻刹停惯性')
  edge.dispatchEvent({ type: 'pointerdown', ...pe(3, 495, 200) })
  edge.dispatchEvent({ type: 'pointermove', ...pe(3, 495, 80) })
  assert.equal(Number(hudPage.textContent), pageMidInertia, '第二指落 #dialEdge 不得劫持活跃表冠拖动')
  crownNode.dispatchEvent({ type: 'pointerup', ...pe(2, 480, 180) })
  assert.equal(win.__dialClose(), true)

  // 2. dial-quick 态点内嵌 #btnDialBack 仍会重排自动收起定时器（R5-43）
  pageJump.value = '50'
  win.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'doc-m', page: 50 } })
  edge.dispatchEvent({ type: 'pointerdown', ...pe(20, 495, 240) })
  edge.dispatchEvent({ type: 'pointermove', ...pe(20, 495, 160) })
  edge.dispatchEvent({ type: 'pointerup', ...pe(20, 495, 160) })
  for (let i = 0; i < 40 && rafs.size; i++) runRaf(24)
  assert.equal(docBody.classList.contains('dial-quick'), true)
  btnBack.dispatchEvent({ type: 'click', stopPropagation () {} })
  assert.equal(Number(hudPage.textContent), 50, '点内嵌回跳按钮应回到出发页 50')
  advanceTimers(1200)
  assert.equal(docBody.classList.contains('dial-open'), false, 'R5-43：dial-quick 内嵌回跳后须自动收起')

  // 3. 离开出发页后自动收起浮现 #dialReturn，点击它派发 solace-dial-close（R5-40）；
  //    章节提醒弹出时 #dialReturn 主动隐藏让位（R5-41）
  edge.dispatchEvent({ type: 'pointerdown', ...pe(4, 495, 240) })
  edge.dispatchEvent({ type: 'pointermove', ...pe(4, 495, 160) })
  edge.dispatchEvent({ type: 'pointerup', ...pe(4, 495, 160) })
  for (let i = 0; i < 40 && rafs.size; i++) runRaf(24)
  advanceTimers(1200)
  const ret = byId.get('dialReturn')
  assert.equal(ret.hidden, false, '自动收起后应显示回跳胶囊')
  win.dispatchEvent({ type: 'solace-chapter-prompt-show' })
  assert.equal(ret.hidden, true, 'R5-41：章节提醒显示时 #dialReturn 须隐藏让位')

  // 再次打开→拖动→收起→点 #btnDialReturnGo 验证派发 solace-dial-close
  edge.dispatchEvent({ type: 'pointerdown', ...pe(5, 495, 240) })
  edge.dispatchEvent({ type: 'pointermove', ...pe(5, 495, 160) })
  edge.dispatchEvent({ type: 'pointerup', ...pe(5, 495, 160) })
  for (let i = 0; i < 40 && rafs.size; i++) runRaf(24)
  advanceTimers(1200)
  const beforeCloseEvents = dialCloseEvents.length
  btnReturnGo.dispatchEvent({ type: 'click', stopPropagation () {} })
  assert.equal(dialCloseEvents.length, beforeCloseEvents + 1, 'R5-40：点击回跳胶囊须派发 solace-dial-close 告知章节守卫')
  void overlay
})

test('R5-52：ink.js 缩放态橡皮半径折算与收折圆钮落笔淡隐/恢复', async () => {
  const h = uiHarness('ink', `({
    setActive,
    setTool: (t) => { tool = t },
    setToolbarCollapsed,
    onDown,
    onMove,
    onUp,
    seedStroke: (pts) => {
      book.pages['1'] = { strokes: [{ id: 's1', tool: 'pen', color: '#111', width: 2, pts }] }
      const rect = () => ({ left: 0, top: 0, width: 1200, height: 1800 })
      if (layer) layer.getBoundingClientRect = rect
      if (pdfCanvas) pdfCanvas.getBoundingClientRect = rect
    },
    strokeCount: () => (book.pages['1']?.strokes || []).length,
    fabFaded: () => !!toolbarFab?.classList.contains('ink-faded'),
    fabHidden: () => !!toolbarFab?.hidden
  })`, {
    readAnnotations: async () => null,
    writeAnnotations: async () => true
  })
  h.element('tocPanel').hidden = true
  h.element('notesPanel').hidden = true
  // 300% 缩放（cssW=1200, baseW=400 → scale=3）：默认橡皮半径 18 折算后为 18 / 3 = 6 页面单位
  h.context.window.dispatchEvent({
    type: 'solace-ink-layout',
    detail: { docId: 'd1', page: 1, cssW: 1200, cssH: 1800, baseW: 400, baseH: 600 }
  })
  await new Promise(r => setTimeout(r, 0))
  h.api.setActive(true)
  h.api.seedStroke([100, 100, 102, 100])
  h.api.setTool('eraser')
  h.api.setToolbarCollapsed(true)
  assert.equal(h.api.fabHidden(), false, '收折后应显示角落展开圆钮')

  // 距笔画 12 页面单位（36 CSS px）处落橡皮：未折算(18)会误擦，3x 折算后半径 6 不应擦掉
  h.api.onDown({ pointerId: 30, pointerType: 'pen', button: 0, clientX: 300, clientY: 336, preventDefault () {} })
  assert.equal(h.api.fabFaded(), true, '收折态落笔须淡隐角落展开圆钮')
  assert.equal(h.api.strokeCount(), 1, '3x 放大下距笔画 12 页面单位不得被折算后橡皮误擦')
  // 移到距笔画 3 页面单位（y=103 → clientY=309）应命中擦除
  h.api.onMove({ pointerId: 30, pointerType: 'pen', clientX: 300, clientY: 309, getCoalescedEvents: () => [] })
  assert.equal(h.api.strokeCount(), 0, '进入折算半径内应准确擦除笔画')
  h.api.onUp({ pointerId: 30, pointerType: 'pen' })
  for (const fn of [...h.timers.values()]) fn()
  assert.equal(h.api.fabFaded(), false, '抬笔延时后角落展开圆钮应恢复可见')
})

test('R5-52：link.js 空白页保留多页摘录选集（R5-38）与 lostpointercapture 清理（R5-10）', async () => {
  const h = uiHarness('link', `({
    openSelection,
    seed: () => {
      selections.push({ page: 1, text: '第一页摘录', hint: { item: 0, char: 0 }, color: 0 })
    },
    state: () => ({ selecting: !!window.linkSelecting, count: selections.length, dragging: !!window.linkDragging }),
    triggerChildCaptureTransfer: () => {
      const childSpan = { nodeType: 1 }
      const origContains = layer.contains
      layer.contains = (el) => el === childSpan
      try {
        dragSel = { ptr: 9, page: '1', docId: 'd1', a: 0, b: 1 }
        window.linkDragging = true
        bodyEl?.dispatchEvent({ type: 'lostpointercapture', pointerId: 9, target: childSpan })
      } finally {
        layer.contains = origContains
      }
    },
    triggerLostCapture: () => {
      dragSel = { ptr: 9, page: 2, docId: 'd1', active: true, anchor: 0, cur: 1 }
      window.linkDragging = true
      bodyEl?.dispatchEvent({ type: 'lostpointercapture', pointerId: 9 })
    }
  })`, {
    readNoteLinks: async () => ({ version: 2, records: {} })
  })
  h.element('pageTotal').textContent = '5'
  h.element('pageJump').value = '1'
  // 第 1 页有文字进入选词态
  h.context.window.dispatchEvent({
    type: 'solace-ink-layout',
    detail: {
      docId: 'd1', page: 1, cssW: 400, cssH: 600, baseW: 400, baseH: 600,
      pageObj: { getTextContent: async () => ({ items: [{ str: '测试句子。', hasEOL: false }] }), getViewport: () => ({}) }
    }
  })
  await new Promise(r => setTimeout(r, 0))
  await h.api.openSelection()
  h.api.seed()
  assert.equal(h.api.state().selecting, true)

  // SPAN -> layer 隐式指针捕获交接期间的 lostpointercapture 不得误杀 dragSel
  h.api.triggerChildCaptureTransfer()
  assert.equal(h.api.state().dragging, true, '子项 SPAN 移交指针捕获给 layer 时不得中断 dragSel')

  // 翻到第 2 页纯图片/空白页：已有选集必须保留，不得退出选词丢弃第一页摘录（R5-38）
  h.element('pageJump').value = '2'
  h.context.window.dispatchEvent({
    type: 'solace-ink-layout',
    detail: {
      docId: 'd1', page: 2, cssW: 400, cssH: 600, baseW: 400, baseH: 600,
      pageObj: { getTextContent: async () => ({ items: [] }), getViewport: () => ({}) }
    }
  })
  await new Promise(r => setTimeout(r, 0))
  assert.equal(h.api.state().selecting, true, 'R5-38：已有选集时翻到空白页不得退出选词模式')
  assert.equal(h.api.state().count, 1, 'R5-38：已收集的跨页摘录必须保留')

  // lostpointercapture 清理 window.linkDragging（R5-10）
  h.api.triggerLostCapture()
  assert.equal(h.api.state().dragging, false, 'R5-10：lostpointercapture 必须复位 window.linkDragging')
})

test('R5-47 / R5-48 / R5-50：mobile.css reduced-motion、color-mix 静态回退与安全区哨兵', () => {
  const css = readFileSync(new URL('../mobile-web/css/mobile.css', import.meta.url), 'utf8')
  const rmIdx = css.lastIndexOf('@media (prefers-reduced-motion: reduce)')
  assert.ok(rmIdx > 0, '缺少 prefers-reduced-motion 规则块')
  const rmTail = css.slice(rmIdx)
  for (const sel of ['.tools-trigger:active', '.doc-info-ico:active', '.doc-info-open:active', '#btnToc:active', '#pageDial .dial-hud-back:active']) {
    assert.ok(rmTail.includes(sel), `R5-48: reduced-motion 尾部块缺少 ${sel}`)
  }
  assert.match(css, /\.preview-zoom \.btn-ghost \+ \.btn-ghost\s*\{[^}]*border-left:\s*1px solid var\(--line\);[^}]*color-mix\(/, 'R5-47: color-mix 前须有静态回退声明')
  assert.match(css, /@media \(min-width:\s*900px\)\s*\{[\s\S]*?\.sidebar\s*\{[^}]*safe-area-inset-top/, 'R5-50: 宽屏侧栏须包含 safe-area-inset-top')
})

/* ---- F1 空白画板与 F2 书写态下拉草稿回归测试 ---- */

test('boot.mjs 返回键优先级：__scratchClose 须排在 window.inkActive 之前', () => {
  const bootSrc = readFileSync(new URL('../bridge/boot.mjs', import.meta.url), 'utf8')
  const scratchIdx = bootSrc.indexOf('window.__scratchClose?.()')
  const inkIdx = bootSrc.indexOf('if (window.inkActive)')
  assert.ok(scratchIdx > 0 && inkIdx > 0 && scratchIdx < inkIdx, '返回键链中草稿关闭应优先于退出标注')
})

test('scratch-open 仲裁：阻断自动沉浸、抑制章节提醒并隐藏表冠右缘把手', () => {
  // 1. immersive.js：scratch-open 期间不进沉浸
  const imm = uiHarness('immersive', `({ working, body })`, {})
  imm.element('previewOverlay').hidden = false
  imm.context.document.body.classList.add('scratch-open')
  assert.equal(imm.api.working(), true, 'scratch-open 期间必须处于工作态，阻止进入沉浸')

  // 2. chapter-prompt.js：scratch-open 期间抑制章节总结
  const cp = uiHarness('chapter-prompt', `({ shown: () => !!(bar && !bar.hidden) })`, {})
  cp.element('previewOverlay').hidden = false
  cp.context.document.body.classList.add('scratch-open')
  cp.context.window.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'd1', page: 1 } })
  cp.context.window.dispatchEvent({
    type: 'solace-outline',
    detail: { items: [{ title: '第一章', page: 1, depth: 0 }, { title: '第二章', page: 11, depth: 0 }] }
  })
  cp.context.window.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'd1', page: 10 } })
  cp.context.window.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'd1', page: 11 } })
  assert.equal(cp.api.shown(), false, 'scratch-open 期间不得弹出章节总结胶囊')

  // 3. dial.js：scratch-open 期间隐藏 #dialEdge 且点击不展开表冠
  const source = readFileSync(new URL('../mobile-web/js/mobile/dial.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
  const dialCore = readFileSync(new URL('../mobile-web/js/mobile/dial-core.mjs', import.meta.url), 'utf8').replace(/^export /gm, '')
  const dialSound = readFileSync(new URL('../mobile-web/js/mobile/dial-sound.mjs', import.meta.url), 'utf8').replace(/^export /gm, '')
  const chapCore = readFileSync(new URL('../mobile-web/js/mobile/chapter-prompt.mjs', import.meta.url), 'utf8').replace(/^export /gm, '')
  const byId = new Map()
  const makeNode = (tag = '', id = '') => {
    const listeners = new Map()
    const node = {
      tag, id, hidden: false, textContent: '', value: '', dataset: {}, children: [],
      classList: stubClassList(), style: stubStyle(),
      setAttribute () {}, getAttribute () { return null },
      appendChild (c) { node.children.push(c); if (c.id) byId.set(c.id, c); return c },
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) { for (const fn of listeners.get(ev.type) || []) fn(ev) },
      querySelector (s) { return s.startsWith('#') ? byId.get(s.slice(1)) || null : null },
      getBoundingClientRect () { return { left: 0, top: 0, width: 100, height: 100 } },
      contains () { return false }, closest () { return null }, set innerHTML (_) {}
    }
    if (id) byId.set(id, node)
    return node
  }
  const overlay = makeNode('div', 'previewOverlay')
  const pageTotal = makeNode('span', 'pageTotal'); pageTotal.textContent = '100'
  makeNode('input', 'pageJump').value = '5'
  const docBody = makeNode('body')
  const win = makeNode('window')
  win.solace = { isMobile: true, getLibrary: async () => ({ settings: {} }) }
  win.matchMedia = () => ({ matches: false })
  runInNewContext(`${chapCore}\n${dialCore}\n${dialSound}\n${source}`, {
    window: win,
    document: { body: docBody, getElementById: id => byId.get(id) || null, querySelector: () => null, createElement: t => makeNode(t), createElementNS: (_n, t) => makeNode(t) },
    console, setTimeout: () => 1, clearTimeout () {}, requestAnimationFrame: () => 1, cancelAnimationFrame () {},
    performance: { now: () => 1000 }, CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } }, jumpPage () {}
  })
  win.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: 'd1', page: 5 } })
  const edge = byId.get('dialEdge')
  assert.equal(edge.hidden, false)
  docBody.classList.add('scratch-open')
  edge.dispatchEvent({ type: 'pointerdown', pointerId: 1, clientX: 495, clientY: 200, preventDefault () {}, stopPropagation () {} })
  assert.equal(docBody.classList.contains('dial-open'), false, 'scratch-open 期间右缘把手不得展开表冠')
})

test('board-library.js：运行时在 #topbarMoreMenu 首项注入 #btnBoards（零 sync 补丁）', () => {
  const source = readFileSync(new URL('../mobile-web/js/mobile/board-library.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
  const makeNode = (tag = '', id = '') => {
    const node = {
      tag, id, children: [], attrs: {}, listeners: new Map(),
      get firstElementChild () { return node.children[0] || null },
      get firstChild () { return node.children[0] || null },
      setAttribute (k, v) { node.attrs[k] = v },
      addEventListener (t, fn) { const l = node.listeners.get(t) || []; l.push(fn); node.listeners.set(t, l) },
      insertBefore (c, ref) {
        const idx = ref ? node.children.indexOf(ref) : -1
        if (idx >= 0) node.children.splice(idx, 0, c)
        else node.children.push(c)
        return c
      }
    }
    return node
  }
  const existing = makeNode('button', 'btnPalette')
  const menu = makeNode('div', 'topbarMoreMenu')
  menu.children.push(existing)
  const doc = {
    body: makeNode('body'),
    getElementById: (id) => (id === 'topbarMoreMenu' ? menu : null),
    createElement: (t) => makeNode(t)
  }
  const win = makeNode('window')
  runInNewContext(source.replace(/^export /gm, ''), {
    window: win, document: doc, localStorage: { getItem: () => null, setItem () {} },
    askChoice: async () => null, askConfirm: async () => null, askText: async () => null,
    esc: s => String(s), fmtRel: () => '刚刚', openBoardEditor () {}, ...sketchBg, ...boardTitle, ...sketchZoom
  })
  assert.equal(menu.children.length, 2)
  assert.equal(menu.children[0].id, 'btnBoards', '「✎ 画板」应插入溢出菜单首项')
  assert.equal(menu.children[1].id, 'btnPalette')
})

test('scratch-pad.js：把手显隐、轻点展开/退出标注收起、清空撤销与保存为画板', async () => {
  const createdBoards = []
  let clearedScratch = 0
  let savedThumb = 0
  const scratchSrc = readFileSync(new URL('../mobile-web/js/mobile/scratch-pad.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')

  const byId = new Map()
  const makeNode = (tag = '', id = '') => {
    const listeners = new Map()
    const node = {
      tag, id, hidden: false, disabled: false, textContent: '', value: '',
      dataset: {}, children: [], classList: stubClassList(), style: stubStyle(),
      setAttribute () {}, getAttribute () { return null },
      appendChild (c) { node.children.push(c); if (c.id) byId.set(c.id, c); return c },
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) { for (const fn of listeners.get(ev.type) || []) fn(ev) },
      querySelector (s) {
        if (s.includes('.ink-dot')) return dotNode
        if (s.includes('.ink-wl')) return wlNode
        if (s.startsWith('#')) return byId.get(s.slice(1)) || null
        if (s === '.scratch-stage-host') return stageHost
        if (s === '.scratch-grip') return gripNode
        return null
      },
      querySelectorAll (s) {
        if (s === '.scratch-tool') return [penBtn, eraserBtn]
        if (s === 'button[data-val]') return []
        return []
      },
      closest () { return null }
    }
    if (id) byId.set(id, node)
    return node
  }
  const overlay = makeNode('div', 'previewOverlay')
  const titleEl = makeNode('span', 'previewTitle'); titleEl.textContent = '算法导论'
  const pageJump = makeNode('input', 'pageJump'); pageJump.value = '42'
  const stageHost = makeNode('div')
  const gripNode = makeNode('div')
  const dotNode = makeNode('span')
  const wlNode = makeNode('span')
  const penBtn = makeNode('button'); penBtn.dataset = { tool: 'pen' }
  const eraserBtn = makeNode('button'); eraserBtn.dataset = { tool: 'eraser' }
  const undoBtn = makeNode('button', 'btnScratchUndo')
  const redoBtn = makeNode('button', 'btnScratchRedo')
  const colorBtn = makeNode('button', 'btnScratchColor')
  const widthBtn = makeNode('button', 'btnScratchWidth')
  const bgBtn = makeNode('button', 'btnScratchBg')
  const clearBtn = makeNode('button', 'btnScratchClear')
  const saveBtn = makeNode('button', 'btnScratchSave')
  const hideBtn = makeNode('button', 'btnScratchHide')
  const undoPill = makeNode('div', 'scratchUndoPill')
  const quickUndoBtn = makeNode('button', 'btnScratchQuickUndo')
  makeNode('div', 'scratchPalette')
  makeNode('div', 'scratchWidths')
  makeNode('div', 'scratchBgPop')
  // 让 panel.innerHTML 挂载子引用到 byId
  const docBody = makeNode('body')
  const win = makeNode('window')
  win.innerWidth = 1000; win.innerHeight = 1400
  win.inkActive = true
  win.__inkPenState = () => ({ color: '#e03131', width: 2.5 })
  win.toast = () => {}
  win.solace = {
    readScratch: async () => ({ version: 1, bg: { pattern: 'dot', paper: 'ivory', spacing: 24 }, size: { w: 1000, h: 1400 }, strokes: [] }),
    writeScratch: async () => true,
    clearScratch: async () => { clearedScratch++; return true },
    createBoard: async (p) => { createdBoards.push(p); return { id: ID, ...p } },
    setBoardThumb: async () => { savedThumb++; return true }
  }

  let surfaceStrokes = []
  let surfaceUndo = []
  let surfaceCfg = null
  const mockSurfaceFactory = (cfg) => {
    surfaceCfg = cfg
    return {
      setPage (s) { surfaceStrokes = s.slice() },
      getPage () { return surfaceStrokes.slice() },
      setBg () {}, setSize () {}, resize () {},
      canUndo: () => surfaceUndo.length > 0,
      canRedo: () => false,
      clear () {
        if (!surfaceStrokes.length) return false
        surfaceUndo.push(surfaceStrokes.slice())
        surfaceStrokes = []
        cfg.onChange?.(surfaceStrokes)
        return true
      },
      undo () {
        const prev = surfaceUndo.pop()
        if (!prev) return false
        surfaceStrokes = prev
        cfg.onChange?.(surfaceStrokes)
        return true
      },
      redo: () => false,
      renderThumbnail: () => 'data:image/jpeg;base64,AA=='
    }
  }

  let obsCb = null
  const makePanel = (tag) => {
    const n = makeNode(tag)
    Object.defineProperty(n, 'innerHTML', {
      set () {},
      get () { return '' }
    })
    return n
  }
  runInNewContext(scratchSrc, {
    window: win,
    document: {
      body: docBody,
      documentElement: { dataset: { theme: 'paper' } },
      getElementById: (id) => byId.get(id) || null,
      createElement: (t) => makePanel(t)
    },
    console,
    localStorage: { getItem: () => null, setItem () {} },
    setTimeout: () => 1, clearTimeout () {},
    performance: { now: () => 1000 },
    CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } },
    MutationObserver: class { constructor (cb) { obsCb = cb } observe () {} },
    createSketchSurface: mockSurfaceFactory,
    ...sketchBg,
    ...scratchCore,
    ...strokeInput,
    ...writingPanel
  })

  // 确保所需按钮在 querySelector 可达
  assert.ok(undoBtn && redoBtn && colorBtn && widthBtn && bgBtn && quickUndoBtn)
  win.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: ID, page: 42 } })

  const tab = byId.get('scratchTab')
  const panel = byId.get('scratchPanel')
  assert.equal(tab.hidden, false, '标注激活态应显示下拉把手')

  // 轻点把手展开草稿
  tab.dispatchEvent({ type: 'pointerdown', pointerId: 1, clientX: 500, clientY: 60, preventDefault () {}, stopPropagation () {} })
  tab.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 500, clientY: 60 })
  await settle()
  assert.equal(panel.hidden, false)
  assert.equal(docBody.classList.contains('scratch-open'), true)
  assert.equal(tab.hidden, true, '展开态应隐藏把手')

  // 模拟落笔 → 一键清空 →  quickUndo 找回 → 保存为画板
  surfaceStrokes = [{ tool: 'pen', color: '#e03131', width: 2.5, pressure: 0, pts: [1, 1, 2, 2] }]
  surfaceCfg.onChange(surfaceStrokes)
  clearBtn.dispatchEvent({ type: 'click' })
  assert.equal(surfaceStrokes.length, 0)
  assert.equal(undoPill.hidden, false, '清空后应显示 5s 内可撤销小条')
  quickUndoBtn.dispatchEvent({ type: 'click' })
  assert.equal(surfaceStrokes.length, 1, '点撤销应恢复刚才清空的草稿')

  saveBtn.dispatchEvent({ type: 'click' })
  await settle()
  assert.equal(createdBoards.length, 1)
  assert.deepEqual(
    { docId: createdBoards[0].origin.docId, docTitle: createdBoards[0].origin.docTitle, page: createdBoards[0].origin.page },
    { docId: ID, docTitle: '算法导论', page: 42 }
  )
  assert.match(createdBoards[0].title, /^《算法导论》P\.42 草稿/)
  assert.equal(savedThumb, 1)
  assert.ok(clearedScratch >= 1)
  assert.equal(panel.hidden, true, '保存后应自动收起草稿')
  assert.equal(docBody.classList.contains('scratch-open'), false)

  // 与画笔解耦：退出手写标注时草稿不强关，关闭阅读预览才收起
  tab.dispatchEvent({ type: 'pointerdown', pointerId: 2, clientX: 500, clientY: 60, preventDefault () {}, stopPropagation () {} })
  tab.dispatchEvent({ type: 'pointerup', pointerId: 2, clientX: 500, clientY: 60 })
  assert.equal(docBody.classList.contains('scratch-open'), true)
  win.inkActive = false
  obsCb?.()
  assert.equal(docBody.classList.contains('scratch-open'), true, '退出画笔标注不应强行关闭小画板')
  assert.equal(panel.hidden, false)
  overlay.hidden = true
  win.dispatchEvent({ type: 'solace-ink-close' })
  assert.equal(docBody.classList.contains('scratch-open'), false, '关闭阅读预览应自动收起小画板')
  assert.equal(panel.hidden, true)
  assert.equal(tab.hidden, true)
  assert.equal(typeof win.__scratchClose, 'function')
  assert.equal(hideBtn.tag, 'button')
})

test('sketch-surface.js：allowZoom 下支持双指捏合缩放与拖拽、打断半途笔画、防残留落笔及 destroy 清理监听', () => {
  const surfSrc = readFileSync(new URL('../mobile-web/js/mobile/sketch-surface.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^export /gm, '')

  const hostListeners = new Map()
  const winListeners = new Map()
  let stageNode = null
  const makeCv = () => ({
    width: 0, height: 0, className: '', style: stubStyle(),
    getContext: () => ({
      fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, lineCap: '', lineJoin: '',
      globalCompositeOperation: 'source-over',
      save () {}, restore () {}, setTransform () {}, clearRect () {}, fillRect () {},
      beginPath () {}, moveTo () {}, lineTo () {}, closePath () {}, arc () {}, stroke () {}, fill () {}, drawImage () {}
    })
  })
  const host = {
    clientWidth: 800, clientHeight: 1000,
    appendChild (c) { stageNode = c; return c },
    getBoundingClientRect () { return { left: 0, top: 0, width: 800, height: 1000 } },
    addEventListener (t, fn) { const l = hostListeners.get(t) || []; l.push(fn); hostListeners.set(t, l) },
    removeEventListener (t, fn) { hostListeners.set(t, (hostListeners.get(t) || []).filter(f => f !== fn)) },
    dispatchEvent (ev) { for (const fn of [...(hostListeners.get(ev.type) || [])]) fn(ev) },
    setPointerCapture () {}
  }
  const makeStage = () => {
    const n = {
      className: '', style: stubStyle(), children: [], removed: false,
      append (...args) { n.children.push(...args) },
      remove () { n.removed = true },
      getBoundingClientRect () {
        const w = parseFloat(n.style.width) || 600
        const h = parseFloat(n.style.height) || 800
        const m = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(n.style.transform || '')
        const x = m ? parseFloat(m[1]) : 0
        const y = m ? parseFloat(m[2]) : 0
        return { left: x, top: y, right: x + w, bottom: y + h, width: w, height: h }
      }
    }
    return n
  }
  const win = {
    devicePixelRatio: 2,
    addEventListener (t, fn) { const l = winListeners.get(t) || []; l.push(fn); winListeners.set(t, l) },
    removeEventListener (t, fn) { winListeners.set(t, (winListeners.get(t) || []).filter(f => f !== fn)) }
  }
  const doc = {
    createElement (tag) {
      if (tag === 'canvas') return makeCv()
      if (!stageNode && tag === 'div') return makeStage()
      return { className: '', style: stubStyle() }
    }
  }
  const views = []
  let changes = 0
  const createSurface = runInNewContext(`${surfSrc}\n;createSketchSurface`, {
    window: win, document: doc, console,
    requestAnimationFrame: fn => fn(),
    getStroke: () => [[0, 0], [1, 0], [1, 1]],
    ...inkLive, ...strokeInput, splitStroke, ...inkRender, ...sketchBg, ...sketchZoom
  })
  const surface = createSurface({
    host,
    size: { w: 1000, h: 1414 },
    bg: { pattern: 'dot', paper: 'ivory', spacing: 24 },
    getTool: () => ({ tool: 'pen', color: '#212529', width: 2.5 }),
    onChange: () => { changes++ },
    onViewChange: (v) => views.push(v),
    allowZoom: true
  })

  assert.equal(views.at(-1).zoom, 1)
  assert.equal(views.at(-1).isDefault, true)

  // 1. 第一指落画纸起笔，随后第二指落下：立刻取消半途笔画（不提交）并进入双指捏合
  host.dispatchEvent({ type: 'pointerdown', pointerId: 1, pointerType: 'touch', button: 0, clientX: 350, clientY: 450, preventDefault () {} })
  host.dispatchEvent({ type: 'pointerdown', pointerId: 2, pointerType: 'touch', button: 0, clientX: 450, clientY: 450, preventDefault () {} })
  assert.equal(surface.getPage().length, 0, '双指进入捏合时必须取消第一指未落定的笔画')
  assert.equal(changes, 0)

  // 2. 双指拉开至 2 倍并向下移动 40px
  host.dispatchEvent({ type: 'pointermove', pointerId: 1, pointerType: 'touch', clientX: 300, clientY: 490, preventDefault () {} })
  host.dispatchEvent({ type: 'pointermove', pointerId: 2, pointerType: 'touch', clientX: 500, clientY: 490, preventDefault () {} })
  assert.equal(views.at(-1).zoom, 2)
  assert.equal(views.at(-1).isDefault, false)
  assert.match(stageNode.style.transform, /scale\(2\.00000\)/)

  // 3. 抬起其中一指落定：stage 宽变为 2x，另一指仍在屏上期间不得误起新笔画
  host.dispatchEvent({ type: 'pointerup', pointerId: 1, pointerType: 'touch', clientX: 300, clientY: 490 })
  assert.match(stageNode.style.transform, /translate3d\(.+0\)$/)
  host.dispatchEvent({ type: 'pointermove', pointerId: 2, pointerType: 'touch', clientX: 520, clientY: 500, preventDefault () {} })
  host.dispatchEvent({ type: 'pointerup', pointerId: 2, pointerType: 'touch', clientX: 520, clientY: 500 })
  assert.equal(surface.getPage().length, 0, '捏合后抬起第一指期间不得残留落笔')

  // 4. resetView 复位回 100% 居中，destroy 移除 host 监听
  surface.resetView()
  assert.equal(views.at(-1).zoom, 1)
  assert.equal(views.at(-1).isDefault, true)
  surface.destroy()
  assert.equal(stageNode.removed, true)
  assert.equal(hostListeners.get('pointerdown').length, 0, 'destroy 须移除宿主上的全部监听防跨会话叠加')
  assert.equal(winListeners.get('pointerup').length, 0)
})

test('sketch-surface.js：横竖屏切换时纸张重新居中适应，且绘制回调携带坐标用于工具栏邻近防闪动', () => {
  const surfSrc = readFileSync(new URL('../mobile-web/js/mobile/sketch-surface.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^export /gm, '')

  let stageNode = null
  const hostListeners = new Map()
  const host = {
    clientWidth: 800, clientHeight: 1200,
    appendChild (c) { stageNode = c; return c },
    getBoundingClientRect () { return { left: 0, top: 0, width: host.clientWidth, height: host.clientHeight } },
    addEventListener (t, fn) { const l = hostListeners.get(t) || []; l.push(fn); hostListeners.set(t, l) },
    removeEventListener (t, fn) { hostListeners.set(t, (hostListeners.get(t) || []).filter(f => f !== fn)) },
    dispatchEvent (ev) { for (const fn of [...(hostListeners.get(ev.type) || [])]) fn(ev) },
    setPointerCapture () {}
  }
  const makeCv = () => ({
    width: 0, height: 0, className: '', style: stubStyle(),
    getContext: () => ({
      fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, lineCap: '', lineJoin: '',
      globalCompositeOperation: 'source-over',
      save () {}, restore () {}, setTransform () {}, clearRect () {}, fillRect () {},
      beginPath () {}, moveTo () {}, lineTo () {}, closePath () {}, arc () {}, stroke () {}, fill () {}, drawImage () {}
    })
  })
  const makeStage = () => {
    const n = {
      className: '', style: stubStyle(), children: [], removed: false,
      append (...args) { n.children.push(...args) },
      remove () { n.removed = true },
      getBoundingClientRect () {
        const w = parseFloat(n.style.width) || 600
        const h = parseFloat(n.style.height) || 800
        const m = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(n.style.transform || '')
        const x = m ? parseFloat(m[1]) : 0
        const y = m ? parseFloat(m[2]) : 0
        return { left: x, top: y, right: x + w, bottom: y + h, width: w, height: h }
      }
    }
    return n
  }
  const win = { devicePixelRatio: 1, addEventListener () {}, removeEventListener () {} }
  const doc = {
    createElement (tag) {
      if (tag === 'canvas') return makeCv()
      if (!stageNode && tag === 'div') return makeStage()
      return { className: '', style: stubStyle() }
    }
  }
  const views = []
  const stateCalls = []
  const moveCalls = []
  const createSurface = runInNewContext(`${surfSrc}\n;createSketchSurface`, {
    window: win, document: doc, console,
    requestAnimationFrame: fn => fn(),
    getStroke: () => [[0, 0], [1, 0], [1, 1]],
    ...inkLive, ...strokeInput, splitStroke, ...inkRender, ...sketchBg, ...sketchZoom
  })
  const surface = createSurface({
    host,
    size: { w: 1000, h: 1414 },
    bg: { pattern: 'dot', paper: 'ivory', spacing: 24 },
    stagePad: { top: 16, right: 16, bottom: 68, left: 16 },
    getTool: () => ({ tool: 'pen', color: '#212529', width: 2.5 }),
    onDrawStateChange: (on, pt) => stateCalls.push({ on, pt }),
    onDrawMove: (pt) => moveCalls.push(pt),
    onViewChange: (v) => views.push(v),
    allowZoom: true
  })

  // 1. 竖屏 800x1200 → 切到横屏 1200x800：默认适应视角必须重新居中适应新视口
  host.clientWidth = 1200
  host.clientHeight = 800
  surface.resize()
  const landscapeFit = sketchZoom.fitBoardRect(1200, 800, 1000, 1414, { top: 16, right: 16, bottom: 68, left: 16 })
  assert.equal(views.at(-1).isDefault, true, '旋屏后默认适应态应保持 isDefault=true')
  assert.equal(views.at(-1).panX, landscapeFit.centerX)
  assert.equal(views.at(-1).panY, landscapeFit.centerY)
  assert.equal(parseInt(stageNode.style.height, 10), landscapeFit.baseH)

  // 2. 落笔与移动回调携带屏幕坐标
  const cx = landscapeFit.centerX + 50
  const cy = landscapeFit.centerY + 50
  host.dispatchEvent({ type: 'pointerdown', pointerId: 1, pointerType: 'pen', button: 0, clientX: cx, clientY: cy, preventDefault () {} })
  host.dispatchEvent({ type: 'pointermove', pointerId: 1, pointerType: 'pen', clientX: cx + 10, clientY: cy + 10, preventDefault () {} })
  host.dispatchEvent({ type: 'pointerup', pointerId: 1, pointerType: 'pen', clientX: cx + 10, clientY: cy + 10 })
  assert.equal(stateCalls[0].on, true)
  assert.deepEqual({ clientX: stateCalls[0].pt.clientX, clientY: stateCalls[0].pt.clientY }, { clientX: cx, clientY: cy })
  assert.deepEqual({ clientX: moveCalls[0].clientX, clientY: moveCalls[0].clientY }, { clientX: cx + 10, clientY: cy + 10 })
  assert.equal(stateCalls.at(-1).on, false)
})

test('board-editor.js：书写远离底栏时不闪动；邻近底栏连写期间稳定淡隐，停笔延迟后恢复，支持收折圆钮', async () => {
  const edSrc = readFileSync(new URL('../mobile-web/js/mobile/board-editor.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^export /gm, '')

  const byId = new Map()
  const makeNode = (tag = '', id = '') => {
    const listeners = new Map()
    const node = {
      tag, id, hidden: false, disabled: false, open: false, textContent: '', value: '',
      dataset: {}, children: [], classList: stubClassList(), style: stubStyle(),
      showModal () { node.open = true },
      close () { node.open = false },
      setAttribute () {}, getAttribute () { return null },
      appendChild (c) { node.children.push(c); if (c.id) byId.set(c.id, c); return c },
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) { for (const fn of listeners.get(ev.type) || []) fn(ev) },
      querySelector (s) {
        if (s.includes('.ink-dot')) return dotNode
        if (s.includes('.ink-wl')) return wlNode
        if (s.startsWith('#')) return byId.get(s.slice(1)) || null
        return null
      },
      querySelectorAll () { return [] },
      closest () { return null },
      getBoundingClientRect () {
        if (node.id === 'boardToolbar') return { left: 200, top: 700, right: 600, bottom: 744, width: 400, height: 44 }
        if (node.id === 'btnBoardFab') return { left: 740, top: 700, right: 782, bottom: 742, width: 42, height: 42 }
        return { left: 0, top: 0, right: 800, bottom: 760, width: 800, height: 760 }
      }
    }
    if (id) byId.set(id, node)
    return node
  }
  const dotNode = makeNode('span')
  const wlNode = makeNode('span')
  const toolbarNode = makeNode('div', 'boardToolbar')
  const fabNode = makeNode('button', 'btnBoardFab')
  const collapseBtn = makeNode('button', 'btnBoardCollapse')
  const stageHost = makeNode('div', 'boardStageHost')
  for (const id of [
    'boardEditorDialog', 'btnBoardBack', 'boardEdTitle', 'btnBoardZoom', 'btnBoardBg',
    'boardBgPop', 'btnBoardPrevPage', 'boardPageInd', 'btnBoardNextPage', 'btnBoardAddPage',
    'btnBoardMore', 'boardMorePop', 'btnBoardDelPage', 'btnBoardMoveUp', 'btnBoardMoveDown',
    'btnBoardFlipSize', 'btnBoardUndo', 'btnBoardRedo', 'btnBoardColor', 'boardPalette',
    'btnBoardWidth', 'boardWidths', 'btnBoardClear', 'boardFabIco', 'boardFabDot'
  ]) makeNode('div', id)

  const dlgNode = byId.get('boardEditorDialog')
  Object.defineProperty(dlgNode, 'innerHTML', { set () {}, get () { return '' } })
  const docBody = {
    appendChild (c) { return c },
    addEventListener () {},
    classList: stubClassList()
  }
  const timers = new Map()
  let timerSeq = 1
  const win = {
    solace: {
      readBoard: async (id) => ({
        id, version: 1, title: '测试板',
        bg: { pattern: 'dot', paper: 'ivory', spacing: 24 },
        size: { w: 1000, h: 1414 },
        pages: [{ strokes: [] }]
      }),
      writeBoard: async () => true,
      setBoardThumb: async () => true,
      listBoards: async () => []
    },
    addEventListener () {}, removeEventListener () {},
    dispatchEvent () {},
    toast () {}
  }
  let surfCfg = null
  const mod = runInNewContext(`${edSrc}\n;({ openBoardEditor })`, {
    window: win,
    document: { body: docBody, getElementById: id => byId.get(id) || null, createElement: t => makeNode(t) },
    console,
    localStorage: { getItem: () => null, setItem () {} },
    CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } },
    setTimeout (fn, ms) { const id = timerSeq++; timers.set(id, { fn, ms }); return id },
    clearTimeout (id) { timers.delete(id) },
    requestAnimationFrame: fn => fn(),
    cancelAnimationFrame () {},
    askChoice: async () => null, askConfirm: async () => null, askText: async () => null,
    createSketchSurface (cfg) {
      surfCfg = cfg
      return {
        setPage () {}, getPage: () => [], setBg () {}, setSize () {},
        getHistory: () => ({ undo: [], redo: [] }), setHistory () {},
        canUndo: () => false, canRedo: () => false,
        resize () {}, resetView () {}, destroy () {}, renderThumbnail: () => 'data:image/jpeg;base64,AA=='
      }
    },
    ...sketchBg, ...sketchZoom, ...boardTitle, ...strokeInput, ...writingPanel
  })

  await mod.openBoardEditor(ID)
  assert.ok(surfCfg, '应初始化 sketch surface')

  // 1. 纸面上半部远离工具栏落笔抬笔：绝不淡隐工具栏
  surfCfg.onDrawStateChange(true, { clientX: 300, clientY: 200 })
  assert.equal(toolbarNode.classList.contains('ink-faded'), false, '远离工具栏书写不得淡隐底栏')
  surfCfg.onDrawStateChange(false)
  assert.equal(toolbarNode.classList.contains('ink-faded'), false)

  // 2. 落笔滑入或起始于底栏邻近区：立即淡隐
  surfCfg.onDrawStateChange(true, { clientX: 350, clientY: 675 })
  assert.equal(toolbarNode.classList.contains('ink-faded'), true, '邻近底栏书写应平滑淡隐')
  surfCfg.onDrawStateChange(false)
  // 刚抬笔时进入 950ms 滞回冷却，尚未恢复，避免连笔之间闪动
  assert.equal(toolbarNode.classList.contains('ink-faded'), true, '抬笔瞬间仍在冷却期，不得闪烁恢复')
  const pendingTimer = [...timers.values()].find(t => t.ms >= 900)
  assert.ok(pendingTimer, '应设置防闪动延迟恢复定时器')

  // 在冷却期内再次靠近底栏下笔：定时器取消且保持淡隐，零闪动
  surfCfg.onDrawStateChange(true, { clientX: 360, clientY: 680 })
  assert.equal(toolbarNode.classList.contains('ink-faded'), true)
  surfCfg.onDrawStateChange(false)
  const restoreTimer = [...timers.values()].find(t => t.ms >= 900)
  restoreTimer.fn()
  assert.equal(toolbarNode.classList.contains('ink-faded'), false, '停止在底栏附近书写超过冷却期后恢复显形')

  // 3. 收折与展开圆钮
  collapseBtn.dispatchEvent({ type: 'click' })
  assert.equal(toolbarNode.hidden, true)
  assert.equal(fabNode.hidden, false, '收折后应显示右下角悬浮圆钮')
  fabNode.dispatchEvent({ type: 'click' })
  assert.equal(toolbarNode.hidden, false)
  assert.equal(fabNode.hidden, true)
  assert.equal(stageHost.id, 'boardStageHost')
})

test('board-editor.js：openBoardEditor 防重入、写失败重排重试、关闭写失败弹窗保护不静默丢稿', async () => {
  const edSrc = readFileSync(new URL('../mobile-web/js/mobile/board-editor.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^export /gm, '')

  const byId = new Map()
  const makeNode = (tag = '', id = '') => {
    const listeners = new Map()
    const node = {
      tag, id, hidden: false, disabled: false, open: false, textContent: '', value: '',
      dataset: {}, children: [], classList: stubClassList(), style: stubStyle(),
      showModal () { node.open = true; showModalCalls++ },
      close () { node.open = false },
      setAttribute () {}, getAttribute () { return null },
      appendChild (c) { node.children.push(c); if (c.id) byId.set(c.id, c); return c },
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) { for (const fn of listeners.get(ev.type) || []) fn(ev) },
      querySelector (s) {
        if (s.includes('.ink-dot')) return dotNode
        if (s.includes('.ink-wl')) return wlNode
        if (s.startsWith('#')) return byId.get(s.slice(1)) || null
        return null
      },
      querySelectorAll () { return [] },
      closest () { return null },
      getBoundingClientRect () { return { left: 0, top: 0, right: 800, bottom: 760, width: 800, height: 760 } }
    }
    if (id) byId.set(id, node)
    return node
  }
  const dotNode = makeNode('span')
  const wlNode = makeNode('span')
  for (const id of [
    'boardEditorDialog', 'btnBoardBack', 'boardEdTitle', 'btnBoardZoom', 'btnBoardBg',
    'boardBgPop', 'btnBoardPrevPage', 'boardPageInd', 'btnBoardNextPage', 'btnBoardAddPage',
    'btnBoardMore', 'boardMorePop', 'btnBoardDelPage', 'btnBoardMoveUp', 'btnBoardMoveDown',
    'btnBoardFlipSize', 'btnBoardUndo', 'btnBoardRedo', 'btnBoardColor', 'boardPalette',
    'btnBoardWidth', 'boardWidths', 'btnBoardClear', 'btnBoardCollapse', 'btnBoardFab',
    'boardFabIco', 'boardFabDot', 'boardToolbar', 'boardStageHost'
  ]) makeNode('div', id)

  const dlgNode = byId.get('boardEditorDialog')
  Object.defineProperty(dlgNode, 'innerHTML', { set () {}, get () { return '' } })
  const backBtn = byId.get('btnBoardBack')
  const readGate = deferred()
  let showModalCalls = 0
  let createSurfaceCalls = 0
  let destroySurfaceCalls = 0
  let writeFails = true
  let writeCalls = 0
  let confirmReply = null
  const confirmTitles = []
  const timers = new Map()
  let timerSeq = 1
  const strokeList = [{ tool: 'pen', color: '#212529', width: 2.5, pressure: 0, pts: [1, 1, 2, 2] }]
  let surfCfg = null

  const win = {
    solace: {
      readBoard: async (id) => {
        await readGate.promise
        return {
          id, version: 1, title: '测试板',
          bg: { pattern: 'dot', paper: 'ivory', spacing: 24 },
          size: { w: 1000, h: 1414 },
          pages: [{ strokes: [] }]
        }
      },
      writeBoard: async () => {
        writeCalls++
        if (writeFails) throw new Error('ENOSPC')
        return true
      },
      setBoardThumb: async () => true,
      listBoards: async () => []
    },
    addEventListener () {}, removeEventListener () {}, dispatchEvent () {}, toast () {}
  }

  const mod = runInNewContext(`${edSrc}\n;({ openBoardEditor, flushSave })`, {
    window: win,
    document: { body: { appendChild: c => c, addEventListener () {}, classList: stubClassList() }, getElementById: id => byId.get(id) || null, createElement: t => makeNode(t) },
    console,
    localStorage: { getItem: () => null, setItem () {} },
    CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } },
    setTimeout (fn, ms) { const id = timerSeq++; timers.set(id, { fn, ms }); return id },
    clearTimeout (id) { timers.delete(id) },
    requestAnimationFrame: fn => fn(),
    cancelAnimationFrame () {},
    askChoice: async () => null,
    askConfirm: async (opt) => { confirmTitles.push(opt.title); return confirmReply },
    askText: async () => null,
    createSketchSurface (cfg) {
      createSurfaceCalls++
      surfCfg = cfg
      return {
        setPage () {}, getPage: () => strokeList.slice(), setBg () {}, setSize () {},
        getHistory: () => ({ undo: [], redo: [] }), setHistory () {},
        canUndo: () => false, canRedo: () => false,
        resize () {}, resetView () {}, destroy () { destroySurfaceCalls++ }, renderThumbnail: () => 'data:image/jpeg;base64,AA=='
      }
    },
    ...sketchBg, ...sketchZoom, ...boardTitle, ...strokeInput, ...writingPanel
  })

  // 1. 并发连点 openBoardEditor：防重入只打开一次
  const p1 = mod.openBoardEditor(ID)
  const p2 = mod.openBoardEditor(ID)
  readGate.resolve()
  await Promise.all([p1, p2])
  assert.equal(showModalCalls, 1, '并发 openBoardEditor 只能 showModal 一次')
  assert.equal(createSurfaceCalls, 1, '并发 openBoardEditor 只能创建一次 surface')

  // 2. 落笔后写失败：必须重排重试定时器（不让 dirty 卡死）
  surfCfg.onChange()
  const ok1 = await mod.flushSave()
  assert.equal(ok1, false)
  assert.equal(writeCalls, 1)
  assert.ok([...timers.values()].some(t => t.ms >= 3000), '写失败后必须重排重试定时器')

  // 3. 关闭时写仍失败：弹确认框；用户取消则留在画板且不销毁 surface
  confirmReply = null
  backBtn.dispatchEvent({ type: 'click' })
  await settle()
  assert.equal(confirmTitles.length, 1)
  assert.match(confirmTitles[0], /保存失败/)
  assert.equal(dlgNode.open, true, '取消放弃退出时画板应保持打开')
  assert.equal(destroySurfaceCalls, 0, '留在画板不得销毁 surface 丢弃未保存笔迹')

  // 4. 用户确认放弃后才真正关闭
  confirmReply = { ok: true, checked: false }
  backBtn.dispatchEvent({ type: 'click' })
  await settle()
  assert.equal(dlgNode.open, false)
  assert.equal(destroySurfaceCalls, 1)
})

test('board-library.js：新建画板按钮在 await createBoard 期间防重入并禁用', async () => {
  const source = readFileSync(new URL('../mobile-web/js/mobile/board-library.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^export /gm, '')

  const byId = new Map()
  const makeNode = (tag = '', id = '') => {
    const listeners = new Map()
    const node = {
      tag, id, hidden: false, disabled: false, open: false, textContent: '', value: '', placeholder: '',
      dataset: {}, children: [], classList: stubClassList(), style: stubStyle(),
      get firstElementChild () { return node.children[0] || null },
      get firstChild () { return node.children[0] || null },
      showModal () { node.open = true },
      close () { node.open = false },
      setAttribute () {},
      appendChild (c) { node.children.push(c); return c },
      insertBefore (c) { node.children.push(c); return c },
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      querySelector (s) { return s.startsWith('#') ? (byId.get(s.slice(1)) || null) : null },
      querySelectorAll () { return [] },
      getContext: () => ({ fillStyle: '', strokeStyle: '', lineWidth: 1, save () {}, restore () {}, setTransform () {}, clearRect () {}, fillRect () {}, beginPath () {}, moveTo () {}, lineTo () {}, arc () {}, stroke () {}, fill () {} })
    }
    if (id) byId.set(id, node)
    return node
  }
  const newDlg = makeNode('dialog', 'boardNewDialog')
  Object.defineProperty(newDlg, 'innerHTML', { set () {}, get () { return '' } })
  for (const id of ['btnBoardNewClose', 'btnBoardNewCancel', 'btnBoardNewCreate', 'boardNewTitle', 'boardNewTitleHint', 'boardNewPreview', 'boardNewPattern', 'boardNewPaper', 'boardNewSpacing']) {
    makeNode('div', id)
  }
  const createBtn = byId.get('btnBoardNewCreate')
  const gate = deferred()
  let createCalls = 0
  const win = {
    innerWidth: 1000, innerHeight: 800,
    addEventListener () {}, toast () {},
    solace: {
      listBoards: async () => [],
      createBoard: async (p) => { createCalls++; await gate.promise; return { id: ID, title: p.title || '未命名画板' } }
    }
  }
  const mod = runInNewContext(`${source}\n;({ openNewBoardDialog })`, {
    window: win,
    document: { body: { appendChild: c => c }, getElementById: id => byId.get(id) || null, createElement: t => makeNode(t) },
    localStorage: { getItem: () => null, setItem () {} },
    askChoice: async () => null, askConfirm: async () => null, askText: async () => null,
    esc: s => String(s), fmtRel: () => '刚刚', openBoardEditor () {}, ...sketchBg, ...boardTitle, ...sketchZoom
  })

  mod.openNewBoardDialog()
  const c1 = createBtn.onclick()
  assert.equal(createBtn.disabled, true, 'createBoard 在途期间按钮应禁用')
  const c2 = createBtn.onclick()
  gate.resolve()
  await Promise.all([c1, c2])
  assert.equal(createCalls, 1, '连续双击创建按钮不得创建两份画板')
  assert.equal(createBtn.disabled, false, '创建结束后应恢复按钮状态')
})

test('scratch-pad.js：首次读盘整体保护 bg/size/strokes，存为画板期间新笔画不被清空', async () => {
  const scratchSrc = readFileSync(new URL('../mobile-web/js/mobile/scratch-pad.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')

  const byId = new Map()
  const makeNode = (tag = '', id = '') => {
    const listeners = new Map()
    const node = {
      tag, id, hidden: false, disabled: false, textContent: '', value: '',
      dataset: {}, children: [], classList: stubClassList(), style: stubStyle(),
      setAttribute () {}, getAttribute () { return null },
      appendChild (c) { node.children.push(c); if (c.id) byId.set(c.id, c); return c },
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) { for (const fn of listeners.get(ev.type) || []) fn(ev) },
      querySelector (s) {
        if (s.includes('.ink-dot')) return dotNode
        if (s.includes('.ink-wl')) return wlNode
        if (s.startsWith('#')) return byId.get(s.slice(1)) || null
        if (s === '.scratch-stage-host') return stageHost
        if (s === '.scratch-grip') return gripNode
        return null
      },
      querySelectorAll (s) {
        if (s === '.scratch-tool') return [penBtn, eraserBtn]
        return []
      },
      closest () { return null }
    }
    if (id) byId.set(id, node)
    return node
  }
  const overlay = makeNode('div', 'previewOverlay')
  const titleEl = makeNode('span', 'previewTitle'); titleEl.textContent = '算法导论'
  const pageJump = makeNode('input', 'pageJump'); pageJump.value = '9'
  const stageHost = makeNode('div')
  const gripNode = makeNode('div')
  const dotNode = makeNode('span')
  const wlNode = makeNode('span')
  const penBtn = makeNode('button'); penBtn.dataset = { tool: 'pen' }
  const eraserBtn = makeNode('button'); eraserBtn.dataset = { tool: 'eraser' }
  for (const id of [
    'btnScratchUndo', 'btnScratchRedo', 'btnScratchColor', 'btnScratchWidth',
    'btnScratchBg', 'btnScratchClear', 'btnScratchSave', 'btnScratchHide',
    'scratchUndoPill', 'btnScratchQuickUndo', 'scratchPalette', 'scratchWidths', 'scratchBgPop'
  ]) makeNode('button', id)
  const saveBtn = byId.get('btnScratchSave')

  const readGate = deferred()
  const createGate = deferred()
  let setBgCalls = 0
  let setSizeCalls = 0
  let clearScratchCalls = 0
  let createBoardCalls = 0
  let surfaceStrokes = []
  let surfaceCfg = null
  const docBody = makeNode('body')
  const win = makeNode('window')
  win.innerWidth = 1000; win.innerHeight = 1400
  win.inkActive = true
  win.__inkPenState = () => ({ color: '#e03131', width: 2.5 })
  win.toast = () => {}
  win.solace = {
    readScratch: async () => {
      await readGate.promise
      return {
        version: 1,
        bg: { pattern: 'grid', paper: 'slate', spacing: 32 },
        size: { w: 1000, h: 600 },
        strokes: [{ tool: 'pen', color: '#f1f3f5', width: 2.5, pressure: 0, pts: [0, 0, 5, 5] }]
      }
    },
    writeScratch: async () => true,
    clearScratch: async () => { clearScratchCalls++; return true },
    createBoard: async (p) => { createBoardCalls++; await createGate.promise; return { id: ID, ...p } },
    setBoardThumb: async () => true
  }

  const makePanel = (tag) => {
    const n = makeNode(tag)
    Object.defineProperty(n, 'innerHTML', { set () {}, get () { return '' } })
    return n
  }
  runInNewContext(scratchSrc, {
    window: win,
    document: { body: docBody, documentElement: { dataset: { theme: 'paper' } }, getElementById: id => byId.get(id) || null, createElement: t => makePanel(t) },
    console,
    localStorage: { getItem: () => null, setItem () {} },
    setTimeout: () => 1, clearTimeout () {},
    performance: { now: () => 1000 },
    CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } },
    MutationObserver: class { observe () {} },
    createSketchSurface: (cfg) => {
      surfaceCfg = cfg
      return {
        setPage (s) { surfaceStrokes = s.slice() },
        getPage () { return surfaceStrokes.slice() },
        setBg () { setBgCalls++ },
        setSize () { setSizeCalls++ },
        resize () {}, canUndo: () => false, canRedo: () => false,
        renderThumbnail: () => 'data:image/jpeg;base64,AA=='
      }
    },
    ...sketchBg, ...scratchCore, ...strokeInput, ...writingPanel
  })

  const tab = byId.get('scratchTab')
  const panel = byId.get('scratchPanel')
  // 打开草稿（此时 readScratch 挂在 readGate 上尚未返回）
  tab.dispatchEvent({ type: 'pointerdown', pointerId: 1, clientX: 500, clientY: 60, preventDefault () {}, stopPropagation () {} })
  tab.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 500, clientY: 60 })

  // 1. 用户在 readScratch 返回前抢先落笔：盘上旧 bg/size/strokes 均不得覆盖
  const s1 = { tool: 'pen', color: '#212529', width: 2.5, pressure: 0, pts: [1, 1, 2, 2] }
  surfaceStrokes = [s1]
  surfaceCfg.onChange(surfaceStrokes)
  readGate.resolve()
  await settle()
  assert.equal(setBgCalls, 0, '抢先落笔后盘上旧 bg 不得覆盖当前画布')
  assert.equal(setSizeCalls, 0, '抢先落笔后盘上旧 size 不得覆盖当前画布')
  assert.equal(surfaceStrokes.length, 1)

  // 2. 点击「存为画板」（createBoard 挂起期间）：双击不重入，且期间新增笔画 s2 必须保留
  saveBtn.dispatchEvent({ type: 'click' })
  saveBtn.dispatchEvent({ type: 'click' })
  assert.equal(createBoardCalls, 1, '存为画板在途期间应防重入')
  const s2 = { tool: 'pen', color: '#e03131', width: 2.5, pressure: 0, pts: [9, 9, 10, 10] }
  surfaceStrokes = [s1, s2]
  surfaceCfg.onChange(surfaceStrokes)
  createGate.resolve()
  await settle()
  assert.equal(clearScratchCalls, 0, '保存期间有新笔画时不得调用 clearScratch')
  assert.equal(panel.hidden, false, '保存期间有新笔画时不得关闭草稿抽屉')
  assert.equal(surfaceStrokes.length, 1, '已保存的 s1 应移出，新增笔画 s2 必须保留')
  assert.equal(surfaceStrokes[0], s2)
})

test('immersive.js：双指轻点正文中心区不得切换沉浸，抬起后单指轻点恢复正常', () => {
  const h = immersiveHarness()
  h.api.open()
  const host = h.element('previewBody')
  const r = host.getBoundingClientRect()
  const cx = r.left + r.width * 0.5
  const cy = r.top + r.height * 0.5

  // 第一指落下 → 第二指落下 → 两指先后抬起：不得切入沉浸
  host.dispatchEvent({ type: 'pointerdown', pointerId: 1, clientX: cx, clientY: cy })
  host.dispatchEvent({ type: 'pointerdown', pointerId: 2, clientX: cx + 20, clientY: cy })
  host.dispatchEvent({ type: 'pointerup', pointerId: 2, clientX: cx + 20, clientY: cy })
  host.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: cx, clientY: cy })
  assert.equal(h.api.isOn(), false, '双指轻点中区不得误切沉浸')

  // 全部抬起后，下一次单指轻点中区应正常进入沉浸
  host.dispatchEvent({ type: 'pointerdown', pointerId: 3, clientX: cx, clientY: cy })
  host.dispatchEvent({ type: 'pointerup', pointerId: 3, clientX: cx, clientY: cy })
  assert.equal(h.api.isOn(), true, '双指结束后单指轻点应正常切换沉浸')
})

test('scratch-pad.js：沉浸阅读态（非画笔态）下双指下滑直接呼出小画板，且不破坏底层沉浸态', async () => {
  // 1. immersive.js：已在沉浸态时打开小画板不强行弹出顶/底栏
  const imm = immersiveHarness()
  imm.api.open()
  imm.api.enterNow()
  assert.equal(imm.api.isOn(), true)
  imm.context.document.body.classList.add('scratch-open')
  imm.context.window.dispatchEvent({ type: 'solace-ink-layout', detail: { page: 12 } })
  // 模拟 MutationObserver 回调 onStatesChanged
  const imm2 = uiHarness('immersive', `({
    setImm(v) { setImmersive(v) },
    isOn: () => immersive,
    triggerState: () => onStatesChanged()
  })`, {})
  imm2.element('previewOverlay').hidden = false
  imm2.element('tocPanel').hidden = true
  imm2.element('notesPanel').hidden = true
  imm2.api.setImm(true)
  imm2.context.document.body.classList.add('scratch-open')
  imm2.api.triggerState()
  assert.equal(imm2.api.isOn(), true, '沉浸态下拉小画板时底层应维持沉浸，不闪出顶/底栏')

  // 2. scratch-pad.js：阅读态（inkActive=false）双指下滑 #previewBody 立即展开草稿抽屉
  const scratchSrc = readFileSync(new URL('../mobile-web/js/mobile/scratch-pad.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
  const byId = new Map()
  const makeNode = (tag = '', id = '') => {
    const listeners = new Map()
    const node = {
      tag, id, hidden: false, disabled: false, textContent: '', value: '',
      dataset: {}, children: [], classList: stubClassList(), style: stubStyle(),
      setAttribute () {}, getAttribute () { return null },
      appendChild (c) { node.children.push(c); if (c.id) byId.set(c.id, c); return c },
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) { for (const fn of listeners.get(ev.type) || []) fn(ev) },
      querySelector (s) {
        if (s.includes('.ink-dot')) return dotNode
        if (s.includes('.ink-wl')) return wlNode
        if (s.startsWith('#')) return byId.get(s.slice(1)) || null
        if (s === '.scratch-stage-host') return stageHost
        if (s === '.scratch-grip') return gripNode
        return null
      },
      querySelectorAll () { return [] },
      closest () { return null }
    }
    if (id) byId.set(id, node)
    return node
  }
  const overlay = makeNode('div', 'previewOverlay')
  const previewBody = makeNode('div', 'previewBody')
  const tocPanel = makeNode('div', 'tocPanel'); tocPanel.hidden = true
  const notesPanel = makeNode('div', 'notesPanel'); notesPanel.hidden = true
  const stageHost = makeNode('div')
  const gripNode = makeNode('div')
  const dotNode = makeNode('span')
  const wlNode = makeNode('span')
  for (const id of [
    'btnScratchUndo', 'btnScratchRedo', 'btnScratchColor', 'btnScratchWidth',
    'btnScratchBg', 'btnScratchClear', 'btnScratchSave', 'btnScratchHide',
    'scratchUndoPill', 'btnScratchQuickUndo', 'scratchPalette', 'scratchWidths', 'scratchBgPop'
  ]) makeNode('button', id)
  const docBody = makeNode('body')
  docBody.classList.add('preview-immersive')
  const win = makeNode('window')
  win.innerWidth = 800; win.innerHeight = 1200
  win.inkActive = false
  win.toast = () => {}
  win.solace = { readScratch: async () => ({ version: 1, strokes: [] }), writeScratch: async () => true, clearScratch: async () => true }
  const makePanel = (t) => { const n = makeNode(t); Object.defineProperty(n, 'innerHTML', { set () {}, get () { return '' } }); return n }
  runInNewContext(scratchSrc, {
    window: win,
    document: { body: docBody, documentElement: { dataset: { theme: 'paper' } }, getElementById: id => byId.get(id) || null, querySelector: () => null, createElement: t => makePanel(t) },
    console, localStorage: { getItem: () => null, setItem () {} },
    setTimeout: () => 1, clearTimeout () {}, performance: { now: () => 1000 },
    CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } },
    MutationObserver: class { observe () {} },
    createSketchSurface: () => ({ setPage () {}, getPage: () => [], setBg () {}, setSize () {}, resize () {}, canUndo: () => false, canRedo: () => false }),
    ...sketchBg, ...scratchCore, ...strokeInput, ...writingPanel
  })

  const tab = byId.get('scratchTab')
  const panel = byId.get('scratchPanel')
  assert.equal(tab.hidden, false, '非画笔态阅读预览下顶部把手也应可见')
  let prevented = false
  let startPrevented = false
  previewBody.dispatchEvent({ type: 'touchstart', cancelable: true, touches: [{ clientX: 300, clientY: 200 }, { clientX: 420, clientY: 200 }], preventDefault () { startPrevented = true } })
  assert.equal(startPrevented, true, '双指落指即拦下原生纵向滚动，避免 48px 判定前正文被带走')
  previewBody.dispatchEvent({
    type: 'touchmove',
    cancelable: true,
    touches: [{ clientX: 302, clientY: 280 }, { clientX: 422, clientY: 280 }],
    preventDefault () { prevented = true }
  })
  previewBody.dispatchEvent({ type: 'touchend', touches: [] })
  assert.equal(prevented, true)
  assert.equal(panel.hidden, false, '沉浸阅读态双指下滑应直接呼出小画板')
  assert.equal(docBody.classList.contains('scratch-open'), true)
  assert.equal(overlay.hidden, false)
})

test('mobile.js：退出画笔与旋屏自动适应 + 封面长按拦截原生拖拽并进入批量勾选', () => {
  const mobSrc = readFileSync(new URL('../mobile-web/js/mobile/mobile.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^import ['"][^'"]+['"]\r?\n/gm, '')

  const byId = new Map()
  const makeEl = (id = '') => {
    const listeners = new Map()
    const el = {
      id, hidden: false, disabled: false, value: '', textContent: '',
      scrollWidth: 800, clientWidth: 800, scrollLeft: 120, scrollTop: 80,
      dataset: {}, classList: stubClassList(), style: stubStyle(),
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) {
        ev.target ||= el
        for (const fn of listeners.get(ev.type) || []) fn(ev)
      },
      click () { el.dispatchEvent({ type: 'click', preventDefault () {}, stopPropagation () {} }) },
      querySelector (s) {
        if (s.startsWith('#')) return byId.get(s.slice(1)) || null
        if (s.includes('.doc-cover')) return coverEl
        return null
      },
      querySelectorAll () { return [] },
      appendChild (c) { return c },
      closest (s) {
        if (s === '.doc-card' || s === '#docGrid .doc-card') return cardEl
        return null
      },
      getBoundingClientRect () { return { left: 0, top: 0, width: win.innerWidth, height: win.innerHeight } }
    }
    if (id) byId.set(id, el)
    return el
  }
  const previewOverlay = makeEl('previewOverlay')
  const previewBody = makeEl('previewBody')
  const zoomFitBtn = makeEl('btnZoomFit')
  const docGrid = makeEl('docGrid')
  const btnBatch = makeEl('btnBatch')
  const sidebar = makeEl('sidebar')
  const drawerBackdrop = makeEl('drawerBackdrop')
  makeEl('btnNextPage'); makeEl('btnPrevPage'); makeEl('btnDrawer')
  const cardEl = makeEl('card1'); cardEl.dataset.id = ID
  const coverEl = makeEl('cover1')

  let zoomFitClicks = 0
  zoomFitBtn.addEventListener('click', () => {
    zoomFitClicks++
    zoomFitBtn.classList.toggle('on')
  })
  let batchEntered = 0
  btnBatch.addEventListener('click', () => {
    batchEntered++
    docGrid.classList.add('batch-mode')
  })
  let coverClicked = 0
  coverEl.addEventListener('click', () => { coverClicked++ })

  const timers = new Map()
  let tSeq = 1
  const docListeners = new Map()
  const win = makeEl('window')
  win.innerWidth = 800; win.innerHeight = 1200
  win.matchMedia = () => ({ matches: false, addEventListener () {} })
  win.toast = () => {}
  const zoomedScales = []
  win.__previewZoomTo = (s) => { zoomedScales.push(s); return true }
  const docBody = makeEl('body')
  const doc = {
    body: docBody, hidden: false,
    getElementById: id => byId.get(id) || null,
    querySelector (s) {
      if (s === '.sidebar') return sidebar
      if (s.startsWith('#')) return byId.get(s.slice(1)) || null
      return null
    },
    querySelectorAll () { return [] },
    createElement () {
      const n = makeEl()
      Object.defineProperty(n, 'innerHTML', { set () {}, get () { return '' } })
      n.querySelector = (s) => byId.get(s.slice(1)) || makeEl(s.slice(1))
      return n
    },
    addEventListener (t, fn) { const l = docListeners.get(t) || []; l.push(fn); docListeners.set(t, l) },
    dispatchEvent (ev) { for (const fn of docListeners.get(ev.type) || []) fn(ev) }
  }

  runInNewContext(mobSrc, {
    window: win, document: doc, console, navigator: {},
    getComputedStyle: () => ({ paddingLeft: '0px' }),
    setTimeout (fn, ms) { const id = tSeq++; timers.set(id, { fn, ms }); return id },
    clearTimeout (id) { timers.delete(id) },
    setInterval: () => 1, clearInterval () {},
    CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } },
    askConfirm: async () => true
  })

  // 1. 竖屏退出画笔（非沉浸态含顶底栏安全区 62+66）：自动整页适应顶底栏间可视区并清零 scrollLeft
  zoomFitBtn.classList.add('on')
  win.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: ID, page: 1, baseW: 595, baseH: 842, cssW: 1480, cssH: 2100 } })
  assert.equal(win.__mobileAutoFit('ink-exit'), true)
  assert.equal(zoomedScales.length, 1, '竖屏非沉浸退出画笔应按顶底栏间可视高度适应')
  assert.equal(previewBody.scrollLeft, 0)

  // 2. 旋屏至横屏（1200x760）：按宽铺满（恢复原约 180% 宽幅阅读），不再缩成按高适应（73%）
  win.innerWidth = 1200; win.innerHeight = 760
  zoomFitBtn.classList.add('on')
  win.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: ID, page: 1, baseW: 595, baseH: 842, cssW: 434, cssH: 615 } })
  for (const [id, t] of [...timers]) if (t.ms === 0 || t.ms === 800) { timers.delete(id); t.fn() } // 渲染落定：解除上次适应的 settling 锁
  win.dispatchEvent({ type: 'resize' })
  const orientTimer = [...timers.values()].find(t => t.ms >= 140 && t.ms <= 200)
  assert.ok(orientTimer, '旋屏应触发延迟重适应')
  orientTimer.fn()
  assert.equal(zoomedScales.length, 1, '横屏不应调用 __previewZoomTo 缩成按高整页适应')
  assert.equal(zoomFitClicks, 1, '横屏应通过 #btnZoomFit 切回按宽铺满（width 模式）')
  assert.equal(zoomFitBtn.classList.contains('on'), false, '横屏按宽铺满后应回到自动适应态')

  // 3. 封面卡长按：原生 dragstart/contextmenu 被屏蔽，450ms 自动进批量并勾选当前书，松手合成 click 被吞
  let dragPrevented = false, dragStopped = false
  docGrid.dispatchEvent({
    type: 'dragstart', target: cardEl,
    preventDefault () { dragPrevented = true },
    stopPropagation () { dragStopped = true }
  })
  assert.equal(dragPrevented && dragStopped, true, '封面卡必须拦截桌面原生 dragstart 防卡灰')

  let ctxPrevented = false
  docGrid.dispatchEvent({ type: 'contextmenu', target: cardEl, preventDefault () { ctxPrevented = true } })
  assert.equal(ctxPrevented, true, '封面卡必须屏蔽长按系统菜单')

  docGrid.dispatchEvent({ type: 'pointerdown', pointerId: 1, button: 0, clientX: 100, clientY: 100, target: cardEl })
  const lpTimer = [...timers.values()].find(t => t.ms === 450)
  assert.ok(lpTimer, '封面卡长按应启动 450ms 定时器')
  lpTimer.fn()
  assert.equal(batchEntered, 1, '长按 450ms 应进入批量模式')
  assert.equal(coverClicked, 1, '长按进入批量后应自动勾选当前书')

  let synthPrevented = false, synthStopped = false
  doc.dispatchEvent({
    type: 'click', target: cardEl,
    preventDefault () { synthPrevented = true },
    stopPropagation () { synthStopped = true }
  })
  assert.equal(synthPrevented && synthStopped, true, '长按松手后的合成 click 必须被吞掉')
  assert.equal(previewOverlay.hidden, false)
  assert.equal(drawerBackdrop.hidden, false)
})

test('退出沉浸式：竖屏顶底栏弹出时按顶底栏间可视区域整页适应，重进沉浸恢复满宽，且小画板把手无向下箭头', () => {
  // 1. immersive.js：切换沉浸时派发 solace-preview-follow 与 solace-immersive-change
  const imm = immersiveHarness()
  const events = []
  imm.context.window.addEventListener('solace-preview-follow', () => events.push('follow'))
  imm.context.window.addEventListener('solace-immersive-change', (e) => events.push(`imm:${e.detail.immersive}`))
  imm.api.open()
  imm.api.enterNow()
  imm.api.tap(0.5, 0.5) // 退出沉浸
  assert.deepEqual(events, ['follow', 'imm:true', 'follow', 'imm:false'])

  // 2. mobile.js：竖屏（708x1120）非沉浸态有顶底栏内距（top=90, bottom=86 → 可视高 944）时，
  //    退出沉浸按 944/842 整页适配不被顶底栏遮挡；重进沉浸（padding=0）恢复满宽 width
  const mobSrc = readFileSync(new URL('../mobile-web/js/mobile/mobile.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^import ['"][^'"]+['"]\r?\n/gm, '')
  const byId = new Map()
  const makeEl = (id = '') => {
    const listeners = new Map()
    const el = {
      id, hidden: false, disabled: false, value: '', textContent: '',
      scrollWidth: 708, clientWidth: 708, scrollLeft: 0, scrollTop: 0,
      dataset: {}, classList: stubClassList(), style: stubStyle(),
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) { ev.target ||= el; for (const fn of listeners.get(ev.type) || []) fn(ev) },
      click () { el.dispatchEvent({ type: 'click', preventDefault () {}, stopPropagation () {} }) },
      querySelector (s) { return s.startsWith('#') ? byId.get(s.slice(1)) || null : null },
      querySelectorAll () { return [] },
      appendChild (c) { return c },
      closest () { return null },
      getBoundingClientRect () { return { left: 0, top: 0, width: win.innerWidth, height: win.innerHeight } }
    }
    if (id) byId.set(id, el)
    return el
  }
  makeEl('previewOverlay')
  makeEl('previewBody')
  const zoomFitBtn = makeEl('btnZoomFit')
  makeEl('btnZoomIn'); makeEl('btnZoomOut')
  makeEl('btnNextPage'); makeEl('btnPrevPage'); makeEl('btnDrawer'); makeEl('drawerBackdrop'); makeEl('docGrid')
  const sidebar = makeEl('sidebar')
  let fitClicks = 0
  zoomFitBtn.addEventListener('click', () => { fitClicks++; zoomFitBtn.classList.toggle('on') })
  const win = makeEl('window')
  win.innerWidth = 708; win.innerHeight = 1120
  win.matchMedia = () => ({ matches: false, addEventListener () {} })
  win.toast = () => {}
  const zoomed = []
  win.__previewZoomTo = (s) => { zoomed.push(s); zoomFitBtn.classList.add('on'); return true }
  const docBody = makeEl('body')
  const doc = {
    body: docBody, hidden: false,
    getElementById: id => byId.get(id) || null,
    querySelector: s => (s === '.sidebar' ? sidebar : (s.startsWith('#') ? byId.get(s.slice(1)) || null : null)),
    querySelectorAll () { return [] },
    createElement () {
      const n = makeEl()
      Object.defineProperty(n, 'innerHTML', { set () {}, get () { return '' } })
      n.querySelector = s => byId.get(s.slice(1)) || makeEl(s.slice(1))
      return n
    },
    addEventListener () {}
  }
  let curStyle = { paddingLeft: '0px', paddingRight: '0px', paddingTop: '0px', paddingBottom: '0px' }
  runInNewContext(mobSrc, {
    window: win, document: doc, console, navigator: {},
    getComputedStyle: () => curStyle,
    setTimeout: () => 1, clearTimeout () {}, setInterval: () => 1, clearInterval () {},
    CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } },
    askConfirm: async () => true
  })

  // 先在沉浸态满宽（708x1002）
  docBody.classList.add('preview-immersive')
  win.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: ID, page: 1, baseW: 595, baseH: 842, cssW: 708, cssH: 1002 } })
  // 退出沉浸：顶底栏出现（padT=90, padB=86 → availH=944）→ 按 944/842 适应，不被遮挡
  docBody.classList.remove('preview-immersive')
  curStyle = { paddingLeft: '0px', paddingRight: '0px', paddingTop: '90px', paddingBottom: '86px' }
  win.dispatchEvent({ type: 'solace-immersive-change', detail: { immersive: false } })
  assert.equal(zoomed.length, 1, '竖屏退出沉浸应触发整页适应以避开顶底栏')
  assert.ok(Math.abs(zoomed[0] - (944 / 842)) < 0.005, `适应比例应贴合顶底栏间高度：${zoomed[0]}`)

  // 随后重新进入沉浸（padding=0）：应切回满宽铺满
  win.dispatchEvent({ type: 'solace-ink-layout', detail: { docId: ID, page: 1, baseW: 595, baseH: 842, cssW: 667, cssH: 944 } })
  docBody.classList.add('preview-immersive')
  curStyle = { paddingLeft: '0px', paddingRight: '0px', paddingTop: '0px', paddingBottom: '0px' }
  win.dispatchEvent({ type: 'solace-immersive-change', detail: { immersive: true } })
  assert.equal(fitClicks, 1, '竖屏重进沉浸应切回满宽适应')

  // 3. scratch-pad.js & mobile.css：小画板顶部把手不再包含向下小箭头
  const scratchSrc = readFileSync(new URL('../mobile-web/js/mobile/scratch-pad.js', import.meta.url), 'utf8')
  const cssSrc = readFileSync(new URL('../mobile-web/css/mobile.css', import.meta.url), 'utf8')
  assert.equal(scratchSrc.includes('scratch-tab-chev'), false, 'scratch-pad.js 不应再渲染向下小箭头')
  assert.equal(scratchSrc.includes('⌄'), false, 'scratch-pad.js 不应再包含 ⌄ 符号')
  assert.equal(cssSrc.includes('scratch-tab-chev'), false, 'mobile.css 不应保留 .scratch-tab-chev 样式')
})

test('方案 1A：隐藏收藏夹与命令面板、拦截 Ctrl/Cmd+K，并在设置下载工具行注入 Olib「打开」直达钮', async () => {
  const cssSrc = readFileSync(new URL('../mobile-web/css/mobile.css', import.meta.url), 'utf8')
  assert.match(cssSrc, /#btnPalette\s*\{\s*display:\s*none\s*!important;\s*\}/, 'CSS 须隐藏 #btnPalette')

  const mobSrc = readFileSync(new URL('../mobile-web/js/mobile/mobile.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^import ['"][^'"]+['"]\r?\n/gm, '')

  const byId = new Map()
  const makeEl = (id = '') => {
    const listeners = new Map()
    const el = {
      id, hidden: false, disabled: false, value: '', textContent: '', children: [], parentElement: null,
      scrollWidth: 800, clientWidth: 800, scrollLeft: 0, scrollTop: 0,
      dataset: {}, classList: stubClassList(), style: stubStyle(),
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) { ev.target ||= el; for (const fn of listeners.get(ev.type) || []) fn(ev) },
      click () { el.dispatchEvent({ type: 'click', preventDefault () {}, stopPropagation () {} }) },
      querySelector (s) {
        if (s === '.hint') return olibHint
        if (s.startsWith('#')) return byId.get(s.slice(1)) || null
        return null
      },
      querySelectorAll () { return [] },
      appendChild (c) { c.parentElement = el; el.children.push(c); if (c.id) byId.set(c.id, c); return c },
      closest (s) {
        if (el === shelfList && s === '.side-section') return shelfSection
        if (el === setOlibPkg && s === '.settings-row') return olibRow
        return null
      },
      getBoundingClientRect () { return { left: 0, top: 0, width: 800, height: 1200 } }
    }
    if (id) byId.set(id, el)
    return el
  }

  const shelfSection = makeEl('shelfSec')
  const shelfList = makeEl('shelfList')
  const olibRow = makeEl('olibRow')
  const olibHint = makeEl('olibHint'); olibHint.textContent = '命令面板「打开外部工具」启动的平板应用'
  const olibPathRow = makeEl('olibPathRow')
  const setOlibPkg = makeEl('setOlibPackage')
  const btnDetectOlib = makeEl('btnDetectOlib')
  olibPathRow.appendChild(setOlibPkg)
  olibPathRow.appendChild(btnDetectOlib)

  for (const id of ['previewOverlay', 'previewBody', 'btnZoomFit', 'btnZoomIn', 'btnZoomOut', 'btnNextPage', 'btnPrevPage', 'btnDrawer', 'drawerBackdrop', 'docGrid']) makeEl(id)
  const sidebar = makeEl('sidebar')

  let launched = 0
  const winCaptureKeydowns = []
  const win = makeEl('window')
  const origWinAdd = win.addEventListener.bind(win)
  win.addEventListener = (t, fn, opts) => {
    if (t === 'keydown' && opts === true) winCaptureKeydowns.push(fn)
    origWinAdd(t, fn)
  }
  win.innerWidth = 800; win.innerHeight = 1200
  win.matchMedia = () => ({ matches: false, addEventListener () {} })
  win.toast = () => {}
  win.solace = { launchTool: async () => { launched++; return true } }

  const doc = {
    body: makeEl('body'), hidden: false,
    getElementById: id => byId.get(id) || null,
    querySelector: s => (s === '.sidebar' ? sidebar : (s.startsWith('#') ? byId.get(s.slice(1)) || null : null)),
    querySelectorAll () { return [] },
    createElement () {
      const n = makeEl()
      Object.defineProperty(n, 'innerHTML', { set () {}, get () { return '' } })
      n.querySelector = s => byId.get(s.slice(1)) || makeEl(s.slice(1))
      return n
    },
    addEventListener () {}
  }

  runInNewContext(mobSrc, {
    window: win, document: doc, console, navigator: {},
    getComputedStyle: () => ({ paddingLeft: '0px' }),
    setTimeout: () => 1, clearTimeout () {}, setInterval: () => 1, clearInterval () {},
    CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } },
    askConfirm: async () => true
  })

  // 1. 收藏夹侧栏区块被隐藏
  assert.equal(shelfSection.style.getPropertyValue('display'), 'none', '侧栏收藏夹分区应在运行时隐藏')

  // 2. Ctrl+K / Cmd+K 在捕获相被拦截，不外泄给 palette.js
  assert.ok(winCaptureKeydowns.length >= 1, '应在 window 捕获相注册 keydown 拦截')
  let prevented = false, stopped = false
  winCaptureKeydowns[0]({
    key: 'k', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false,
    preventDefault () { prevented = true },
    stopImmediatePropagation () { stopped = true }
  })
  assert.equal(prevented && stopped, true, 'Ctrl+K 必须被捕获拦截')

  // 3. 设置下载工具行注入 #btnLaunchOlib 且说明文案已去除「命令面板」字样，点击直接拉起 launchTool
  const launchBtn = byId.get('btnLaunchOlib')
  assert.ok(launchBtn, '应在 #btnDetectOlib 旁注入 #btnLaunchOlib「打开」按钮')
  assert.equal(olibHint.textContent.includes('命令面板'), false, '提示文案不应再提及已移除的命令面板')
  launchBtn.click()
  await settle()
  assert.equal(launched, 1, '点击「打开」应调用 window.solace.launchTool()')
})

test('问题 2：PDF 真实位图下启用单画布原子预合成（.ink-pinch-cv + body.ink-pinch-unified），缩放期文字与笔迹零错步', async () => {
  const { api, zooms, frame } = await navHarness()
  // 赋予 pdfCanvas 真实位图宽高以激活单画布原子预合成路径
  api.canvas().width = 200
  api.canvas().height = 200
  const appended = []
  const origAppend = api.host().appendChild.bind(api.host())
  api.host().appendChild = (c) => { appended.push(c); return origAppend(c) }

  api.down(finger(1, 30, 50))
  api.down(finger(2, 70, 50))
  api.move(finger(1, 10, 50))
  api.move(finger(2, 110, 50))
  frame() // 进入变换模式

  assert.equal(api.nav().mode, 'transform')
  assert.equal(api.body.classList.contains('ink-pinch-unified'), true, '真实位图捏合应挂上 ink-pinch-unified 隐藏分离双层')
  const pinchNode = appended.find(c => c.className === 'ink-pinch-cv')
  assert.ok(pinchNode && pinchNode.width > 0, '应创建单张预合成画布 .ink-pinch-cv')

  // 双指张开 2 倍并平移：仅更新 pinchCv.style.transform，不每帧刷写 body --pz-* 变量
  api.move(finger(1, -10, 60))
  api.move(finger(2, 190, 60))
  frame()
  assert.match(pinchNode.style.transform, /translate3d\(30\.00px,\s*10\.00px,\s*0\)\s*scale\(2\.00000\)/)
  assert.equal(api.body.style.getPropertyValue('--pz-r'), '', '单画布合成路径不污染 document.body 自定义变量')

  // 抬指进入落定：立即摘除 ink-pinch-unified 并释放 pinchCv 显存
  api.up(finger(1, -10, 60))
  assert.equal(zooms[0], 2)
  assert.equal(api.body.classList.contains('ink-pinch-unified'), false)
  assert.equal(pinchNode.width, 0, '手势结束应立即释放预合成画布显存')
  assert.equal(pinchNode.hidden, true)
})

test('审查修复：小画板读盘前禁写、退出预览释放显存、返回键优先级高于表盘/工具簇且触控热区 ≥44px', async () => {
  // 1. boot.mjs 返回键优先级：__scratchClose 必须排在 __dialClose 与 __toolsClose 之前
  const bootSrc = readFileSync(new URL('../bridge/boot.mjs', import.meta.url), 'utf8')
  const iScratch = bootSrc.indexOf('window.__scratchClose?.()')
  const iDial = bootSrc.indexOf('window.__dialClose?.()')
  const iTools = bootSrc.indexOf('window.__toolsClose?.()')
  assert.ok(iScratch > 0 && iDial > iScratch && iTools > iScratch, '小画板返回键关闭必须优先于表盘与工具簇')

  // 2. dial.js openDial 必须拦截 scratch-open
  const dialSrc = readFileSync(new URL('../mobile-web/js/mobile/dial.js', import.meta.url), 'utf8')
  const openDialBody = dialSrc.slice(dialSrc.indexOf('function openDial'), dialSrc.indexOf('function openDial') + 260)
  assert.ok(openDialBody.includes("classList.contains('scratch-open')"), 'openDial 应在 scratch-open 时直接拒绝打开表盘')

  // 3. scratch-pad.js：读盘失败（EIO/未来版本）时不写盘/不清盘，退出预览后销毁 surface 释放显存并复位半拉抽屉
  const scratchSrc = readFileSync(new URL('../mobile-web/js/mobile/scratch-pad.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
  const byId = new Map()
  const makeNode = (tag = '', id = '') => {
    const listeners = new Map()
    const node = {
      tag, id, hidden: false, disabled: false, textContent: '', value: '',
      dataset: {}, children: [], classList: stubClassList(), style: stubStyle(),
      setAttribute () {}, getAttribute () { return null },
      appendChild (c) { node.children.push(c); if (c.id) byId.set(c.id, c); return c },
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) { for (const fn of listeners.get(ev.type) || []) fn(ev) },
      querySelector (s) {
        if (s.includes('.ink-dot')) return makeNode('span')
        if (s.includes('.ink-wl')) return makeNode('span')
        if (s.startsWith('#')) return byId.get(s.slice(1)) || null
        if (s === '.scratch-stage-host') return stageHost
        if (s === '.scratch-grip') return gripNode
        return null
      },
      querySelectorAll () { return [] },
      closest () { return null }
    }
    if (id) byId.set(id, node)
    return node
  }
  const overlay = makeNode('div', 'previewOverlay')
  makeNode('div', 'previewBody')
  const tocPanel = makeNode('div', 'tocPanel'); tocPanel.hidden = true
  const notesPanel = makeNode('div', 'notesPanel'); notesPanel.hidden = true
  const stageHost = makeNode('div')
  const gripNode = makeNode('div')
  for (const id of [
    'btnScratchUndo', 'btnScratchRedo', 'btnScratchColor', 'btnScratchWidth',
    'btnScratchBg', 'btnScratchClear', 'btnScratchSave', 'btnScratchHide',
    'scratchUndoPill', 'btnScratchQuickUndo', 'scratchPalette', 'scratchWidths', 'scratchBgPop'
  ]) makeNode('button', id)
  const docBody = makeNode('body')
  const win = makeNode('window')
  win.innerWidth = 800; win.innerHeight = 1200
  win.inkActive = false
  win.toast = () => {}
  let readShouldFail = true
  let writeCalls = 0
  let clearCalls = 0
  win.solace = {
    readScratch: async () => { if (readShouldFail) throw new Error('EIO'); return { version: 1, strokes: [] } },
    writeScratch: async () => { writeCalls++; return true },
    clearScratch: async () => { clearCalls++; return true }
  }
  let onChangeCb = null
  let destroyCount = 0
  let pageStrokes = []
  const makePanel = (t) => { const n = makeNode(t); Object.defineProperty(n, 'innerHTML', { set () {}, get () { return '' } }); return n }
  runInNewContext(scratchSrc, {
    window: win,
    document: { body: docBody, documentElement: { dataset: { theme: 'paper' } }, getElementById: id => byId.get(id) || null, querySelector: () => null, createElement: t => makePanel(t) },
    console, localStorage: { getItem: () => null, setItem () {} },
    setTimeout: () => 1, clearTimeout () {}, performance: { now: () => 1000 },
    CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } },
    MutationObserver: class { observe () {} },
    createSketchSurface: (opts) => {
      onChangeCb = opts.onChange
      return {
        setPage (s) { pageStrokes = s.slice() },
        getPage: () => pageStrokes.slice(),
        setBg () {}, setSize () {}, resize () {}, canUndo: () => false, canRedo: () => false,
        destroy () { destroyCount++ }
      }
    },
    ...sketchBg, ...scratchCore, ...strokeInput, ...writingPanel
  })

  // 打开草稿（首次 readScratch EIO 失败），落一笔再收起：不得覆盖或清空磁盘原草稿
  const tab = byId.get('scratchTab')
  tab.dispatchEvent({ type: 'pointerdown', pointerId: 1, clientX: 400, clientY: 60, preventDefault () {}, stopPropagation () {} })
  tab.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 400, clientY: 60 })
  await settle()
  pageStrokes = [{ id: 's1' }]
  onChangeCb()
  win.__scratchClose()
  await settle()
  assert.equal(writeCalls, 0, '原草稿读盘失败时不得写盘覆写磁盘旧稿')
  assert.equal(clearCalls, 0, '原草稿读盘失败时不得清盘删除磁盘旧稿')

  // 恢复可读并退出阅读预览：冲刷完成后应销毁 surface 释放显存
  readShouldFail = false
  win.dispatchEvent({ type: 'solace-ink-close' })
  await settle()
  await settle()
  assert.equal(writeCalls, 1, '读盘恢复后应正常保存草稿')
  assert.equal(destroyCount, 1, '退出阅读后应调用 surface.destroy() 释放画布显存')

  // 4. CSS 触控热区与 reduced-motion / WebKit 前缀检查
  const cssSrc = readFileSync(new URL('../mobile-web/css/mobile.css', import.meta.url), 'utf8')
  assert.match(cssSrc, /\.scratch-act-btn\s*\{[^}]*min-height:\s*44px/, '.scratch-act-btn 应满足 ≥44px 触控高度')
  assert.match(cssSrc, /\.board-chip::after\s*\{[^}]*inset:\s*-6px/, '.board-chip 应通过 ::after 外扩触控热区')
  assert.match(cssSrc, /\.board-paper-btn::after\s*\{[^}]*inset:\s*-9px/, '.board-paper-btn 热区外扩应达到 44px')
  assert.match(cssSrc, /\.board-origin-chip\s*\{[^}]*-webkit-backdrop-filter:\s*blur\(8px\)/, '.board-origin-chip 须含 -webkit-backdrop-filter')
  assert.match(cssSrc, /\.board-card\s*\{\s*animation:\s*none;\s*transition:\s*none;\s*\}/, 'reduced-motion 应同时关断 .board-card transition')
})

test('审查收口：退场重开吞旧 close 防误结算、画板列表退场可重开、橡皮光圈低倍率对齐与全屏画板翻转保宽', async () => {
  // 1. dialog-motion.js：退场期内重调 showModal 时，origClose 排入的旧 close 不得触发调用方新绑定的 onclose
  const motionSrc = readFileSync(new URL('../mobile-web/js/mobile/dialog-motion.js', import.meta.url), 'utf8')
    .replace(/^export /gm, '')
  const queued = []
  class FakeDialog {
    constructor () {
      this.open = false
      this.dataset = {}
      this.classList = stubClassList()
      this.onclose = null
      this._listeners = []
    }
    addEventListener (t, fn, opts) { this._listeners.push({ t, fn, capture: typeof opts === 'object' ? !!opts.capture : !!opts, once: typeof opts === 'object' && !!opts.once }) }
    removeEventListener (t, fn, opts) {
      const cap = typeof opts === 'object' ? !!opts.capture : !!opts
      this._listeners = this._listeners.filter(l => !(l.t === t && l.fn === fn && l.capture === cap))
    }
    dispatchClose () {
      let stopped = false
      const ev = { type: 'close', target: this, stopImmediatePropagation () { stopped = true } }
      for (const l of [...this._listeners]) {
        if (l.t !== 'close' || !l.capture) continue
        if (l.once) this._listeners = this._listeners.filter(x => x !== l)
        l.fn(ev)
        if (stopped) return
      }
      if (!stopped && typeof this.onclose === 'function') this.onclose(ev)
    }
    showModal () { this.open = true }
    close () {
      this.open = false
      queued.push(() => this.dispatchClose())
    }
  }
  runInNewContext(motionSrc, {
    HTMLDialogElement: FakeDialog,
    window: { matchMedia: () => ({ matches: false }) },
    document: { addEventListener () {} },
    setTimeout: () => 1,
    clearTimeout () {}
  })
  const d = new FakeDialog()
  d.showModal()
  d.close() // 进入 120ms 退场动画（dataset.leaving === '1'）
  assert.equal(d.dataset.leaving, '1')
  let newOnCloseCalled = 0
  d.onclose = () => { newOnCloseCalled++ } // 模拟 dialog.js askText 重开前绑新 onclose
  d.showModal() // 退场期内立即重开
  assert.equal(d.open, true)
  while (queued.length) queued.shift()() // 派发 origClose 排入的陈旧 close 事件
  assert.equal(newOnCloseCalled, 0, '退场重开时旧 close 事件不得误触发新 onclose')
  // 后续正常关闭应正常触发恢复后的 onclose
  d.close()
  d.close() // 再次 close 立即收尾
  while (queued.length) queued.shift()()
  assert.equal(newOnCloseCalled, 1, '正常关闭后新 onclose 应照常触发')

  // 2. board-library.js / board-editor.js / sketch-surface.js 静态回归检查
  const libSrc = readFileSync(new URL('../mobile-web/js/mobile/board-library.js', import.meta.url), 'utf8')
  assert.ok(libSrc.includes("if (!libDlg.open || libDlg.dataset?.leaving === '1') libDlg.showModal()"), 'openBoardLibrary 退场期应能重新 showModal')
  assert.ok(libSrc.includes('let cardMenuOpen = false'), 'openCardMenu 应具备防重入锁')

  const edSrc = readFileSync(new URL('../mobile-web/js/mobile/board-editor.js', import.meta.url), 'utf8')
  assert.ok(edSrc.includes('let actionModalOpen = false'), '画板编辑器弹窗操作应具备防重入锁')
  assert.ok(edSrc.includes('if (ok && thumbDirty) updateBoardThumb()'), '切后台冲刷应在脏态下同步更新首页缩略图')
  assert.ok(edSrc.includes('const isA4 ='), 'flipOrientation 应区分 A4 与全屏画幅，避免全屏切竖版逻辑宽骤缩')

  const surfSrc = readFileSync(new URL('../mobile-web/js/mobile/sketch-surface.js', import.meta.url), 'utf8')
  assert.ok(surfSrc.includes('const pageR = eraserRadiusForScale(toolState.r || 14, metrics.cssPerUnit)'), '橡皮光圈应按封顶后的实际擦除半径换算')
})

/* ================= 第六轮全量审查回归（2026-12-18） ================= */

const ID2 = '00000000-0000-4000-8000-000000000002'
const penEvent = (x, y, pointerId = 1, pointerType = 'pen') => ({ pointerId, pointerType, button: 0, clientX: x, clientY: y, pressure: 0.5, preventDefault () {} })

test('ink：关预览后 lastLayout 残留不属于新会话——重开另一本书、首帧布局前进标注不归位旧书、不起笔；新书布局到达后正常', async () => {
  const { api } = inkHarness({
    readAnnotations: async id => ({ version: 1, pages: id === ID ? { 1: { w: 100, h: 100, strokes: [oldStroke] } } : {} }),
    writeAnnotations: async () => {}
  })
  api.setup(layout) // 书 A 的布局已到达
  await settle()
  assert.equal(api.state().loadedDoc, ID)
  api.fire('solace-ink-close', {}) // 关预览
  await settle()
  assert.equal(api.state().loadedDoc, null, '关预览后书模型已弃')
  assert.equal(api.layout()?.docId, ID, 'lastLayout 保留（冲刷收尾要用它的对象身份）')
  // 重开书 B：首帧布局未到，用户已点进标注
  api.enter()
  await settle()
  assert.equal(api.state().loadedDoc, null, '残留布局上不得把上一本书的墨迹模型装回')
  api.draw()
  await settle()
  assert.deepEqual(Object.keys(api.state().book.pages), [], '残留布局上落笔不得写进上一本书')
  assert.equal(api.state().dirty, false)
  // 书 B 的首帧布局到达：正常归位并可写
  api.fire('solace-ink-layout', { ...layout, docId: ID2 })
  await settle()
  assert.equal(api.state().loadedDoc, ID2)
  api.draw()
  await settle()
  assert.equal(api.state().book.pages[1].strokes.length, 1)
})

test('ink：掌先落屏、笔后落——笔落下即接管，掌不离屏也能连续书写', async () => {
  const { api } = inkHarness({ readAnnotations: async () => ({ version: 1, pages: {} }), writeAnnotations: async () => {} })
  api.setup(layout)
  await settle()
  const palm = (x, y) => penEvent(x, y, 7, 'touch')
  api.down(palm(80, 80)) // 掌根先落屏：此前会被登记成普通触摸并起笔
  assert.equal(api.stroke()?.ptr, 7)
  api.down(penEvent(10, 10)) // 笔随后落下
  assert.equal(api.stroke()?.ptr, 1, '笔的按下接管为当前笔画')
  assert.equal(api.nav(), null, '笔 + 掌不进入双指导航')
  api.move(penEvent(30, 30)); api.up(penEvent(30, 30))
  assert.equal(api.strokes().length, 1, '第一笔提交')
  // 掌仍压在屏上：抬笔再落，仍走笔路径（不被残留的掌指针顶成第二指）
  api.down(penEvent(40, 10)); api.move(penEvent(50, 20)); api.up(penEvent(50, 20))
  assert.equal(api.strokes().length, 2, '掌不离屏时第二笔同样提交')
  api.up(palm(80, 80))
  assert.equal(api.strokes().length, 2, '掌的抬起不产生笔迹')
})

test('ink：失焦兜底——活动指针与未提交笔画复位（与画板书写面引擎对齐）', async () => {
  const { api } = inkHarness({ readAnnotations: async () => ({ version: 1, pages: {} }), writeAnnotations: async () => {} })
  api.setup(layout)
  await settle()
  api.down(penEvent(10, 10))
  assert.ok(api.stroke(), '落笔后有活动笔画')
  api.window().dispatchEvent({ type: 'blur' })
  assert.equal(api.stroke(), null, '失焦后未提交的笔画不得残留')
})

// scratch-pad.js 的 vm 运行环境：定时器可手动触发、书写面实例与读/写次数可观测
function scratchVm (solaceOverrides = {}) {
  const scratchSrc = readFileSync(new URL('../mobile-web/js/mobile/scratch-pad.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
  const byId = new Map()
  const makeNode = (tag = '', id = '') => {
    const listeners = new Map()
    const node = {
      tag, id, hidden: false, disabled: false, textContent: '', value: '',
      dataset: {}, children: [], classList: stubClassList(), style: stubStyle(),
      setAttribute () {}, getAttribute () { return null },
      appendChild (c) { node.children.push(c); if (c.id) byId.set(c.id, c); return c },
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) { for (const fn of listeners.get(ev.type) || []) fn(ev) },
      querySelector (s) {
        if (s.includes('.ink-dot')) return dotNode
        if (s.includes('.ink-wl')) return wlNode
        if (s.startsWith('#')) return byId.get(s.slice(1)) || null
        if (s === '.scratch-stage-host') return stageHost
        if (s === '.scratch-grip') return gripNode
        return null
      },
      querySelectorAll (s) { return s === '.scratch-tool' ? [penBtn, eraserBtn] : [] },
      closest () { return null }
    }
    Object.defineProperty(node, 'innerHTML', { set () {}, get () { return '' } })
    if (id) byId.set(id, node)
    return node
  }
  const overlay = makeNode('div', 'previewOverlay')
  const titleEl = makeNode('span', 'previewTitle'); titleEl.textContent = '算法导论'
  makeNode('input', 'pageJump').value = '9'
  const stageHost = makeNode('div')
  const gripNode = makeNode('div')
  const dotNode = makeNode('span')
  const wlNode = makeNode('span')
  const penBtn = makeNode('button'); penBtn.dataset = { tool: 'pen' }
  const eraserBtn = makeNode('button'); eraserBtn.dataset = { tool: 'eraser' }
  for (const id of [
    'btnScratchUndo', 'btnScratchRedo', 'btnScratchColor', 'btnScratchWidth',
    'btnScratchBg', 'btnScratchClear', 'btnScratchSave', 'btnScratchHide',
    'scratchUndoPill', 'btnScratchQuickUndo', 'scratchPalette', 'scratchWidths', 'scratchBgPop'
  ]) makeNode('button', id)
  const win = makeNode('window')
  win.innerWidth = 1000; win.innerHeight = 1400
  win.toast = () => {}
  const h = {
    win, overlay, timers: [], reads: 0, writes: [], destroyed: 0, surfaceStrokes: [], surfaceCfg: null,
    clock: 1000 // performance.now() 的替身：手势用例按需拨动
  }
  win.solace = {
    readScratch: async () => {
      h.reads++
      return { version: 1, bg: { pattern: 'dot', paper: 'ivory', spacing: 24 }, size: { w: 1000, h: 1414 }, strokes: [] }
    },
    writeScratch: async (data) => { h.writes.push(data); return true },
    clearScratch: async () => true,
    ...solaceOverrides
  }
  runInNewContext(scratchSrc, {
    window: win,
    document: { body: makeNode('body'), documentElement: { dataset: { theme: 'paper' } }, getElementById: id => byId.get(id) || null, createElement: t => makeNode(t) },
    console,
    localStorage: { getItem: () => null, setItem () {} },
    setTimeout: (fn) => { h.timers.push(fn); return h.timers.length },
    clearTimeout () {},
    performance: { now: () => h.clock },
    CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } },
    MutationObserver: class { observe () {} },
    createSketchSurface: (cfg) => {
      h.surfaceCfg = cfg
      return {
        setPage (s) { h.surfaceStrokes = s.slice() },
        getPage () { return h.surfaceStrokes.slice() },
        setBg () {}, setSize () {}, resize () {},
        canUndo: () => false, canRedo: () => false,
        renderThumbnail: () => 'data:image/jpeg;base64,AA==',
        destroy () { h.destroyed++ }
      }
    },
    ...sketchBg, ...scratchCore, ...strokeInput, ...writingPanel
  })
  h.tab = byId.get('scratchTab')
  h.panel = byId.get('scratchPanel')
  h.grip = gripNode
  h.open = () => {
    h.tab.dispatchEvent({ type: 'pointerdown', pointerId: 1, clientX: 500, clientY: 60, preventDefault () {}, stopPropagation () {} })
    h.tab.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 500, clientY: 60 })
  }
  return h
}

test('scratch-pad.js：关预览时写盘在途不得销毁书写面；写失败后的退避重试仍落盘，重试成功后释放', async () => {
  const writeGate = deferred()
  let fail = false
  const h = scratchVm({
    writeScratch: async (data) => { h.writes.push(data); await writeGate.promise; if (fail) throw new Error('EIO'); return true }
  })
  h.open()
  await settle()
  const old = { tool: 'pen', color: '#212529', width: 2.5, pressure: 0, pts: [0, 0] }
  const s1 = { tool: 'pen', color: '#e03131', width: 2.5, pressure: 0, pts: [1, 1, 2, 2] }
  h.surfaceStrokes = [old, s1]
  h.surfaceCfg.onChange(h.surfaceStrokes) // 落一笔：置脏并排防抖写
  h.win.dispatchEvent({ type: 'solace-ink-close' }) // 关预览：closeScratch 触发的写盘挂起
  await settle()
  assert.equal(h.writes.length, 1)
  assert.equal(h.destroyed, 0, '写盘在途：并发的第二路 flushSave 不得销毁书写面')
  fail = true
  writeGate.resolve()
  await settle()
  assert.equal(h.destroyed, 0, '写失败：保留书写面供退避重试')
  fail = false
  h.timers.at(-1)() // 退避重试
  await settle()
  assert.equal(h.writes.length, 2, '退避重试必须真的再写一次（旧实现在此因 surface 为空直接返回）')
  assert.equal(h.writes[1].strokes.length, 2, '重试写入的是完整草稿')
  assert.equal(h.destroyed, 1, '重试成功后释放书写面')
})

test('scratch-pad.js：首次读盘在途时关预览，读盘结果作废；再次打开重新读盘并回灌旧草稿', async () => {
  const readGate = deferred()
  const old = { tool: 'pen', color: '#f1f3f5', width: 2.5, pressure: 0, pts: [0, 0, 5, 5] }
  const h = scratchVm({
    readScratch: async () => {
      h.reads++
      if (h.reads === 1) await readGate.promise
      return { version: 1, bg: { pattern: 'grid', paper: 'slate', spacing: 32 }, size: { w: 1000, h: 600 }, strokes: [old] }
    }
  })
  h.open()
  await settle()
  assert.equal(h.reads, 1, '首次打开发起读盘（挂起）')
  h.win.dispatchEvent({ type: 'solace-ink-close' })
  await settle()
  assert.equal(h.destroyed, 1, '无未保存修改：关预览即释放书写面')
  readGate.resolve() // 过期的读盘结果此时才返回
  await settle()
  h.open()
  await settle()
  assert.equal(h.reads, 2, '过期结果不得把 loaded 置真——再次打开必须重新读盘')
  assert.equal(h.surfaceStrokes.length, 1, '盘上旧草稿回灌到新书写面')
})

/* ===== 第六轮全量审查回归：摘录模块（2026-12-20） ===== */

// 选词手势桩：选词模式 + 一页文本（可选带本书记录表）。手势命中依赖真 DOM
// 的 caret/行盒，这里不驱动 move，只驱动「按下 → 长按定时器到点」这一段
function linkSelectHarness (solace, expose, toasts) {
  const h = uiHarness('link', `({
    setup(d, entry, links) {
      lastLayout = d
      layer = document.createElement('div')
      dragBar = document.createElement('div')
      window.linkSelecting = true
      ensureTray(); tray.hidden = false
      textCache.set(d.docId + ':' + d.page, entry)
      if (links) linksCache.set(d.docId, links)
    },
    ${expose}
  })`, solace)
  h.context.window.toast = m => toasts.push(m)
  return h
}

const linkSolace = {
  readNoteLinks: async () => ({ version: 1, records: {} }),
  readNote: async () => ''
}
const PAGE_TEXT = { pageText: 'abcdefgh', spans: [{ start: 0, end: 8 }] }

test('归属独占：入选时与本书其它记录的摘录重叠即拒绝并保留选区；追加目标自身与相邻区间不算冲突（第六轮审查 P2）', () => {
  // 另一条记录已占 cde（2..5）
  const links = {
    version: 1,
    records: { 'other.md': { excerpts: [{ page: 1, text: 'cde', hint: { item: 0, char: 2 } }], body0: '' } }
  }
  const mk = () => {
    const toasts = []
    const h = linkSelectHarness({
      readNoteLinks: async () => links,
      readNote: async () => ''
    }, `
      pending(a, b, text) {
        dragPending = { page: lastLayout.page, a, b, text, hint: { item: 0, char: a }, color: 0 }
        dragBar.hidden = false
      },
      target(f) { appendTarget = f },
      commit() { commitDragPending() },
      sels() { return selections.map(s => s.text) },
      kept() { return !!dragPending }
    `, toasts)
    h.api.setup({ docId: 'doc', page: 1 }, PAGE_TEXT, links)
    return { h, toasts }
  }
  // ① 新建流（无追加目标）：cdef 与其它记录的 cde 有交 → 不入选，选区保留可收窄
  const a = mk()
  a.h.api.pending(2, 6, 'cdef')
  a.h.api.commit()
  assert.equal(a.h.api.sels().join(','), '')
  assert.equal(a.h.api.kept(), true, '待确认选区保留：用户可收窄两端')
  assert.ok(a.toasts.some(t => t.includes('与其它记录的摘录重叠')), `应说明拒绝原因：${a.toasts.join(' | ')}`)
  // ② 相邻区间（gh，紧贴 cde 之后）与其它记录无交 → 正常入选
  a.h.api.pending(6, 8, 'gh')
  a.h.api.commit()
  assert.equal(a.h.api.sels().join(','), 'gh')
  // ③ 追加会话：目标就是持有 cde 的那条记录，同记录内的重叠是同一条带
  const b = mk()
  b.h.api.target('other.md')
  b.h.api.pending(2, 6, 'cdef')
  b.h.api.commit()
  assert.equal(b.h.api.sels().join(','), 'cdef')
  assert.equal(b.toasts.length, 0)
})

test('文本层定位取「容器内距 + 画布外边距」的计算值，不用取整的 offsetLeft（第六轮审查）', () => {
  const expose = `({
    setup(d) { ensureDom(); lastLayout = d; layer = document.createElement('div'); applyLayout(d) },
    pos() { return [layer.style.left, layer.style.top] }
  })`
  const d = { docId: 'doc', page: 1, cssW: 200, cssH: 280, baseW: 200, baseH: 280 }
  // 页面居中落在半像素上：offsetLeft 取整成 18，计算值是 18.5
  const a = uiHarness('link', expose, linkSolace)
  a.element('previewCanvas').offsetLeft = 18
  a.element('previewCanvas').offsetTop = 18
  a.context.getComputedStyle = el => (el && el.id === 'previewCanvas')
    ? { marginLeft: '2px', marginTop: '0px' }
    : { paddingLeft: '16.5px', paddingTop: '18px' }
  a.api.setup(d)
  assert.equal(a.api.pos().join(' '), '18.5px 18px')
  // 读不到计算样式（或不是有限数）才退回取整的布局值
  const b = uiHarness('link', expose, linkSolace)
  b.element('previewCanvas').offsetLeft = 18
  b.element('previewCanvas').offsetTop = 30
  b.api.setup(d)
  assert.equal(b.api.pos().join(' '), '18px 30px')
})

test('长按窗口内翻页/换布局：到点后的旧坐标不得拿去新页建拖选（第六轮审查 P3）', () => {
  const mk = () => linkSelectHarness(linkSolace, `
    hit() { caretOffsetForDrag = () => 3 },
    // 翻到的那一页文本已在缓存里（真实翻页后如此）：旧代码会带着旧坐标继续走
    seed2(entry) { textCache.set('doc:2', entry) },
    flip(d) { lastLayout = d },
    arm(p) { dragPending = p; dragBar.hidden = false },
    sel() { return dragSel },
    pending() { return dragPending }
  `, [])
  const press = h => h.element('previewBody').dispatchEvent({ type: 'pointerdown', pointerId: 1, clientX: 10, clientY: 10 })
  const fire = h => { for (const fn of [...h.timers.values()]) fn() } // 400ms 长按到点
  const old = { page: 1, a: 0, b: 2, text: 'ab', hint: { item: 0, char: 0 }, color: 0 }
  // ① 对照：布局未变 → 长按照常开新段（替换掉旧的待确认选区）
  const a = mk()
  a.api.setup({ docId: 'doc', page: 1 }, PAGE_TEXT)
  a.api.hit()
  a.api.arm(old)
  press(a)
  fire(a)
  assert.ok(a.api.sel(), '未翻页：长按应进入拖选')
  assert.equal(a.api.pending(), null)
  // ② 按下后翻到第 2 页（托盘 ‹/› 不经本容器，清不掉定时器）：旧坐标作废
  const b = mk()
  b.api.setup({ docId: 'doc', page: 1 }, PAGE_TEXT)
  b.api.seed2(PAGE_TEXT)
  b.api.hit()
  b.api.arm(old)
  press(b)
  b.api.flip({ docId: 'doc', page: 2 })
  fire(b)
  assert.equal(b.api.sel(), null, '旧布局的长按不得在新页上建拖选')
  assert.equal(b.api.pending(), old, '旧页的待确认选区也不被误清')
})

test('併入两段写：md 写失败即把侧车回滚到追加前，不留「侧车新、md 旧」的半截；重试幂等（第六轮审查 P3）', async () => {
  const novo = { page: 6, text: '回滚句', hint: { item: 4, char: 0 } }
  const toasts = []
  const entries = []
  const ctl = { fail: true }
  let mds = 0
  const { api, element } = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: { 'r.md': { excerpts: [OLD], body0: '旧首行' } } }),
    readNote: async () => generateRecordMd([OLD], '原有批注'),
    writeNote: async () => { if (ctl.fail) throw new Error('EIO'); mds++ },
    setNoteLinkEntry: async (_id, _file, e) => { entries.push(e) }
  }, toasts)
  api.setup({ docId: 'doc', page: 1 }, 'r.md')
  api.select([novo])
  await api.run() // md 失败
  assert.equal(mds, 0)
  assert.equal(entries.length, 2, '侧车写了两次：新条目 + 回滚')
  assert.equal(entries[0].excerpts.length, 2)
  assert.equal(entries[1].excerpts.length, 1, '回滚后侧车应回到追加前')
  assert.equal(entries[1].excerpts[0].text, OLD.text)
  assert.equal(entries[1].body0, '旧首行', '原首行快照随行保留')
  assert.ok(toasts.some(t => t.includes('追加失败')))
  assert.equal(element('btnLinkDone').disabled, false)
  // 重试：缓存仍是写前的基底，合并结果一致；md 成功
  ctl.fail = false
  await api.run()
  assert.equal(mds, 1)
  assert.equal(entries.length, 3)
  assert.equal(entries[2].excerpts.length, 2)
  assert.equal(api.state().appendTarget, null)
  // 回滚自身失败（磁盘满等）：仍如实报「追加失败」、留在选词，不抛未捕获错误
  const toasts2 = []
  let calls2 = 0
  const b = linkFlowHarness({
    readNoteLinks: async () => ({ version: 1, records: { 'r.md': { excerpts: [OLD], body0: '' } } }),
    readNote: async () => generateRecordMd([OLD], ''),
    writeNote: async () => { throw new Error('EIO') },
    setNoteLinkEntry: async () => { if (++calls2 === 2) throw new Error('ENOSPC') }
  }, toasts2)
  b.api.setup({ docId: 'doc', page: 1 }, 'r.md')
  b.api.select([novo])
  await b.api.run()
  assert.equal(calls2, 2)
  assert.ok(toasts2.some(t => t.includes('追加失败')))
  assert.equal(b.api.state().appendTarget, 'r.md')
})

test('编辑器两段写：md 写失败即回滚侧车，留在编辑器可重试；缓存不可用时按打开时的快照回滚而非删条目（第六轮审查 P3）', async () => {
  const rec = { excerpts: [OLD], body0: '旧首行' }
  const mk = () => {
    const toasts = []
    const entries = []
    const ctl = { fail: true }
    let mds = 0
    const h = uiHarness('link', `({
      setup(r) {
        lastLayout = { docId: 'doc', page: 1 }
        layer = document.createElement('div')
        linksCache.set('doc', { version: 1, records: { 'note.md': r } })
      },
      open() { return openEditor({ mode: 'edit', docId: 'doc', file: 'note.md' }) },
      save() { return saveEditor() },
      close() { return requestEditorClose() },
      dropCache() { linksCache.delete('doc') },
      setBody(t) { edDlg.querySelector('#linkRecordText').value = t; edDirty = true },
      dialogOpen() { return edDlg.open }
    })`, {
      readNoteLinks: async () => ({ version: 1, records: { 'note.md': rec } }),
      readNote: async () => generateRecordMd([OLD], '原批注'),
      writeNote: async () => { if (ctl.fail) throw new Error('EIO'); mds++ },
      setNoteLinkEntry: async (_id, _file, e) => { entries.push(e) },
      trashNote: async () => { throw new Error('已有记录不得被当成空骨架清掉') }
    })
    h.context.window.toast = m => toasts.push(m)
    h.api.setup(rec)
    return { h, toasts, entries, ctl, mds: () => mds }
  }
  // ① 保存时缓存条目可用：回滚写成缓存里的原条目
  const a = mk()
  await a.h.api.open()
  a.h.api.setBody('改过的批注')
  await a.h.api.save()
  assert.equal(a.mds(), 0)
  assert.equal(a.entries.length, 2)
  assert.equal(a.entries[0].body0, '改过的批注')
  assert.equal(a.entries[1].body0, '旧首行', '侧车应回到保存前')
  assert.equal(a.entries[1].excerpts.length, 1)
  assert.ok(a.toasts.some(t => t.includes('保存失败')))
  assert.equal(a.h.api.dialogOpen(), true, '留在编辑器')
  // 重试成功：侧车重写为本次内容，关闭不清记录
  a.ctl.fail = false
  await a.h.api.save()
  assert.equal(a.mds(), 1)
  assert.equal(a.entries.length, 3)
  assert.equal(a.entries[2].body0, '改过的批注')
  await a.h.api.close()
  await settle()
  // ② 编辑期间缓存被重载失败清空：回滚基准退回打开编辑器时的快照
  const b = mk()
  await b.h.api.open()
  b.h.api.setBody('改过的批注')
  b.h.api.dropCache()
  await b.h.api.save()
  assert.equal(b.entries.length, 2)
  assert.equal(b.entries[1] && b.entries[1].body0, '旧首行', '缓存不可用不得把回滚做成删条目')
})

test('新建流：md 写失败即撤回刚写的侧车条目；始终没保存成功就关闭时清掉骨架笔记，保存成功过则不清（第六轮审查 P3）', async () => {
  const mk = () => {
    const toasts = []
    const entries = []
    const trashed = []
    const ctl = { fail: true }
    let mds = 0
    const h = uiHarness('link', `({
      setup(d) { lastLayout = d; layer = document.createElement('div') },
      async create(list) { selections = list; await openEditor({ mode: 'create' }) },
      save() { return saveEditor() },
      close() { return requestEditorClose() }
    })`, {
      readNoteLinks: async () => ({ version: 1, records: {} }),
      readNote: async () => '',
      createNote: async () => ({ file: 'n.md' }),
      setNoteLinkEntry: async (_id, _file, e) => { entries.push(e) },
      writeNote: async () => { if (ctl.fail) throw new Error('EIO'); mds++ },
      trashNote: async (id, file) => { trashed.push([id, file]); return true }
    })
    h.context.window.toast = m => toasts.push(m)
    h.api.setup({ docId: 'doc', page: 1 })
    return { h, toasts, entries, trashed, ctl, mds: () => mds }
  }
  const sel = [{ page: 1, text: '编辑句', hint: { item: 0, char: 0 } }]
  // ① md 失败：新建记录没有「写前」，回滚即撤回条目
  const a = mk()
  await a.h.api.create(sel)
  a.h.element('linkRecordText').input('批注正文')
  await a.h.api.save()
  assert.equal(a.mds(), 0)
  assert.equal(a.entries.length, 2)
  assert.equal(a.entries[0].excerpts.length, 1)
  assert.equal(a.entries[1], null, 'md 没写成：刚写的侧车条目应撤回')
  // 重试成功后关闭：骨架已承载内容，不清
  a.ctl.fail = false
  await a.h.api.save()
  assert.equal(a.mds(), 1)
  await a.h.api.close()
  await settle()
  assert.deepEqual(a.trashed, [], '保存成功过的记录不得被当成空骨架清掉')
  // ② 一直没保存成功就放弃（askConfirm 桩恒确认）：关闭即清掉空骨架笔记
  const b = mk()
  await b.h.api.create(sel)
  b.h.element('linkRecordText').input('批注正文')
  await b.h.api.save()
  assert.ok(b.toasts.some(t => t.includes('保存失败')))
  await b.h.api.close()
  await settle()
  assert.deepEqual(b.trashed, [['doc', 'n.md']], '骨架笔记应被清掉')
})

test('降级记录只改正文：侧车的 body0（列表主行快照）随之刷新；首行没变则仍不写侧车（第六轮审查 P3）', async () => {
  const mk = (body0) => {
    const rec = { excerpts: [OLD], body0 }
    const entries = []
    const mds = []
    const h = uiHarness('link', `({
      setup(r) {
        lastLayout = { docId: 'doc', page: 1 }
        layer = document.createElement('div')
        linksCache.set('doc', { version: 1, records: { 'note.md': r } })
      },
      open() { return openEditor({ mode: 'edit', docId: 'doc', file: 'note.md' }) },
      save() { return saveEditor() },
      setBody(t) { edDlg.querySelector('#linkRecordText').value = t; edDirty = true }
    })`, {
      readNoteLinks: async () => ({ version: 1, records: { 'note.md': rec } }),
      readNote: async () => '桌面端改过的正文', // 无【摘录】头 → 降级：正文按原样保存
      writeNote: async (_id, _file, text) => { mds.push(text) },
      setNoteLinkEntry: async (_id, _file, e) => { entries.push(e) }
    })
    h.context.window.toast = () => {}
    h.api.setup(rec)
    return { h, entries, mds }
  }
  // ① 改了正文：锚点不动，但首行快照变了
  const a = mk('桌面端改过的正文')
  await a.h.api.open()
  a.h.api.setBody('新首行\n第二行')
  await a.h.api.save()
  assert.equal(a.mds.length, 1)
  assert.equal(a.mds[0], '新首行\n第二行', '降级：正文按原样保存')
  assert.equal(a.entries.length, 1, 'body0 变了就要写侧车，否则列表行一直显示旧首行')
  assert.equal(a.entries[0].body0, '新首行')
  assert.equal(a.entries[0].excerpts.length, 1)
  assert.equal(a.entries[0].excerpts[0].text, OLD.text)
  // ② 摘录和正文都没动（只点了保存）：兑现「锚点保留不动」
  const b = mk('桌面端改过的正文')
  await b.h.api.open()
  await b.h.api.save()
  assert.equal(b.mds.length, 1)
  assert.equal(b.entries.length, 0, '首行未变：不写侧车')
})

test('记录读取失败的原因要送达界面，按 5 秒节流且不缓存失败（第六轮审查 P3）', async () => {
  const toasts = []
  let reads = 0
  const h = uiHarness('link', `({ load() { return loadLinks('doc') } })`, {
    readNoteLinks: async () => { reads++; throw new Error('链接数据版本 9 高于本应用支持（2），已停止读写以保护数据') },
    readNote: async () => ''
  })
  h.context.window.toast = m => toasts.push(m)
  assert.equal(await h.api.load(), null)
  assert.equal(await h.api.load(), null)
  assert.equal(reads, 2, '失败不缓存：下次照常重试')
  assert.equal(toasts.length, 1, '5 秒内不重复提示')
  assert.ok(toasts[0].includes('摘录记录读取失败') && toasts[0].includes('版本 9'), `应带上原因：${toasts[0]}`)
})

test('下拉草稿阅读中收起保存成功不得销毁书写面，仅在退出阅读（solace-ink-close）后释放显存', async () => {
  const scratchSrc = readFileSync(new URL('../mobile-web/js/mobile/scratch-pad.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
  const byId = new Map()
  const makeNode = (tag = '', id = '') => {
    const listeners = new Map()
    const node = {
      tag, id, hidden: false, disabled: false, textContent: '', value: '',
      dataset: {}, children: [], classList: stubClassList(), style: stubStyle(),
      setAttribute () {}, getAttribute () { return null },
      appendChild (c) { node.children.push(c); if (c.id) byId.set(c.id, c); return c },
      addEventListener (t, fn) { const l = listeners.get(t) || []; l.push(fn); listeners.set(t, l) },
      dispatchEvent (ev) { for (const fn of listeners.get(ev.type) || []) fn(ev) },
      querySelector (s) {
        if (s.includes('.ink-dot') || s.includes('.ink-wl')) return makeNode('span')
        if (s.startsWith('#')) return byId.get(s.slice(1)) || null
        if (s === '.scratch-stage-host') return stageHost
        if (s === '.scratch-grip') return gripNode
        return null
      },
      querySelectorAll () { return [] },
      closest () { return null }
    }
    if (id) byId.set(id, node)
    return node
  }
  makeNode('div', 'previewOverlay')
  makeNode('div', 'previewBody')
  const tocPanel = makeNode('div', 'tocPanel'); tocPanel.hidden = true
  const notesPanel = makeNode('div', 'notesPanel'); notesPanel.hidden = true
  const stageHost = makeNode('div')
  const gripNode = makeNode('div')
  for (const id of [
    'btnScratchUndo', 'btnScratchRedo', 'btnScratchColor', 'btnScratchWidth',
    'btnScratchBg', 'btnScratchClear', 'btnScratchSave', 'btnScratchHide',
    'scratchUndoPill', 'btnScratchQuickUndo', 'scratchPalette', 'scratchWidths', 'scratchBgPop'
  ]) makeNode('button', id)
  const docBody = makeNode('body')
  const win = makeNode('window')
  win.innerWidth = 800; win.innerHeight = 1200
  win.inkActive = false
  win.toast = () => {}
  let writeCount = 0
  win.solace = {
    readScratch: async () => ({ version: 1, strokes: [] }),
    writeScratch: async () => { writeCount++; return true },
    clearScratch: async () => true
  }
  let onChangeCb = null
  let destroyCount = 0
  let pageStrokes = []
  const makePanel = (t) => { const n = makeNode(t); Object.defineProperty(n, 'innerHTML', { set () {}, get () { return '' } }); return n }
  runInNewContext(scratchSrc, {
    window: win,
    document: { body: docBody, documentElement: { dataset: { theme: 'paper' } }, getElementById: id => byId.get(id) || null, querySelector: () => null, createElement: t => makePanel(t) },
    console, localStorage: { getItem: () => null, setItem () {} },
    setTimeout: () => 1, clearTimeout () {}, performance: { now: () => 1000 },
    CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } },
    MutationObserver: class { observe () {} },
    createSketchSurface: (opts) => {
      onChangeCb = opts.onChange
      return {
        setPage (s) { pageStrokes = s.slice() },
        getPage: () => pageStrokes.slice(),
        setBg () {}, setSize () {}, resize () {}, canUndo: () => false, canRedo: () => false,
        destroy () { destroyCount++ }
      }
    },
    ...sketchBg, ...scratchCore, ...strokeInput, ...writingPanel
  })

  // 打开草稿、落一笔，然后在阅读中收起抽屉（未关预览）
  const tab = byId.get('scratchTab')
  tab.dispatchEvent({ type: 'pointerdown', pointerId: 1, clientX: 400, clientY: 60, preventDefault () {}, stopPropagation () {} })
  tab.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 400, clientY: 60 })
  await settle()
  pageStrokes = [{ id: 's1' }]
  onChangeCb()
  win.__scratchClose()
  await settle()
  assert.equal(writeCount, 1, '收起抽屉应正常落盘')
  assert.equal(destroyCount, 0, '仍在阅读预览内收起抽屉时不得销毁书写面、丢掉撤销栈')

  // 真正退出阅读预览后才释放显存
  win.dispatchEvent({ type: 'solace-ink-close' })
  await settle()
  assert.equal(destroyCount, 1, '退出预览后应销毁书写面释放显存')
})

test('摘录新建流正文未改（edDirty=false）且保存失败后按返回键：拦截关闭并清理空骨架笔记', async () => {
  const trashed = []
  const h = uiHarness('link', `({
    setup() {
      lastLayout = { docId: 'doc', page: 1, cssW: 100, cssH: 100, baseW: 100, baseH: 100 }
      selections.push({ page: 1, text: '一句摘录', hint: null, color: 0 })
    },
    open() { return openEditor({ mode: 'create' }) },
    save() { return saveEditor() },
    back() {
      let prevented = false
      edDlg.dispatchEvent({ type: 'solace-close-request', preventDefault () { prevented = true } })
      return prevented
    }
  })`, {
    createNote: async () => ({ file: 'skeleton.md' }),
    setNoteLinkEntry: async () => {},
    writeNote: async () => { throw new Error('EIO') },
    trashNote: async (docId, file) => { trashed.push(`${docId}/${file}`) }
  })
  h.context.window.toast = () => {}
  h.api.setup()
  await h.api.open()
  await h.api.save() // createNote 建出骨架、writeNote 失败；用户未输入正文故 edDirty=false
  const intercepted = h.api.back()
  await settle()
  assert.equal(intercepted, true, '存在待清理的空骨架笔记时返回键必须走 requestEditorClose')
  assert.deepEqual(trashed, ['doc/skeleton.md'], '按返回键放弃新建应清掉空骨架笔记且不重复删除')
})

test('ink.js：擦除中途失焦（blur）必须结算已切掉的笔画并隐藏橡皮光圈', async () => {
  const h = uiHarness('ink', `({
    setup() {
      ensureDom()
      lastLayout = { docId: 'doc', page: 1, w: 200, h: 200, cssW: 200, cssH: 200, baseW: 200, baseH: 200 }
      layoutLive = true
      loadedDoc = 'doc'; loadState = 'ready'; active = true
      const orig = { tool: 'pen', color: '#000', width: 2, pts: [10, 10, 0.5, 50, 10, 0.5] }
      book = { version: 1, pages: { '1': { strokes: [] } } } // 模拟擦除已把原笔切掉
      erasing = {
        ptr: 1, page: 1, docId: 'doc',
        origins: new Map([[orig, 0]]),
        segOrigin: new Map()
      }
      cursorEl.style.display = 'block'
    },
    state: () => ({ dirty, undoLen: undoStack.length, cursor: cursorEl.style.display, erasing })
  })`, {})
  h.api.setup()
  h.context.window.dispatchEvent({ type: 'blur' })
  const st = h.api.state()
  assert.equal(st.erasing, null, '失焦后应复位 erasing')
  assert.equal(st.dirty, true, '已切掉的笔画必须结算置脏，防切后台漏存')
  assert.equal(st.undoLen, 1, '已切掉的笔画应写入撤销栈')
  assert.equal(st.cursor, 'none', '失焦后应隐藏橡皮光圈')
})

test('sketch-surface.js：掌先落屏、笔后落时，笔落下即清场接管并正常成笔', () => {
  const src = readFileSync(new URL('../mobile-web/js/mobile/sketch-surface.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^export /gm, '')
  const makeCanvas = () => ({
    className: '', width: 0, height: 0, style: stubStyle(),
    getContext: () => ({
      save () {}, restore () {}, setTransform () {}, clearRect () {}, fillRect () {},
      beginPath () {}, moveTo () {}, lineTo () {}, quadraticCurveTo () {}, closePath () {},
      fill () {}, stroke () {}, arc () {}, drawImage () {}, clip () {}, rect () {}
    }),
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 800, width: 600, height: 800 })
  })
  const listeners = new Map()
  const makeNode = (tag) => {
    if (tag === 'canvas') return makeCanvas()
    const l = new Map()
    const n = {
      tag, className: '', style: stubStyle(), children: [],
      clientWidth: 600, clientHeight: 800,
      appendChild (c) { n.children.push(c); return c },
      append (...cs) { n.children.push(...cs) },
      remove () {},
      addEventListener (t, fn) { const a = l.get(t) || []; a.push(fn); l.set(t, a) },
      removeEventListener () {},
      dispatchEvent (ev) { for (const fn of l.get(ev.type) || []) fn(ev) },
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 800, width: 600, height: 800 }),
      setPointerCapture () {}
    }
    return n
  }
  const host = makeNode('div')
  const win = {
    devicePixelRatio: 1,
    addEventListener (t, fn) { const a = listeners.get(t) || []; a.push(fn); listeners.set(t, a) },
    removeEventListener () {}
  }
  const { createSketchSurface } = runInNewContext(src + '; ({ createSketchSurface })', {
    window: win,
    document: { hidden: false, createElement: makeNode, addEventListener () {}, removeEventListener () {} },
    console, performance: { now: () => 1000 }, requestAnimationFrame: fn => fn(),
    getStroke: () => [[0, 0], [1, 0], [1, 1]], splitStroke, ...inkLive, ...strokeInput, ...inkRender, ...sketchBg, ...sketchZoom
  })
  const surface = createSketchSurface({
    host, size: { w: 600, h: 800 },
    bg: { pattern: 'blank', paper: 'white', spacing: 24 },
    getTool: () => ({ tool: 'pen', color: '#000', width: 2.5 }),
    allowZoom: true, allowSwipePage: false
  })
  const ev = (type, pointerId, pointerType, clientX, clientY) => ({
    type, pointerId, pointerType, button: 0, clientX, clientY, pressure: 0.6,
    preventDefault () {}, stopPropagation () {}
  })
  // 掌（touch）先落屏并微动，随后未抬掌直接落笔（pen）书写并抬笔
  host.dispatchEvent(ev('pointerdown', 1, 'touch', 100, 100))
  host.dispatchEvent(ev('pointermove', 1, 'touch', 110, 105))
  host.dispatchEvent(ev('pointerdown', 2, 'pen', 200, 200))
  host.dispatchEvent(ev('pointermove', 2, 'pen', 260, 220))
  host.dispatchEvent(ev('pointerup', 2, 'pen', 280, 230))
  assert.equal(surface.getPage().length, 1, '掌先落屏、笔后落时应由笔接管并成功落下一笔（掌的未提交笔迹被作废）')
  surface.destroy()
})

test('六项打磨回归：主题改点软件名、书架去粘滞 hover、沉浸/标注光环动效与摘录 250ms 触发反馈', () => {
  const cssSrc = readFileSync(new URL('../mobile-web/css/mobile.css', import.meta.url), 'utf8')
  const mobSrc = readFileSync(new URL('../mobile-web/js/mobile/mobile.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^import ['"][^'"]+['"]\r?\n/gm, '')
  const linkSrc = readFileSync(new URL('../mobile-web/js/mobile/link.js', import.meta.url), 'utf8')

  // ⑤ 菜单内 #btnTheme 隐藏，点击左上角 .brand 转发触发 #btnTheme.click()
  assert.match(cssSrc, /#btnTheme\s*\{\s*display:\s*none\s*!important;\s*\}/, 'CSS 须隐藏 ⋯ 菜单里的 #btnTheme')
  const byId = new Map()
  const makeEl = (id = '') => {
    const ls = new Map()
    const el = {
      id, hidden: false, disabled: false, value: '', textContent: '', title: '',
      scrollWidth: 800, clientWidth: 800, scrollLeft: 0, scrollTop: 0,
      dataset: {}, classList: stubClassList(), style: stubStyle(),
      setAttribute () {},
      addEventListener (t, fn) { const a = ls.get(t) || []; a.push(fn); ls.set(t, a) },
      dispatchEvent (ev) { ev.target ||= el; for (const fn of ls.get(ev.type) || []) fn(ev) },
      click () { el.dispatchEvent({ type: 'click', preventDefault () {}, stopPropagation () {} }) },
      querySelector () { return null }, querySelectorAll () { return [] },
      appendChild (c) { return c }, closest () { return null },
      getBoundingClientRect () { return { left: 0, top: 0, width: 800, height: 600 } }
    }
    if (id) byId.set(id, el)
    return el
  }
  const brand = makeEl('brandEl')
  const themeBtn = makeEl('btnTheme')
  let themeClicks = 0
  themeBtn.addEventListener('click', () => { themeClicks++ })
  for (const id of ['previewOverlay', 'previewBody', 'btnZoomFit', 'btnZoomIn', 'btnZoomOut', 'btnNextPage', 'btnPrevPage', 'btnDrawer', 'drawerBackdrop', 'docGrid']) makeEl(id)
  const sidebar = makeEl('sidebar')
  const win = makeEl('window')
  win.innerWidth = 1120; win.innerHeight = 708
  win.matchMedia = () => ({ matches: false, addEventListener () {} })
  win.toast = () => {}
  runInNewContext(mobSrc, {
    window: win,
    document: {
      body: makeEl('body'), hidden: false,
      getElementById: id => byId.get(id) || null,
      querySelector: s => (s === '.brand' ? brand : s === '.sidebar' ? sidebar : (s.startsWith('#') ? byId.get(s.slice(1)) || null : null)),
      querySelectorAll () { return [] },
      createElement () { const n = makeEl(); Object.defineProperty(n, 'innerHTML', { set () {}, get () { return '' } }); n.querySelector = s => makeEl(s); return n },
      addEventListener () {}
    },
    console, navigator: {}, getComputedStyle: () => ({ paddingLeft: '0px' }),
    setTimeout: () => 1, clearTimeout () {}, setInterval: () => 1, clearInterval () {},
    requestAnimationFrame: fn => fn(),
    CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } },
    askConfirm: async () => true
  })
  brand.click()
  assert.equal(themeClicks, 1, '点击左上角软件名 .brand 应触发 #btnTheme.click() 切换主题')

  // ⑥ 书架卡片禁用粘滞 :hover 抬升，改由 :active 按压反馈
  assert.match(cssSrc, /#docGrid\s+\.pile-card:hover\s+\.pile-stack\s*\{\s*transform:\s*none;\s*\}/, '书架书堆须屏蔽粘滞 :hover 抬升')
  assert.match(cssSrc, /\.doc-card:not\(\.pile-card\):hover\s*\{\s*box-shadow:\s*var\(--shadow-sm\);\s*\}/, '封面卡须清除粘滞 :hover 阴影加深')
  // 书脊视图漏了同一类屏蔽（第七轮审查 P3）：桌面端「悬停抽书」的上浮与深投影在触屏上会粘滞
  assert.match(cssSrc, /\.spine-mode\s+\.doc-card:hover\s+\.doc-cover\s*\{\s*transform:\s*none;\s*box-shadow:\s*none;\s*\}/, '书脊视图须屏蔽粘滞 :hover 抽书')

  // ④ 沉浸顶底栏柔和过渡（±40% + 280/240ms）与三段式标注光环（0% opacity:0 渐入）
  assert.match(cssSrc, /body\.preview-immersive\s+\.preview-head\s*\{[^}]*translateY\(-40%\)/, '沉浸顶栏应收敛为 -40% 柔和滑出')
  assert.match(cssSrc, /@keyframes\s+ink-breathe\s*\{\s*0%\s*\{[^}]*opacity:\s*0;/, '标注光环应从 opacity 0 柔和渐入而非 0% 硬框闪现')
  assert.match(cssSrc, /@keyframes\s+ink-bar-in\b/, '标注工具栏应有柔和上浮淡入动画')

  // ② 摘录长按缩短至 250ms，含预备光环、字数浮标、边缘自动滚动，且绝不回落触发 onLayerTap 整句点选
  assert.match(linkSrc, /const LONG_PRESS_MS = 250/, '摘录长按触发时长应缩短为 250ms')
  assert.match(linkSrc, /if \(e\.__consumedByLink\b[^)]*\) return/, 'onLayerTap 必须跳过已被长按/拖选消费的事件')
  assert.match(linkSrc, /Math\.min\(220,\s*LONG_PRESS_MS - 20\)/, '选词态点按判定上限必须严格小于 LONG_PRESS_MS')
  assert.match(linkSrc, /lnk-press-ring/, '摘录长按应包含预备光环反馈')
  assert.match(linkSrc, /lnk-drag-hud/, '摘录拖选应包含字数浮标反馈')
  assert.match(linkSrc, /maybeEdgeScroll/, '摘录拖选应包含边缘自动滚动')
  assert.match(cssSrc, /@keyframes\s+lnk-ring-pop\b/, '长按激活态光环应使用独立外扩脉冲动画，不被 forwards 锁死')
})

test('阅读页长按圆环交互盘：顶栏隐藏 ☰ 工具簇、返回键优先收盘、翻页/摘录/沉浸均尊重 __consumedByRadial', () => {
  const cssSrc = readFileSync(new URL('../mobile-web/css/mobile.css', import.meta.url), 'utf8')
  const mobileSrc = readFileSync(new URL('../mobile-web/js/mobile/mobile.js', import.meta.url), 'utf8')
  const linkSrc = readFileSync(new URL('../mobile-web/js/mobile/link.js', import.meta.url), 'utf8')
  const immSrc = readFileSync(new URL('../mobile-web/js/mobile/immersive.js', import.meta.url), 'utf8')
  const bootSrc = readFileSync(new URL('../bridge/boot.mjs', import.meta.url), 'utf8')
  const radialSrc = readFileSync(new URL('../mobile-web/js/mobile/radial-menu.js', import.meta.url), 'utf8')

  assert.match(cssSrc, /#toolsCluster\s*\{\s*display:\s*none\s*!important;\s*\}/, '顶栏 ☰ 工具簇按钮应通过 CSS 隐藏并保留内置按钮 DOM')
  assert.match(cssSrc, /\.radial-wheel\s*\{[\s\S]*?width:\s*184px;/, '圆环交互盘样式应配置 184px 紧凑外径')
  assert.match(mobileSrc, /import\s+['"]\.\/radial-menu\.js['"]/, 'mobile.js 必须挂载 radial-menu.js')
  assert.match(mobileSrc, /e\.__consumedByRadial/, 'mobile.js 翻页抬手必须让位给圆环盘消费的事件')
  assert.match(linkSrc, /e\.__consumedByRadial/, 'link.js onLayerTap 必须让位给圆环盘消费的事件')
  assert.match(immSrc, /e\.__consumedByRadial/, 'immersive.js 中区短点必须让位给圆环盘消费的事件')
  assert.match(radialSrc, /e\.preventDefault\(\)/, '圆环展开后必须通过非被动 touchmove.preventDefault() 锁止原生滚动')

  const iRadial = bootSrc.indexOf('window.__radialClose?.()')
  const iScratch = bootSrc.indexOf('window.__scratchClose?.()')
  assert.ok(iRadial > 0 && iScratch > 0 && iRadial < iScratch, 'boot.mjs 返回键优先级：__radialClose 须排在 __scratchClose 之前')
})

test('ink：真压感的笔逐点记成稿压感链，活动折线按成稿公式取线宽（第七轮审查 P2，抬笔不变粗）', async () => {
  const { api } = inkHarness({
    readAnnotations: async () => ({ version: 1, pages: {} }),
    writeAnnotations: async () => {}
  })
  api.setup(layout)
  await settle()
  api.pick('pen')
  // 活动画布上下文只记每次描边用的线宽
  const widths = []
  const ctx = new Proxy({}, { get: () => () => {}, set: (_, k, v) => { if (k === 'lineWidth') widths.push(v); return true } })
  api.live().getContext = () => ctx
  const pen = (x, p) => ({ pointerId: 1, pointerType: 'pen', button: 0, clientX: x, clientY: 10, pressure: p, preventDefault () {} })
  api.down(pen(10, 0))
  api.move(pen(30, 0.075))
  api.move(pen(50, 0.152))
  // 采样入列即记下压感链：与成稿 easePenPressure 逐点相同
  const chain = []
  let prev = null
  for (const p of [0, 0.075, 0.152]) { prev = inkLive.penPressureStep(prev, p, inkLive.LIGHT_PRESSURE_CURVE); chain.push(prev) }
  assert.deepEqual([...api.stroke().pts].map(pt => pt.f), chain)
  assert.deepEqual(inkRender.easePenPressure([...api.stroke().pts], true, inkLive.LIGHT_PRESSURE_CURVE).map(pt => pt.p), chain)
  // 每段折线的线宽 = 两端采样在成稿公式下的线宽的平均
  const w = api.stroke().width
  const lw = f => inkLive.liveWidth({ tool: 'pen', width: w, simPressure: false }, { f })
  const w01 = (lw(chain[0]) + lw(chain[1])) * 0.5
  const w12 = (lw(chain[1]) + lw(chain[2])) * 0.5
  assert.deepEqual(widths, [w01, lw(chain[1]), w01, w12, lw(chain[2])])
  api.up({ ...pen(50.2, 0), type: 'pointerup' })
  // 链只活在落笔过程：落盘只有采样的 x / y / p
  assert.deepEqual([...api.strokes()[0].pts].map(n => +n.toFixed(6)),
    [10, 10, 0, 30, 10, 0.075, 50, 10, 0.152, 50.2, 10, 0.152])
  assert.equal(api.strokes()[0].lp, undefined)
  assert.equal(api.strokes()[0].pressureCurve, inkLive.LIGHT_PRESSURE_CURVE)
})

test('sketch-surface：真压感的笔同样逐点记压感链，活动折线线宽与成稿公式一致（第七轮审查 P2）', () => {
  const src = readFileSync(new URL('../mobile-web/js/mobile/sketch-surface.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^export /gm, '')
  const widths = []
  const ctx = new Proxy({}, {
    get: (_, k) => k === 'canvas' ? {} : () => {},
    set: (_, k, v) => { if (k === 'lineWidth') widths.push(v); return true }
  })
  const makeCanvas = () => ({
    className: '', width: 0, height: 0, style: stubStyle(),
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 800, width: 600, height: 800 })
  })
  const makeNode = (tag) => {
    if (tag === 'canvas') return makeCanvas()
    const listeners = new Map()
    return {
      tag, className: '', style: stubStyle(), children: [],
      clientWidth: 600, clientHeight: 800,
      appendChild (c) { this.children.push(c); return c },
      append (...cs) { this.children.push(...cs) },
      remove () {},
      addEventListener (t, fn) { const a = listeners.get(t) || []; a.push(fn); listeners.set(t, a) },
      removeEventListener () {},
      dispatchEvent (e) { for (const fn of listeners.get(e.type) || []) fn(e) },
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 800, width: 600, height: 800 })
    }
  }
  const host = makeNode('div')
  const { createSketchSurface } = runInNewContext(src + '; ({ createSketchSurface })', {
    window: { devicePixelRatio: 1, addEventListener () {}, removeEventListener () {} },
    document: { hidden: false, createElement: makeNode, addEventListener () {}, removeEventListener () {} },
    console, performance: { now: () => 1000 }, requestAnimationFrame: fn => fn(),
    getStroke: () => [[0, 0], [1, 0], [1, 1]], splitStroke, ...inkLive, ...strokeInput, ...inkRender, ...sketchBg, ...sketchZoom
  })
  const surface = createSketchSurface({
    host, size: { w: 600, h: 800 },
    bg: { pattern: 'blank', paper: 'white', spacing: 24 },
    getTool: () => ({ tool: 'pen', color: '#000', width: 2.5 }),
    allowZoom: true, allowSwipePage: false // 缩放态下指针事件挂在 host 上
  })
  const ev = (type, x, y, pressure) => ({
    type, pointerId: 2, pointerType: 'pen', button: 0, clientX: x, clientY: y, pressure,
    preventDefault () {}, stopPropagation () {}
  })
  const fire = (type, x, y, pressure) => host.dispatchEvent(ev(type, x, y, pressure))
  fire('pointerdown', 200, 200, 0)
  fire('pointermove', 260, 220, 0.075)
  fire('pointermove', 300, 230, 0.152)
  fire('pointerup', 300, 230, 0)
  const saved = surface.getPage()[0]
  const r6 = v => Math.round(v * 1e6) / 1e6 // 矩形换算有浮点尾差
  assert.deepEqual([...saved.pts].map(r6), [200, 200, 0, 260, 220, 0.075, 300, 230, 0.152])
  assert.equal(saved.pressureCurve, inkLive.LIGHT_PRESSURE_CURVE)
  assert.equal(saved.pressure, 1)
  // 每段折线的线宽 = 两端采样在成稿公式下的线宽的平均（笔宽按缩放折算，取落盘的那一个）
  const f0 = inkLive.penPressureStep(null, 0, inkLive.LIGHT_PRESSURE_CURVE)
  const f1 = inkLive.penPressureStep(f0, 0.075, inkLive.LIGHT_PRESSURE_CURVE)
  const f2 = inkLive.penPressureStep(f1, 0.152, inkLive.LIGHT_PRESSURE_CURVE)
  const lw = f => inkLive.liveWidth({ tool: saved.tool, width: saved.width, simPressure: false }, { f })
  assert.deepEqual(widths, [
    (lw(f0) + lw(f1)) * 0.5, lw(f1),
    (lw(f1) + lw(f2)) * 0.5, lw(f2)
  ])
  surface.destroy()
})

/* ===== 第七轮代码审查回归（v0.15.0，2026-12-23） ===== */

test('ink：进出标注都派发 solace-preview-follow——底部内距的 280ms 过渡里墨迹层要跟着画布走', async () => {
  const { api } = inkHarness({
    readAnnotations: async () => ({ version: 1, pages: {} }),
    writeAnnotations: async () => true
  })
  api.setup(layout)
  let fired = 0
  api.window().addEventListener('solace-preview-follow', () => { fired++ })
  api.exit()
  await settle()
  api.enter()
  assert.equal(fired, 2, '退出与进入各派发一次')
})

// 圆环盘模块加载时找到 #previewOverlay / #previewBody 即自动挂监听，处理函数与状态
// 都包在 initRadialMenu() 里——用例靠真实派发指针事件驱动，只读状态经文本锚点注入的
// 测试钩子取出。它的 import 是多行的，先手工剥掉再进同一个桩
function radialHarness () {
  const ANCHOR = '  const resetAll = () => {'
  const raw0 = readFileSync(new URL('../mobile-web/js/mobile/radial-menu.js', import.meta.url), 'utf8')
    .replace(/^import \{[\s\S]*?\} from '\.\/radial-core\.mjs'\r?\n/m, '')
  assert.ok(raw0.includes(ANCHOR), 'radial-menu.js 的注入锚点变了，测试钩子需要跟着挪')
  const raw = raw0.replace(ANCHOR,
    '  window.__radialTest = { sector: () => active && active.sector, run: (id) => ITEM_BY_ID[id].run() }\n' + ANCHOR)
  const h = uiHarness('radial-menu', '0', undefined, raw)
  h.context.window.innerWidth = 1120
  h.context.window.innerHeight = 708
  h.body = h.element('previewBody')
  h.fire = (el, type, init = {}) => {
    const e = { type, pointerId: 1, pointerType: 'touch', clientX: 560, clientY: 354, button: 0, ...init }
    el.dispatchEvent(e)
    return e
  }
  h.press = () => { h.fire(h.body, 'pointerdown'); for (const fn of [...h.timers.values()]) fn() } // 长按 320ms 到点
  h.test = h.context.window.__radialTest
  return h
}

test('圆环盘被返回键收盘后，开盘那根指针的抬手仍归圆盘消费——不漏给 mobile.js 当成横滑翻页（第七轮审查 P2）', () => {
  const h = radialHarness()
  h.press()
  assert.equal(h.context.window.radialOpen, true)
  h.fire(h.context.window, 'pointermove', { clientX: 480 }) // 滑向左扇区（横移 80px）
  assert.equal(h.test.sector(), 'left')
  assert.equal(h.context.window.__radialClose(), true) // 手指还按着，另一只手按了返回键
  assert.equal(h.context.window.radialOpen, false)
  const up = h.fire(h.context.window, 'pointerup', { clientX: 480 })
  assert.equal(up.__consumedByRadial, true, '收盘后的抬手必须仍被消费')
  // 消费只认那根指针：下一根指针的抬手不受影响
  h.fire(h.body, 'pointerdown', { pointerId: 2 })
  assert.equal(h.fire(h.context.window, 'pointerup', { pointerId: 2 }).__consumedByRadial, undefined)
  // 失焦/关预览走 resetAll 必须清空 trackedPtr：切回前台后复用同一 pointerId（如手写笔/鼠标 id=1）不得被误吞
  h.press()
  h.context.window.dispatchEvent({ type: 'blur' })
  assert.equal(h.context.window.radialOpen, false)
  assert.equal(h.fire(h.context.window, 'pointerup', { pointerId: 1 }).__consumedByRadial, undefined, 'blur 复位后同 id 的下次抬手不应被消费')
})

test('圆环盘「笔记」是直达不是切换：笔记面板已开时再选不会把它关掉（第七轮审查 P3）', () => {
  const h = radialHarness()
  let clicks = 0
  h.element('btnNotes').click = () => { clicks++ }
  h.element('notesPanel').hidden = false
  h.test.run('bottom')
  assert.equal(clicks, 0, '面板已开：不再点开关')
  h.element('notesPanel').hidden = true
  h.test.run('bottom')
  assert.equal(clicks, 1)
})

// 把手手势：按下后依次拨到各 (纵坐标, 时钟) 再抬手
function tabGesture (moves, { releaseAt, release = 'pointerup' } = {}) {
  const h = scratchVm()
  const ev = (type, y) => h.tab.dispatchEvent({ type, pointerId: 1, clientX: 500, clientY: y, preventDefault () {}, stopPropagation () {} })
  ev('pointerdown', 60)
  for (const [y, clock] of moves) { h.clock = clock; ev('pointermove', y) }
  h.clock = releaseAt ?? h.clock
  ev(release, moves.length ? moves[moves.length - 1][0] : 60)
  return h
}

test('草稿把手：没到 24px 跟手门槛的快速下甩（12–23px）也展开；同样位移慢慢拖、甩完停顿再抬手、被取消，都不展开（第七轮审查 P3）', () => {
  // 快甩 16px（一帧之内）：展开到最小高度 22%
  const fast = tabGesture([[76, 1000]])
  assert.equal(fast.panel.hidden, false, '快甩应展开')
  assert.equal(fast.panel.style.height, `${Math.round(1400 * 0.22)}px`)
  // 同样 16px 走了 100ms：是慢拖不是甩，不展开
  assert.equal(tabGesture([[76, 1100]]).panel.hidden, true, '慢拖 16px 不展开')
  // 不足 12px 的移动在点按容差内：走轻点，展开到上次的高度（60%），不是按甩展开
  const tiny = tabGesture([[71, 1000]])
  assert.equal(tiny.panel.hidden, false)
  assert.equal(tiny.panel.style.height, '840px', '11px 仍是轻点')
  // 甩得快、但抬手前停了 200ms：速度已过期
  assert.equal(tabGesture([[76, 1000]], { releaseAt: 1200 }).panel.hidden, true, '甩完停顿再抬手不算甩')
  // 系统取消：不展开
  assert.equal(tabGesture([[76, 1000]], { release: 'pointercancel' }).panel.hidden, true, '取消不展开')
  // 过了 24px 门槛的慢拖照旧展开
  assert.equal(tabGesture([[90, 1100]]).panel.hidden, false, '拉出 30px 展开')
  // 拉出 ≥24px（已进入跟手拖拽）但在 320ms 内推回起点附近想取消：不得误当成轻点展开
  assert.equal(tabGesture([[95, 1020], [65, 1060]]).panel.hidden, true, '拉出后推回起点附近应取消而非当轻点展开')
})

test('草稿抽屉底缘拖条：拖动被系统取消或抓取丢失时退回拖动前的高度，不照取消事件的坐标收起（第七轮审查 P3）', () => {
  const drag = (release, { pauseMs = 0, endY = 100 } = {}) => {
    const h = scratchVm()
    h.open() // 轻点展开到 60%：840px
    assert.equal(h.panel.style.height, '840px')
    const ev = (type, y) => h.grip.dispatchEvent({ type, pointerId: 2, clientX: 500, clientY: y, preventDefault () {}, stopPropagation () {} })
    ev('pointerdown', 1000)
    for (const y of [900, 500, endY]) { h.clock += 16; ev('pointermove', y) }
    assert.equal(h.panel.style.height, `${endY}px`, '拖动中跟手')
    h.clock += pauseMs
    ev(release, endY)
    return h
  }
  for (const type of ['pointercancel', 'lostpointercapture']) {
    const h = drag(type)
    assert.equal(h.panel.hidden, false, `${type}：抽屉仍开着`)
    assert.equal(h.panel.style.height, '840px', `${type}：退回拖动前的高度`)
  }
  // 对照：在同一位置正常松手 = 上推收起
  assert.equal(drag('pointerup').panel.hidden, true)
  // 快速上推到 25%（350px < 32%）后停顿 300ms 再松手：速度已过期，应留在 25% 而非被旧负速度误收起
  const paused = drag('pointerup', { pauseMs: 300, endY: 350 })
  assert.equal(paused.panel.hidden, false, '上推到 25% 停顿后再松手不应被旧速度误收起')
  assert.equal(paused.panel.style.height, '350px')
})

test('拖选中翻页/换书：作废旧页拖选时一并收起「已选 N 字」浮标、停掉边缘滚动（第七轮审查 P3）', async () => {
  const h = uiHarness('link', `({
    setup(d) {
      lastLayout = d
      layer = document.createElement('div')
      window.linkSelecting = true
      ensureTray(); tray.hidden = false
    },
    beginDrag(ptr, page, docId) {
      dragSel = { ptr, a: 2, b: 8, page: String(page), docId }
      window.linkDragging = true
      showDragHudText(50, 50, '已选 6 字')
      dragLastPtr = { x: 50, y: 50, speed: 6 }
      edgeScrollRaf = 1
    },
    hud() { return !!dragHudEl && dragHudEl.hidden },
    edge() { return { raf: edgeScrollRaf, last: dragLastPtr } },
    flip(d) { lastLayout = d },
    rebuild(d) { return buildLayer(d) }
  })`, linkSolace)
  h.api.setup({ docId: 'doc', page: 1 })
  // ① buildLayer 对账（翻页触发重建）
  h.api.beginDrag(1, 1, 'doc')
  await h.api.rebuild({ docId: 'doc', page: 2, pageObj: {} }).catch(() => {})
  assert.equal(h.api.hud(), true, '翻页重建后浮标应收起')
  assert.deepEqual({ ...h.api.edge() }, { raf: 0, last: null }, '边缘滚动应停掉')
  // ② 重建的异步窗口内：页码不符的 move 作废拖选时同样收尾
  h.api.beginDrag(2, 1, 'doc')
  h.api.flip({ docId: 'doc', page: 3, pageObj: {} })
  h.element('previewBody').dispatchEvent({ type: 'pointermove', pointerId: 2, clientX: 50, clientY: 50 })
  assert.equal(h.api.hud(), true, 'move 作废拖选后浮标应收起')
  assert.deepEqual({ ...h.api.edge() }, { raf: 0, last: null })
})

test('拖选浮标的字数只有一处算法：不计空白，边缘滚动自动续选与手动拖动同口径（第七轮审查 P3）', () => {
  const src = readFileSync(new URL('../mobile-web/js/mobile/link.js', import.meta.url), 'utf8')
  // 去空白的算法只出现在 dragCharCount 里；边缘滚动不再按偏移差直接数字
  assert.equal((src.match(/replace\(\/\\s\+\/g, ''\)/g) || []).length, 1)
  assert.doesNotMatch(src, /updateDragHud\([^()\n]*Math\.abs\(dragSel\.b - dragSel\.a\)/)
  assert.equal((src.match(/updateDragHud\((?:cur|e)\.[a-zA-Z]+, (?:cur|e)\.[a-zA-Z]+, dragCharCount\(dragSel\.a, dragSel\.b\)\)/g) || []).length, 3)
  const h = uiHarness('link', `({
    setup(d, entry) { lastLayout = d; if (entry) textCache.set(d.docId + ':' + d.page, entry) },
    count(a, b) { return dragCharCount(a, b) }
  })`, linkSolace)
  h.api.setup({ docId: 'doc', page: 1 }, { pageText: 'ab cd\nef gh', spans: [] })
  assert.equal(h.api.count(0, 11), 8, '不计空格与换行')
  assert.equal(h.api.count(11, 0), 8, '端点颠倒同值')
  assert.equal(h.api.count(2, 3), 0, '只选中空白')
  // 本页文本还没读出来：退回偏移差
  h.api.setup({ docId: 'doc', page: 2 }, null)
  assert.equal(h.api.count(2, 8), 6)
})

test('link：失焦兜底——长按/拖选/手柄拖拽/双指滚动进行中失焦或切后台，进行中的手势全部复位，待确认选区保留（第七轮审查 P3）', () => {
  const toasts = []
  const raw = readFileSync(new URL('../mobile-web/js/mobile/link.js', import.meta.url), 'utf8')
  // 把 document 上的 visibilitychange 监听交到手上（桩的 addEventListener 不记监听）
  const h = uiHarness('link', `({
    setup(d, entry) {
      lastLayout = d
      layer = document.createElement('div')
      dragBar = document.createElement('div')
      window.linkSelecting = true
      ensureTray(); tray.hidden = false
      textCache.set(d.docId + ':' + d.page, entry)
    },
    stage() {
      press = { id: 7, x: 10, y: 10 }
      pressTimer = setTimeout(() => {}, 250)
      selPtrs.set(7, { x: 10, y: 10 }); selPtrs.set(8, { x: 20, y: 20 }); selScroll = { x: 15, y: 15 }
      flick = { id: 9, x: 0, y: 0 }; flickScrolled = true
      dragSel = { ptr: 1, a: 2, b: 6, page: String(lastLayout.page), docId: lastLayout.docId }
      window.linkDragging = true
      dragLastPtr = { x: 50, y: 50, speed: 6 }; edgeScrollRaf = 1
      showDragHudText(10, 10, '已选 4 字')
      showPressRing(10, 10, true)
    },
    stageHandle() {
      dragPending = { page: lastLayout.page, a: 2, b: 5, text: '旧文字', hint: { item: 0, char: 0 }, color: 0 }
      handleDrag = { end: 'b', ptr: 3, docId: lastLayout.docId, page: String(lastLayout.page) }
    },
    state() {
      return {
        dragging: window.linkDragging, dragSel: !!dragSel, handle: !!handleDrag, press: !!press, timer: pressTimer !== null,
        ptrs: selPtrs.size, scroll: !!selScroll, flick: !!flick, hud: dragHudEl.hidden, ring: pressRingEl.hidden,
        edge: edgeScrollRaf === 0 && dragLastPtr === null, pending: dragPending
      }
    }
  })`, { ...linkSolace, readNoteLinks: async () => ({ version: 1, records: {} }) },
  "document.addEventListener = (t, fn) => { if (t === 'visibilitychange') window.__onVisibility = fn }\n" + raw)
  h.context.window.toast = m => toasts.push(m)
  h.api.setup({ docId: 'doc', page: 1 }, PAGE_TEXT)
  const CLEAN = { dragging: false, dragSel: false, handle: false, press: false, timer: false, ptrs: 0, scroll: false, flick: false, hud: true, ring: true, edge: true }
  // ① 窗口失焦（切后台、拉通知栏、切分屏）
  h.api.stage()
  h.api.stageHandle()
  h.context.window.dispatchEvent({ type: 'blur' })
  const st = { ...h.api.state() }
  const { pending, ...rest } = st
  assert.deepEqual(rest, CLEAN)
  assert.equal(pending.text, 'cde', '手柄拖到一半被打断：text 按 a/b 重算（D3），待确认选区保留')
  // ② 页面转后台（visibilitychange）
  h.api.stage()
  h.context.document.hidden = true
  h.context.window.__onVisibility()
  const st2 = { ...h.api.state() }
  const { pending: p2, ...rest2 } = st2
  assert.deepEqual(rest2, { ...CLEAN, handle: false })
  // 页面转回前台不触发复位（留给进行中的手势）
  h.api.stage()
  h.context.document.hidden = false
  h.context.window.__onVisibility()
  assert.equal(h.api.state().dragSel, true, '回到前台不作废进行中的拖选')
})

// 朴素扫描样式表：去注释后按花括号配对切块，产出「选择器 → 声明」。reduced 为真时
// 只收 prefers-reduced-motion 块里的规则，为假时只收块外的（@keyframes 不进）
function cssRules (css, { reduced = false } = {}) {
  const out = []
  const walk = (text, inReduced) => {
    let i = 0
    while (i < text.length) {
      const open = text.indexOf('{', i)
      if (open < 0) break
      const prelude = text.slice(i, open).trim()
      let depth = 1
      let j = open + 1
      while (j < text.length && depth) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++ }
      const body = text.slice(open + 1, j - 1)
      if (prelude.startsWith('@')) {
        if (!prelude.startsWith('@keyframes')) walk(body, inReduced || /prefers-reduced-motion:\s*reduce/.test(prelude))
      } else if (inReduced === reduced) {
        for (const sel of prelude.split(',')) out.push({ sel: sel.replace(/\s+/g, ' ').trim(), decl: body.replace(/\s+/g, ' ').trim() })
      }
      i = j
    }
  }
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ''), false)
  return out
}

test('动效规范哨兵：缓动只写令牌、无过冲曲线；圆环盘与顶底栏每条带过渡/动画的规则都被 reduced-motion 块按选择器压住（第七轮审查）', () => {
  const css = readFileSync(new URL('../mobile-web/css/mobile.css', import.meta.url), 'utf8')
  // ① 字面曲线只许出现在令牌定义处，且不过冲（后两个控制点落在 [0, 1]）
  const literals = [...css.matchAll(/cubic-bezier\(([^)]*)\)/g)]
  assert.equal(literals.length, 1, `字面曲线只应有一处（令牌定义）：${literals.map(m => m[0]).join(' ')}`)
  assert.match(css, /--ease-out-soft:\s*cubic-bezier\(0\.22, 0\.61, 0\.36, 1\);/)
  for (const m of literals) {
    const n = m[1].split(',').map(Number)
    assert.ok(n[2] >= 0 && n[2] <= 1 && n[3] >= 0 && n[3] <= 1, `过冲曲线：${m[0]}`)
  }
  // ② 时长后面不跟缓动关键字。存量豁免只有三处：摘录跳回的 lnk-flash（ease-in-out，
  //    PORTING 动效规范列明的既有行为）与工具簇 reduced-motion 块里的两处 150ms ease
  const keywords = [...css.matchAll(/[\d.]+m?s\s+(linear|ease-out|ease-in-out|ease-in|ease)(?![\w-])/g)].map(m => m[1])
  assert.deepEqual(keywords, ['ease-in-out', 'ease', 'ease'], '缓动关键字只应剩存量豁免的三处')
  // ③ 圆环盘进出用对令牌：开盘不过冲的出场、收盘与选中离场加速离场、盘内选中反馈软出场
  const rules = new Map(cssRules(css).map(r => [r.sel, r.decl]))
  assert.match(rules.get('.radial-wheel'), /transition: transform 160ms var\(--ease-out-expo\), opacity 140ms var\(--ease-out-soft\);/)
  for (const sel of ['.radial-wheel.is-closing', '.radial-wheel.is-committed']) {
    assert.match(rules.get(sel), /transition: transform \d+ms var\(--ease-in-expo\), opacity \d+ms var\(--ease-in-expo\);/, sel)
  }
  // ④ reduced-motion：这几组选择器里凡是带过渡或动画的规则，都要有一条同名选择器的
  //    transition/animation: none 落在 reduce 块里（状态规则优先级更高，只写基础选择器压不住）。
  //    .radial-* 要含带状态类的选择器（.radial-wheel.is-closing）：字符类里漏了点号的话它们扫不到
  const reduced = cssRules(css, { reduced: true })
  const still = (prop) => new Set(reduced.filter(r => new RegExp(`(^|;)\\s*${prop}:\\s*none\\b`).test(r.decl)).map(r => r.sel))
  const noTransition = still('transition')
  const noAnimation = still('animation')
  const watched = /^(?:\.radial-[\w.-]+|\.preview-(?:head|foot)|body\.[\w-]+ \.preview-(?:head|foot)|#previewBody|body\.[\w-]+ #previewBody|\.brand-mark|\.lnk-press-ring(?:\.armed)?|body\.ink-active #previewOverlay::after|\.ink-toolbar)$/
  const gaps = []
  let checked = 0
  for (const r of cssRules(css)) {
    if (!watched.test(r.sel)) continue
    if (/(?:^|;)\s*transition:\s*[^;]*\dm?s/.test(r.decl) && !noTransition.has(r.sel)) gaps.push(`${r.sel} → transition`)
    if (/(?:^|;)\s*animation:\s*[^;]*\dm?s/.test(r.decl) && !noAnimation.has(r.sel)) gaps.push(`${r.sel} → animation`)
    checked++
  }
  assert.ok(checked >= 12, `扫描到的带过渡/动画规则只有 ${checked} 条，选择器范围可能写窄了`)
  assert.deepEqual(gaps, [], '这些规则在减弱动效下仍会播')
})

test('M5 仅笔书写模式：自动检测手写笔后手指自动转为单指平滑滚动，支持模式切换与笔随时落屏接管', async () => {
  const store = new Map()
  const { api, context } = inkHarness({
    readAnnotations: async () => ({ version: 1, pages: {} }),
    writeAnnotations: async () => true
  })
  context.localStorage.getItem = k => store.has(k) ? store.get(k) : null
  context.localStorage.setItem = (k, v) => store.set(k, String(v))
  context.localStorage.removeItem = k => store.delete(k)

  api.setup(layout)
  await settle()
  const host = api.host()
  host.scrollLeft = 40
  host.scrollTop = 100

  // 1. 首次未检测到笔（auto 模式）：手指允许正常起笔书写
  const touch = (x, y, id = 5) => ({ pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: y, pressure: 0.5, preventDefault () {} })
  const pen = (x, y, id = 1) => ({ pointerId: id, pointerType: 'pen', button: 0, clientX: x, clientY: y, pressure: 0.6, preventDefault () {} })
  api.down(touch(20, 20))
  api.move(touch(40, 30))
  api.up(touch(40, 30))
  assert.equal(api.strokes().length, 1, '未见过手写笔前 auto 模式允许手指书写')

  // 2. 手写笔落屏写一笔：自动登记 penSeenAt
  api.down(pen(10, 10))
  api.move(pen(30, 15))
  api.up(pen(30, 15))
  assert.equal(api.strokes().length, 2)

  // 3. 此时手指再次单指落屏滑动：不再产生笔迹，而是平滑驱动 #previewBody 滚动
  api.down(touch(60, 80))
  api.move(touch(50, 50)) // dx = -10, dy = -30 => scrollLeft = 50, scrollTop = 130
  assert.equal(api.stroke(), null, '检测到笔后手指单指滑动不得产生新笔画')
  assert.equal(host.scrollLeft, 50)
  assert.equal(host.scrollTop, 130)

  // 4. 手指仍在滚动中，手写笔随时落屏：立即中断手指滚屏并接管书写
  api.down(pen(15, 25))
  assert.equal(api.stroke()?.ptr, 1, '手写笔落下立即打断单指滚屏并起笔')
  api.move(pen(35, 35))
  api.up(pen(35, 35))
  api.up(touch(50, 50))
  assert.equal(api.strokes().length, 3)

  // 5. 显式切为「始终允许」后，手指恢复可写
  strokeInput.setTouchWriteMode('allow', context.localStorage)
  api.down(touch(12, 40))
  api.move(touch(28, 45))
  api.up(touch(28, 45))
  assert.equal(api.strokes().length, 4, '切换为 allow 后手指恢复可写')
})

test('PDF 捏合落定审查修复：切工具清队列防误擦、图层对齐快照拒灰边、重叠落笔不锁 pointers', async () => {
  const triggerSettle = (api, frame, zoomIn = true) => {
    api.down(finger(1, 30, 50))
    api.down(finger(2, 70, 50))
    if (zoomIn) {
      api.move(finger(1, 10, 50)); api.move(finger(2, 110, 50)); frame()
      api.move(finger(1, -10, 60)); api.move(finger(2, 190, 60)); frame()
      api.up(finger(1, -10, 60)); api.up(finger(2, 190, 60))
    } else {
      api.move(finger(1, 40, 50)); api.move(finger(2, 60, 50)); frame()
      api.move(finger(1, 45, 50)); api.move(finger(2, 55, 50)); frame()
      api.up(finger(1, 45, 50)); api.up(finger(2, 55, 50))
    }
    assert.equal(api.settling(), true)
  }
  const penEv = (type, id, x, y, t) => ({
    type, pointerType: 'pen', pointerId: id, button: 0, clientX: x, clientY: y,
    timeStamp: t, pressure: 0.08, preventDefault () {}
  })

  // 1. settling 期间落笔入队后切换橡皮：新布局到达不得把原钢笔笔迹误重放为橡皮擦除已有标注
  {
    const { api, frame } = await navHarness()
    assert.equal(api.strokes().length, 1)
    triggerSettle(api, frame, true)
    api.down(penEv('pointerdown', 7, 50, 60, 10))
    api.move(penEv('pointermove', 7, 60, 60, 20))
    api.up(penEv('pointerup', 7, 60, 60, 30))
    api.pick('eraser')
    api.fire('solace-ink-layout', { ...layout, w: 150, h: 150, cssW: 150, cssH: 150 })
    assert.equal(api.strokes().length, 1, '切橡皮后原暂存钢笔手势必须作废，不得误擦已有笔迹')
  }

  // 2. settling 期间记录快照页面矩形：放大新增区经宿主兜底入队，页外灰边落笔不入队
  {
    const { api, frame } = await navHarness({ blank: true })
    triggerSettle(api, frame, true)
    const snap = api.settle()?.snapRect?.client
    assert.ok(snap && (snap.right - snap.left) > 100, '落定态应记录放大后的快照页面客户端矩形')
    // 2a. 页外灰边落笔不入队
    api.down(penEv('pointerdown', 8, snap.left - 20, snap.top - 20, 10))
    api.move(penEv('pointermove', 8, snap.left - 10, snap.top - 20, 20))
    api.up(penEv('pointerup', 8, snap.left - 10, snap.top - 20, 30))
    // 2b. 放大后落在旧 .ink-layer 之外但仍在快照页面内的笔迹，由宿主容器兜底入队并按新布局提交
    const ex = snap.right - 10
    const ey = snap.top + 30
    assert.ok(ex > 118, '该落点位于旧 .ink-layer 之外的放大新增区')
    api.hostDown({ ...penEv('pointerdown', 9, ex, ey, 40), target: api.host() })
    api.hostMove(penEv('pointermove', 9, ex - 6, ey, 48))
    api.hostUp(penEv('pointerup', 9, ex - 12, ey, 56))
    api.fire('solace-ink-layout', { ...layout, w: 150, h: 150, cssW: 150, cssH: 150 })
    assert.equal(api.strokes().length, 1, '仅放大新增区内的笔迹入队落盘，页外灰边被过滤')
  }

  // 3. settling 期间前笔缺 up 又收到新 pointerId 落笔：重放不锁死 pointers，后续单笔照常可写
  {
    const { api, frame } = await navHarness({ blank: true })
    triggerSettle(api, frame, true)
    api.down(penEv('pointerdown', 11, 50, 60, 10))
    api.move(penEv('pointermove', 11, 55, 60, 16))
    // 11 未收 up，新 pointerId 12 落笔并正常抬起
    api.down(penEv('pointerdown', 12, 60, 65, 24))
    api.move(penEv('pointermove', 12, 70, 65, 32))
    api.up(penEv('pointerup', 12, 70, 65, 40))
    api.fire('solace-ink-layout', { ...layout, w: 150, h: 150, cssW: 150, cssH: 150 })
    assert.equal(api.settling(), false)
    assert.equal(api.strokes().length, 2, '两笔均按顺序结算且不互相阻塞')
    // 后续正常单笔不受幽灵 pointerId 锁死
    api.down(penEv('pointerdown', 13, 30, 30, 60))
    api.move(penEv('pointermove', 13, 50, 30, 70))
    api.up(penEv('pointerup', 13, 50, 30, 80))
    assert.equal(api.strokes().length, 3, '后续单笔应正常提交，pointers 无残留')
  }
})

test('连续笔宽持久化（v:2 保留 1.5/2.5/4.0、旧存值继续迁移）与草稿继承 PDF 连续笔宽', () => {
  // 1. ink.js：v:2 保存的 1.5 / 2.5 / 4.0 不再被 LEGACY_PEN_WIDTH_MAP 覆盖；旧无 v 存值仍迁移
  const runInkInit = (savedJson) => {
    const src = readFileSync(new URL('../mobile-web/js/mobile/ink.js', import.meta.url), 'utf8')
      .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"]\s*$/gm, '')
    const store = new Map(savedJson ? [['solace.ink.tools', savedJson]] : [])
    const win = {
      addEventListener () {},
      dispatchEvent () {},
      devicePixelRatio: 1
    }
    const doc = {
      body: { classList: { add () {}, remove () {}, toggle () {} }, style: { setProperty () {}, removeProperty () {} } },
      getElementById: () => null,
      querySelector: () => null,
      addEventListener () {}
    }
    const ctx = {
      window: win, document: doc, console,
      localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
      CustomEvent: class { constructor (t, o = {}) { this.type = t; Object.assign(this, o) } },
      getStroke: () => [], splitStroke,
      askConfirm: async () => true, jumpPage () {},
      ...inkLive, ...strokeInput, ...writingPanel, ...inkRender, ...inkZoom
    }
    runInNewContext(`${src}\n;globalThis.__pen = () => window.__inkPenState()`, ctx)
    return ctx.__pen()
  }
  assert.equal(runInkInit(JSON.stringify({ tool: 'pen', pen: { color: '#e03131', width: 2.5 } })).width, 2.8, '旧版无 v 存值 2.5 迁移到 2.8')
  assert.equal(runInkInit(JSON.stringify({ v: 2, tool: 'pen', pen: { color: '#e03131', width: 2.5 } })).width, 2.5, 'v:2 连续滑杆值 2.5 保持原值')
  assert.equal(runInkInit(JSON.stringify({ v: 2, tool: 'pen', pen: { color: '#e03131', width: 1.5 } })).width, 1.5, 'v:2 连续滑杆值 1.5 保持原值')
  assert.equal(runInkInit(JSON.stringify({ v: 2, tool: 'pen', pen: { color: '#e03131', width: 4 } })).width, 4, 'v:2 连续滑杆值 4.0 保持原值')

  // 2. scratch-pad.js：从 PDF 标注态打开草稿时继承非预设连续笔宽（如 2.3）
  const h = scratchVm()
  h.win.inkActive = true
  h.win.__inkPenState = () => ({ color: '#e03131', width: 2.3 })
  h.open()
  assert.equal(h.surfaceCfg.getTool().width, 2.3, '草稿应继承 PDF 滑杆连续笔宽而非退回预设')
})

test('样式规范哨兵：.ink-seg-btn 满足 44px 触控目标且 .ink-pop-panel 不含硬编码纯白', () => {
  const css = readFileSync(new URL('../mobile-web/css/mobile.css', import.meta.url), 'utf8')
  const start = css.indexOf('.ink-pop.ink-pop-panel {')
  const end = css.indexOf('/* 橡皮光圈：', start)
  assert.ok(start > 0 && end > start, '应定位到 .ink-pop-panel 样式段')
  const block = css.slice(start, end)
  assert.ok(/\.ink-seg-btn\s*\{[^}]*min-height:\s*44px/.test(block), '.ink-seg-btn 必须保证 44px 触控高度')
  assert.equal(/#fff\b|rgba\(\s*255\s*,\s*255\s*,\s*255\b/i.test(block), false, '.ink-pop-panel 应统一使用主题浮层色温令牌，不得硬编码纯白')
})

test('SPINE-3D 规范哨兵：44px 触控目标、全令牌配色与 reduced-motion 全覆盖', () => {
  const css = readFileSync(new URL('../mobile-web/css/mobile.css', import.meta.url), 'utf8')
  const start = css.indexOf('/* ---------- 3D 书脊档案阵列（spine-3d.js） ----------')
  const end = css.indexOf('@media (prefers-reduced-motion: reduce)', start)
  assert.ok(start > 0 && end > start, '应定位到 .spine-3d 样式段')
  const block = css.slice(start, end)
  assert.equal(/#fff\b|rgba\(\s*255\s*,\s*255\s*,\s*255\b/i.test(block), false, '3D HUD 不得硬编码纯白')
  for (const sel of ['.spine-3d-pill', '.spine-3d-rail-btn', '.spine-3d-open-btn', '.spine-3d-focus-btn', '.spine-3d-scrub']) {
    const re = new RegExp(`\\${sel}\\s*\\{[^}]*min-height:\\s*44px`)
    assert.ok(re.test(block), `${sel} 必须保证 44px 触控高度`)
  }
  for (const sel of ['.spine-3d-pill', '.spine-3d-rail-btn', '.spine-3d-focus-btn', '.spine-3d-scrub']) {
    const re = new RegExp(`\\${sel}\\s*\\{[^}]*min-width:\\s*44px`)
    assert.ok(re.test(block), `${sel} 必须保证 44px 触控宽度`)
  }
  assert.ok(/\.spine-3d-info-btn\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/.test(block), '.spine-3d-info-btn 必须为 44×44px')

  // 行内 color-mix() 静态回退哨兵
  for (const r of cssRules(css)) {
    if (!/^\.spine-3d-/.test(r.sel) || !r.decl.includes('color-mix(')) continue
    const decls = r.decl.split(';').map(s => s.trim()).filter(Boolean)
    decls.forEach((d, idx) => {
      if (!d.includes('color-mix(')) return
      const prop = d.slice(0, d.indexOf(':')).trim()
      const prev = idx > 0 ? decls[idx - 1] : ''
      const prevProp = prev.includes(':') ? prev.slice(0, prev.indexOf(':')).trim() : ''
      assert.equal(prevProp, prop, `${r.sel} 的 ${prop}: ...color-mix() 前须声明同属性静态回退`)
      assert.equal(prev.includes('color-mix('), false, `${r.sel} 的回退声明不得包含 color-mix()`)
    })
  }

  const reduced = cssRules(css, { reduced: true })
  const still = (prop) => new Set(reduced.filter(r => new RegExp(`(^|;)\\s*${prop}:\\s*none\\b`).test(r.decl)).map(r => r.sel))
  const noTransition = still('transition')
  const noAnimation = still('animation')
  const noTransform = still('transform')
  const gaps = []
  let checked = 0
  for (const r of cssRules(css)) {
    if (!/^\.spine-3d-/.test(r.sel)) continue
    let matched = false
    if (/(?:^|;)\s*transition(?:-property|-duration)?:\s*(?!none\b)/.test(r.decl)) {
      matched = true
      if (!noTransition.has(r.sel)) gaps.push(`${r.sel} → transition`)
    }
    if (/(?:^|;)\s*animation(?:-name|-duration)?:\s*(?!none\b)/.test(r.decl)) {
      matched = true
      if (!noAnimation.has(r.sel)) gaps.push(`${r.sel} → animation`)
    }
    if (/:active$/.test(r.sel) && /transform:\s*scale\(/.test(r.decl)) {
      matched = true
      if (!noTransform.has(r.sel)) gaps.push(`${r.sel} → transform`)
    }
    if (matched) checked++
  }
  assert.ok(checked >= 9, `扫描到的 .spine-3d- 动效规则仅 ${checked} 条，正则可能写窄了`)
  assert.deepEqual(gaps, [], '3D 书脊视图所有过渡/动画/按压缩放均须在 reduced-motion 中压掉')

  // @supports 不透明底色回退
  const supportsIdx = block.indexOf('@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))')
  assert.ok(supportsIdx > 0, '3D 磨砂浮层须提供 backdrop-filter @supports 降级回退')
  const supportsBlock = block.slice(supportsIdx, block.indexOf('}', block.indexOf('{', supportsIdx) + 1) + 1)
  for (const sel of ['.spine-3d-pill', '.spine-3d-inspect-card', '.spine-3d-scrub-badge']) {
    assert.ok(supportsBlock.includes(sel), `@supports 回退块须覆盖 ${sel}`)
  }
})

test('SPINE-3D 返回键分层合约与 doc-info 书脊模式委托', () => {
  const bootSrc = readFileSync(new URL('../bridge/boot.mjs', import.meta.url), 'utf8')
  const sidebarIdx = bootSrc.indexOf("sidebar.classList.contains('open')")
  const backIdx = bootSrc.indexOf('window.__spine3dBack?.()')
  const exitIdx = bootSrc.indexOf('App.exitApp()')
  assert.ok(sidebarIdx > 0 && backIdx > sidebarIdx && exitIdx > backIdx, '__spine3dBack 须排在抽屉收起之后、退出提示之前')

  const docInfoSrc = readFileSync(new URL('../mobile-web/js/mobile/doc-info.js', import.meta.url), 'utf8')
  assert.match(docInfoSrc, /export async function openDocInfo/)
  assert.equal(docInfoSrc.includes('window.__openDocInfo'), false, '不再挂无消费方的全局 __openDocInfo')
  assert.match(docInfoSrc, /CSS\.escape\(docId\)/)
  assert.match(docInfoSrc, /textHit\(doc\.id, kw\)/)
  assert.match(docInfoSrc, /getCoverUrl/)
  assert.match(docInfoSrc, /finally\s*\{\s*window\.__docInfoBypass = false/)

  const groupSrc = readFileSync(new URL('../mobile-web/js/mobile/spine-group.js', import.meta.url), 'utf8')
  assert.match(groupSrc, /else if \(load3d\) pendingPayload = payload/, '加载在途时即使空书单也要更新 pendingPayload')
  assert.match(groupSrc, /keyword:\s*keyword\s*\|\|\s*''/, '须传递搜索词给 3D 书脊计算全文命中')

  // 防回归：spine-3d.js 不静态导入 three.js（2D 模式 0 KB 解析）、不修改被监听的 #docGrid 属性
  const spine3dSrc = readFileSync(new URL('../mobile-web/js/mobile/spine-3d.js', import.meta.url), 'utf8')
  assert.equal(/from '\.\.\/\.\.\/vendor\/three\.js'/.test(spine3dSrc), false, 'spine-3d.js 须懒加载 spine-3d-scene.js 而非静态导入 three.js')
  assert.equal(/grid\.classList\.(?:add|remove|toggle)|grid\.setAttribute/.test(spine3dSrc), false, 'spine-3d.js 不得修改被监听的 #docGrid 属性')
  assert.equal(spine3dSrc.includes('windowBlurred'), false, '失焦不得阻塞分屏可见态重绘与首击')
  assert.match(spine3dSrc, /const activeId = state\.getElevatedId\(\) \|\| state\.deriveHudModel\(\)\.targetItem\?\.id/, '辅助导航打开/检视按钮应与当前目标书一致')
  assert.match(spine3dSrc, /return step\.busy \|\| hasPendingDetail/, '分帧细节晋升未清零时不得停帧')
  assert.match(spine3dSrc, /allowLongPress:\s*!braked/, '急刹按住不得触发长按直开 PDF')
  assert.match(spine3dSrc, /inspectCardEl\.setPointerCapture/, '详情卡横滑须捕获指针避免滑出丢失 pointerup')
  assert.match(spine3dSrc, /if \(!hasBooks\) \{\s*state\.clearForEmpty\(\)/, '30s 空闲销毁后空库仍须清理状态')
  assert.match(spine3dSrc, /finally\s*\{\s*window\.__docInfoBypass = false/)

  const sceneSrc = readFileSync(new URL('../mobile-web/js/mobile/spine-3d-scene.js', import.meta.url), 'utf8')
  assert.equal(sceneSrc.includes('FAST_DETAIL_LIMIT'), false, '高速滚动只节流新增晋升，不得收缩细节窗口驱逐两侧在场封面')
  for (const snippet of [
    'stripMesh?.dispose?.()',
    'shadowCasters?.dispose?.()',
    'contactAoMesh?.dispose?.()',
    'texPool?.invalidateAll()',
    'return pendingPromotions.length > 0'
  ]) {
    assert.ok(sceneSrc.includes(snippet), `spine-3d-scene.js 须包含 ${snippet}`)
  }
  const cssSrc = readFileSync(new URL('../mobile-web/css/mobile.css', import.meta.url), 'utf8')
  assert.match(cssSrc, /\.main\.spine-3d-on #docGrid\s*\{\s*display:\s*none\s*!important;\s*\}/)
})
