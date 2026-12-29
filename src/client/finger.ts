import type { Editor } from 'tldraw'

const pencil_key = 'tldraw-sync.pencil'
const told_key = 'tldraw-sync.finger-told'

export const finger_told = 'Draw with one finger. Two fingers move the board.'

export const touch_screen = () => navigator.maxTouchPoints > 0

function kept(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null
  } catch {
    return false
  }
}

function keep(key: string): void {
  try {
    localStorage.setItem(key, 'yes')
  } catch {
  }
}

export const pencil_seen = () => kept(pencil_key)

function finger_route(editor: Editor): 'pencil' | 'mouse' | 'board' | 'tool' | 'other' {
  if (!touch_screen()) return 'mouse'
  if (editor.getInstanceState().isPenMode) return 'pencil'
  const tool = editor.getCurrentToolId()
  if (tool === 'select') return 'board'
  if (tool === 'draw' || tool === 'eraser' || tool === 'lasso') return 'tool'
  return 'other'
}

export function finger_is_pen(editor: Editor): boolean {
  const route = finger_route(editor)
  return route !== 'pencil' && route !== 'mouse'
}

export const finger_uses_board = (editor: Editor) => finger_route(editor) === 'board'
export const finger_holds_tool = (editor: Editor) => finger_route(editor) === 'tool'

export function contact_for_drawings(editor: Editor, type: string): boolean {
  if (editor.getCurrentToolId() === 'hand') return true

  if (type === 'pen') return false
  if (type === 'mouse' && editor.getCurrentToolId() === 'select') return true

  return editor.getInstanceState().isPenMode || (type === 'touch' && finger_uses_board(editor))
}

export function pencil_watch_install(editor: Editor, notice_show: ((text: string) => void) | null) {
  const down = (event: PointerEvent) => {
    if (!touch_screen()) return

    if (event.pointerType === 'pen') return pencil_met(editor)
    if (notice_show === null) return

    if (event.pointerType !== 'touch' || !finger_holds_tool(editor) || kept(told_key)) return

    const canvas = event.target instanceof Element && event.target.closest('.tl-canvas')

    if (!canvas || !editor.getContainer().contains(canvas)) return

    keep(told_key)
    notice_show(finger_told)
  }

  window.addEventListener('pointerdown', down, true)
  return () => window.removeEventListener('pointerdown', down, true)
}

function pencil_met(editor: Editor) {
  keep(pencil_key)

  if (editor.getInstanceState().isPenMode) return

  editor.updateInstanceState({ isPenMode: true })
  editor.interrupt()
}
