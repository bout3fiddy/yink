import { assert } from '../shared/assert'

export const bell_watchers_max = 128

export class ChangeBell {
  private readonly watchers = new Set<() => void>()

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
