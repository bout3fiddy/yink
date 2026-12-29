import { useSyncExternalStore } from 'react'
import { held_chat } from './held_fetch'

export type ChatPin = {
  readonly board: string
  readonly title: string
  readonly on_own?: boolean
}

let pinned: ChatPin | null = null
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

export function chat_pin_get(): ChatPin | null {
  return pinned
}

export function chat_pin_set(board: string, title: string, on_own = false): void {
  if (
    pinned !== null &&
    pinned.board === board &&
    pinned.title === title &&
    Boolean(pinned.on_own) === on_own
  ) {
    return
  }
  pinned = { board, title, ...(on_own && { on_own: true }) }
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
