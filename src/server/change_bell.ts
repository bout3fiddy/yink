// Rung when something a list shows may have changed: the boards, who is on them, what they
// answered, the workflows. A page's held read of a list (http_news.ts) waits for it and then
// reads the list again, so a ring too many costs one read and a ring too few a few seconds.

import { assert } from '../shared/assert'

// Two lists a page, for as many pages as a computer ever has open at once.
export const bell_watchers_max = 128

export class ChangeBell {
  private readonly watchers = new Set<() => void>()

  // Told once, at the next ring, and let go. Null when as many wait as may.
  watch(wake: () => void): (() => void) | null {
    assert(typeof wake === 'function', 'a watcher is a callback')
    if (this.watchers.size >= bell_watchers_max) return null

    this.watchers.add(wake)
    assert(this.watchers.size <= bell_watchers_max, 'watchers are bounded')
    return () => void this.watchers.delete(wake)
  }

  ring(): void {
    assert(this.watchers.size <= bell_watchers_max, 'watchers are bounded')
    const told = [...this.watchers]
    this.watchers.clear()
    assert(this.waiting === 0, 'each watcher is told once')

    for (const wake of told) wake()

    assert(this.watchers.size <= bell_watchers_max, 'a watcher told may wait again')
  }

  get waiting(): number {
    return this.watchers.size
  }
}
