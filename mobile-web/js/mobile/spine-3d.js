// 3D 书脊档案阵列协调层（SPINE-3D）：零桌面补丁接管 #docGrid.spine-mode。
//
// 架构分层：
// - spine-3d-core.mjs     纯数学、解析拾取、张槽微倾与手势仲裁状态机（Node 直测）
// - spine-3d-state.mjs    纯状态机与物理模拟（Node 直测）
// - spine-3d-scene.js     WebGL/Three.js 渲染引擎（仅在 3D 开启时懒加载，2D 模式 0 KB Three.js）
// - spine-3d.js（本文件） 薄 DOM/HUD/无障碍/音效震动/生命周期协调器
import { ensureCover } from '../covers.js'
import { textHit } from '../textindex.js'
import { normText } from '../util.js'
import {
  CAMERA_FOV_DEG,
  fmtBytes, screenAxesForOrbit, pickBookByRay, createGestureController
} from './spine-3d-core.mjs'
import { createSpine3dState } from './spine-3d-state.mjs'
import { presetForTheme } from './spine-3d-textures.mjs'
import { createDialSoundPlayer, normalizeDialSound, DEFAULT_DIAL_SOUND } from './dial-sound.mjs'
import { openDocInfo } from './doc-info.js'

const MODE_KEY = 'solace.spine3d.enabled'
const IDLE_DISPOSE_MS = 30000
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)

function readModePref () {
  try { return localStorage.getItem(MODE_KEY) !== '0' } catch { return true }
}

function writeModePref (enabled) {
  try { localStorage.setItem(MODE_KEY, enabled ? '1' : '0') } catch { /* ignore */ }
}

function getCurrentTheme () {
  const t = document.documentElement.dataset.theme
  return t === 'paper' || t === 'dusk' || t === 'ink' ? t : 'ink'
}

export function initSpine3d () {
  const grid = document.getElementById('docGrid')
  const mainEl = grid?.closest('.main')
  if (!mainEl) return null
  const previewOverlay = document.getElementById('previewOverlay')
  const rmMq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  const isReducedMotion = () => !!rmMq?.matches

  let mode3d = readModePref()
  let webglAvailable = true
  let contextLost = false
  let stageActive = false
  let lastSpinePayload = null
  let layoutDirty = true
  let currentTheme = getCurrentTheme()
  let sceneCtrl = null
  let sceneLoading = null
  let idleDisposeTimer = 0
  let stageW = 0
  let stageH = 0
  let cachedRect = null
  let rafId = 0
  let lastFrameMs = 0
  let wheelTimer = 0
  let fontRefreshTimer = 0
  let lastHapticAt = 0
  let armColNotified = false

  const state = createSpine3dState({ theme: currentTheme })

  // 音效与触觉反馈联动
  let tickOn = false
  let soundStyle = DEFAULT_DIAL_SOUND
  let soundUserUpdated = false
  const sound = createDialSoundPlayer()
  const applySoundSettings = (s, fromEvent = false) => {
    if (!s || typeof s !== 'object') return
    if (fromEvent) soundUserUpdated = true
    if ('dialTick' in s) tickOn = s.dialTick === true
    if ('dialSound' in s) soundStyle = normalizeDialSound(s.dialSound)
  }
  const playSfx = (kind) => {
    if (!tickOn) return
    sound.play(kind, soundStyle)
  }
  const haptic = (pattern, force = false) => {
    const now = performance.now()
    if (!force && now - lastHapticAt < 45) return
    lastHapticAt = now
    try { navigator.vibrate?.(pattern) } catch { /* ignore */ }
  }
  window.addEventListener('solace-settings', (e) => applySoundSettings(e.detail, true))
  window.solace?.getLibrary?.().then((d) => {
    if (!soundUserUpdated) applySoundSettings(d?.settings, false)
  }).catch((err) => { console.warn('3D 书脊音效设置读取失败：', err) })

  /* ---- DOM 挂载（兄弟节点放在 .main 内，绝不破坏 #docGrid 内部结构） ---- */
  const stage = document.createElement('div')
  stage.id = 'spine3dStage'
  stage.className = 'spine-3d-stage'
  stage.hidden = true
  stage.innerHTML = `
    <canvas class="spine-3d-canvas" tabindex="0" role="application" aria-label="3D 书脊档案阵列" aria-describedby="spine3dKeys spine3dCurrent"></canvas>
    <div class="spine-3d-sr-only" id="spine3dKeys">上下方向键浏览图书，左右切换分类，回车或空格检视与打开，F 键翻转封底，I 键打开简介，R 键复位视角，Escape 返回。</div>
    <div class="spine-3d-sr-only" id="spine3dCurrent" role="status" aria-live="polite" aria-atomic="true"></div>
    <div class="spine-3d-hud-tl" aria-hidden="true">
      <div class="spine-3d-summary" id="spine3dSummary"></div>
    </div>
    <div class="spine-3d-hud-tr">
      <button type="button" id="btnSpine3dReset" class="spine-3d-pill" hidden aria-label="复位视角">↺ 复位视角</button>
      <button type="button" id="btnSpine3dMode" class="spine-3d-pill" aria-label="切换 2D 书脊">2D 书脊</button>
    </div>
    <div class="spine-3d-hud-bl">
      <div class="spine-3d-cat-label" id="spine3dCatLabel" aria-hidden="true"></div>
      <div class="spine-3d-counter" aria-hidden="true">
        <span class="spine-3d-idx" id="spine3dIdx">01</span>
        <span class="spine-3d-total" id="spine3dTotal">/ 01</span>
      </div>
      <button type="button" class="spine-3d-focus-btn" id="spine3dFocusBtn" aria-label="打开当前聚焦书籍">
        <span class="spine-3d-focus-title" id="spine3dFocusTitle"></span>
        <span class="spine-3d-focus-meta" id="spine3dFocusMeta"></span>
      </button>
      <div class="spine-3d-scrub" id="spine3dScrub" hidden aria-hidden="true">
        <div class="spine-3d-scrub-track"><i class="spine-3d-scrub-thumb" id="spine3dScrubThumb"></i></div>
        <div class="spine-3d-scrub-badge" id="spine3dScrubBadge" hidden></div>
      </div>
      <div class="spine-3d-rail" id="spine3dRail" role="group" aria-label="切换分类"></div>
      <div class="spine-3d-hint" aria-hidden="true">滑动浏览 · 长按直开 · 点选检视 · 双指环绕缩放</div>
    </div>
    <div class="spine-3d-nav" role="group" aria-label="浏览当前分类的图书" aria-describedby="spine3dCurrent">
      <button type="button" class="spine-3d-pill" data-step="-1">上一本</button>
      <button type="button" class="spine-3d-pill" data-step="1">下一本</button>
      <button type="button" class="spine-3d-pill" data-inspect>检视</button>
      <button type="button" class="spine-3d-pill" data-open>打开</button>
    </div>
    <aside class="spine-3d-inspect" id="spine3dInspect" hidden aria-label="当前书籍详情">
      <div class="spine-3d-inspect-card" id="spine3dInspectCard">
        <div class="spine-3d-inspect-head">
          <div class="spine-3d-inspect-code" id="spine3dInspectCode"></div>
          <button type="button" id="btnSpine3dClose" class="spine-3d-info-btn" aria-label="放回书籍">×</button>
        </div>
        <h3 class="spine-3d-inspect-title" id="spine3dInspectTitle"></h3>
        <div class="spine-3d-inspect-bar"><i id="spine3dInspectFill"></i></div>
        <div class="spine-3d-inspect-meta" id="spine3dInspectMeta"></div>
        <div class="spine-3d-inspect-actions">
          <button type="button" id="btnSpine3dOpen" class="btn-primary spine-3d-open-btn">打开阅读 →</button>
          <button type="button" id="btnSpine3dInfo" class="spine-3d-info-btn" title="简介与编辑" aria-label="简介与编辑">ⓘ</button>
        </div>
      </div>
    </aside>`

  const restoreBtn = document.createElement('button')
  restoreBtn.id = 'btnSpine3dRestore'
  restoreBtn.type = 'button'
  restoreBtn.className = 'spine-3d-pill spine-3d-restore'
  restoreBtn.hidden = true
  restoreBtn.textContent = '3D 视角'
  restoreBtn.setAttribute('aria-label', '切换到 3D 书脊视角')

  grid.insertAdjacentElement('afterend', stage)
  mainEl.appendChild(restoreBtn)

  let canvas = stage.querySelector('.spine-3d-canvas')
  const summaryEl = stage.querySelector('#spine3dSummary')
  const resetBtn = stage.querySelector('#btnSpine3dReset')
  const modeBtn = stage.querySelector('#btnSpine3dMode')
  const catLabelEl = stage.querySelector('#spine3dCatLabel')
  const idxEl = stage.querySelector('#spine3dIdx')
  const totalEl = stage.querySelector('#spine3dTotal')
  const focusBtn = stage.querySelector('#spine3dFocusBtn')
  const focusTitleEl = stage.querySelector('#spine3dFocusTitle')
  const focusMetaEl = stage.querySelector('#spine3dFocusMeta')
  const scrubEl = stage.querySelector('#spine3dScrub')
  const scrubThumbEl = stage.querySelector('#spine3dScrubThumb')
  const scrubBadgeEl = stage.querySelector('#spine3dScrubBadge')
  const railEl = stage.querySelector('#spine3dRail')
  const navEl = stage.querySelector('.spine-3d-nav')
  const currentEl = stage.querySelector('#spine3dCurrent')
  const inspectEl = stage.querySelector('#spine3dInspect')
  const inspectCardEl = stage.querySelector('#spine3dInspectCard')
  const inspectCodeEl = stage.querySelector('#spine3dInspectCode')
  const inspectTitleEl = stage.querySelector('#spine3dInspectTitle')
  const inspectFillEl = stage.querySelector('#spine3dInspectFill')
  const inspectMetaEl = stage.querySelector('#spine3dInspectMeta')
  const openBtn = stage.querySelector('#btnSpine3dOpen')
  const infoBtn = stage.querySelector('#btnSpine3dInfo')
  const closeBtn = stage.querySelector('#btnSpine3dClose')

  let inspectFrame = { width: 1000, height: 650, left: 32, top: 68, right: 640, bottom: 560 }
  let lastSrKey = ''

  /* ---- 辅助动作 ---- */
  function findDocCard (docId) {
    return docId ? grid.querySelector(`.doc-card[data-id="${CSS.escape(docId)}"]`) : null
  }

  function hitPageFor (doc, cardEl) {
    const direct = Number(cardEl?.dataset?.hit) || 0
    if (direct) return direct
    const kw = state.getKeyword()
    if (!kw || !doc) return 0
    if (normText(doc.title).includes(kw) || normText(doc.fileName).includes(kw)) return 0
    return textHit(doc.id, kw) || 0
  }

  function progressShortText (item, hitPage) {
    if (hitPage) return `命中 P.${hitPage}`
    if (item.progressPct >= 100) return '已读完'
    if (item.progressPct > 0) return `${item.progressPct}%`
    return ''
  }

  function openDocInApp (docId) {
    if (!docId) return
    const action = findDocCard(docId)?.querySelector('[data-action="preview-doc"]')
    if (!action) {
      window.toast?.('书目已变化，请重试')
      return
    }
    try {
      window.__docInfoBypass = true
      action.click()
    } finally {
      window.__docInfoBypass = false
    }
  }

  function generateCoverImage (doc, signal) {
    if (!doc || signal.aborted) return null
    return new Promise((resolve) => {
      const img = document.createElement('img')
      img.className = 'doc-cover-img'
      img.dataset.docId = doc.id
      img.alt = ''
      img.hidden = true
      img.style.display = 'none'
      const finish = (image) => {
        clearTimeout(timeout)
        signal.removeEventListener('abort', cancel)
        img.onload = img.onerror = null
        img.remove()
        if (!image) img.removeAttribute('src')
        resolve(image)
      }
      const cancel = () => finish(null)
      const timeout = setTimeout(cancel, 15000)
      img.onload = () => finish(img)
      img.onerror = cancel
      signal.addEventListener('abort', cancel, { once: true })
      stage.appendChild(img)
      try {
        ensureCover({ ...doc, hasCover: false }, img)
      } catch (err) {
        console.warn('3D 书脊触发封面生成失败：', doc.id, err)
        cancel()
      }
    })
  }

  function hitTest (clientX, clientY) {
    const rect = cachedRect || canvas.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return null
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1
    const pose = state.getCamPose()
    return pickBookByRay(state.getLayout(), {
      cameraPos: pose.position,
      cameraTarget: pose.target,
      fovDeg: CAMERA_FOV_DEG,
      aspect: rect.width / rect.height,
      ndcX,
      ndcY,
      waveState: state.getBookWaves(),
      extractions: state.getExtractions()
    })
  }

  function inInspectZone (clientX, clientY) {
    const rect = cachedRect || canvas.getBoundingClientRect()
    const x = clientX - rect.left
    const y = clientY - rect.top
    return x >= inspectFrame.left - 16 && x <= inspectFrame.right + 16 &&
      y >= inspectFrame.top - 16 && y <= inspectFrame.bottom + 16
  }

  function refreshInspectionFrame () {
    const width = stageW || 1000
    const height = stageH || 650
    const compact = width < 600 || width < height * 1.06 || height < 420
    stage.classList.toggle('is-compact-inspect', compact)
    const edge = compact ? 16 : 32
    const top = Math.min(68, height * 0.19)
    const cardH = Math.min(inspectEl.offsetHeight || 200, height * 0.56)
    const bottom = compact ? Math.max(top + 80, height - cardH - 22) : height - Math.min(86, height * 0.15)
    inspectFrame = {
      width, height, left: edge, top,
      right: compact ? width - edge : Math.max(width * 0.43, width - (inspectEl.offsetWidth || 305) - 52),
      bottom: Math.max(top + 60, bottom)
    }
    state.setInspectFrame(inspectFrame)
  }

  function updateResetBtn () {
    const show = state.isResettable()
    if (!show && document.activeElement === resetBtn) canvas.focus({ preventScroll: true })
    resetBtn.hidden = !show
  }

  function openInfoFor (docId) {
    if (!docId) return
    const it = state.getLayout().itemsById.get(docId)
    openDocInfo(docId, null, { hitPage: it ? hitPageFor(it.doc, findDocCard(docId)) : 0 })
  }

  function updateVerticalCssVars (dismissP = 0, openP = 0, armedOpen = false) {
    stage.style.setProperty('--dismiss-p', String(dismissP.toFixed(3)))
    stage.style.setProperty('--open-pull', String(openP.toFixed(3)))
    openBtn.classList.toggle('is-armed', !!armedOpen)
  }

  function updateScrubUi (col, rowIndex, scrubbing = false) {
    const show = !!col && col.items.length >= 10 && !state.getElevatedId()
    scrubEl.hidden = !show
    if (!show) return
    const pct = col.items.length > 1 ? (rowIndex / (col.items.length - 1)) * 100 : 0
    scrubThumbEl.style.left = `${pct.toFixed(2)}%`
    if (scrubbing) {
      const it = col.items[rowIndex]
      scrubBadgeEl.hidden = false
      scrubBadgeEl.textContent = `${String(rowIndex + 1).padStart(2, '0')} · ${it?.doc?.title || '未命名'}`
    } else {
      scrubBadgeEl.hidden = true
    }
  }

  function announceSr (model, extra = '') {
    if (model.empty) { currentEl.textContent = ''; lastSrKey = ''; return }
    // 序号与书名/进度统一取目标书，避免滑行中播报“新序号 + 旧书名”
    const srItem = model.targetItem || model.item
    const hitPage = srItem ? hitPageFor(srItem.doc, findDocCard(srItem.id)) : 0
    const modeTag = model.inspected ? '检视中，' : ''
    const prog = srItem ? progressShortText(srItem, hitPage) : ''
    const srKey = `${modeTag}|${model.displayColIndex}|${model.targetRow}|${srItem?.id}|${extra}`
    if (srKey === lastSrKey) return
    lastSrKey = srKey
    const base = `${modeTag}${model.col.name}，第 ${model.targetRow + 1} 本，共 ${model.col.items.length} 本，${srItem?.doc?.title || '未命名'}`
    currentEl.textContent = [base, prog, extra].filter(Boolean).join('，')
  }

  function updateHud (srExtra = '') {
    const model = state.deriveHudModel()
    summaryEl.textContent = `${model.totalBooks} 本 · ${model.colCount} 列`
    if (model.empty) {
      catLabelEl.textContent = ''
      idxEl.textContent = '00'
      totalEl.textContent = '/ 00'
      focusTitleEl.textContent = ''
      focusMetaEl.textContent = ''
      focusBtn.hidden = true
      scrubEl.hidden = true
      railEl.innerHTML = ''
      railEl.hidden = true
      delete railEl.dataset.sig
      if (inspectEl.contains(document.activeElement)) canvas.focus({ preventScroll: true })
      inspectEl.hidden = true
      stage.classList.remove('is-inspecting')
      updateVerticalCssVars(0, 0)
      announceSr(model)
      updateResetBtn()
      return
    }

    const { col, item, displayColIndex, displayRow, inspected, columns } = model
    const hitPage = item ? hitPageFor(item.doc, findDocCard(item.id)) : 0
    catLabelEl.textContent = col.name
    idxEl.textContent = String(displayRow + 1).padStart(2, '0')
    totalEl.textContent = `/ ${String(col.items.length).padStart(2, '0')}`
    focusBtn.hidden = !!inspected
    focusTitleEl.textContent = item?.doc?.title || '未命名'
    focusMetaEl.textContent = progressShortText(item, hitPage)
    updateScrubUi(col, displayRow, scrubActive)
    announceSr(model, srExtra)

    navEl.querySelector('[data-step="-1"]').setAttribute('aria-disabled', String(displayRow === 0))
    navEl.querySelector('[data-step="1"]').setAttribute('aria-disabled', String(displayRow === col.items.length - 1))

    // 极简分类轨（单列时隐藏，避免空 group 进入无障碍树）
    railEl.hidden = columns.length <= 1
    const sig = columns.map((c, i) => `${i}:${c.key}:${c.name}:${c.color}:${c.items.length}`).join('|')
    if (railEl.dataset.sig !== sig) {
      railEl.dataset.sig = sig
      railEl.innerHTML = ''
      if (columns.length > 1) {
        columns.forEach((c, i) => {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'spine-3d-rail-btn'
          btn.dataset.col = String(i)
          const dot = document.createElement('i')
          dot.className = 'spine-3d-rail-dot'
          dot.style.background = c.color
          const label = document.createElement('span')
          label.textContent = c.name
          btn.append(dot, label)
          btn.addEventListener('click', () => {
            if (state.selectColumn(i, isReducedMotion())) {
              playSfx('major'); haptic(8)
              updateHud(); wakeLoop()
            }
          })
          railEl.appendChild(btn)
        })
      }
    }
    railEl.querySelectorAll('.spine-3d-rail-btn').forEach((b, i) => {
      const active = i === displayColIndex
      b.classList.toggle('is-active', active)
      b.setAttribute('aria-pressed', String(active))
      if (active && !railEl.hidden) b.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    })

    // 抬升检视详情卡
    if (!inspected) {
      if (inspectEl.contains(document.activeElement)) canvas.focus({ preventScroll: true })
      inspectEl.hidden = true
      stage.classList.remove('is-inspecting')
      updateVerticalCssVars(0, 0)
    } else {
      const pr = inspected.doc?.progress
      const sizeStr = fmtBytes(inspected.doc?.size)
      const colLabel = state.getCategoryName(inspected)
      inspectCodeEl.textContent = `${colLabel} · ${inspected.indexLabel} / ${String(col.items.length).padStart(2, '0')}`
      inspectTitleEl.textContent = inspected.doc?.title || '未命名'
      inspectFillEl.style.width = `${inspected.progressPct}%`
      inspectFillEl.dataset.done = inspected.progressPct >= 100 ? '1' : '0'
      const parts = []
      if (hitPage) parts.push(`全文命中 P.${hitPage}`)
      else if (inspected.progressPct >= 100) parts.push('已读完')
      else if (pr?.totalPages) parts.push(`读到 ${pr.page}/${pr.totalPages} 页（${inspected.progressPct}%）`)
      else parts.push('尚未开始')
      if (sizeStr) parts.push(sizeStr)
      inspectMetaEl.textContent = parts.join(' · ')
      openBtn.textContent = hitPage ? `打开 · 第 ${hitPage} 页 →` : '打开阅读 →'
      inspectEl.hidden = false
      stage.classList.add('is-inspecting')
      refreshInspectionFrame()
    }
    updateResetBtn()
  }

  /* ---- 懒加载 WebGL 渲染引擎 ---- */
  function clearIdleDispose () {
    if (idleDisposeTimer) { clearTimeout(idleDisposeTimer); idleDisposeTimer = 0 }
  }

  function scheduleIdleDispose () {
    clearIdleDispose()
    idleDisposeTimer = setTimeout(() => {
      idleDisposeTimer = 0
      if (!stageActive && sceneCtrl) {
        sceneCtrl.dispose()
        sceneCtrl = null
        layoutDirty = true
      }
    }, IDLE_DISPOSE_MS)
  }

  function bindCanvasEvents (el) {
    el.addEventListener('pointerdown', onCanvasPointerDown)
    el.addEventListener('pointermove', onCanvasPointerMove)
    el.addEventListener('pointerup', onPtrUp)
    el.addEventListener('pointercancel', onPtrCancel)
    el.addEventListener('lostpointercapture', onPtrCancel)
    el.addEventListener('wheel', onCanvasWheel, { passive: false })
    el.addEventListener('keydown', onCanvasKeyDown)
  }

  function unbindCanvasEvents (el) {
    el.removeEventListener('pointerdown', onCanvasPointerDown)
    el.removeEventListener('pointermove', onCanvasPointerMove)
    el.removeEventListener('pointerup', onPtrUp)
    el.removeEventListener('pointercancel', onPtrCancel)
    el.removeEventListener('lostpointercapture', onPtrCancel)
    el.removeEventListener('wheel', onCanvasWheel)
    el.removeEventListener('keydown', onCanvasKeyDown)
  }

  function recreateCanvasNode () {
    const next = canvas.cloneNode(false)
    unbindCanvasEvents(canvas)
    canvas.replaceWith(next)
    canvas = next
    bindCanvasEvents(canvas)
    try {
      sceneCtrl?.replaceCanvas(canvas)
    } catch (err) {
      sceneCtrl = null
      webglAvailable = false
      contextLost = false
      mode3d = false
      window.toast?.('3D 视图恢复失败，已切回经典书脊')
      console.warn('3D 书脊重建 WebGL 画布失败', err)
      return false
    }
    contextLost = false
    layoutDirty = true
    cachedRect = null
    return true
  }

  async function ensureScene () {
    if (sceneCtrl) return sceneCtrl
    if (!webglAvailable) return null
    if (sceneLoading) return sceneLoading
    sceneLoading = import('./spine-3d-scene.js').then(({ createSpine3dScene }) => {
      if (!webglAvailable) return null
      sceneCtrl = createSpine3dScene({
        canvas,
        theme: currentTheme,
        getCoverUrl: (id) => window.solace?.getCoverUrl?.(id) ?? null,
        generateCoverImage,
        onTextureUpdated: () => { if (stageActive) wakeLoop() },
        onContextLost: () => {
          contextLost = true
          if (!isOccluded() && stageActive) {
            mode3d = false
            window.toast?.('3D 视图上下文已回收，可点「3D 视角」恢复')
          }
          syncVisibility()
        },
        onContextRestored: () => {
          contextLost = false
          layoutDirty = true
          syncVisibility()
        }
      })
      stage.style.background = presetForTheme(currentTheme).bg
      return sceneCtrl
    }).catch((err) => {
      webglAvailable = false
      console.warn('3D 书脊渲染模块加载失败', err)
      syncVisibility()
      return null
    }).finally(() => { sceneLoading = null })
    return sceneLoading
  }

  /* ---- 单/双指手势控制器 ---- */
  let longPressTargetId = null
  const gestures = createGestureController({
    getOrbitRadius: () => state.getElevatedId() ? state.getInspectOrbit().radius : state.getTargetOrbit().radius,
    onTap: (x, y, t) => {
      const hitId = hitTest(x, y)
      const res = state.handleTap(hitId, x, y, t)
      if (res.action === 'open') {
        openDocInApp(res.docId)
      } else if (res.action === 'elevate') {
        playSfx('chapter'); haptic(8)
        updateHud(); wakeLoop()
      } else if (res.action === 'lower') {
        updateHud(); wakeLoop()
      }
    },
    onLongPressStart: (x, y, onElevated) => {
      if (onElevated) {
        longPressTargetId = state.getElevatedId()
      } else {
        longPressTargetId = hitTest(x, y)
        if (longPressTargetId) state.setLongPress(longPressTargetId, true)
      }
      wakeLoop()
    },
    onLongPressCancel: () => {
      longPressTargetId = null
      state.setLongPress(null, false)
      wakeLoop()
    },
    onLongPressCommit: (x, y, onElevated) => {
      const targetId = onElevated ? state.getElevatedId() : (longPressTargetId || hitTest(x, y))
      longPressTargetId = null
      state.setLongPress(null, false)
      if (!targetId) return
      haptic(12, true); playSfx('chapter')
      if (onElevated) {
        openInfoFor(targetId)
      } else {
        openDocInApp(targetId)
      }
    },
    onQueueStart: (t) => {
      clearWheelTimer(false)
      state.startQueueDrag(t)
      updateHud(); wakeLoop()
    },
    onQueueMove: (dx, dy, t) => {
      if (state.moveQueueDrag(dx, dy, t)) { playSfx('dock'); haptic([4, 20, 3]) }
      wakeLoop()
    },
    onQueueEnd: (t, cancelled) => {
      state.endQueueDrag(t, cancelled, isReducedMotion())
      updateHud(); wakeLoop()
    },
    onColSwipeStart: () => {
      armColNotified = false
      state.startColSwipe()
      wakeLoop()
    },
    onColSwipeMove: (distance) => {
      const r = state.moveColSwipe(distance, isReducedMotion())
      if (r.armed && !armColNotified) { armColNotified = true; haptic(4) }
      else if (!r.armed) armColNotified = false
      if (r.hitBound) { playSfx('dock'); haptic([4, 20, 3]) }
      wakeLoop()
    },
    onColSwipeEnd: (distance, velocity, cancelled) => {
      armColNotified = false
      if (state.endColSwipe(distance, velocity, cancelled, isReducedMotion())) {
        playSfx('major'); haptic(8)
      }
      updateHud(); wakeLoop()
    },
    onBookSpinStart: () => {
      state.startBookSpin()
      wakeLoop()
    },
    onBookSpinMove: (dxStep, t) => {
      state.moveBookSpin(dxStep, t)
      updateResetBtn(); wakeLoop()
    },
    onBookSpinEnd: (cancelled, t) => {
      state.endBookSpin(cancelled, t, isReducedMotion())
      updateResetBtn(); wakeLoop()
    },
    onBookVerticalMove: ({ pullDismiss, pullOpen }) => {
      const r = state.updateVerticalPull({ pullDismiss, pullOpen })
      if (isReducedMotion()) {
        updateVerticalCssVars(0, 0, r.armedOpen)
      } else {
        updateVerticalCssVars(pullDismiss, pullOpen, r.armedOpen)
      }
      if (r.dismissArmedNow) haptic(6)
      if (r.openArmedNow) { playSfx('major'); haptic(12, true) }
      wakeLoop()
    },
    onBookVerticalEnd: ({ action }) => {
      const elevated = state.getElevatedId()
      state.endVerticalPull(action)
      updateVerticalCssVars(0, 0)
      if (action === 'open' && elevated) {
        openDocInApp(elevated)
        return
      }
      updateHud(); wakeLoop()
    },
    onOrbitStart: () => {
      state.startOrbit()
      wakeLoop()
    },
    onOrbitMove: (payload) => {
      state.moveOrbit(payload)
      updateResetBtn(); wakeLoop()
    },
    onOrbitEnd: (cancelled, t) => {
      state.endOrbit(cancelled, t, isReducedMotion())
      updateResetBtn(); wakeLoop()
    }
  })

  function onCanvasPointerDown (e) {
    if (!stageActive || isOccluded()) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    // 若搜索框正聚焦则收起软键盘，防键盘持续劫持方向键
    if (document.activeElement && document.activeElement !== canvas && /INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
      document.activeElement.blur?.()
    }
    e.preventDefault()
    try { canvas.setPointerCapture?.(e.pointerId) } catch { /* ignore */ }
    const braked = gestures.pointerCount() === 0 ? state.onPointerDownBrake() : false
    const elevated = !!state.getElevatedId()
    const onEl = elevated && gestures.pointerCount() === 0 &&
      (inInspectZone(e.clientX, e.clientY) || hitTest(e.clientX, e.clientY) === state.getElevatedId())
    gestures.down(e, {
      onElevated: onEl,
      allowLongPress: !braked,
      axes: screenAxesForOrbit(state.getOrbit())
    })
  }

  function onCanvasPointerMove (e) {
    if (!stageActive || !gestures.pointerCount()) return
    e.preventDefault()
    gestures.move(e)
  }

  const onPtrUp = (e) => { if (gestures.pointerCount()) gestures.up(e) }
  const onPtrCancel = (e) => { if (gestures.pointerCount()) gestures.cancel(e) }

  function clearWheelTimer (settle = false) {
    if (!wheelTimer) return
    clearTimeout(wheelTimer)
    wheelTimer = 0
    if (settle) state.settleWheel()
  }

  function onCanvasWheel (e) {
    if (!stageActive || isOccluded() || !state.getLayout().columns.length) return
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) {
      state.applyWheelZoom(e.deltaY)
      updateResetBtn()
    } else {
      state.applyWheelScroll(e.deltaX, e.deltaY, e.deltaMode, !!wheelTimer)
      clearTimeout(wheelTimer)
      wheelTimer = setTimeout(() => {
        wheelTimer = 0
        state.settleWheel()
        updateHud(); wakeLoop()
      }, 110)
    }
    wakeLoop()
  }

  function onCanvasKeyDown (e) {
    if (!stageActive || isOccluded() || e.altKey || e.ctrlKey || e.metaKey) return
    const elevated = state.getElevatedId()
    const model = state.deriveHudModel()
    switch (e.key) {
      case 'ArrowLeft':
        if (state.selectColumn(model.displayColIndex - 1, isReducedMotion())) { playSfx('major'); updateHud(); wakeLoop() }
        break
      case 'ArrowRight':
        if (state.selectColumn(model.displayColIndex + 1, isReducedMotion())) { playSfx('major'); updateHud(); wakeLoop() }
        break
      case 'ArrowUp':
        if (state.stepBook(-1)) { updateHud(); wakeLoop() }
        break
      case 'ArrowDown':
        if (state.stepBook(1)) { updateHud(); wakeLoop() }
        break
      case 'PageUp':
        if (state.stepBook(-5)) { updateHud(); wakeLoop() }
        break
      case 'PageDown':
        if (state.stepBook(5)) { updateHud(); wakeLoop() }
        break
      case 'Home':
        if (state.jumpToRow(0)) { updateHud(); wakeLoop() }
        break
      case 'End':
        if (model.col && state.jumpToRow(model.col.items.length - 1)) { updateHud(); wakeLoop() }
        break
      case 'Enter':
      case ' ':
        if (e.repeat) break
        if (elevated) openDocInApp(elevated)
        else if (model.targetItem && state.elevateBook(model.targetItem.id)) { playSfx('chapter'); haptic(8); updateHud(); wakeLoop() }
        break
      case 'f':
      case 'F':
        if (state.flipInspected(isReducedMotion())) { playSfx('tick'); updateResetBtn(); wakeLoop() }
        break
      case 'i':
      case 'I':
        openInfoFor(elevated || model.targetItem?.id)
        break
      case 'r':
      case 'R':
      case '0':
        if (state.resetCameraView(isReducedMotion())) { updateHud('视角已复位'); wakeLoop() }
        break
      default: return
    }
    e.preventDefault()
  }

  /* ---- 详情卡左右轻扫切邻书（保持检视打开） ---- */
  let cardSwipe = null
  inspectCardEl.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (e.target.closest('button')) return
    cardSwipe = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: e.timeStamp }
    try { inspectCardEl.setPointerCapture?.(e.pointerId) } catch { /* ignore */ }
  })
  inspectCardEl.addEventListener('pointerup', (e) => {
    if (!cardSwipe || cardSwipe.id !== e.pointerId) return
    const dx = e.clientX - cardSwipe.x0
    const dy = e.clientY - cardSwipe.y0
    const dt = Math.max(10, e.timeStamp - cardSwipe.t0)
    cardSwipe = null
    if (Math.abs(dx) < Math.abs(dy) * 1.2) return
    const vx = (dx / dt) * 1000
    if (Math.abs(dx) >= 36 || Math.abs(vx) > 320) {
      if (state.stepBook(dx < 0 ? 1 : -1)) {
        playSfx('chapter'); haptic(6)
        updateHud(); wakeLoop()
      }
    }
  })
  inspectCardEl.addEventListener('pointercancel', () => { cardSwipe = null })
  inspectCardEl.addEventListener('lostpointercapture', () => { cardSwipe = null })

  /* ---- 底部微型进度拖动条（长列单手直达 + 上移精细档） ---- */
  let scrubActive = false
  let scrubOrigin = null
  const scrubFromClient = (clientX, clientY) => {
    const col = state.deriveHudModel().col
    if (!col || col.items.length < 2) return
    const rect = scrubEl.getBoundingClientRect()
    if (!(rect.width > 0)) return
    const fine = scrubOrigin && scrubOrigin.y - clientY > 36
    let nextFloat
    if (fine) {
      const dxRatio = (clientX - scrubOrigin.x) / rect.width
      nextFloat = scrubOrigin.baseRow + dxRatio * (col.items.length - 1) * 0.25
    } else {
      const ratio = clamp((clientX - rect.left) / rect.width, 0, 1)
      nextFloat = ratio * (col.items.length - 1)
      if (scrubOrigin) { scrubOrigin.x = clientX; scrubOrigin.baseRow = nextFloat }
    }
    state.moveScrub(nextFloat)
    const idx = clamp(Math.round(nextFloat), 0, col.items.length - 1)
    idxEl.textContent = String(idx + 1).padStart(2, '0')
    focusTitleEl.textContent = col.items[idx]?.doc?.title || '未命名'
    updateScrubUi(col, idx, true)
    wakeLoop()
  }
  scrubEl.addEventListener('pointerdown', (e) => {
    if (!stageActive || isOccluded()) return
    e.preventDefault(); e.stopPropagation()
    try { scrubEl.setPointerCapture?.(e.pointerId) } catch { /* ignore */ }
    scrubActive = true
    scrubOrigin = { id: e.pointerId, x: e.clientX, y: e.clientY, baseRow: state.getFocus().current }
    state.beginScrub()
    scrubFromClient(e.clientX, e.clientY)
  })
  scrubEl.addEventListener('pointermove', (e) => {
    if (!scrubActive || !scrubOrigin || scrubOrigin.id !== e.pointerId) return
    e.preventDefault()
    scrubFromClient(e.clientX, e.clientY)
  })
  const endScrubPtr = () => {
    if (!scrubActive) return
    scrubActive = false
    scrubOrigin = null
    state.endScrub()
    updateHud(); wakeLoop()
  }
  scrubEl.addEventListener('pointerup', endScrubPtr)
  scrubEl.addEventListener('pointercancel', endScrubPtr)

  /* ---- 按钮事件 ---- */
  bindCanvasEvents(canvas)
  window.addEventListener('pointerup', onPtrUp)
  window.addEventListener('pointercancel', onPtrCancel)

  resetBtn.addEventListener('click', () => {
    state.resetCameraView(isReducedMotion())
    updateHud('视角已复位'); wakeLoop()
  })
  modeBtn.addEventListener('click', () => {
    mode3d = false
    writeModePref(false)
    syncVisibility()
  })
  restoreBtn.addEventListener('click', () => {
    mode3d = true
    writeModePref(true)
    if (contextLost && !recreateCanvasNode()) {
      syncVisibility()
      return
    }
    syncVisibility()
    if (stageActive) canvas.focus({ preventScroll: true })
  })
  focusBtn.addEventListener('click', () => {
    const it = state.deriveHudModel().item
    if (it) openDocInApp(it.id)
  })
  openBtn.addEventListener('click', () => openDocInApp(state.getElevatedId()))
  closeBtn.addEventListener('click', () => {
    if (state.lowerBook()) { updateHud(); wakeLoop(); canvas.focus({ preventScroll: true }) }
  })
  infoBtn.addEventListener('click', () => openInfoFor(state.getElevatedId()))
  navEl.addEventListener('click', (e) => {
    const button = e.target.closest('button')
    if (!button || isOccluded() || !stageActive) return
    const activeId = state.getElevatedId() || state.deriveHudModel().targetItem?.id
    if (button.dataset.step) {
      if (state.stepBook(Number(button.dataset.step))) { updateHud(); wakeLoop() }
    } else if (button.hasAttribute('data-inspect')) {
      if (activeId && state.elevateBook(activeId)) {
        playSfx('chapter'); haptic(8)
        updateHud(); wakeLoop()
        openBtn.focus({ preventScroll: true })
      }
    } else {
      openDocInApp(activeId)
    }
  })

  /* ---- 按需渲染循环 ---- */
  function isOccluded () {
    if (document.hidden) return true
    if (previewOverlay && !previewOverlay.hidden) return true
    if (document.querySelector('dialog[open]')) return true
    return false
  }

  function stopLoop () {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0 }
    lastFrameMs = 0
  }

  function pauseInteraction () {
    gestures.reset()
    cardSwipe = null
    endScrubPtr()
    clearWheelTimer(true)
    stopLoop()
  }

  function syncOcclusion () {
    if (isOccluded()) pauseInteraction()
    else syncVisibility()
  }

  function wakeLoop () {
    if (!stageActive || isOccluded() || !sceneCtrl || rafId) return
    lastFrameMs = performance.now()
    rafId = requestAnimationFrame(tick)
  }

  function tick (now) {
    rafId = 0
    if (!stageActive || isOccluded() || !sceneCtrl) return
    try {
      if (renderFrame(now)) rafId = requestAnimationFrame(tick)
    } catch (error) {
      webglAvailable = false
      window.toast?.('3D 书脊渲染异常，已切回经典书脊')
      syncVisibility()
      console.warn('3D 书脊绘制失败', error)
    }
  }

  function renderFrame (now, forceShadow = false) {
    const dt = clamp((now - lastFrameMs) / 1000, 0.001, 0.05)
    lastFrameMs = now
    const reduced = isReducedMotion()
    const step = state.stepFrame(dt, { reduced })

    for (const ev of step.events) {
      if (ev.type === 'tick') { playSfx('tick'); if (Math.abs(state.getFocus().velocity) < 6) haptic(3) }
      else if (ev.type === 'major') { playSfx('major'); haptic(5) }
      else if (ev.type === 'spinLock') { playSfx('tick'); haptic(5); updateResetBtn() }
      else if (ev.type === 'seated') {
        playSfx('dock'); haptic(5)
        sceneCtrl.releasePlaque(ev.docId)
      }
    }

    const model = state.deriveHudModel()
    if (!model.empty) {
      const nextIdx = String(model.displayRow + 1).padStart(2, '0')
      if (idxEl.textContent !== nextIdx) {
        idxEl.textContent = nextIdx
        focusTitleEl.textContent = model.item?.doc?.title || '未命名'
        const hp = model.item ? hitPageFor(model.item.doc, findDocCard(model.item.id)) : 0
        focusMetaEl.textContent = progressShortText(model.item, hp)
        updateScrubUi(model.col, model.displayRow, scrubActive)
      }
    }

    const hasPendingDetail = sceneCtrl.syncDetailWindow({
      layout: state.getLayout(),
      camTarget: state.getCamTarget(),
      currentId: model.item?.id || null,
      elevatedId: state.getElevatedId(),
      extractions: state.getExtractions(),
      focusVel: state.getFocus().velocity,
      getCatName: (it) => state.getCategoryName(it),
      waveState: state.getBookWaves(),
      forceImmediate: false
    })

    sceneCtrl.updateVisualsAndRender({
      layout: state.getLayout(),
      waveState: state.getBookWaves(),
      extractions: state.getExtractions(),
      changedWaves: step.changedWaves,
      camPose: step.camPose,
      camTarget: state.getCamTarget(),
      orbit: state.getOrbit(),
      inspectAmount: step.inspectAmount,
      inspectItem: step.inspectItem,
      spinVel: step.spinVel,
      shadowDirty: step.shadowDirty,
      forceShadow
    })
    return step.busy || hasPendingDetail
  }

  /* ---- 尺寸与可见性同步 ---- */
  function resizeStage () {
    if (!stageActive || !sceneCtrl) return
    const rect = stage.getBoundingClientRect()
    const w = Math.max(120, Math.round(rect.width || mainEl.clientWidth || window.innerWidth))
    const h = Math.max(120, Math.round(rect.height || mainEl.clientHeight || window.innerHeight))
    const flipped = stageW > 0 && stageH > 0 && ((w > h) !== (stageW > stageH))
    cachedRect = rect
    if (w === stageW && h === stageH) return
    if (flipped) gestures.reset()
    stageW = w
    stageH = h
    sceneCtrl.resize(w, h)
    refreshInspectionFrame()
    state.setViewport(w, h, inspectFrame)
    updateResetBtn()
    wakeLoop()
  }

  function setHostHidden (hidden) {
    // 绝不改写 #docGrid 的 class：gridObs 正监听 #docGrid，改写自身 class 会触发微任务死循环
    if (mainEl.classList.contains('spine-3d-on') !== hidden) {
      mainEl.classList.toggle('spine-3d-on', hidden)
    }
  }

  function rebuildIfNeeded () {
    if (!layoutDirty || !lastSpinePayload || !sceneCtrl) return false
    layoutDirty = false
    clearWheelTimer(false)
    state.applyLayout(lastSpinePayload, { nextTheme: currentTheme, reduced: isReducedMotion() })
    sceneCtrl.rebuildBooks(state.getLayout(), state.getBookWaves())
    const model = state.deriveHudModel()
    sceneCtrl.syncDetailWindow({
      layout: state.getLayout(),
      camTarget: state.getCamTarget(),
      currentId: model.item?.id || null,
      elevatedId: state.getElevatedId(),
      extractions: state.getExtractions(),
      focusVel: 0,
      getCatName: (it) => state.getCategoryName(it),
      waveState: state.getBookWaves(),
      forceImmediate: true
    })
    sceneCtrl.warmup?.()
    updateHud()
    wakeLoop()
    return true
  }

  function syncVisibility () {
    const inSpine = grid.classList.contains('spine-mode')
    const hasBooks = inSpine && !!lastSpinePayload && !!grid.querySelector('.doc-card')
    const can3d = hasBooks && mode3d && webglAvailable && !contextLost

    if (can3d) {
      if (isOccluded()) { pauseInteraction(); return }
      clearIdleDispose()
      if (!sceneCtrl) {
        ensureScene().then((ctrl) => { if (ctrl) syncVisibility() })
        return
      }
      const wasActive = stageActive
      stageActive = true
      setHostHidden(true)
      stage.hidden = false
      restoreBtn.hidden = true
      if (!wasActive) {
        stageW = stageH = 0
        resizeStage()
      }
      const rebuilt = rebuildIfNeeded()
      if (!wasActive && !rebuilt && !state.getElevatedId()) {
        state.triggerEntrance(isReducedMotion())
      }
      resizeStage()
      wakeLoop()
      return
    }

    const moveFocus = stage.contains(document.activeElement)
    stageActive = false
    pauseInteraction()
    setHostHidden(false)
    stage.hidden = true
    if (!hasBooks) {
      state.clearForEmpty()
      inspectEl.hidden = true
      stage.classList.remove('is-inspecting')
      layoutDirty = true
    }
    if (sceneCtrl) scheduleIdleDispose()
    // 即使发生过 contextLost 也保留「3D 视角」按钮允许一键重生恢复
    restoreBtn.hidden = !(hasBooks && webglAvailable)
    if (moveFocus && !restoreBtn.hidden) restoreBtn.focus({ preventScroll: true })
  }

  /* ---- 返回键与生命周期 ---- */
  window.__spine3dBack = function () {
    if (!stageActive || isOccluded()) return false
    if (state.lowerBook()) { updateHud('已放回书籍'); wakeLoop(); return true }
    if (state.isResettable()) {
      state.resetCameraView(isReducedMotion())
      updateHud('视角已复位'); wakeLoop()
      return true
    }
    return false
  }

  window.__spine3dState = () => ({
    active: stageActive,
    mode3d,
    webglAvailable,
    contextLost,
    rafRunning: !!rafId,
    theme: currentTheme,
    ...state.snapshot(),
    render: sceneCtrl?.stats?.() || null
  })

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !stageActive || isOccluded()) return
    // 让侧栏抽屉与顶栏溢出菜单优先消费 Escape
    if (document.querySelector('.sidebar.open') || document.querySelector('#topbarMore.open')) return
    if (window.__spine3dBack?.()) e.preventDefault()
  })

  const gridObs = new MutationObserver(() => syncVisibility())
  gridObs.observe(grid, { attributes: true, attributeFilter: ['class'], childList: true })

  const themeObs = new MutationObserver(() => {
    const t = getCurrentTheme()
    if (t === currentTheme) return
    currentTheme = t
    stage.style.background = presetForTheme(t).bg
    if (sceneCtrl) {
      const cats = lastSpinePayload?.categories || []
      state.updateLayoutColors(cats, t)
      sceneCtrl.applyTheme(t, state.getLayout())
      if (stageActive && !isOccluded()) renderFrame(performance.now(), true)
    } else {
      layoutDirty = true
    }
    updateHud()
  })
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

  const dialogChanged = (node) => node.nodeType === 1 &&
    (node.matches('dialog[open]') || node.querySelector('dialog[open]'))
  const occlusionObs = new MutationObserver((records) => {
    if (records.some(record => record.target === previewOverlay ||
      (record.type === 'attributes' && record.target.matches('dialog')) ||
      [...record.addedNodes, ...record.removedNodes].some(dialogChanged))) syncOcclusion()
  })
  occlusionObs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] })
  if (previewOverlay) occlusionObs.observe(previewOverlay, { attributes: true, attributeFilter: ['hidden'] })

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(resizeStage).observe(stage)
    new ResizeObserver(() => {
      if (state.getElevatedId() && !inspectEl.hidden) {
        refreshInspectionFrame()
        updateResetBtn()
        wakeLoop()
      }
    }).observe(inspectEl)
  }

  document.fonts?.addEventListener?.('loadingdone', () => {
    if (!sceneCtrl || !stageActive) return
    clearTimeout(fontRefreshTimer)
    fontRefreshTimer = setTimeout(() => {
      sceneCtrl?.refreshFonts(state.getLayout())
      wakeLoop()
    }, 120)
  })

  rmMq?.addEventListener?.('change', wakeLoop)
  window.addEventListener('resize', resizeStage)
  window.addEventListener('orientationchange', () => {
    gestures.reset()
    setTimeout(resizeStage, 120)
  })
  window.addEventListener('blur', pauseInteraction)
  window.addEventListener('focus', syncVisibility)
  document.addEventListener('visibilitychange', syncOcclusion)

  return (payload) => {
    lastSpinePayload = payload
    layoutDirty = true
    queueMicrotask(syncVisibility)
  }
}
