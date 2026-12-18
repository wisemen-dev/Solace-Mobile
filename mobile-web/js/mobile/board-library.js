// 空白画板库（F1）：顶栏 ⋯ 菜单首项注入「✎ 画板」，管理画板浏览、新建、重命名与永久删除。
import { askChoice, askConfirm, askText } from '../dialog.js'
import { esc, fmtRel } from '../util.js'
import { openBoardEditor } from './board-editor.js'
import {
  BG_PATTERNS, BG_PATTERN_LABELS, BG_PAPER_IDS, BG_PAPERS, BG_SPACINGS,
  DEFAULT_BG, normalizeBg, paperMeta, drawBackground
} from './sketch-bg.mjs'
import {
  dedupeBoardTitle, hasBoardTitleConflict, promptBoardRename
} from './board-title.mjs'
import { screenBoardSize } from './sketch-zoom.mjs'

const LAST_BG_KEY = 'solace.board.lastBg'
const ORIENT_MODES = ['screen', 'portrait', 'landscape']

let libDlg = null
let newDlg = null
let loadSeq = 0

function readLastPrefs () {
  try {
    const raw = JSON.parse(localStorage.getItem(LAST_BG_KEY) || '{}')
    return {
      bg: normalizeBg(raw.bg),
      orient: ORIENT_MODES.includes(raw.orient) ? raw.orient : 'screen'
    }
  } catch {
    return { bg: { ...DEFAULT_BG }, orient: 'screen' }
  }
}

function saveLastPrefs (bg, orient) {
  try { localStorage.setItem(LAST_BG_KEY, JSON.stringify({ bg, orient })) } catch { /* 忽略 */ }
}

function sizeForOrient (orient) {
  if (orient === 'landscape') return { w: 1414, h: 1000 }
  if (orient === 'portrait') return { w: 1000, h: 1414 }
  return screenBoardSize(window.innerWidth, window.innerHeight)
}

// 注入顶栏 ⋯ 菜单首项（零 sync-www 补丁）
let menuInjected = false
function injectMenuEntry () {
  if (menuInjected) return
  const menu = document.getElementById('topbarMoreMenu')
  if (!menu) return
  menuInjected = true
  const btn = document.createElement('button')
  btn.id = 'btnBoards'
  btn.className = 'btn-ghost'
  btn.setAttribute('role', 'menuitem')
  btn.title = '空白画板'
  btn.textContent = '✎ 画板'
  btn.addEventListener('click', () => openBoardLibrary())
  menu.insertBefore(btn, menu.firstElementChild || menu.firstChild || null)
}

function ensureLibDlg () {
  if (libDlg) return
  const wrap = document.createElement('div')
  wrap.innerHTML = `
    <dialog id="boardLibDialog" class="dialog board-lib-dialog">
      <header class="stats-head board-lib-head">
        <div class="board-lib-title-wrap">
          <h3>空白画板</h3>
          <span id="boardLibCount" class="board-lib-count"></span>
        </div>
        <button id="btnBoardNew" class="btn-primary">＋ 新建画板</button>
        <button id="btnBoardLibClose" class="btn-ghost" title="关闭" aria-label="关闭">✕</button>
      </header>
      <div id="boardLibBody" class="board-lib-body"></div>
    </dialog>`
  document.body.appendChild(wrap.firstElementChild)
  libDlg = document.getElementById('boardLibDialog')
  libDlg.querySelector('#btnBoardLibClose').addEventListener('click', () => libDlg.close())
  libDlg.querySelector('#btnBoardNew').addEventListener('click', () => openNewBoardDialog())
  libDlg.addEventListener('click', (e) => {
    if (e.target === libDlg) libDlg.close()
  })
}

async function refreshList () {
  if (!libDlg) return
  const seq = ++loadSeq
  const body = libDlg.querySelector('#boardLibBody')
  const countEl = libDlg.querySelector('#boardLibCount')
  let list = []
  try {
    list = await window.solace.listBoards()
  } catch (err) {
    if (seq !== loadSeq) return
    body.innerHTML = `<div class="board-empty">加载画板失败：${esc(err?.message || err)}</div>`
    return
  }
  if (seq !== loadSeq) return
  countEl.textContent = list.length ? `${list.length} 本` : ''
  if (!list.length) {
    body.innerHTML = `
      <div class="board-empty">
        <div class="board-empty-ico">✎</div>
        <div class="board-empty-title">还没有空白画板</div>
        <div class="board-empty-hint">可选空白、横线、方格、点阵与康奈尔笔记纸张，随时记录灵感或演算草稿。</div>
      </div>`
    return
  }

  const grid = document.createElement('div')
  grid.className = 'board-grid'
  list.forEach((b, idx) => {
    const meta = paperMeta(b.bg?.paper)
    const card = document.createElement('div')
    card.className = 'board-card'
    card.style.setProperty('--i', String(Math.min(idx, 12)))
    card.dataset.id = b.id
    const originHtml = b.origin
      ? `<div class="board-origin-chip" title="来自《${esc(b.origin.docTitle || '文档')}》第 ${b.origin.page} 页">📖 ${esc(b.origin.docTitle || '文档')} P.${b.origin.page}</div>`
      : ''
    card.innerHTML = `
      <div class="board-card-thumb pat-${esc(b.bg?.pattern || 'dot')}" style="background:${meta.fill};color:${meta.line}">
        ${originHtml}
        <button class="board-card-more" type="button" title="操作" aria-label="画板操作">⋯</button>
      </div>
      <div class="board-card-meta">
        <div class="board-card-title">${esc(b.title)}</div>
        <div class="board-card-sub">${b.pageCount || 1} 页 · ${esc(fmtRel(b.updatedAt))}</div>
      </div>`

    card.addEventListener('click', (e) => {
      if (e.target.closest('.board-card-more')) return
      openBoardEditor(b.id, { onClosed: () => { if (libDlg.open) refreshList() } })
    })
    card.querySelector('.board-card-more').addEventListener('click', (e) => {
      e.stopPropagation()
      openCardMenu(b)
    })
    grid.appendChild(card)

    // 异步挂缩略图（_capacitor_file_ 直读 URL，不过 JS 桥）
    window.solace.getBoardThumbUrl(b.id).then((url) => {
      if (!url || seq !== loadSeq || !card.isConnected) return
      const thumbBox = card.querySelector('.board-card-thumb')
      const img = document.createElement('img')
      img.className = 'board-thumb-img'
      img.alt = ''
      img.src = url + '?t=' + encodeURIComponent(b.updatedAt || '')
      img.onerror = () => img.remove()
      thumbBox.insertBefore(img, thumbBox.firstChild)
    }).catch(() => {})
  })
  body.innerHTML = ''
  body.appendChild(grid)
}

let cardMenuOpen = false
async function openCardMenu (b) {
  if (cardMenuOpen) return
  cardMenuOpen = true
  try {
    const act = await askChoice({
      title: b.title,
      text: `${b.pageCount || 1} 页 · ${BG_PATTERN_LABELS[b.bg?.pattern] || '点阵'}`,
      choices: [
        { label: '打开画板', value: 'open', primary: true },
        { label: '重命名', value: 'rename' },
        { label: '删除画板', value: 'delete' }
      ]
    })
    if (act === 'open') {
      openBoardEditor(b.id, { onClosed: () => { if (libDlg?.open) refreshList() } })
    } else if (act === 'rename') {
      const res = await promptBoardRename({
        currentTitle: b.title,
        excludeId: b.id,
        askText,
        askChoice,
        listBoards: () => window.solace.listBoards(),
        toast: window.toast
      })
      if (!res) return
      try {
        await window.solace.renameBoard(b.id, res.title)
        if (res.autoSuffixed) window.toast?.(`已重命名为《${res.title}》`)
        refreshList()
      } catch (err) {
        window.toast?.(`重命名失败：${err?.message || err}`)
      }
    } else if (act === 'delete') {
      const ok = await askConfirm({
        title: `删除画板《${b.title}》？`,
        text: '平板端永久删除，无回收站，删除后无法恢复。',
        okText: '永久删除'
      })
      if (!ok) return
      try {
        await window.solace.deleteBoard(b.id)
        window.toast?.('画板已删除')
        refreshList()
      } catch (err) {
        window.toast?.(`删除失败：${err?.message || err}`)
      }
    }
  } finally {
    cardMenuOpen = false
  }
}

function ensureNewDlg () {
  if (newDlg) return
  const wrap = document.createElement('div')
  wrap.innerHTML = `
    <dialog id="boardNewDialog" class="dialog board-new-dialog">
      <div class="stats-head">
        <h3>新建画板</h3>
        <button id="btnBoardNewClose" class="btn-ghost" title="关闭" aria-label="关闭">✕</button>
      </div>
      <div class="board-new-body">
        <div class="board-new-preview-wrap">
          <canvas id="boardNewPreview" class="board-new-preview"></canvas>
        </div>
        <div class="board-new-opts">
          <label class="field">
            <span>画板名称</span>
            <input id="boardNewTitle" class="field-input" type="text" maxlength="80" placeholder="未命名画板" />
            <div id="boardNewTitleHint" class="board-title-hint" hidden></div>
          </label>
          <div class="board-bg-sec">
            <div class="board-bg-lbl">纸张版式</div>
            <div id="boardNewOrient" class="board-bg-chips">
              <button type="button" class="board-chip" data-val="screen">铺满屏幕</button>
              <button type="button" class="board-chip" data-val="portrait">竖版 A4</button>
              <button type="button" class="board-chip" data-val="landscape">横版 A4</button>
            </div>
          </div>
          <div class="board-bg-sec">
            <div class="board-bg-lbl">纹样</div>
            <div id="boardNewPattern" class="board-bg-chips"></div>
          </div>
          <div class="board-bg-sec">
            <div class="board-bg-lbl">纸色</div>
            <div id="boardNewPaper" class="board-bg-papers"></div>
          </div>
          <div class="board-bg-sec">
            <div class="board-bg-lbl">间距</div>
            <div id="boardNewSpacing" class="board-bg-chips"></div>
          </div>
        </div>
      </div>
      <div class="dialog-foot">
        <button id="btnBoardNewCancel" class="btn-ghost">取消</button>
        <button id="btnBoardNewCreate" class="btn-primary">创建并书写</button>
      </div>
    </dialog>`
  document.body.appendChild(wrap.firstElementChild)
  newDlg = document.getElementById('boardNewDialog')

  const close = () => newDlg.close()
  newDlg.querySelector('#btnBoardNewClose').addEventListener('click', close)
  newDlg.querySelector('#btnBoardNewCancel').addEventListener('click', close)
  newDlg.addEventListener('click', (e) => { if (e.target === newDlg) close() })
}

function openNewBoardDialog () {
  ensureNewDlg()
  if (newDlg.open && newDlg.dataset?.leaving !== '1') return
  const state = readLastPrefs()
  const titleInput = newDlg.querySelector('#boardNewTitle')
  const hintEl = newDlg.querySelector('#boardNewTitleHint')
  titleInput.value = ''

  let existingBoards = []
  const updateTitleHint = () => {
    titleInput.placeholder = dedupeBoardTitle('', existingBoards)
    const typed = titleInput.value.trim()
    if (typed && hasBoardTitleConflict(typed, existingBoards)) {
      const nextName = dedupeBoardTitle(typed, existingBoards)
      hintEl.textContent = `已存在同名画板，创建时将自动命名为「${nextName}」`
      hintEl.hidden = false
    } else {
      hintEl.hidden = true
      hintEl.textContent = ''
    }
  }
  titleInput.oninput = updateTitleHint
  updateTitleHint()
  window.solace.listBoards().then((list) => {
    existingBoards = Array.isArray(list) ? list : []
    updateTitleHint()
  }).catch(() => {})

  const renderPreview = () => {
    const cv = newDlg.querySelector('#boardNewPreview')
    const size = sizeForOrient(state.orient)
    const ratio = size.w / Math.max(1, size.h)
    const cw = ratio >= 1 ? 212 : Math.max(110, Math.round(212 * ratio))
    const ch = ratio >= 1 ? Math.max(110, Math.round(212 / ratio)) : 212
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    cv.width = Math.round(cw * dpr)
    cv.height = Math.round(ch * dpr)
    cv.style.width = cw + 'px'
    cv.style.height = ch + 'px'
    drawBackground(cv.getContext('2d'), state.bg, size, cv.width / size.w)
  }

  const renderControls = () => {
    newDlg.querySelectorAll('#boardNewOrient .board-chip').forEach(b => {
      b.classList.toggle('on', b.dataset.val === state.orient)
      b.onclick = () => { state.orient = b.dataset.val; renderControls(); renderPreview() }
    })

    const patBox = newDlg.querySelector('#boardNewPattern')
    patBox.innerHTML = BG_PATTERNS.map(p =>
      `<button type="button" class="board-chip${p === state.bg.pattern ? ' on' : ''}" data-val="${p}">${BG_PATTERN_LABELS[p]}</button>`
    ).join('')
    patBox.querySelectorAll('button').forEach(b => {
      b.onclick = () => { state.bg.pattern = b.dataset.val; renderControls(); renderPreview() }
    })

    const papBox = newDlg.querySelector('#boardNewPaper')
    papBox.innerHTML = BG_PAPER_IDS.map(id =>
      `<button type="button" class="board-paper-btn${id === state.bg.paper ? ' on' : ''}" data-val="${id}" title="${BG_PAPERS[id].label}" style="background:${BG_PAPERS[id].fill}"></button>`
    ).join('')
    papBox.querySelectorAll('button').forEach(b => {
      b.onclick = () => { state.bg.paper = b.dataset.val; renderControls(); renderPreview() }
    })

    const spBox = newDlg.querySelector('#boardNewSpacing')
    spBox.innerHTML = BG_SPACINGS.map(s =>
      `<button type="button" class="board-chip${s === state.bg.spacing ? ' on' : ''}" data-val="${s}">${s === 18 ? '紧凑' : s === 24 ? '标准' : '宽松'}</button>`
    ).join('')
    spBox.querySelectorAll('button').forEach(b => {
      b.onclick = () => { state.bg.spacing = Number(b.dataset.val); renderControls(); renderPreview() }
    })
  }

  renderControls()
  renderPreview()

  const createBtn = newDlg.querySelector('#btnBoardNewCreate')
  let creating = false
  createBtn.disabled = false
  createBtn.onclick = async () => {
    if (creating) return
    creating = true
    createBtn.disabled = true
    const size = sizeForOrient(state.orient)
    const typed = titleInput.value.trim()
    saveLastPrefs(state.bg, state.orient)
    try {
      const created = await window.solace.createBoard({
        title: typed,
        bg: state.bg,
        size
      })
      if (typed && created.title !== typed) {
        window.toast?.(`已存在同名画板，已自动命名为《${created.title}》`)
      }
      newDlg.close()
      if (libDlg?.open) refreshList()
      openBoardEditor(created.id, { onClosed: () => { if (libDlg?.open) refreshList() } })
    } catch (err) {
      window.toast?.(`创建画板失败：${err?.message || err}`)
    } finally {
      creating = false
      createBtn.disabled = false
    }
  }

  newDlg.showModal()
}

export function openBoardLibrary () {
  ensureLibDlg()
  if (!libDlg.open || libDlg.dataset?.leaving === '1') libDlg.showModal()
  refreshList()
}

injectMenuEntry()
window.addEventListener('solace-boards-changed', () => {
  if (libDlg?.open) refreshList()
})
