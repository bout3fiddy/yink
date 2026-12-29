import { useSyncExternalStore } from 'react'

let words = ''
const listeners = new Set<() => void>()

export function queue_words_set(next: string): void {
  if (next === words) return

  words = next
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const queue_words = (): string => words

export function use_queue_words(): string {
  return useSyncExternalStore(subscribe, queue_words, () => '')
}
