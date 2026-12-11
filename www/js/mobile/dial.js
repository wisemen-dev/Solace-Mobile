// 翻页表盘（0.10.0）：点底栏页码区唤出的半圆仪表——0.11.0 起改为半透明
// 玻璃盘面（主题面板色 + backdrop blur，正文透出，不再铺实心黑面）、向盘
// 心生长的刻度（四等分微弱分档、末页长刻度，无新增主刻度）、渐细针身 +
// 针尖光晕 + 半圆表毂（0.12.1：页码坐进毂内，指针从毂缘伸出；读数弧改
// 淡轨道 + 渐变已读段；刻度只在指针附近高亮）（拖动即时贴指，松手才平滑
// 归位）、按住 ~0.4s 在外围
// 展开大刻度段的精调层（段界线与第一层级大刻度径向贯通，梳状刻度以指针
// 为焦点向两侧渐隐）。拖动实时翻页（120ms 尾随节流复用 jumpPage 链路，
// 足迹/进度全走既有管线）；刻度音效由设置 dialTick 控制（默认关）。
// 规格：丢弃式原型 docs/prototype/page-dial-prototype.html（v5.4 拍板）；
// 纯函数在 dial-core.mjs（带单测）。移动端专有资产。
import { pageToDeg, degToPage, quartilePages, tickSteps, majorSeg, tickPages, fadeOf, tickCrossed, degAtPoint, refinePageAt, clampSegDeg } from './dial-core.mjs'
import { jumpPage } from './page-jump.mjs'

const overlay = document.getElementById('previewOverlay')
if (overlay && window.solace?.isMobile) {
  initDial()
}

function initDial () {
  const D2R = Math.PI / 180
  // 半径布局（小型化：平板面积优先；0.10.2 审查后收紧密凑）：盘面 84 /
  // 盘缘环 82.8 / 读数弧 78 / 刻度基线 75（向内生长）——环→弧→刻度层层
  // 贴合（旧 65 基线在环与刻度间留 19px 空带，环一出现即暴露「游离描边」）
  // / 第二层级外围带 110（半埋于底栏上缘，总高出 ~120px）
  const R_FACE = 84
  const R_ARC = 78
  const T_BASE = 75
  const T_MAJOR = 24    // 主刻度向内长（major 倍数页 + 末页；四等分页已降为
                        // 普通微刻度，见 drawDynamic 注释）
  // SVG 局部坐标系的固定画布（与 mobile.css #pageDial 的 264×132 约定
  // 同步）。几何绝不能用 getBoundingClientRect 反推：开合过渡的 scale(.96)
  // 会让它返回缩过的尺寸，静态盘面按 126.7 中心绘制、首滑后动态层按 132
  // 重算——刻度/指针整体右下偏移 5.3px，跑出盘面而外圈不动。指针映射仍
  // 按实际 rect 缩放换算，开合动画期间落指也不偏。
  const VIEW_W = 264
  const VIEW_H = 132
  const SUB_R = 110          // 精调层外参考半径（当前页标签；环带已撤）
  const TIP_R = T_BASE - 10          // 针尖半径（伸进刻度区中段）
  // 表毂（0.12.1 美化）：页码装进半圆毂，指针从毂缘伸出——不再穿过数字；
  // 毂与针轴中心死区（DEAD_R）视觉重合，「点了不动」的区域现在看得见
  const HUB_R = 29
  const NEAR_DEG = 7                 // 刻度高亮只给指针两侧 ±7° 内的几根
  const DEAD_R = HUB_R               // 针轴中心死区半径（0.12.1 起与表毂重合，原 26）
  const EDGE_DEAD_X = 18             // 平底中心死区半宽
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
  let dialDocId = null // 打开时的书；layout 换书即收表盘并丢弃在途跳页
  let open = false
  let refineWin = null // 第二层级段 { a, b }
  let tickOn = false   // 设置 dialTick
  let ac = null        // AudioContext 惰性
  let lastTickPage = 0
  let tickEls = []     // 基础刻度元素（buildTicks 建一次，拖动只改色）
  let arcEl = null, arcHeadEl = null, arcGradEl = null
  let needleEl = null, needleTipEl = null, tipGlowEl = null
  let hubCollarEl = null

  /* ---- 指针角度：拖动时 snapNeedle 直接贴指（逐事件即时重绘，无平滑滞后），
     松手/外部翻页才用 setTarget 的指数逼近平滑摆到位。唯一角度源仍是
     needleDeg——弧长/刻度点亮/指针全由它驱动 ---- */
  let needleDeg = 90, targetDeg = 90, rafId = 0, lastT = 0
  function snapNeedle (deg) {
    targetDeg = deg
    needleDeg = deg
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0 }
    drawDynamic()
  }
  function setTarget (deg) {
    targetDeg = deg
    if (rmMq.matches) { needleDeg = deg; drawDynamic(); return }
    if (rafId) return
    lastT = performance.now()
    rafId = requestAnimationFrame(step)
  }
  function step (t) {
    // 动画中途切到「减少动态」：下一帧直接落到目标，不继续指数摆动
    if (rmMq.matches) { needleDeg = targetDeg; rafId = 0; drawDynamic(); return }
    const dt = Math.min(64, t - lastT) / 1000
    lastT = t
    const diff = targetDeg - needleDeg
    if (Math.abs(diff) < .04) { needleDeg = targetDeg; rafId = 0; drawDynamic(); return }
    needleDeg = targetDeg - diff * Math.exp(-9 * dt)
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
    // undefined/null 不落成字面量属性（旧实现给非当前精调刻度写出
    // filter="undefined"，非法 SVG 值靠浏览器错误恢复）
    for (const k in attrs) {
      if (attrs[k] !== undefined && attrs[k] !== null) e.setAttribute(k, attrs[k])
    }
    return e
  }
  function center () {
    return { x: VIEW_W / 2, y: VIEW_H }
  }
  // 指针屏幕坐标 → SVG 局部坐标：按当前 rect 的缩放比换算（开合过渡的
  // scale(.96) 期间 rect 是 253.4×126.7，直接相减会偏；统一除以实际比例）
  function toLocal (e) {
    const r = svg.getBoundingClientRect()
    const sx = r.width ? VIEW_W / r.width : 1
    const sy = r.height ? VIEW_H / r.height : 1
    return { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy }
  }
  // 指针落点 → 极角（null = 中心死区/平底中央，调用方保持现页不动）。
// 纯函数在 dial-core.degAtPoint（单测锁定平底半平面吸附与乱跳修复）
  const pointDeg = (c, x, y) => degAtPoint(c.x, c.y, x, y, DEAD_R, EDGE_DEAD_X)
  // 渐细针身：从毂缘下方起笔（被毂盖住根部，像从毂里伸出），宽 3px
  // 收成针尖 0.6px 的锐角
  function needlePath (c, deg) {
    const a = deg * D2R
    const ux = Math.cos(a), uy = -Math.sin(a)
    const px = -uy, py = ux
    const tx = c.x + ux * TIP_R, ty = c.y + uy * TIP_R
    const bx = c.x + ux * (HUB_R - 3), by = c.y + uy * (HUB_R - 3)
    const wb = 1.5, wt = .3
    const p1x = bx + px * wb, p1y = by + py * wb
    const p2x = bx - px * wb, p2y = by - py * wb
    const p3x = tx - px * wt, p3y = ty - py * wt
    const p4x = tx + px * wt, p4y = ty + py * wt
    const f = (n) => n.toFixed(1)
    return `M ${f(p1x)} ${f(p1y)} L ${f(p4x)} ${f(p4y)} L ${f(p3x)} ${f(p3y)} L ${f(p2x)} ${f(p2y)} Z`
  }

  /* ---- 构建（懒建一次；每次 open 重读页数/设置） ---- */
  function build () {
    if (root) return
    root = document.createElement('div')
    root.id = 'pageDial'
    root.innerHTML = `
      <div class="dial-glass" aria-hidden="true"></div>
      <svg>
        <defs>
          <radialGradient id="dialTipGlow">
            <stop offset="0%" stop-color="var(--dial-hot)" stop-opacity=".34"/>
            <stop offset="100%" stop-color="var(--dial-hot)" stop-opacity="0"/>
          </radialGradient>
          <linearGradient id="dialArcGrad" gradientUnits="userSpaceOnUse" x1="54" y1="132" x2="210" y2="132">
            <stop offset="0%" stop-color="var(--dial-hot)" stop-opacity=".22"/>
            <stop offset="100%" stop-color="var(--dial-hot)" stop-opacity="1"/>
          </linearGradient>
          <filter id="dialGlow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="3" result="b"/>
            <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
        </defs>
      </svg>
      <div class="dial-center-num"><div class="big"></div></div>`
    overlay.appendChild(root)
    svg = root.querySelector('svg')
    layers = {}
    // 透明命中垫片：半圆整域（含第二层级外环带到 r=121）。绝对不能写死
    // pointer-events="all"——子元素显式 all 会覆盖父级 #pageDial 收起态的
    // pointer-events:none，在 z-index:7 形成隐身半圆拦截下方托盘/工具栏并
    // 触发跳页！交由 CSS `#pageDial.on .dial-pad { pointer-events: all }` 控制
    layers.pad = el('path', { class: 'dial-pad', d: wedge(132, 132, 121, 179.2, .8), fill: 'transparent' })
    svg.appendChild(layers.pad)
    for (const k of ['dial', 'ticks', 'refine', 'needle']) {
      layers[k] = el('g', {})
      svg.appendChild(layers[k])
    }
    // 基础刻度裁到半圆盘内：首/末页刻度正好落在平底线上，不裁时描边有
    // 半像素伸到盘外，像一根游离的短杠。只裁 ticks 层——针轴/针尾在
    // 平底下方是「半埋」造型的一部分，不能裁
    const clip = el('clipPath', { id: 'dialFaceClip' })
    clip.appendChild(el('path', { d: wedge(132, 132, R_FACE, 180, 0) }))
    svg.querySelector('defs').appendChild(clip)
    layers.ticks.setAttribute('clip-path', 'url(#dialFaceClip)')
    cNum = root.querySelector('.dial-center-num')
    arcGradEl = svg.querySelector('#dialArcGrad')
    wireGestures()
    // 点表盘外（overlay 空白/正文）收起
    overlay.addEventListener('pointerdown', (e) => {
      if (!open) return
      // 手势进行中：表盘外的第二指/掌根不收起（单指 guard 只管 svg 内部）
      if (down) return
      // 页码热区是表盘自身的开关，交给 click 分支处理；否则这里先 close、
      // 随后 click 看到 open=false 又会 openDial，热区永远关不掉
      if (!root.contains(e.target) && !e.target.closest('.preview-total')) {
        // 吞掉这次 pointerdown：否则表盘外的点按会同时翻页/切沉浸。
        // 根容器已改为 pointer-events:none，玻璃外空角也会走到这里
        e.stopPropagation()
        close()
      }
    }, true)
  }

  function openDial () {
    // 标注/选词进行中不开表盘：表盘 z7 会压住 ink 工具栏/link tray，
    // 且拖表盘翻页会让进行中的笔画被丢弃。先退出模式再开表盘
    if (window.inkActive || window.linkSelecting) return false
    build()
    const foot = document.querySelector('.preview-foot')
    total = Number(document.getElementById('pageTotal')?.textContent) || 0
    if (total <= 1) return
    page = Number(document.getElementById('pageJump')?.value) || 1
    dialDocId = window.currentPreviewId || null
    needleDeg = targetDeg = pageToDeg(page, total)
    lastTickPage = page
    refineWin = null
    session = 'idle'
    down = null
    clearTimeout(holdTimer)
    // 读设置走 getLibrary（桥无独立 getSettings；settings 在库对象上，
    // library-core 内存态无额外 IO）。失败静默 = 音效保持默认关
    window.solace.getLibrary().then((d) => { tickOn = (d.settings || {}).dialTick === true }).catch(() => {})
    open = true
    document.body.classList.add('dial-open')
    root.classList.add('on')
    // 章节总结小条（chapter-prompt.js）听到即收起，并在 dial-open 期间
    // 由 suppressed() 持续挡新提示——表盘是翻页临时工作态，两者不同屏
    window.dispatchEvent(new CustomEvent('solace-dial-open'))
    drawStatic()
    drawDynamic()
    drawRefine(false)
    return true
  }
  function close () {
    if (!open) return
    open = false
    dialDocId = null
    // 手势状态一并收尾：若在按住/拖动中因点外部/返回键/关预览而收起，
    // down 不清会让下次 open 的 pointerdown 被单指 guard 永久忽略
    clearTimeout(holdTimer)
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0 }
    down = null
    session = 'idle'
    drawRefine(false)
    refineWin = null
    document.body.classList.remove('dial-open')
    root.classList.remove('on')
    // detail.page = 表盘指针当前页：关闭后可能还有一次跳页 layout 在途
    // （节流已冲刷但渲染未完成），本章提示据此只更新基线、不补弹被跳过的章
    window.dispatchEvent(new CustomEvent('solace-dial-close', { detail: { page } }))
    clearTimeout(jumpTimer)
    jumpTimer = 0
    if (pendingJump) { jumpPage(pendingJump); pendingJump = 0 } // 在途跳页立即冲刷
  }
  window.__dialClose = () => { if (open) { close(); return true } return false }

  /* ---- 绘制 ---- */
  // 基础刻度建一次（open 时），拖动只改颜色/透明度——旧实现每个
  // pointermove 重建 150 个 <line>，跟手延迟有一部分来自这里
  function buildTicks () {
    const c = center()
    const steps = tickSteps(total)
    const quarters = quartilePages(total)
    const tk = layers.ticks
    tk.innerHTML = ''
    tickEls = []
    for (const p of tickPages(total)) {
      const deg = pageToDeg(p, total)
      // 刻度集合与分档保持不变：微刻度群 + 四等分微弱分档 + 末页长刻度；
      // 50 倍数主刻度不引入（用户拍板，勿加回）
      const isQ = quarters.includes(p)
      const isMajor = !isQ && (p % steps.major === 0 || p === total)
      const isMid = isQ || (!isMajor && p % steps.mid === 0)
      const len = isMajor ? T_MAJOR : isMid ? 14 : 8
      const a = polar(c.x, c.y, T_BASE, deg), b = polar(c.x, c.y, T_BASE - len, deg)
      const line = el('line', {
        x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        stroke: 'var(--dial-mark-soft)',
        'stroke-width': isMajor ? 1.6 : isMid ? 1.1 : .7,
        'stroke-linecap': 'round', opacity: .36,
      })
      tk.appendChild(line)
      tickEls.push({ el: line, page: p, deg, isMajor, isMid })
    }
  }

  // 针身/针尖光晕/表毂建一次，drawDynamic 只改路径与坐标
  function buildNeedle () {
    const nd = layers.needle
    nd.innerHTML = ''
    const c = center()
    tipGlowEl = el('circle', { cx: 0, cy: 0, r: 9, fill: 'url(#dialTipGlow)', opacity: .7 })
    needleEl = el('path', { d: '', fill: 'var(--dial-mark-strong)', opacity: .92 })
    // 针尖不再落强调色实心点：读数弧头已有一颗，两颗并列显得重复
    needleTipEl = el('circle', { cx: 0, cy: 0, r: .9, fill: 'var(--dial-mark-strong)' })
    // 表毂：平底半圆（与玻璃盘同款「半埋」造型），盖住针根；页码由 CSS
    // 的 .dial-center-num 叠在毂内
    const hubD = `M ${c.x - HUB_R} ${c.y} A ${HUB_R} ${HUB_R} 0 0 1 ${c.x + HUB_R} ${c.y} Z`
    const hubEl = el('path', {
      d: hubD, fill: 'var(--dial-hub)', stroke: 'var(--dial-rim)', 'stroke-width': 1,
    })
    // 毂内一道极淡的内缘线，给毂一点厚度
    const hubInner = el('path', {
      d: arcPath(c.x, c.y, HUB_R - 2.6, 176, 4),
      fill: 'none', stroke: 'var(--dial-mark-soft)', 'stroke-width': .7, opacity: .3,
    })
    // 毂缘上的强调色短弧：标出指针出毂的位置，随针转动
    hubCollarEl = el('path', {
      d: '', fill: 'none', stroke: 'var(--dial-hot)', 'stroke-width': 1.8, 'stroke-linecap': 'round',
    })
    // 顺序：针尖光晕 → 针身 → 针尖 → 表毂（盖住针根）→ 内缘 → 出针短弧
    for (const node of [tipGlowEl, needleEl, needleTipEl, hubEl, hubInner, hubCollarEl]) nd.appendChild(node)
  }

  function drawStatic () {
    const c = center()
    const g = layers.dial
    g.innerHTML = ''
    arcEl = null
    arcHeadEl = null
    // 盘面本体交给 CSS 的 .dial-glass（半透明毛玻璃 + 主题色微渐变），
    // SVG 只留一道内缘亮线——不再铺实心色块遮挡正文
    g.appendChild(el('path', {
      d: arcPath(c.x, c.y, R_FACE - 1.2, 179.2, .8),
      fill: 'none', stroke: 'var(--dial-rim)', 'stroke-width': 1, opacity: .55,
    }))
    g.appendChild(el('path', {
      d: arcPath(c.x, c.y, R_FACE - 3.4, 179.2, .8),
      fill: 'none', stroke: 'var(--dial-mark-soft)', 'stroke-width': .8, opacity: .22,
    }))
    // 读数弧的未读轨道：全程一条淡细轨，已读段在其上用渐变强调色覆盖
    g.appendChild(el('path', {
      d: arcPath(c.x, c.y, R_ARC, 179.2, .8),
      fill: 'none', stroke: 'var(--dial-mark-soft)', 'stroke-width': 2.2,
      'stroke-linecap': 'round', opacity: .32,
    }))
    buildTicks()
    buildNeedle()
  }

  function drawDynamic () {
    if (!open) return
    const c = center()
    const needlePage = 1 + (180 - needleDeg) / 180 * (total - 1)

    // 读数弧（0.12.1 美化）：撤掉高斯模糊发光（小尺寸下发糊），改为淡轨道
    // （drawStatic）+ 已读段渐变强调色——渐变沿弧的起点→终点弦方向，由浅
    // 到实，弧头再落一颗实心点。复用节点只改 d 与渐变端点
    if (!arcEl) {
      arcEl = el('path', {
        class: 'arc', fill: 'none', stroke: 'url(#dialArcGrad)', 'stroke-width': 2.6,
        'stroke-linecap': 'round',
      })
      arcHeadEl = el('circle', { cx: 0, cy: 0, r: 2.3, fill: 'var(--dial-hot)' })
      layers.dial.appendChild(arcEl)
      layers.dial.appendChild(arcHeadEl)
    }
    const arcEnd = Math.min(179.2, Math.max(.8, needleDeg))
    const a0 = polar(c.x, c.y, R_ARC, 179.2), a1 = polar(c.x, c.y, R_ARC, arcEnd)
    arcEl.setAttribute('d', arcPath(c.x, c.y, R_ARC, 179.2, arcEnd))
    arcHeadEl.setAttribute('cx', a1.x); arcHeadEl.setAttribute('cy', a1.y)
    if (arcGradEl) {
      arcGradEl.setAttribute('x1', a0.x); arcGradEl.setAttribute('y1', a0.y)
      arcGradEl.setAttribute('x2', a1.x); arcGradEl.setAttribute('y2', a1.y)
    }

    // 刻度减噪（0.12.1）：已读进度交给读数弧表达，扫过的刻度只轻微提亮；
    // 强调色只给指针两侧 ±NEAR_DEG 内的几根，按角距线性渐入——滑动时
    // 高亮随针流动，反馈仍连续
    for (const t of tickEls) {
      const passed = t.page <= needlePage
      const strong = t.isMajor || t.isMid
      const base = passed
        ? (t.isMajor ? .95 : t.isMid ? .76 : .48)
        : (t.isMajor ? .85 : t.isMid ? .62 : .36)
      const w = Math.max(0, 1 - Math.abs(t.deg - needleDeg) / NEAR_DEG)
      if (w > .12) {
        t.el.setAttribute('stroke', 'var(--dial-hot)')
        t.el.setAttribute('opacity', (base + (1 - base) * w).toFixed(2))
      } else {
        t.el.setAttribute('stroke', strong ? 'var(--dial-mark-strong)' : 'var(--dial-mark-soft)')
        t.el.setAttribute('opacity', base)
      }
    }

    // 渐细针身 + 针尖光晕 + 表毂出针短弧
    if (!needleEl) buildNeedle()
    const tip = polar(c.x, c.y, TIP_R, needleDeg)
    tipGlowEl.setAttribute('cx', tip.x); tipGlowEl.setAttribute('cy', tip.y)
    needleEl.setAttribute('d', needlePath(c, needleDeg))
    needleTipEl.setAttribute('cx', tip.x); needleTipEl.setAttribute('cy', tip.y)
    hubCollarEl.setAttribute('d', arcPath(c.x, c.y, HUB_R,
      Math.min(179, needleDeg + 11), Math.max(1, needleDeg - 11)))

    const big = cNum.querySelector('.big')
    const label = String(page)
    if (big.textContent !== label) {
      big.textContent = label
      // 四位页码缩一号，保证数字整体落在表毂半圆内
      big.classList.toggle('long', label.length >= 4)
    }
  }

  /* ---- 第二层级：极简细弧 + 梳状渐隐（用户拍板选项 1） ----
     撤掉衬带/段界贯通线/端帽/100–150 边界页码，只留 F_BASE 处一条 1px
     细弧锚住梳齿，当前页小标签移到 SUB_R 外侧。焦点渐隐（fadeOf）不变 */
  function drawRefine (show) {
    const g = layers.refine
    g.innerHTML = ''
    if (!show || !refineWin) { refineWin = null; return }
    const c = center()
    const { a: wa, b: wb } = refineWin
    const half = Math.max(1, (wb - wa) / 2)
    const dOf = (p) => pageToDeg(p, total)
    const F_BASE = R_FACE + 5
    const arcD = arcPath(c.x, c.y, F_BASE, Math.min(179.2, dOf(wa)), Math.max(.8, dOf(wb)))
    // 细弧：段角域内的一条 1px 弧，作为梳齿的共同基线。底下垫一层浅色
    // halo——首/末段细尺会压到深色底栏，深墨单独看不见
    g.appendChild(el('path', {
      d: arcD, fill: 'none', stroke: 'var(--dial-refine-halo)', 'stroke-width': 3,
      'stroke-linecap': 'round', opacity: .35,
    }))
    g.appendChild(el('path', {
      d: arcD, fill: 'none', stroke: 'var(--dial-refine-ink)', 'stroke-width': 1,
      'stroke-linecap': 'round', opacity: .35,
    }))
    // 梳状精调刻度：焦点=当前指针位置（动态），向两侧二次衰减渐隐；
    // 页码只标当前页
    for (let p = wa; p <= wb; p++) {
      const deg = dOf(p)
      const fade = fadeOf(p - page, half)
      const isFive = p % 5 === 0
      const isCur = p === page
      const len = (isFive ? 17 : 10) * (0.35 + 0.65 * fade)
      const a = polar(c.x, c.y, F_BASE, deg), b = polar(c.x, c.y, F_BASE + len, deg)
      // 浅色 halo 垫底：白页上几乎不可见，深色底栏上把深墨梳齿托出来
      g.appendChild(el('line', {
        x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        stroke: 'var(--dial-refine-halo)',
        'stroke-width': isCur ? 4.6 : isFive ? 3.6 : 2.6,
        'stroke-linecap': 'round',
        opacity: Math.max(.04, fade * (isCur ? .55 : isFive ? .45 : .32)).toFixed(2),
      }))
      g.appendChild(el('line', {
        x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        // 纸面墨色：悬在白 PDF 上，不随主题极性（玄墨/灯下浅墨不可见）
        stroke: 'var(--dial-refine-ink)',
        'stroke-width': isCur ? 2.2 : isFive ? 1.3 : .9,
        opacity: Math.max(.05, fade * (isCur ? 1 : isFive ? .9 : .65)).toFixed(2),
        filter: isCur ? 'url(#dialGlow)' : undefined,
      }))
      if (isCur) {
        const tp = polar(c.x, c.y, SUB_R + 2, deg)
        const tx = el('text', {
          x: tp.x, y: tp.y, fill: 'var(--dial-refine-ink)', 'font-size': 11.5, 'font-weight': 600,
          'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-variant-numeric': 'tabular-nums',
          stroke: 'var(--dial-refine-halo)', 'stroke-width': 2.4,
          'paint-order': 'stroke', 'stroke-linejoin': 'round',
          opacity: .9,
        })
        tx.textContent = p
        g.appendChild(tx)
      }
    }
  }

  /* ---- 手势：直接拖=跨域；按住 ~380ms=展开精调层；纯点按=单跳 ---- */
  let session = 'idle'
  let down = null
  let holdTimer = 0
  let jumpTimer = 0
  let pendingJump = 0
  function pageFromDeg (deg) {
    if (deg == null) return null
    if (session === 'refine' && refineWin) {
      // 段内映射必须用段角域做分母；旧实现把 0–180° 拉伸到整段，
      // 落指即从段中页跳到段首附近（审查坐实）
      return refinePageAt(deg, refineWin.a, refineWin.b, total)
    }
    return degToPage(deg, total)
  }
  // 实时翻页：值变化即记 pendingJump，JUMP_THROTTLE 尾随节流走 jumpPage
  // （preview.js 的 jumpTo 有同页早退；足迹/进度由既有管线记账）
  function wantPage (p) {
    if (!open) return
    if (p == null || !Number.isFinite(p) || p === page) return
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
      if (!open) return
      e.preventDefault()
      e.stopPropagation()
      // 单指手势：已有活动指针时忽略第二根。否则第二根落指会覆盖 down，
      // 首指抬起时 session 已不是 refine，精调带会永久残留（真机双指/
      // 掌根误触可复现）。也避免两指互相抢页码
      if (down) return
      const pt = toLocal(e)
      const deg = pointDeg(center(), pt.x, pt.y)
      if (deg == null) {
        // 针轴/平底中央死区：不开启手势，避免落指瞬间跳到端点
        down = null
        if (session === 'refine') drawRefine(false)
        session = 'idle'
        clearTimeout(holdTimer)
        return
      }
      try { svg.setPointerCapture(e.pointerId) } catch { /* 合成事件 */ }
      // 防御：上次手势异常未收尾时，先清掉遗留的精调层再开新手势
      if (session === 'refine') { drawRefine(false); refineWin = null; session = 'idle' }
      down = { id: e.pointerId, x: pt.x, y: pt.y, page: pageFromDeg(deg) }
      session = 'idle'
      clearTimeout(holdTimer)
      holdTimer = setTimeout(() => {
        if (!open || session !== 'idle' || !down) return
        session = 'refine'
        refineWin = majorSeg(down.page, total)
        wantPage(down.page)
        snapNeedle(pageToDeg(page, total))
        drawRefine(true)
      }, HOLD_MS)
    })
    svg.addEventListener('pointermove', (e) => {
      if (!open || !down || e.pointerId !== down.id) return
      const pt = toLocal(e)
      if (session === 'idle') {
        if (Math.hypot(pt.x - down.x, pt.y - down.y) >= MOVE_SLOP) { clearTimeout(holdTimer); session = 'drag' }
        else return
      }
      const deg = pointDeg(center(), pt.x, pt.y)
      if (deg == null) return // 死区：保持现页，绝不跳变
      const p = pageFromDeg(deg)
      tickOnMove(p)
      wantPage(p)
      // 跟手关键：指针直接贴到手指角度（逐事件重绘、取消在途缓动）；
      // 松手才由 setTarget 平滑归位到页码刻度。精调会话内角度也钳在段
      // 角域——页码虽已钳位，指针/读数弧/点亮若仍用原始角度会跑出段外
      // （137 段滑到 60° 时页码 150、指针却在 60°，带外刻度被误点亮）
      if (session === 'refine' && refineWin) {
        snapNeedle(clampSegDeg(deg, refineWin.a, refineWin.b, total))
        drawRefine(true)
      } else {
        snapNeedle(deg)
      }
    })
    const up = (e) => {
      // pointerId 校验必须在 clearTimeout 之前：第二指抬起也会冒泡到 svg，
      // 先清定时器会把首指的长按精调取消掉
      if (!open || !down || e.pointerId !== down.id) return
      clearTimeout(holdTimer)
      if (session === 'refine') { drawRefine(false); refineWin = null }
      else if (session === 'idle') {
        const pt = toLocal(e)
        const deg = pointDeg(center(), pt.x, pt.y)
        if (deg != null) wantPage(pageFromDeg(deg))
      }
      session = 'idle'
      down = null
      lastTickPage = page
      // 松手：立即冲刷在途跳页，指针慢 k 平滑摆到位
      clearTimeout(jumpTimer)
      jumpTimer = 0
      if (pendingJump) { jumpPage(pendingJump); pendingJump = 0 }
      setTarget(pageToDeg(page, total))
      drawDynamic()
    }
    // 取消（系统手势/掌根/捕获丢失）：不按取消坐标落页；只冲刷已发生的
    // 实时跳页并归位到当前页，精调层一并收起
    const cancel = (e) => {
      if (!down || e.pointerId !== down.id) return
      clearTimeout(holdTimer)
      if (session === 'refine') drawRefine(false)
      refineWin = null
      session = 'idle'
      down = null
      lastTickPage = page
      clearTimeout(jumpTimer)
      jumpTimer = 0
      if (pendingJump) { jumpPage(pendingJump); pendingJump = 0 }
      setTarget(pageToDeg(page, total))
    }
    svg.addEventListener('pointerup', up)
    svg.addEventListener('pointercancel', cancel)
    // 捕获被系统静默丢失时没有 up/cancel：兜底清手势，防单指 guard 永久卡死
    svg.addEventListener('lostpointercapture', cancel)
  }

  /* ---- 入口与联动 ---- */
  // 入口一：点底栏页码区（.preview-total「/ N 页」）——页码区本就是跳页
  // 语义的所在地；输入框（pageJump）保持直接键入职责不变。
  // 入口二：长按底栏任意处 ~350ms（0.10.1 拍板「考虑其它方式」）——底栏
  // 是翻页功能区，长按=展开翻页的高级形式；位移 ≥10px 视为滚动/滑动取消
  const foot = document.querySelector('.preview-foot')
  // 长按底栏已打开表盘时，松手还会补一个 click：同一热区若再走
  // open?close:open 会立刻把刚开的表盘关掉。用一次性标记吞掉这个 click；
  // 不设超时（长按后继续按住 >600ms 再松手也要吞），由下一次 foot
  // pointerdown 或这次 click 清除
  let suppressFootClick = false
  foot?.addEventListener('click', (e) => {
    const onTotal = !!e.target.closest('.preview-total')
    if (suppressFootClick) { suppressFootClick = false; return }
    if (onTotal) { open ? close() : openDial() }
  })
  if (foot) {
    let fDown = null, fTimer = 0
    foot.addEventListener('pointerdown', (e) => {
      // 新手势开始：上一次长按若没有补发 click，标记在这里清掉，避免
      // 吞掉本次正常点按
      if (suppressFootClick) suppressFootClick = false
      if (e.target.closest('.page-jump')) return // 输入框长按 = 文本选择，不抢
      fDown = { x: e.clientX, y: e.clientY }
      clearTimeout(fTimer)
      fTimer = setTimeout(() => {
        fDown = null
        if (!open && !(document.getElementById('previewOverlay')?.hidden)) {
          // openDial 返回 false（total<=1 等）时不能置标记，否则 600ms 内
          // 页码区正常点按会被吞
          if (openDial()) suppressFootClick = true
        }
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
    const docId = e.detail.docId
    if (dialDocId && docId && docId !== dialDocId) {
      // 换书（命令面板等不关预览的入口）：表盘按旧书 total 画刻度，必须收；
      // 在途跳页属于旧书，绝不能冲刷到新书
      clearTimeout(jumpTimer)
      jumpTimer = 0
      pendingJump = 0
      close()
      return
    }
    if (!dialDocId && docId) dialDocId = docId
    const p = Number(e.detail.page) || 1
    if (p !== page) { // 非表盘自己发起（自己的跳页 page 已同步）
      page = p
      lastTickPage = p
      setTarget(pageToDeg(p, total))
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
