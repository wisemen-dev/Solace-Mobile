// 翻页表盘（0.10.0）：点底栏页码区唤出的半圆仪表——主题色浅→深渐变盘面、
// 向盘心生长的刻度（四等分着重）、等宽细针（松手平滑摆动）、按住 ~0.4s
// 在外围展开大刻度段的精调层（段界线与第一层级大刻度径向贯通，梳状刻度
// 以指针为焦点向两侧渐隐）。拖动实时翻页（120ms 尾随节流复用 jumpPage
// 链路，足迹/进度全走既有管线）；刻度音效由设置 dialTick 控制（默认关）。
// 规格：丢弃式原型 docs/prototype/page-dial-prototype.html（v5.4 拍板）；
// 纯函数在 dial-core.mjs（带单测）。移动端专有资产。
import { pageToDeg, degToPage, quartilePages, tickSteps, majorSeg, tickPages, fadeOf, tickCrossed } from './dial-core.mjs'
import { jumpPage } from './page-jump.mjs'

const overlay = document.getElementById('previewOverlay')
if (overlay && window.solace?.isMobile) {
  initDial()
}

function initDial () {
  const D2R = Math.PI / 180
  // 半径布局（小型化：平板面积优先）：盘面 84 / 读数弧 72 / 刻度基线 65
  // （向内生长）/ 第二层级外围带 110（半埋于底栏上缘，总高出 ~120px）
  const R_FACE = 84
  const R_ARC = 72
  const T_BASE = 65
  const T_MAJOR = 24    // 主刻度向内长
  const T_QUARTER = 34  // 四等分更长
  const SUB_R = 110
  const SUB_W = 22
  const NEEDLE_W = 1.6
  const HOLD_MS = 380
  const MOVE_SLOP = 10
  const JUMP_THROTTLE = 120 // 实时翻页尾随节流（ms）
  const SVGNS = 'http://www.w3.org/2000/svg'
  const rmMq = window.matchMedia('(prefers-reduced-motion: reduce)')

  let root = null      // #pageDial 容器
  let svg = null
  let layers = null    // { dial, ticks, refine, needle }
  let cNum = null      // 中心页码
  let total = 0
  let page = 1
  let open = false
  let refineWin = null // 第二层级段 { a, b }
  let tickOn = false   // 设置 dialTick
  let ac = null        // AudioContext 惰性
  let lastTickPage = 0

  /* ---- 指针动画：唯一角度源（指针/弧/扇/刻度点亮全由它驱动）；拖动快 k
     跟手，松手慢 k 平滑摆到目标（针落后于数字的仪表感）；reduce 直切 ---- */
  let needleDeg = 90, targetDeg = 90, needleK = 9, rafId = 0, lastT = 0
  function setTarget (deg, fast) {
    targetDeg = deg
    if (rmMq.matches) { needleDeg = deg; drawDynamic(); return }
    needleK = fast ? 26 : 9
    if (rafId) return
    lastT = performance.now()
    rafId = requestAnimationFrame(step)
  }
  function step (t) {
    const dt = Math.min(64, t - lastT) / 1000
    lastT = t
    const diff = targetDeg - needleDeg
    if (Math.abs(diff) < .04) { needleDeg = targetDeg; rafId = 0; drawDynamic(); return }
    needleDeg = targetDeg - diff * Math.exp(-needleK * dt)
    drawDynamic()
    rafId = requestAnimationFrame(step)
  }

  /* ---- 音效（WebAudio 合成；重刻度双击低八度） ---- */
  function beep (heavy) {
    if (!tickOn) return
    try {
      ac = ac || new (window.AudioContext || window.webkitAudioContext)()
      if (ac.state === 'suspended') ac.resume()
      const t = ac.currentTime
      const one = (freq, vol, at, dur) => {
        const o = ac.createOscillator(), g = ac.createGain()
        o.type = 'square'; o.frequency.value = freq
        g.gain.setValueAtTime(vol, t + at)
        g.gain.exponentialRampToValueAtTime(.0001, t + at + dur)
        o.connect(g).connect(ac.destination)
        o.start(t + at); o.stop(t + at + dur + .01)
      }
      one(heavy ? 1560 : 2350, heavy ? .09 : .05, 0, heavy ? .05 : .028)
      if (heavy) one(780, .07, .055, .05)
    } catch { /* 无音频设备忽略 */ }
  }
  function tickOnMove (p) {
    if (p === lastTickPage) return
    const steps = tickSteps(total)
    const { crossed, major } = tickCrossed(lastTickPage, p, session === 'refine' ? 1 : steps.mid, steps.major)
    lastTickPage = p
    if (crossed) beep(major)
  }

  /* ---- 几何 ---- */
  const polar = (cx, cy, r, deg) => {
    const a = deg * D2R
    return { x: cx + r * Math.cos(a), y: cy - r * Math.sin(a) }
  }
  const arcPath = (cx, cy, r, d0, d1) => {
    const a = polar(cx, cy, r, d0), b = polar(cx, cy, r, d1)
    return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} A ${r} ${r} 0 0 1 ${b.x.toFixed(1)} ${b.y.toFixed(1)}`
  }
  const wedge = (cx, cy, r, d0, d1) => {
    const a = polar(cx, cy, r, d0), b = polar(cx, cy, r, d1)
    return `M ${cx.toFixed(1)} ${cy.toFixed(1)} L ${a.x.toFixed(1)} ${a.y.toFixed(1)} A ${r} ${r} 0 0 1 ${b.x.toFixed(1)} ${b.y.toFixed(1)} Z`
  }
  const el = (tag, attrs) => {
    const e = document.createElementNS(SVGNS, tag)
    for (const k in attrs) e.setAttribute(k, attrs[k])
    return e
  }
  function center () {
    const r = svg.getBoundingClientRect()
    return { x: r.width / 2, y: r.height }
  }
  const pointDeg = (c, x, y) => Math.max(0, Math.min(180, Math.atan2(c.y - y, x - c.x) / D2R))

  /* ---- 构建（懒建一次；每次 open 重读页数/设置） ---- */
  function build () {
    if (root) return
    root = document.createElement('div')
    root.id = 'pageDial'
    root.innerHTML = `
      <svg>
        <defs>
          <linearGradient id="dialFaceGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%"  stop-color="color-mix(in srgb, var(--accent) 16%, var(--bg))"/>
            <stop offset="38%" stop-color="color-mix(in srgb, var(--accent) 42%, var(--bg))"/>
            <stop offset="72%" stop-color="color-mix(in srgb, var(--accent) 66%, var(--bg))"/>
            <stop offset="100%" stop-color="color-mix(in srgb, var(--accent) 80%, #000)"/>
          </linearGradient>
          <filter id="dialGlow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="3" result="b"/>
            <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
        </defs>
      </svg>
      <div class="dial-center-num"><div class="big"></div><div class="sub"></div></div>`
    overlay.appendChild(root)
    svg = root.querySelector('svg')
    layers = {}
    // 透明命中垫片：半圆整域（含第二层级外环带到 r=121）——没有它时
    // 形状间空白区的指针不进 svg 手势链（真机坐实盲区：拖动滑出形状后
    // 手势失联；下一次落点在外时还可能被 overlay 收表盘）。只做半圆不
    // 做全矩形：矩形下缘会抢底栏触摸
    layers.pad = el('path', { d: wedge(132, 132, 121, 179.2, .8), fill: 'transparent', 'pointer-events': 'all' })
    svg.appendChild(layers.pad)
    for (const k of ['dial', 'ticks', 'refine', 'needle']) {
      layers[k] = el('g', {})
      svg.appendChild(layers[k])
    }
    cNum = root.querySelector('.dial-center-num')
    wireGestures()
    // 点表盘外（overlay 空白/正文）收起
    overlay.addEventListener('pointerdown', (e) => {
      if (open && !root.contains(e.target)) close()
    }, true)
  }

  function openDial () {
    build()
    const foot = document.querySelector('.preview-foot')
    total = Number(document.getElementById('pageTotal')?.textContent) || 0
    if (total <= 1) return
    page = Number(document.getElementById('pageJump')?.value) || 1
    needleDeg = targetDeg = pageToDeg(page, total)
    lastTickPage = page
    refineWin = null
    session = 'idle'
    // 读设置走 getLibrary（桥无独立 getSettings；settings 在库对象上，
    // library-core 内存态无额外 IO）。失败静默 = 音效保持默认关
    window.solace.getLibrary().then((d) => { tickOn = (d.settings || {}).dialTick === true }).catch(() => {})
    open = true
    document.body.classList.add('dial-open')
    root.classList.add('on')
    drawStatic()
    drawDynamic()
    drawRefine(false)
  }
  function close () {
    if (!open) return
    open = false
    refineWin = null
    document.body.classList.remove('dial-open')
    root.classList.remove('on')
    clearTimeout(jumpTimer)
    jumpTimer = 0
    if (pendingJump) { jumpPage(pendingJump); pendingJump = 0 } // 在途跳页立即冲刷
  }
  window.__dialClose = () => { if (open) { close(); return true } return false }

  /* ---- 绘制 ---- */
  function drawStatic () {
    const c = center()
    const g = layers.dial
    g.innerHTML = ''
    // 主题色浅→深**连续渐变**填充盘面（左=第1页浅 → 右=末页深；压暗叠层
    // 保持仪表黑面感，主题自动派生三套和谐配色）
    g.appendChild(el('path', { d: wedge(c.x, c.y, R_FACE, 179.2, .8), fill: 'url(#dialFaceGrad)' }))
    g.appendChild(el('path', { d: wedge(c.x, c.y, R_FACE, 179.2, .8), fill: 'var(--face-dim)', opacity: .45 }))
    g.appendChild(el('path', { d: arcPath(c.x, c.y, R_FACE - 1.5, 179, 1), fill: 'none', stroke: 'var(--line)', 'stroke-width': 1.2, opacity: .8 }))
  }

  function drawDynamic () {
    if (!open) return
    const c = center()
    const steps = tickSteps(total)
    const quarters = quartilePages(total)
    const needlePage = 1 + (180 - needleDeg) / 180 * (total - 1)

    // 读数弧：已读段主题色发光（随针延展）
    const pg = layers.dial
    pg.querySelectorAll('.arc').forEach((n) => n.remove())
    const arc = el('path', {
      d: arcPath(c.x, c.y, R_ARC, 179.2, Math.max(.8, needleDeg)),
      class: 'arc', fill: 'none', stroke: 'var(--accent)', 'stroke-width': 3.5,
      'stroke-linecap': 'round', opacity: .95, filter: 'url(#dialGlow)',
    })
    pg.appendChild(arc)

    // 基础刻度：向盘心生长；四等分 > 主 > 次 > 微；扫过点亮主题色
    const tk = layers.ticks
    tk.innerHTML = ''
    for (const p of tickPages(total)) {
      const deg = pageToDeg(p, total)
      const isQ = quarters.includes(p)
      const isMajor = !isQ && (p % steps.major === 0 || p === total)
      const isMid = p % steps.mid === 0
      const passed = p <= needlePage
      const len = isQ ? T_QUARTER : isMajor ? T_MAJOR : isMid ? 14 : 8
      const a = polar(c.x, c.y, T_BASE, deg), b = polar(c.x, c.y, T_BASE - len, deg)
      const hot = passed && (isQ || isMajor || isMid)
      tk.appendChild(el('line', {
        x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        stroke: isQ ? 'var(--accent)' : hot ? 'var(--accent)' : isMajor ? 'var(--text)' : 'var(--muted)',
        'stroke-width': isQ ? 2.4 : isMajor ? 1.8 : isMid ? 1.2 : .8,
        opacity: isQ ? 1 : isMajor ? (passed ? 1 : .95) : isMid ? (passed ? .95 : .7) : .45,
      }))
      if (isQ) { // 数字只标四等分（0.10.1 拍板：主刻度数字全部去掉——
        // 全量页码太繁杂什么都看不清；四等分+分位是唯一的数字锚点）
        const tp = polar(c.x, c.y, T_BASE - len - 6, deg)
        const edge = deg > 170 || deg < 10
        const tx = el('text', {
          x: tp.x, y: tp.y - (edge ? 8 : 0),
          fill: 'var(--accent)',
          'font-size': 10.5, 'font-weight': 600,
          'text-anchor': deg > 90 ? 'end' : deg < 90 ? 'start' : 'middle',
          'dominant-baseline': 'middle', 'font-variant-numeric': 'tabular-nums',
        })
        tx.textContent = p
        tk.appendChild(tx)
        const tp2 = polar(c.x, c.y, T_BASE - len - 16, deg)
        const tx2 = el('text', {
          x: tp2.x, y: tp2.y - (edge ? 8 : 0),
          fill: 'var(--accent)', 'font-size': 7.5, 'letter-spacing': '1',
          'text-anchor': deg > 90 ? 'end' : deg < 90 ? 'start' : 'middle',
          'dominant-baseline': 'middle', opacity: .75,
        })
        tx2.textContent = `${(quarters.indexOf(p) + 1) * 25}%`
        tk.appendChild(tx2)
      }
    }

    // 指针：等宽细针（中性文字色），长度适当——针尖伸进刻度区中段
    const nd = layers.needle
    nd.innerHTML = ''
    const tip = polar(c.x, c.y, T_BASE - 12, needleDeg)
    const tail = polar(c.x, c.y, 20, needleDeg + 180)
    nd.appendChild(el('line', {
      x1: tail.x, y1: tail.y, x2: tip.x, y2: tip.y,
      stroke: 'var(--text)', 'stroke-width': NEEDLE_W, 'stroke-linecap': 'round',
    }))
    nd.appendChild(el('circle', { cx: c.x, cy: c.y, r: 4, fill: 'var(--bg)', stroke: 'var(--text)', 'stroke-width': 1.3 }))

    cNum.querySelector('.big').textContent = page
    cNum.querySelector('.sub').textContent = `/ ${total}`
  }

  /* ---- 第二层级：大刻度段在外围展开（段界贯通线 + 梳状渐隐） ---- */
  function drawRefine (show) {
    const g = layers.refine
    g.innerHTML = ''
    if (!show || !refineWin) { refineWin = null; return }
    const c = center()
    const { a: wa, b: wb } = refineWin
    const half = Math.max(1, (wb - wa) / 2)
    const dOf = (p) => pageToDeg(p, total)
    // 段界贯通线：从第一层级大刻度内端径向直穿到外围带外缘（同一条放射
    // 线，两层视觉贯通对齐）+ 外端切向短杠端帽
    for (const p of [wa, wb]) {
      const deg = dOf(p)
      const t0 = polar(c.x, c.y, T_BASE - T_MAJOR, deg)
      const t1 = polar(c.x, c.y, SUB_R + SUB_W / 2, deg)
      g.appendChild(el('line', { x1: t0.x, y1: t0.y, x2: t1.x, y2: t1.y, stroke: 'var(--muted)', 'stroke-width': 1.2, opacity: .5 }))
      const cA = polar(t1.x, t1.y, 6, deg + 90), cB = polar(t1.x, t1.y, 6, deg - 90)
      g.appendChild(el('line', { x1: cA.x, y1: cA.y, x2: cB.x, y2: cB.y, stroke: 'var(--text)', 'stroke-width': 2.2, opacity: .9 }))
    }
    // 段底衬弧带
    g.appendChild(el('path', {
      d: arcPath(c.x, c.y, SUB_R, Math.min(179.2, dOf(wa)), Math.max(.8, dOf(wb))),
      fill: 'none', stroke: 'var(--panel)', 'stroke-width': SUB_W, opacity: .92,
    }))
    g.appendChild(el('path', {
      d: arcPath(c.x, c.y, SUB_R, Math.min(179.2, dOf(wa)), Math.max(.8, dOf(wb))),
      fill: 'none', stroke: 'var(--line)', 'stroke-width': 1, opacity: .7,
    }))
    // 梳状精调刻度：焦点=当前指针位置（动态），向两侧二次衰减渐隐；
    // 页码只标当前页
    const F_BASE = R_FACE + 5
    for (let p = wa; p <= wb; p++) {
      const deg = dOf(p)
      const fade = fadeOf(p - page, half)
      const isFive = p % 5 === 0
      const isCur = p === page
      const len = (isFive ? 17 : 10) * (0.35 + 0.65 * fade)
      const a = polar(c.x, c.y, F_BASE, deg), b = polar(c.x, c.y, F_BASE + len, deg)
      g.appendChild(el('line', {
        x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        stroke: isCur ? 'var(--accent)' : isFive ? 'var(--text)' : 'var(--muted)',
        'stroke-width': isCur ? 2.2 : isFive ? 1.3 : .9,
        opacity: Math.max(.05, fade * (isFive ? .95 : .65)).toFixed(2),
        filter: isCur ? 'url(#dialGlow)' : undefined,
      }))
      if (isCur) {
        const tp = polar(c.x, c.y, SUB_R + SUB_W / 2 + 9, deg)
        const tx = el('text', {
          x: tp.x, y: tp.y, fill: 'var(--text)', 'font-size': 11.5, 'font-weight': 600,
          'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-variant-numeric': 'tabular-nums',
        })
        tx.textContent = p
        g.appendChild(tx)
      }
    }
    // 段边界页码
    for (const p of [wa, wb]) {
      const tp = polar(c.x, c.y, SUB_R + SUB_W / 2 + 14, dOf(p))
      const tx = el('text', {
        x: tp.x, y: tp.y, fill: 'var(--muted)', 'font-size': 9,
        'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-variant-numeric': 'tabular-nums', opacity: .6,
      })
      tx.textContent = p
      g.appendChild(tx)
    }
  }

  /* ---- 手势：直接拖=跨域；按住 ~380ms=展开精调层；纯点按=单跳 ---- */
  let session = 'idle'
  let down = null
  let holdTimer = 0
  let jumpTimer = 0
  let pendingJump = 0
  function pageOfPt (pt, c) {
    const deg = pointDeg(c, pt.x, pt.y)
    if (session === 'refine' && refineWin) {
      const { a: wa, b: wb } = refineWin
      return Math.max(wa, Math.min(wb, Math.round(wa + (180 - deg) / 180 * (wb - wa))))
    }
    return degToPage(deg, total)
  }
  // 实时翻页：值变化即记 pendingJump，JUMP_THROTTLE 尾随节流走 jumpPage
  // （preview.js 的 jumpTo 有同页早退；足迹/进度由既有管线记账）
  function wantPage (p) {
    if (p === page || !Number.isFinite(p)) return
    page = p
    if (!pendingJump) flushJumpSoon()
    pendingJump = p
  }
  function flushJumpSoon () {
    clearTimeout(jumpTimer)
    jumpTimer = setTimeout(() => {
      jumpTimer = 0
      if (pendingJump) { jumpPage(pendingJump); pendingJump = 0 }
    }, JUMP_THROTTLE)
  }
  function wireGestures () {
    svg.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      try { svg.setPointerCapture(e.pointerId) } catch { /* 合成事件 */ }
      const r = svg.getBoundingClientRect()
      const pt = { x: e.clientX - r.left, y: e.clientY - r.top }
      down = { x: pt.x, y: pt.y, page: pageOfPt(pt, center()) }
      session = 'idle'
      clearTimeout(holdTimer)
      holdTimer = setTimeout(() => {
        if (session !== 'idle' || !down) return
        session = 'refine'
        refineWin = majorSeg(down.page, total)
        wantPage(down.page)
        setTarget(pageToDeg(page, total), true)
        drawRefine(true)
      }, HOLD_MS)
    })
    svg.addEventListener('pointermove', (e) => {
      if (!down) return
      const r = svg.getBoundingClientRect()
      const pt = { x: e.clientX - r.left, y: e.clientY - r.top }
      if (session === 'idle') {
        if (Math.hypot(pt.x - down.x, pt.y - down.y) >= MOVE_SLOP) { clearTimeout(holdTimer); session = 'drag' }
        else return
      }
      const p = pageOfPt(pt, center())
      tickOnMove(p)
      wantPage(p)
      setTarget(pageToDeg(page, total), true)
      drawDynamic()
      if (session === 'refine') drawRefine(true)
    })
    const up = (e) => {
      clearTimeout(holdTimer)
      if (!down) return
      if (session === 'refine') { drawRefine(false); refineWin = null }
      else if (session === 'idle') {
        const r = svg.getBoundingClientRect()
        const p = pageOfPt({ x: e.clientX - r.left, y: e.clientY - r.top }, center())
        wantPage(p)
      }
      session = 'idle'
      down = null
      lastTickPage = page
      // 松手：立即冲刷在途跳页，指针慢 k 平滑摆到位
      clearTimeout(jumpTimer)
      jumpTimer = 0
      if (pendingJump) { jumpPage(pendingJump); pendingJump = 0 }
      setTarget(pageToDeg(page, total), false)
      drawDynamic()
    }
    svg.addEventListener('pointerup', up)
    svg.addEventListener('pointercancel', up)
  }

  /* ---- 入口与联动 ---- */
  // 入口一：点底栏页码区（.preview-total「/ N 页」）——页码区本就是跳页
  // 语义的所在地；输入框（pageJump）保持直接键入职责不变。
  // 入口二：长按底栏任意处 ~350ms（0.10.1 拍板「考虑其它方式」）——底栏
  // 是翻页功能区，长按=展开翻页的高级形式；位移 ≥10px 视为滚动/滑动取消
  const foot = document.querySelector('.preview-foot')
  foot?.addEventListener('click', (e) => {
    if (e.target.closest('.preview-total')) { open ? close() : openDial() }
  })
  if (foot) {
    let fDown = null, fTimer = 0
    foot.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.page-jump')) return // 输入框长按 = 文本选择，不抢
      fDown = { x: e.clientX, y: e.clientY }
      clearTimeout(fTimer)
      fTimer = setTimeout(() => {
        fDown = null
        if (!open && !(document.getElementById('previewOverlay')?.hidden)) openDial()
      }, 350)
    }, { passive: true })
    foot.addEventListener('pointermove', (e) => {
      if (fDown && Math.hypot(e.clientX - fDown.x, e.clientY - fDown.y) >= 10) {
        clearTimeout(fTimer)
        fDown = null
      }
    }, { passive: true })
    const fCancel = () => { clearTimeout(fTimer); fDown = null }
    foot.addEventListener('pointerup', fCancel, { passive: true })
    foot.addEventListener('pointercancel', fCancel, { passive: true })
  }
  // 外部翻页（按钮/滑动/边缘点按/页码输入）同步表盘：layout 事件带页码
  window.addEventListener('solace-ink-layout', (e) => {
    if (!open || !e.detail || e.detail.page == null) return
    const p = Number(e.detail.page) || 1
    if (p !== page) { // 非表盘自己发起（自己的跳页 page 已同步）
      page = p
      lastTickPage = p
      setTarget(pageToDeg(p, total), false)
      drawDynamic()
      if (session === 'refine' && refineWin) {
        // 精调会话内页越出当前段（外部因素）→ 收段
        if (p < refineWin.a || p > refineWin.b) { drawRefine(false); refineWin = null; session = 'idle' }
        else drawRefine(true)
      }
    }
  })
  // 预览关闭/翻页手势让位：收表盘
  window.addEventListener('solace-ink-close', close)
}
