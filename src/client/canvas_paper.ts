import { useSyncExternalStore } from 'react'
import type { Editor } from 'tldraw'

export type CanvasPaper = 'squared' | 'plain'

export const paper_words: Readonly<Record<CanvasPaper, string>> = {
  squared: 'Squared',
  plain: 'Plain',
}

const paper_key = 'tldraw-sync.canvas-paper'
const listeners = new Set<() => void>()

let unkept: CanvasPaper | null = null

export function canvas_paper(): CanvasPaper {
  if (unkept !== null) return unkept

  try {
    return localStorage.getItem(paper_key) === 'plain' ? 'plain' : 'squared'
  } catch {
    return 'squared'
  }
}

export function canvas_paper_choose(paper: CanvasPaper): void {
  try {
    localStorage.setItem(paper_key, paper)
    unkept = null
  } catch {
    unkept = paper
  }

  for (const listener of [...listeners]) listener()
}

function canvas_paper_watch(listener: () => void): () => void {
  listeners.add(listener)
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

export const use_canvas_paper = () => useSyncExternalStore(canvas_paper_watch, canvas_paper)

export function canvas_paper_install(editor: Editor): () => void {
  const lay = () => {
    editor.updateInstanceState({ isGridMode: canvas_paper() === 'squared' })
  }
  lay()
  return canvas_paper_watch(lay)
}
