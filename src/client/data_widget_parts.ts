// What the canvas's live widgets share: a row's cells, what a row does when pressed, and the two
// ways a press reaches a widget.

import { useEffect, useRef, type MouseEvent, type PointerEvent, type RefObject } from 'react'
import type { Editor } from 'tldraw'
import type { SqlRow, SqlValue } from '../shared/data_feed'
import type { DataFeedStore } from './data_feed'

// A control that takes the whole press: the board under it does not pan.
export function keep_click(editor: Editor) {
  const handle = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === 'pen') return
    editor.markEventAsHandled(event)
  }
  return {
    'data-live-control': '',
    onPointerDown: handle,
    onPointerUp: handle,
    onDoubleClick: (event: MouseEvent) => event.stopPropagation(),
  }
}

export const str = (v: SqlValue | undefined): string =>
  v === null || v === undefined ? '' : String(v)
export const num = (v: SqlValue | undefined): number => {
  const value = typeof v === 'number' ? v : Number(v ?? 0)
  return Number.isFinite(value) ? value : 0
}

export function row_patch(row: SqlRow): Record<string, string> | undefined {
  const k = str(row.set_key)
  if (!k) return undefined
  const patch: Record<string, string> = { [k]: str(row.set_val) }
  const k2 = str(row.set_key_2)
  if (k2) patch[k2] = str(row.set_val_2)
  return patch
}

export const row_acts = (row: SqlRow): boolean => str(row.go_view) !== '' || str(row.set_key) !== ''

export function row_act(store: DataFeedStore, row: SqlRow): void {
  const patch = row_patch(row)
  const go_view = str(row.go_view)
  if (go_view) store.go(go_view, patch)
  else if (patch) store.patch(patch)
}

// A large mark leaves drags to the board, so a finger can still pan from it, and hears only the
// taps the board gives back (`finger_board.ts`). Where the board does not take the press, as with
// a tool held, the press comes here itself and is told from a drag by how far it went.
export const board_tap = 'yink-board-tap'
export type BoardTap = { readonly x: number; readonly y: number }

export function use_board_tap<T extends HTMLElement>(tapped: (at: BoardTap) => void): RefObject<T> {
  const ref = useRef<T>(null)
  const latest = useRef(tapped)
  latest.current = tapped
  useEffect(() => {
    const node = ref.current
    if (node === null) return
    const events = new AbortController()
    const { signal } = events
    node.setAttribute('data-board-tap', '')
    node.addEventListener(
      board_tap,
      (event) => {
        event.stopPropagation()
        latest.current((event as CustomEvent<BoardTap>).detail)
      },
      { signal },
    )
    node.addEventListener(
      'pointerdown',
      (down) => {
        if (down.pointerType === 'pen' || down.button !== 0) return
        if (down.target instanceof Element && down.target.closest('[data-live-control]')) return
        const lift = new AbortController()
        const both = { capture: true, signal: AbortSignal.any([signal, lift.signal]) }
        window.addEventListener('pointercancel', () => lift.abort(), both)
        window.addEventListener(
          'pointerup',
          (up) => {
            if (up.pointerId !== down.pointerId) return
            lift.abort()
            const far = Math.hypot(up.clientX - down.clientX, up.clientY - down.clientY)
            if (far < 6) latest.current({ x: up.clientX, y: up.clientY })
          },
          both,
        )
      },
      { signal },
    )
    return () => events.abort()
  }, [])
  return ref
}
