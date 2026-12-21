// Pinned chat board (chat_pin.ts): while the chat drawer stays open, navigating to another board
// keeps the open chat on the side so the person can look at any board or page without losing the
// conversation. Closing the chat, switching explicitly, or opening another chat clears the pin.

import { useSyncExternalStore } from 'react'
import { held_chat } from './held_fetch'

export type ChatPin = { readonly board: string; readonly title: string }

let pinned: ChatPin | null = null
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

export function chat_pin_get(): ChatPin | null {
  return pinned
}

export function chat_pin_set(board: string, title: string): void {
  if (pinned !== null && pinned.board === board && pinned.title === title) return
  pinned = { board, title }
  held_chat(board)
  notify()
}

export function chat_pin_clear(): void {
  if (pinned === null) return
  pinned = null
  held_chat(null)
  notify()
}

export function use_chat_pin(): ChatPin | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    chat_pin_get,
    () => null,
  )
}
