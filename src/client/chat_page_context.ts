// Per-board toggle for whether outgoing chat messages attach the current canvas page as
// optional context. Chats belong to the board, so ignoring the page lets Nanda talk
// board-wide without tying the message to whichever page happens to be in front.

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Editor } from 'tldraw'
import { page_name_clean } from '../shared/page_name'

const ignored_boards = new Set<string>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

export function page_context_ignored(session: string): boolean {
  return ignored_boards.has(session)
}

export function page_context_toggle(session: string): void {
  if (ignored_boards.has(session)) ignored_boards.delete(session)
  else ignored_boards.add(session)
  notify()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function use_page_context_ignored(session: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => page_context_ignored(session),
    () => page_context_ignored(session),
  )
}

function editor_page_name(editor: Editor | null): string | null {
  if (editor === null) return null

  const page = editor.getCurrentPage()
  const cleaned = page_name_clean(page?.name ?? '') ?? ''
  return cleaned === '' ? 'Page 1' : cleaned
}

export function use_current_page_name(editor: Editor | null): string | null {
  const [name, name_set] = useState<string | null>(() => editor_page_name(editor))

  useEffect(() => {
    name_set(editor_page_name(editor))
    if (editor === null) return

    return editor.store.listen(
      () => {
        const next = editor_page_name(editor)
        name_set((prev) => (prev === next ? prev : next))
      },
      { scope: 'all' },
    )
  }, [editor])

  return name
}
