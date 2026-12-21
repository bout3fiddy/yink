// Whether the fast jumper (jump_sheet.tsx) is open: one sheet at a time, opened by Command-K
// or the Jump button on Home and any board.

import { useSyncExternalStore } from 'react'

let open = false
const listeners = new Set<() => void>()

function publish(next: boolean): void {
  if (next === open) return

  open = next
  for (const listener of listeners) listener()
}

export function jump_open(): void {
  publish(true)
}

export function jump_close(): void {
  publish(false)
}

export function jump_toggle(): void {
  publish(!open)
}

export function jump_is_open(): boolean {
  return open
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function use_jump_open(): boolean {
  return useSyncExternalStore(subscribe, jump_is_open, jump_is_open)
}
