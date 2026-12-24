// 阅读页长按圆环交互盘（radial-menu.js）：
// 沉浸阅读与普通阅读态下，在正文任意位置长按 320ms 唤出四扇区同心圆盘，
// 手指滑向目标图标松手即触发（上：手写标注 / 左：摘录链接 / 右：小画板草稿 / 下：阅读笔记），
// 原地松手或滑回中心圆即取消。边缘位置自动内移保持完整圆盘可见且零误触。
import {
  RADIAL_OUTER_RADIUS,
  RADIAL_TRACK_RADIUS,
  RADIAL_INNER_RADIUS,
  RADIAL_ICON_RADIUS,
  RADIAL_LONG_PRESS_MS,
  RADIAL_PRESS_SLOP_PX,
  clampRadialCenter,
  resolveRadialSector
} from './radial-core.mjs'

const overlay = document.getElementById('previewOverlay')
const host = document.getElementById('previewBody')

window.radialOpen = false

if (overlay && host) {
  initRadialMenu()
}

function initRadialMenu () {
  const SVGNS = 'http://www.w3.org/2000/svg'
  const SIZE = RADIAL_OUTER_RADIUS * 2 // 184
  const C = RADIAL_OUTER_RADIUS        // 92

  // 四扇区定义：角度起止按标准屏幕坐标（0°向右，90°向下，-90°向上）
  const ITEMS = [
    {
      id: 'top',
      label: '标注',
      title: '手写标注',
      startDeg: -135,
      endDeg: -45,
      ix: C,
      iy: C - RADIAL_ICON_RADIUS,
      icon: '<path d="M13.2 3.4l3.4 3.4L7.4 16H4v-3.4z"/><path d="M11.4 5.2l3.4 3.4"/>',
      run: () => document.getElementById('btnInk')?.click()
    },
    {
      id: 'right',
      label: '草稿',
      title: '小画板草稿',
      startDeg: -45,
      endDeg: 45,
      ix: C + RADIAL_ICON_RADIUS,
      iy: C,
      icon: '<rect x="3.2" y="4" width="13.6" height="12" rx="2.2"/><path d="M6.4 8.2h7.2M6.4 11.8h4.8"/>',
      run: () => window.__scratchOpen?.()
    },
    {
      id: 'bottom',
      label: '笔记',
      title: '阅读笔记',
      startDeg: 45,
      endDeg: 135,
      ix: C,
      iy: C + RADIAL_ICON_RADIUS,
      icon: '<path d="M11.5 2.5H6A1.5 1.5 0 0 0 4.5 4v12A1.5 1.5 0 0 0 6 17.5h8a1.5 1.5 0 0 0 1.5-1.5V6.5z"/><path d="M11.5 2.5v4h4"/><path d="M7.5 10.5h5M7.5 13.5h5"/>',
      // #btnNotes 是开关：面板已开时再点会把它关掉——「笔记」是直达，不是切换
      run: () => {
        const panel = document.getElementById('notesPanel')
        if (panel && !panel.hidden) return
        document.getElementById('btnNotes')?.click()
      }
    },
    {
      id: 'left',
      label: '摘录',
      title: '摘录链接',
      startDeg: 135,
      endDeg: 225,
      ix: C - RADIAL_ICON_RADIUS,
      iy: C,
      icon: '<path d="M10 7l1.4-1.4a2.1 2.1 0 0 1 3 3L13 10"/><path d="M10 13l-1.4 1.4a2.1 2.1 0 0 1-3-3L7 10"/><path d="M8.6 11.4l2.8-2.8"/>',
      run: () => document.getElementById('btnLink')?.click()
    }
  ]

  const ITEM_BY_ID = Object.fromEntries(ITEMS.map(it => [it.id, it]))

  let rootEl = null
  let wheelEl = null
  let hubDotEl = null
  let hubLabelEl = null
  const sectorEls = new Map()
  const arcEls = new Map()
  const iconEls = new Map()

  let open = false
  let hideTimer = 0
  let pressTimer = 0
  let press = null       // { id, px, py }
  let active = null      // { id, px, py, cx, cy, armed, sector }
  let trackedPtr = null  // 圆盘跟踪过的指针 id：从开盘到它抬手/被取消，期间的事件都归圆盘
  const activePtrs = new Set()

  function polar (r, deg) {
    const rad = deg * Math.PI / 180
    return [C + r * Math.cos(rad), C + r * Math.sin(rad)]
  }

  function sectorPath (rIn, rOut, startDeg, endDeg) {
    const [x1, y1] = polar(rOut, startDeg)
    const [x2, y2] = polar(rOut, endDeg)
    const [x3, y3] = polar(rIn, endDeg)
    const [x4, y4] = polar(rIn, startDeg)
    return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${rOut} ${rOut} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${x3.toFixed(2)} ${y3.toFixed(2)} A ${rIn} ${rIn} 0 0 0 ${x4.toFixed(2)} ${y4.toFixed(2)} Z`
  }

  function arcPath (r, startDeg, endDeg) {
    const [x1, y1] = polar(r, startDeg)
    const [x2, y2] = polar(r, endDeg)
    return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`
  }

  function ensureDom () {
    if (rootEl) return
    rootEl = document.createElement('div')
    rootEl.id = 'radialOverlay'
    rootEl.className = 'radial-overlay'
    rootEl.hidden = true

    wheelEl = document.createElement('div')
    wheelEl.className = 'radial-wheel'
    wheelEl.setAttribute('role', 'menu')
    wheelEl.setAttribute('aria-label', '阅读快捷工具盘')

    const svg = document.createElementNS(SVGNS, 'svg')
    svg.setAttribute('viewBox', `0 0 ${SIZE} ${SIZE}`)
    svg.setAttribute('width', String(SIZE))
    svg.setAttribute('height', String(SIZE))
    svg.setAttribute('class', 'radial-svg')
    svg.setAttribute('aria-hidden', 'true')

    const svgEl = (tag, attrs) => {
      const n = document.createElementNS(SVGNS, tag)
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v))
      return n
    }

    // 渐变定义：微雕金属光泽顶边与同心深邃磨砂层次
    const defs = svgEl('defs', {})
    const haloGrad = svgEl('radialGradient', { id: 'radialHaloGrad', cx: '50%', cy: '35%', r: '65%' })
    haloGrad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': '#252830', 'stop-opacity': '0.90' }))
    haloGrad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': '#131519', 'stop-opacity': '0.94' }))
    defs.appendChild(haloGrad)

    const trackGrad = svgEl('linearGradient', { id: 'radialTrackGrad', x1: '0%', y1: '0%', x2: '0%', y2: '100%' })
    trackGrad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': '#2a2d35', 'stop-opacity': '0.96' }))
    trackGrad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': '#1a1c22', 'stop-opacity': '0.97' }))
    defs.appendChild(trackGrad)

    const rimGrad = svgEl('linearGradient', { id: 'radialRimGrad', x1: '0%', y1: '0%', x2: '0%', y2: '100%' })
    rimGrad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': '#ffffff', 'stop-opacity': '0.24' }))
    rimGrad.appendChild(svgEl('stop', { offset: '55%', 'stop-color': '#ffffff', 'stop-opacity': '0.09' }))
    rimGrad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': '#ffffff', 'stop-opacity': '0.04' }))
    defs.appendChild(rimGrad)

    const hubGrad = svgEl('radialGradient', { id: 'radialHubGrad', cx: '50%', cy: '30%', r: '72%' })
    hubGrad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': '#353942', 'stop-opacity': '0.98' }))
    hubGrad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': '#202228', 'stop-opacity': '0.98' }))
    defs.appendChild(hubGrad)

    svg.appendChild(defs)

    // 1. 外环柔光底圈 + 主环底轨
    svg.appendChild(svgEl('circle', { cx: C, cy: C, r: RADIAL_OUTER_RADIUS - 0.75, class: 'radial-halo' }))
    svg.appendChild(svgEl('circle', { cx: C, cy: C, r: RADIAL_TRACK_RADIUS, class: 'radial-track' }))

    // 2. 四扇区高亮面 + 外缘强调色发光弧
    for (const it of ITEMS) {
      const p = svgEl('path', {
        d: sectorPath(RADIAL_INNER_RADIUS, RADIAL_TRACK_RADIUS, it.startDeg, it.endDeg),
        class: 'radial-sector',
        'data-sector': it.id
      })
      svg.appendChild(p)
      sectorEls.set(it.id, p)

      const arc = svgEl('path', {
        d: arcPath(RADIAL_TRACK_RADIUS - 0.5, it.startDeg + 5, it.endDeg - 5),
        class: 'radial-arc',
        'data-sector': it.id
      })
      svg.appendChild(arc)
      arcEls.set(it.id, arc)
    }

    // 3. 四条 45° 纤细分割线
    for (const deg of [-135, -45, 45, 135]) {
      const [x1, y1] = polar(RADIAL_INNER_RADIUS + 2, deg)
      const [x2, y2] = polar(RADIAL_TRACK_RADIUS - 2, deg)
      svg.appendChild(svgEl('line', {
        x1: x1.toFixed(2),
        y1: y1.toFixed(2),
        x2: x2.toFixed(2),
        y2: y2.toFixed(2),
        class: 'radial-divider'
      }))
    }

    // 4. 外环顶部高光描边与中心双层同心微雕圆盘
    svg.appendChild(svgEl('circle', { cx: C, cy: C, r: RADIAL_TRACK_RADIUS, class: 'radial-track-rim' }))
    svg.appendChild(svgEl('circle', { cx: C, cy: C, r: RADIAL_INNER_RADIUS, class: 'radial-hub-outer' }))
    svg.appendChild(svgEl('circle', { cx: C, cy: C, r: RADIAL_INNER_RADIUS - 2.5, class: 'radial-hub-inner' }))

    wheelEl.appendChild(svg)

    // 5. 四个扇区功能图标（19px 精致线框，独立层支持平滑微放与提亮）
    for (const it of ITEMS) {
      const iconWrap = document.createElement('div')
      iconWrap.className = 'radial-icon'
      iconWrap.dataset.sector = it.id
      iconWrap.style.left = it.ix + 'px'
      iconWrap.style.top = it.iy + 'px'
      iconWrap.innerHTML = `<svg viewBox="0 0 20 20" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${it.icon}</svg>`
      wheelEl.appendChild(iconWrap)
      iconEls.set(it.id, iconWrap)
    }

    // 6. 中心死区指示：未选态为极简同心小圆点，滑入扇区时显示两字功能名与微光点
    const hub = document.createElement('div')
    hub.className = 'radial-hub'
    hubDotEl = document.createElement('span')
    hubDotEl.className = 'radial-hub-dot'
    hubLabelEl = document.createElement('span')
    hubLabelEl.className = 'radial-hub-label'
    hubLabelEl.textContent = ''
    hub.appendChild(hubDotEl)
    hub.appendChild(hubLabelEl)
    wheelEl.appendChild(hub)

    rootEl.appendChild(wheelEl)
    overlay.appendChild(rootEl)
  }

  function previewOpen () {
    return !!(overlay && !overlay.hidden)
  }

  function canSummon () {
    if (!previewOpen()) return false
    if (window.inkActive || window.linkSelecting) return false
    const bc = document.body.classList
    if (bc.contains('scratch-open') || bc.contains('dial-open') || bc.contains('ink-zooming')) return false
    if (document.querySelector?.('dialog[open]')) return false
    return true
  }

  function setHighlightedSector (sector) {
    for (const [id, el] of sectorEls) el.classList.toggle('is-active', id === sector)
    for (const [id, el] of arcEls) el.classList.toggle('is-active', id === sector)
    for (const [id, el] of iconEls) el.classList.toggle('is-active', id === sector)
    if (!wheelEl) return
    wheelEl.classList.toggle('has-active', Boolean(sector))
    if (hubLabelEl) {
      hubLabelEl.textContent = sector && ITEM_BY_ID[sector] ? ITEM_BY_ID[sector].label : ''
    }
  }

  function readSafeInsets () {
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement) : null
    const px = (prop) => {
      if (!cs) return 0
      const v = parseFloat(cs.getPropertyValue(prop))
      return Number.isFinite(v) && v > 0 ? v : 0
    }
    return {
      top: px('--sat'),
      bottom: px('--sab'),
      left: px('--sal'),
      right: px('--sar')
    }
  }

  function openWheel (pid, px, py) {
    if (!canSummon()) return
    ensureDom()
    clearTimeout(hideTimer)
    hideTimer = 0
    const vw = window.innerWidth || overlay.clientWidth || 800
    const vh = window.innerHeight || overlay.clientHeight || 600
    const { cx, cy } = clampRadialCenter(px, py, vw, vh, readSafeInsets())

    open = true
    window.radialOpen = true
    document.body.classList.add('radial-open')
    active = { id: pid, px, py, cx, cy, armed: false, sector: null }
    trackedPtr = pid

    wheelEl.style.left = Math.round(cx) + 'px'
    wheelEl.style.top = Math.round(cy) + 'px'
    wheelEl.classList.remove('is-closing', 'is-committed')
    setHighlightedSector(null)
    rootEl.hidden = false
    // 强制重排以重启弹出过渡
    void wheelEl.offsetWidth
    wheelEl.classList.add('is-open')
    try { navigator.vibrate?.(12) } catch { /* 无振动模块忽略 */ }
  }

  function closeWheel ({ commit = false, immediate = false } = {}) {
    clearTimeout(pressTimer)
    pressTimer = 0
    press = null
    if (!open && !active) return false
    open = false
    window.radialOpen = false
    active = null
    document.body.classList.remove('radial-open')
    if (!rootEl || !wheelEl) return true

    clearTimeout(hideTimer)
    wheelEl.classList.remove('is-open')
    if (immediate) {
      wheelEl.classList.remove('is-closing', 'is-committed')
      setHighlightedSector(null)
      rootEl.hidden = true
      return true
    }
    wheelEl.classList.add(commit ? 'is-committed' : 'is-closing')
    hideTimer = setTimeout(() => {
      hideTimer = 0
      if (!open && rootEl && wheelEl) {
        wheelEl.classList.remove('is-closing', 'is-committed')
        setHighlightedSector(null)
        rootEl.hidden = true
      }
    }, 150)
    return true
  }

  function cancelPendingPress () {
    clearTimeout(pressTimer)
    pressTimer = 0
    press = null
  }

  /* ---- 指针与触摸仲裁 ---- */

  // 在 #previewBody 捕获阶段监听按下：多指立即作废（放行双指下拉小画板），
  // 单指静止满 320ms 唤出圆环；未满 320ms 且移动 ≥14px 即退让原生纵向滚动与翻页
  host.addEventListener('pointerdown', (e) => {
    activePtrs.add(e.pointerId)
    if (activePtrs.size >= 2) {
      cancelPendingPress()
      if (open) closeWheel()
      return
    }
    if (open || press) return
    if (!canSummon()) return
    // 仅响应主按键（排除鼠标右键）
    if (e.pointerType === 'mouse' && e.button !== 0) return

    const pid = e.pointerId
    const px = e.clientX
    const py = e.clientY
    press = { id: pid, px, py }
    clearTimeout(pressTimer)
    pressTimer = setTimeout(() => {
      pressTimer = 0
      if (!press || press.id !== pid || activePtrs.size !== 1) {
        press = null
        return
      }
      press = null
      openWheel(pid, px, py)
    }, RADIAL_LONG_PRESS_MS)
  }, true)

  // 圆环展开后用 window 捕获跟踪移动与抬手：不依赖 setPointerCapture 移交，
  // 彻底避免触屏子元素向父层交接时触发 lostpointercapture 误中断，且支持手写笔拖离容器
  const onPointerMove = (e) => {
    if (press && e.pointerId === press.id) {
      if (Math.hypot(e.clientX - press.px, e.clientY - press.py) >= RADIAL_PRESS_SLOP_PX) {
        cancelPendingPress()
      }
      return
    }
    if (!open || !active || e.pointerId !== active.id) return
    const res = resolveRadialSector({
      x: e.clientX,
      y: e.clientY,
      px: active.px,
      py: active.py,
      cx: active.cx,
      cy: active.cy,
      armed: active.armed,
      prevSector: active.sector
    })
    active.armed = res.armed
    if (res.sector !== active.sector) {
      active.sector = res.sector
      setHighlightedSector(res.sector)
      if (res.sector) {
        try { navigator.vibrate?.(8) } catch { /* 无振动模块忽略 */ }
      }
    }
  }

  const onPointerUp = (e) => {
    activePtrs.delete(e.pointerId)
    if (press && e.pointerId === press.id) {
      cancelPendingPress()
    }
    if (e.pointerId !== trackedPtr) return
    // 打标消费，阻止冒泡到 mobile.js 翻页、immersive.js 切沉浸或 link.js 开查看器。
    // 圆盘被返回键 / Esc / 第二指收盘后 active 已清空，但这根指针还按着：它是圆盘
    // 跟踪过的，抬手同样要消费——漏出去会被 mobile.js 当成横滑翻页（第七轮审查 P2）
    e.__consumedByRadial = true
    trackedPtr = null
    if (!open || !active || e.pointerId !== active.id) return
    const chosen = active.sector
    closeWheel({ commit: Boolean(chosen) })
    if (chosen && ITEM_BY_ID[chosen]) {
      // 延后一微拍执行目标功能，让当前 pointerup 清理链（含 mobile.js activePtrs）先落定
      const item = ITEM_BY_ID[chosen]
      setTimeout(() => {
        if (previewOpen()) item.run()
      }, 0)
    }
  }

  const onPointerCancel = (e) => {
    activePtrs.delete(e.pointerId)
    if (press && e.pointerId === press.id) cancelPendingPress()
    if (e.pointerId !== trackedPtr) return
    e.__consumedByRadial = true
    trackedPtr = null
    if (open && active) closeWheel()
  }

  window.addEventListener('pointermove', onPointerMove, true)
  window.addEventListener('pointerup', onPointerUp, true)
  window.addEventListener('pointercancel', onPointerCancel, true)

  // 关键：原生滚动 pan-y 仅在 0~320ms 未开盘时放行；圆环一旦弹出，
  // 通过非被动 touchmove.preventDefault() 锁止页面滚动，确保上下滑选扇区不被 pointercancel 杀死
  host.addEventListener('touchmove', (e) => {
    if (open && e.cancelable) e.preventDefault()
  }, { passive: false })

  // 长按唤盘期间抑制系统长按菜单
  host.addEventListener('contextmenu', (e) => {
    if (open || press) e.preventDefault()
  })

  // 返回键 / Esc / 失焦 / 关预览统一收口
  window.__radialClose = () => closeWheel({ immediate: true })

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation()
      closeWheel({ immediate: true })
    }
  }, true)

  const resetAll = () => {
    activePtrs.clear()
    trackedPtr = null
    cancelPendingPress()
    closeWheel({ immediate: true })
  }
  window.addEventListener('solace-ink-close', resetAll)
  window.addEventListener('blur', resetAll)
  document.addEventListener?.('visibilitychange', () => { if (document.hidden) resetAll() })
}
