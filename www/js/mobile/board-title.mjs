// 画板标题规范化、重名冲突检测与自动编号后缀纯函数内核（零 DOM，供数据层与 UI 共用）。

export const BOARD_TITLE_MAX = 80
export const DEFAULT_BOARD_TITLE = '未命名画板'

export function normalizeBoardTitle (title) {
  const t = String(title ?? '').trim().slice(0, BOARD_TITLE_MAX)
  return t || DEFAULT_BOARD_TITLE
}

export function hasBoardTitleConflict (title, boards, excludeId = null) {
  const target = normalizeBoardTitle(title).toLowerCase()
  const list = Array.isArray(boards) ? boards : []
  for (const b of list) {
    if (!b || b.id === excludeId) continue
    if (normalizeBoardTitle(b.title).toLowerCase() === target) return true
  }
  return false
}

export function dedupeBoardTitle (title, boards, excludeId = null) {
  const desired = normalizeBoardTitle(title)
  if (!hasBoardTitleConflict(desired, boards, excludeId)) return desired
  const stripped = desired.replace(/\s*\(\d+\)$/, '').trim()
  const base = stripped || desired
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`
    const headMax = Math.max(1, BOARD_TITLE_MAX - suffix.length)
    const cand = base.slice(0, headMax).trimEnd() + suffix
    if (!hasBoardTitleConflict(cand, boards, excludeId)) return cand
  }
}

export async function promptBoardRename ({ currentTitle, excludeId, askText, askChoice, listBoards, toast }) {
  let draft = String(currentTitle || '')
  for (;;) {
    const next = await askText('重命名画板', draft)
    if (next === null) return null
    const trimmed = next.trim().slice(0, BOARD_TITLE_MAX)
    if (!trimmed) {
      toast?.('名称不能为空')
      return null
    }
    if (trimmed === String(currentTitle || '').trim()) return null
    const list = await listBoards().catch(() => [])
    if (!hasBoardTitleConflict(trimmed, list, excludeId)) {
      return { title: trimmed, autoSuffixed: false }
    }
    const suggested = dedupeBoardTitle(trimmed, list, excludeId)
    const choice = await askChoice({
      title: `已存在同名画板「${trimmed}」`,
      text: '画板名称不能重复，可使用自动编号或重新输入。',
      choices: [
        { label: `使用「${suggested}」`, value: 'suffix', primary: true },
        { label: '重新输入', value: 'retry' },
        { label: '取消', value: 'cancel' }
      ]
    })
    if (choice === 'suffix') return { title: suggested, autoSuffixed: true }
    if (choice === 'retry') {
      draft = trimmed
      continue
    }
    return null
  }
}
