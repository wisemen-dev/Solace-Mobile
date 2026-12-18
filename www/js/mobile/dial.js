// 侧边翻页表冠滚轮（Digital Crown）：贴屏幕右缘的极窄圆柱机械刻度脊，
// 不压正文、单手拇指可拨。
//
// 核心体验：
// 1. 沉浸态右缘直呼：贴右缘极淡微光把手，按住上下一划直接拉出滚轮并连续
//    转动，松手惯性停稳后自动隐退（短点把手/点底栏页码区/长按底栏=常驻展开）；
// 2. 相对滚动 + 水平左拉三档变速：贴边 1× 逐页精调，往左轻拉切 5×~10× 快翻、
//    再左拉切 15×~40× 飞跃；快甩带指数衰减惯性滑行，轻触即刹停；
// 3. 圆柱 3D 透视刻度 + 章节高亮长齿 + 实时章名胶囊；
// 4. 出发页一键回跳：离开原页 ≥2 页时提供「↩ 回到 P.xxx」，收起滚轮后在
//    右下角留迷你回跳胶囊（8s 自动淡出），查完前文一键飞回原地。
//
// 纯函数内核在 dial-core.mjs；大纲章表复用 chapter-prompt.mjs。移动端专有资产。
import {
  PX_PER_STEP, gearForPull, applyCrownDelta, visibleTicks,
  stepMomentum, crossedChapter, tickCrossed
} from './dial-core.mjs'
import { createDialSoundPlayer, normalizeDialSound, DEFAULT_DIAL_SOUND } from './dial-sound.mjs'
import { topChapters, chapterIndexAt } from './chapter-prompt.mjs'
import { jumpPage } from './page-jump.mjs'

const overlay = document.getElementById('previewOverlay')
if (overlay && window.solace?.isMobile) {
  initDial()
}

function initDial () {
  const CROWN_W = 38
  const CROWN_H = 268
  const CROWN_CY = CROWN_H / 2
  const CROWN_R = CROWN_H / 2 - 14 // 圆柱投影半高（上下留 14px 淡隐余量）
  const JUMP_THROTTLE = 120        // 实时翻页尾随节流（ms）
  const AUTO_CLOSE_MS = 1150       // 右缘直呼松手停稳后自动收起延迟
  const RETURN_TTL_MS = 8500       // 收起后右下角迷你回跳胶囊停留时长
  const EDGE_DRAG_SLOP = 6         // 边缘把手触发直通滚动的最小纵向位移
  const TAP_SLOP = 6
  const SVGNS = 'http://www.w3.org/2000/svg'
  const rmMq = window.matchMedia('(prefers-reduced-motion: reduce)')

  let root = null       // #pageDial 容器
  let crownEl = null    // .dial-crown 交互区
  let svg = null
  let ticksLayer = null // 动态透视刻度组
  let railThumb = null  // 右缘全书进度微游标
  let railChaps = null  // 右缘导轨上的章首微点组
  let hudPage = null
  let hudTotal = null
  let hudGear = null
  let hudChap = null
  let hudProg = null
  let btnBack = null    // 滚轮内嵌「↩ 回到 P.xxx」
  let edgeEl = null     // 右缘微光直呼把手（#dialEdge）
  let returnEl = null   // 收起后的右下角迷你回跳胶囊（#dialReturn）
  let returnBtn = null

  let total = 0
  let page = 1
  let floatPage = 1     // 连续浮点页码（驱动滚轮丝滑滚动与惯性）
  let lastDocId = null  // 最近布局对应的文档 ID（无条件跟踪，防止换书漏清章节）
  let dialDocId = null
  let chapters = []     // 本书顶级章节 [{ title, page }]
  let chapterSet = new Set()
  let lastChapIdx = -1
  let open = false
  let autoClose = false // true = 右缘手势直呼，松手停稳后自动收起
  let autoCloseTimer = 0
  let originPage = 0    // 本次翻页会话出发页（用于一键回跳）
  let originDocId = null
  let returnTimer = 0
  let tickOn = false    // 设置 dialTick
  let soundStyle = DEFAULT_DIAL_SOUND // 设置 dialSound（mechanical / classic / paper）
  const sound = createDialSoundPlayer()
  let curGear = gearForPull(0, 100)

  // 手势与惯性状态
  let drag = null       // { id, startX, startY, lastY, t0, moved, samples: [{t,p}] }
  let edgePtr = null    // 右缘把手活动指针 { id, x, y, t, active }（提升到作用域便于 close/关预览清）
  let momRaf = 0
  let momVel = 0
  let momLastT = 0
  let jumpTimer = 0
  let pendingJump = 0
  let chapFlashTimer = 0

  const el = (tag, attrs = {}) => {
    const n = document.createElementNS(SVGNS, tag)
    for (const k in attrs) {
      if (attrs[k] !== undefined && attrs[k] !== null) n.setAttribute(k, attrs[k])
    }
    return n
  }

  /* ---- 翻页音效（委托 dial-sound.mjs，按设置 dialSound 切换三套风格） ---- */
  function beep (kind = 'tick') {
    if (!tickOn) return
    sound.play(kind, soundStyle)
  }

  function applySoundSettings (s) {
    if (!s || typeof s !== 'object') return
    if ('dialTick' in s) tickOn = s.dialTick === true
    if ('dialSound' in s) soundStyle = normalizeDialSound(s.dialSound)
  }

  // 设置面板音效风格联动与即时试听（不依赖是否已开过表盘）
  const selDialSound = document.getElementById('setDialSound')
  const btnDialSoundPreview = document.getElementById('btnDialSoundPreview')
  selDialSound?.addEventListener('change', () => {
    soundStyle = normalizeDialSound(selDialSound.value)
    sound.preview(soundStyle)
  })
  btnDialSoundPreview?.addEventListener('click', () => {
    const pick = selDialSound ? normalizeDialSound(selDialSound.value) : soundStyle
    sound.preview(pick)
  })
  window.addEventListener('solace-settings', (e) => applySoundSettings(e.detail))
  // 启动时预载一次音效设置，避免首次右缘直呼首帧无声
  window.solace.getLibrary().then((d) => applySoundSettings(d?.settings)).catch(() => {})

  function feedbackOnPage (from, to) {
    if (from === to) return
    const hitChap = crossedChapter(from, to, chapters)
    if (hitChap) {
      beep('chapter')
      try { navigator.vibrate?.(8) } catch { /* 忽略 */ }
      if (hudChap) {
        hudChap.classList.remove('flash')
        void hudChap.offsetWidth
        hudChap.classList.add('flash')
        clearTimeout(chapFlashTimer)
        chapFlashTimer = setTimeout(() => hudChap?.classList.remove('flash'), 320)
      }
      return
    }
    const minor = curGear.level === 0 ? 1 : curGear.level === 1 ? 5 : 10
    const major = curGear.level === 0 ? 10 : 50
    const { crossed, major: isMaj } = tickCrossed(from, to, minor, major)
    if (crossed) {
      beep(isMaj ? 'major' : 'tick')
      if (isMaj) { try { navigator.vibrate?.(4) } catch { /* 忽略 */ } }
    }
  }

  /* ---- 实时翻页节流 ---- */
  function wantPage (p) {
    if (!open) return
    if (p == null || !Number.isFinite(p)) return
    const clamped = Math.max(1, Math.min(total, Math.round(p)))
    if (clamped === page) return
    const prev = page
    page = clamped
    feedbackOnPage(prev, page)
    if (!pendingJump) flushJumpSoon()
    pendingJump = page
  }

  function flushJumpSoon () {
    clearTimeout(jumpTimer)
    jumpTimer = setTimeout(() => {
      jumpTimer = 0
      if (pendingJump) { jumpPage(pendingJump); pendingJump = 0 }
    }, JUMP_THROTTLE)
  }

  function flushJumpNow () {
    clearTimeout(jumpTimer)
    jumpTimer = 0
    if (pendingJump) { jumpPage(pendingJump); pendingJump = 0 }
  }

  /* ---- 惯性滑行 ---- */
  function stopMomentum () {
    if (momRaf) { cancelAnimationFrame(momRaf); momRaf = 0 }
    momVel = 0
  }

  function startMomentum (velocity) {
    stopMomentum()
    if (!open || rmMq.matches || !Number.isFinite(velocity) || Math.abs(velocity) < 6) {
      floatPage = page
      render()
      if (autoClose) scheduleAutoClose()
      return
    }
    momVel = Math.max(-280, Math.min(280, velocity))
    momLastT = performance.now()
    momRaf = requestAnimationFrame(momentumStep)
  }

  function momentumStep (t) {
    if (!open) { stopMomentum(); return }
    const dt = Math.min(64, Math.max(1, t - momLastT)) / 1000
    momLastT = t
    const res = stepMomentum(floatPage, momVel, dt, total)
    floatPage = res.page
    momVel = res.velocity
    wantPage(Math.round(floatPage))
    render()
    if (res.done) {
      momRaf = 0
      flushJumpNow()
      if (autoClose) scheduleAutoClose()
      return
    }
    momRaf = requestAnimationFrame(momentumStep)
  }

  function scheduleAutoClose () {
    clearTimeout(autoCloseTimer)
    if (!open || !autoClose) return
    autoCloseTimer = setTimeout(() => {
      autoCloseTimer = 0
      if (open && autoClose && !drag && !momRaf) close()
    }, AUTO_CLOSE_MS)
  }

  /* ---- 出发页一键回跳（展开内嵌 + 收起后右下角迷你胶囊） ---- */
  function hideReturnPill () {
    clearTimeout(returnTimer)
    returnTimer = 0
    if (returnEl) returnEl.hidden = true
  }

  function clearOrigin () {
    originPage = 0
    originDocId = null
    hideReturnPill()
  }

  function ensureReturnPill () {
    if (returnEl) return
    returnEl = document.createElement('div')
    returnEl.id = 'dialReturn'
    returnEl.className = 'dial-return'
    returnEl.hidden = true
    returnEl.innerHTML = `
      <button id="btnDialReturnGo" class="dial-return-go" title="回到翻页前的原位置"></button>
      <button id="btnDialReturnX" class="dial-return-x" title="关闭" aria-label="关闭回跳提示">✕</button>`
    overlay.appendChild(returnEl)
    returnBtn = returnEl.querySelector('#btnDialReturnGo')
    returnBtn?.addEventListener('click', (e) => {
      e.stopPropagation()
      const target = originPage
      clearOrigin()
      if (target >= 1 && target <= total) {
        // R5-40：通知 chapter-prompt 本次为程序化回跳，不误判成向前跨章读完
        window.dispatchEvent(new CustomEvent('solace-dial-close', { detail: { page: target } }))
        jumpPage(target)
      }
    })
    returnEl.querySelector('#btnDialReturnX')?.addEventListener('click', (e) => {
      e.stopPropagation()
      clearOrigin()
    })
  }

  function showReturnPillIfNeeded () {
    if (!originPage || originDocId !== window.currentPreviewId) return
    if (Math.abs(page - originPage) < 2) { clearOrigin(); return }
    if (window.inkActive || window.linkSelecting) { clearOrigin(); return }
    ensureReturnPill()
    if (returnBtn) returnBtn.textContent = `↩ 回到 P.${originPage}`
    returnEl.hidden = false
    clearTimeout(returnTimer)
    returnTimer = setTimeout(() => { clearOrigin() }, RETURN_TTL_MS)
  }

  function jumpBackToOrigin () {
    if (!open || !originPage) return
    const target = originPage
    stopMomentum()
    clearTimeout(autoCloseTimer)
    floatPage = target
    wantPage(target)
    flushJumpNow()
    clearOrigin()
    render()
    // R5-43：dial-quick 态回跳后重新安排自动收起，避免滚轮滞留且沉浸隐藏顶底栏
    if (autoClose) scheduleAutoClose()
  }

  /* ---- 构建 DOM ---- */
  function build () {
    if (root) return
    root = document.createElement('div')
    root.id = 'pageDial'
    root.innerHTML = `
      <div class="dial-hud" aria-live="polite">
        <div class="dial-hud-top">
          <span class="dial-hud-page" id="dialHudPage">1</span>
          <span class="dial-hud-total" id="dialHudTotal">/ 1</span>
          <span class="dial-hud-gear" id="dialHudGear">1×</span>
        </div>
        <div class="dial-hud-chap" id="dialHudChap" hidden></div>
        <div class="dial-hud-prog"><i id="dialHudProg"></i></div>
        <button class="dial-hud-back" id="btnDialBack" hidden></button>
      </div>
      <div class="dial-crown" id="dialCrown">
        <svg class="dial-svg" viewBox="0 0 ${CROWN_W} ${CROWN_H}" width="${CROWN_W}" height="${CROWN_H}" aria-hidden="true">
          <g class="dial-ticks"></g>
          <g class="dial-rail">
            <line x1="${CROWN_W - 3}" y1="14" x2="${CROWN_W - 3}" y2="${CROWN_H - 14}" stroke="var(--dial-mark-soft)" stroke-width="1.5" stroke-linecap="round" opacity=".32"/>
            <g class="dial-rail-chaps"></g>
            <rect class="dial-rail-thumb" x="${CROWN_W - 4.5}" y="14" width="3" height="14" rx="1.5" fill="var(--dial-hot)"/>
          </g>
          <g class="dial-pointer">
            <rect x="6" y="${CROWN_CY - 5}" width="${CROWN_W - 12}" height="10" rx="3" fill="var(--dial-hot)" opacity=".12"/>
            <polygon points="2.5,${CROWN_CY - 3.8} 7.5,${CROWN_CY} 2.5,${CROWN_CY + 3.8}" fill="var(--dial-hot)"/>
            <line x1="8" y1="${CROWN_CY}" x2="13" y2="${CROWN_CY}" stroke="var(--dial-hot)" stroke-width="1.6" stroke-linecap="round"/>
          </g>
        </svg>
      </div>`
    overlay.appendChild(root)
    crownEl = root.querySelector('#dialCrown')
    svg = root.querySelector('svg')
    ticksLayer = svg?.querySelector('.dial-ticks') || null
    railThumb = svg?.querySelector('.dial-rail-thumb') || null
    railChaps = svg?.querySelector('.dial-rail-chaps') || null
    hudPage = root.querySelector('#dialHudPage')
    hudTotal = root.querySelector('#dialHudTotal')
    hudGear = root.querySelector('#dialHudGear')
    hudChap = root.querySelector('#dialHudChap')
    hudProg = root.querySelector('#dialHudProg')
    btnBack = root.querySelector('#btnDialBack')
    btnBack?.addEventListener('click', (e) => {
      e.stopPropagation()
      jumpBackToOrigin()
    })
    wireCrownGestures()
    // 点表盘外收起（吞掉本次 pointerdown 及紧随其后的合成 click，防穿透误触关闭/缩放钮，R5-44）
    let swallowClick = false
    let swallowTimer = 0
    overlay.addEventListener('pointerdown', (e) => {
      if (!open) return
      if (drag) return
      if (!root.contains(e.target) && !e.target.closest?.('.preview-total') && !e.target.closest?.('#dialEdge')) {
        e.stopPropagation()
        swallowClick = true
        clearTimeout(swallowTimer)
        swallowTimer = setTimeout(() => { swallowClick = false }, 400)
        close()
      }
    }, true)
    overlay.addEventListener('click', (e) => {
      if (!swallowClick) return
      swallowClick = false
      clearTimeout(swallowTimer)
      e.stopPropagation()
      e.preventDefault()
    }, true)
  }

  /* ---- 渲染（滚轮圆柱透视刻度 + HUD + 导轨） ---- */
  function renderRailChapters () {
    if (!railChaps) return
    railChaps.innerHTML = ''
    if (total <= 1 || !chapters.length) return
    const spanY = CROWN_H - 28
    for (const ch of chapters) {
      const ratio = (ch.page - 1) / (total - 1)
      const y = 14 + ratio * spanY
      railChaps.appendChild(el('circle', {
        cx: CROWN_W - 3, cy: y.toFixed(1), r: 1.5, fill: 'var(--dial-hot)', opacity: '.75'
      }))
    }
  }

  function render () {
    if (!open || !root) return
    if (ticksLayer) {
      ticksLayer.innerHTML = ''
      const list = visibleTicks(floatPage, total, curGear.step, chapterSet, 8)
      const rightX = CROWN_W - 8
      for (const tk of list) {
        const y = CROWN_CY + tk.yNorm * CROWN_R
        const baseLen = tk.isChapter ? 19 : tk.isMajor ? 15 : tk.isMid ? 11 : 7.5
        const len = baseLen * (0.45 + 0.55 * tk.persp)
        const near = Math.max(0, 1 - Math.abs(tk.u) * 5.2)
        const stroke = tk.isChapter || near > 0.35
          ? 'var(--dial-hot)'
          : (tk.isMajor || tk.isMid) ? 'var(--dial-mark-strong)' : 'var(--dial-mark-soft)'
        const baseOp = tk.isChapter ? 0.98 : tk.isMajor ? 0.9 : tk.isMid ? 0.72 : 0.52
        const op = Math.max(0.06, baseOp * tk.persp)
        const sw = tk.isChapter ? 1.8 : tk.isMajor ? 1.4 : tk.isMid ? 1.05 : 0.8
        ticksLayer.appendChild(el('line', {
          x1: (rightX - len).toFixed(1), y1: y.toFixed(1),
          x2: rightX.toFixed(1), y2: y.toFixed(1),
          stroke, 'stroke-width': sw, 'stroke-linecap': 'round', opacity: op.toFixed(2)
        }))
        if (tk.isChapter) {
          ticksLayer.appendChild(el('circle', {
            cx: (rightX - len - 3.2).toFixed(1), cy: y.toFixed(1),
            r: (1.5 * (0.6 + 0.4 * tk.persp)).toFixed(2),
            fill: 'var(--dial-hot)', opacity: op.toFixed(2)
          }))
        }
      }
    }
    // 右缘导轨游标
    if (railThumb && total > 1) {
      const ratio = (floatPage - 1) / (total - 1)
      const y = 14 + ratio * (CROWN_H - 42)
      railThumb.setAttribute('y', y.toFixed(1))
    }
    // HUD 文本
    if (hudPage) {
      const s = String(page)
      if (hudPage.textContent !== s) hudPage.textContent = s
    }
    if (hudTotal) hudTotal.textContent = `/ ${total}`
    if (hudGear) {
      const txt = curGear.level === 0 ? '1×' : `${curGear.label} ${curGear.name}`
      if (hudGear.textContent !== txt) hudGear.textContent = txt
      hudGear.dataset.level = String(curGear.level)
    }
    if (hudProg && total > 1) {
      hudProg.style.width = ((page - 1) / (total - 1) * 100).toFixed(1) + '%'
    }
    if (hudChap) {
      const ci = chapterIndexAt(chapters, page)
      if (ci >= 0 && chapters[ci]) {
        hudChap.hidden = false
        if (ci !== lastChapIdx || hudChap.textContent !== chapters[ci].title) {
          hudChap.textContent = chapters[ci].title
          lastChapIdx = ci
        }
      } else {
        hudChap.hidden = true
        lastChapIdx = -1
      }
    }
    if (btnBack) {
      const showBack = originPage > 0 && Math.abs(page - originPage) >= 2
      btnBack.hidden = !showBack
      if (showBack) btnBack.textContent = `↩ 回到 P.${originPage}`
    }
  }

  /* ---- 开关表盘 ---- */
  function openDial (opts = {}) {
    if (window.inkActive || window.linkSelecting) return false
    if (document.body.classList.contains('scratch-open')) return false // 小画板（z-index 9）在上，不在其下方开表盘
    build()
    total = Number(document.getElementById('pageTotal')?.textContent) || 0
    if (total <= 1) return false
    const rawPage = Math.floor(Number(document.getElementById('pageJump')?.value))
    page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(total, rawPage) : 1
    floatPage = page
    dialDocId = window.currentPreviewId || lastDocId || null
    if (dialDocId) lastDocId = dialDocId
    lastChapIdx = -1
    curGear = gearForPull(0, total)
    autoClose = !!opts.autoClose
    clearTimeout(autoCloseTimer)
    stopMomentum()
    hideReturnPill()
    // 记住本次翻页会话的出发页（若已有同书未消耗的回跳锚点则沿用，方便连续翻看后仍能一键回最初阅读处）
    if (!originPage || originDocId !== dialDocId) {
      originPage = page
      originDocId = dialDocId
    }
    window.solace.getLibrary().then((d) => {
      const s = d.settings || {}
      tickOn = s.dialTick === true
      soundStyle = normalizeDialSound(s.dialSound)
    }).catch(() => {})
    open = true
    document.body.classList.add('dial-open')
    document.body.classList.toggle('dial-quick', autoClose)
    root.classList.add('on')
    window.dispatchEvent(new CustomEvent('solace-dial-open'))
    renderRailChapters()
    render()
    return true
  }

  function close () {
    if (!open) return
    open = false
    clearTimeout(autoCloseTimer)
    autoCloseTimer = 0
    stopMomentum()
    drag = null
    edgePtr = null
    edgeEl?.classList.remove('active')
    autoClose = false
    curGear = gearForPull(0, total)
    document.body.classList.remove('dial-open')
    document.body.classList.remove('dial-quick')
    root.classList.remove('on')
    window.dispatchEvent(new CustomEvent('solace-dial-close', { detail: { page } }))
    flushJumpNow()
    showReturnPillIfNeeded()
  }
  window.__dialClose = () => { if (open) { close(); return true } return false }

  /* ---- 滚轮手势处理（支持从滚轮本体或右缘把手直接接管） ---- */
  function beginDrag (pointerId, clientX, clientY, fromEdge = false) {
    stopMomentum()
    clearTimeout(autoCloseTimer)
    drag = {
      id: pointerId,
      startX: clientX,
      startY: clientY,
      lastY: clientY,
      t0: Date.now(),
      moved: fromEdge,
      samples: [{ t: performance.now(), p: floatPage }]
    }
    curGear = gearForPull(0, total)
    render()
  }

  function moveDrag (clientX, clientY) {
    if (!open || !drag) return
    const dyTotal = clientY - drag.startY
    const dxTotal = clientX - drag.startX
    if (!drag.moved && Math.hypot(dxTotal, dyTotal) >= TAP_SLOP) {
      drag.moved = true
    }
    if (!drag.moved) return
    const pullX = Math.max(0, drag.startX - clientX)
    curGear = gearForPull(pullX, total)
    const dy = drag.lastY - clientY // 向上拨 dy > 0 → 页码增大
    drag.lastY = clientY
    if (dy !== 0) {
      floatPage = applyCrownDelta(floatPage, dy, curGear.step, total, PX_PER_STEP)
      wantPage(Math.round(floatPage))
    }
    const now = performance.now()
    drag.samples.push({ t: now, p: floatPage })
    while (drag.samples.length > 2 && now - drag.samples[0].t > 90) drag.samples.shift()
    render()
  }

  function endDrag (clientY, canceled = false) {
    if (!open || !drag) { drag = null; return }
    const d = drag
    drag = null
    if (canceled) {
      curGear = gearForPull(0, total)
      flushJumpNow()
      render()
      if (autoClose) scheduleAutoClose()
      return
    }
    // 常驻态短点滚轮上下半区 = 微步 ±1 页
    if (!d.moved && Date.now() - d.t0 < 280 && crownEl) {
      const r = crownEl.getBoundingClientRect()
      const midY = r.top + r.height / 2
      if (clientY < midY - 12) {
        floatPage = Math.max(1, page - 1)
        wantPage(floatPage)
      } else if (clientY > midY + 12) {
        floatPage = Math.min(total, page + 1)
        wantPage(floatPage)
      }
      flushJumpNow()
      curGear = gearForPull(0, total)
      render()
      return
    }
    // 计算松手瞬时速度，启动惯性滑行
    let vel = 0
    if (d.samples.length >= 2) {
      const a = d.samples[0]
      const b = d.samples[d.samples.length - 1]
      const dt = (b.t - a.t) / 1000
      if (dt > 0.008 && performance.now() - b.t < 80) {
        vel = (b.p - a.p) / dt
      }
    }
    curGear = gearForPull(0, total)
    flushJumpNow()
    startMomentum(vel)
  }

  function wireCrownGestures () {
    crownEl.addEventListener('pointerdown', (e) => {
      if (!open) return
      e.preventDefault()
      e.stopPropagation()
      if (drag) return
      // 用户手动触碰滚轮，解除直呼自动收起，进入稳定操控
      autoClose = false
      document.body.classList.remove('dial-quick')
      clearTimeout(autoCloseTimer)
      try { crownEl.setPointerCapture?.(e.pointerId) } catch { /* 合成事件 */ }
      beginDrag(e.pointerId, e.clientX, e.clientY, false)
    })
    crownEl.addEventListener('pointermove', (e) => {
      if (!open || !drag || e.pointerId !== drag.id) return
      e.preventDefault()
      moveDrag(e.clientX, e.clientY)
    })
    const onUp = (e) => {
      if (!open || !drag || e.pointerId !== drag.id) return
      endDrag(e.clientY, false)
    }
    const onCancel = (e) => {
      if (!drag || e.pointerId !== drag.id) return
      endDrag(e.clientY, true)
    }
    crownEl.addEventListener('pointerup', onUp)
    crownEl.addEventListener('pointercancel', onCancel)
    crownEl.addEventListener('lostpointercapture', onCancel)
  }

  /* ---- 沉浸态右缘微光直呼把手（#dialEdge） ---- */
  function ensureEdgeHandle () {
    if (edgeEl) return
    edgeEl = document.createElement('div')
    edgeEl.id = 'dialEdge'
    edgeEl.className = 'dial-edge'
    edgeEl.hidden = true
    edgeEl.innerHTML = '<span class="dial-edge-pill" aria-hidden="true"></span>'
    overlay.appendChild(edgeEl)

    edgeEl.addEventListener('pointerdown', (e) => {
      if (open || window.inkActive || window.linkSelecting || document.body.classList.contains('scratch-open')) return
      if (edgePtr) return
      e.preventDefault()
      e.stopPropagation()
      try { edgeEl.setPointerCapture?.(e.pointerId) } catch { /* 合成事件 */ }
      edgePtr = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now(), active: false }
      edgeEl.classList.add('active')
    })
    edgeEl.addEventListener('pointermove', (e) => {
      if (!edgePtr || e.pointerId !== edgePtr.id) return
      e.preventDefault()
      e.stopPropagation()
      if (!edgePtr.active) {
        // R5-44：双指并发下表盘已由另一指打开或正在拖动时，放弃把手接管防覆盖
        if (open || drag || window.inkActive || window.linkSelecting || document.body.classList.contains('scratch-open')) {
          edgePtr = null
          edgeEl.classList.remove('active')
          return
        }
        const dy = Math.abs(e.clientY - edgePtr.y)
        const dx = Math.abs(e.clientX - edgePtr.x)
        if (dy >= EDGE_DRAG_SLOP && dy >= dx * 0.7) {
          // 纵向划动把手：瞬间直呼滚轮并无缝接管同一指针继续转动
          if (!openDial({ autoClose: true })) { edgePtr = null; edgeEl.classList.remove('active'); return }
          edgePtr.active = true
          beginDrag(e.pointerId, edgePtr.x, edgePtr.y, true)
          moveDrag(e.clientX, e.clientY)
        }
        return
      }
      moveDrag(e.clientX, e.clientY)
    })
    const finishEdge = (e, canceled) => {
      if (!edgePtr || e.pointerId !== edgePtr.id) return
      const ep = edgePtr
      edgePtr = null
      edgeEl.classList.remove('active')
      if (ep.active) {
        endDrag(e.clientY, canceled)
      } else if (!canceled && Date.now() - ep.t < 280 && Math.hypot(e.clientX - ep.x, e.clientY - ep.y) < EDGE_DRAG_SLOP) {
        // 短点把手：常驻展开表冠滚轮
        openDial({ autoClose: false })
      }
    }
    edgeEl.addEventListener('pointerup', (e) => finishEdge(e, false))
    edgeEl.addEventListener('pointercancel', (e) => finishEdge(e, true))
    edgeEl.addEventListener('lostpointercapture', (e) => finishEdge(e, true))
  }

  function syncEdgeHandle () {
    const t = Number(document.getElementById('pageTotal')?.textContent) || 0
    if (t <= 1 || overlay.hidden || document.body.classList.contains('scratch-open')) {
      if (edgeEl) edgeEl.hidden = true
      return
    }
    ensureEdgeHandle()
    edgeEl.hidden = false
  }

  /* ---- 兼容底栏入口（点「/ N 页」或长按底栏 350ms） ---- */
  const foot = document.querySelector('.preview-foot')
  let suppressFootClick = false
  foot?.addEventListener('click', (e) => {
    const onTotal = !!e.target.closest?.('.preview-total')
    if (suppressFootClick) { suppressFootClick = false; return }
    if (onTotal) { open ? close() : openDial({ autoClose: false }) }
  })
  if (foot) {
    let fDown = null, fTimer = 0
    foot.addEventListener('pointerdown', (e) => {
      if (suppressFootClick) suppressFootClick = false
      if (e.target.closest?.('.page-jump')) return
      fDown = { x: e.clientX, y: e.clientY }
      clearTimeout(fTimer)
      fTimer = setTimeout(() => {
        fDown = null
        if (!open && !(document.getElementById('previewOverlay')?.hidden)) {
          if (openDial({ autoClose: false })) suppressFootClick = true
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

  /* ---- 大纲、布局与生命周期同步 ---- */
  window.addEventListener('solace-outline', (e) => {
    chapters = topChapters(e.detail && e.detail.items)
    chapterSet = new Set(chapters.map(c => c.page))
    if (open) { renderRailChapters(); render() }
  })

  window.addEventListener('solace-ink-layout', (e) => {
    if (!e.detail || e.detail.page == null) return
    const docId = e.detail.docId || null
    const p = Number(e.detail.page) || 1
    if (docId && ((lastDocId && docId !== lastDocId) || (dialDocId && docId !== dialDocId) || (originDocId && docId !== originDocId))) {
      // 换书：无条件清旧书章表、在途跳页与回跳锚点，并同步到新书 docId
      chapters = []
      chapterSet = new Set()
      clearTimeout(jumpTimer); jumpTimer = 0; pendingJump = 0
      clearOrigin()
      if (open) close()
    }
    if (docId) {
      lastDocId = docId
      dialDocId = docId
    }
    syncEdgeHandle()
    if (!open) {
      // 用户在滚轮收起后若通过其他方式翻回出发页附近，自动收起回跳胶囊
      if (originPage && Math.abs(p - originPage) < 2) clearOrigin()
      return
    }
    if (p !== page && !drag && !momRaf) {
      page = p
      floatPage = p
      render()
    }
  })

  window.addEventListener('solace-ink-close', () => {
    clearTimeout(jumpTimer); jumpTimer = 0; pendingJump = 0
    lastDocId = null
    dialDocId = null
    chapters = []
    chapterSet = new Set()
    clearOrigin()
    if (edgeEl) edgeEl.hidden = true
    close()
  })

  // R5-41：章节总结胶囊与右下角回跳胶囊同位互斥，章提示出现时主动让位
  window.addEventListener('solace-chapter-prompt-show', hideReturnPill)

  // 进标注/摘录模式自动清空出发页锚点（R5-42）；草稿展开时同步隐藏右缘把手
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(() => {
      if (document.body.classList.contains('ink-active') || document.body.classList.contains('link-selecting')) {
        clearOrigin()
      }
      syncEdgeHandle()
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] })
  }
}
