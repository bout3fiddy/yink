// One direct meeting's candidate exchange (formal/Roads.tla). Each end numbers
// the frames it accepts at admission, before RTC work, so retried or replayed
// batches count each candidate once and send only new ones to RTC. The page
// tracks its sent snapshot, return cursor, and retry backoff across misses.

import { assert } from './assert'

export const candidates_max = 32
export const poll_backoff_max = 4

export type Place = { readonly candidate: string }
export type LineFrame<T> = { readonly id: number; readonly value: T }
export type PollSnapshot<T> = {
  readonly batch: readonly T[]
  readonly from: number
  readonly end: number
}

export class LineFrames {
  private readonly seen = new Map<string, number>()

  constructor(private readonly limit: number) {
    assert(Number.isInteger(limit) && limit >= 0, 'a meeting frame bound is whole')
    assert(Number.isSafeInteger(limit), 'a meeting frame bound is finite')
  }

  get size(): number {
    assert(this.seen.size <= this.limit, 'reserved frames stay within the bound')
    return this.seen.size
  }

  reserve<T extends Place>(batch: readonly T[]): readonly LineFrame<T>[] | null {
    assert(Array.isArray(batch), 'a poll batch is a list')
    const fresh: T[] = []
    const pending = new Set<string>()
    for (const one of batch) {
      assert(typeof one.candidate === 'string', 'a frame names its candidate')
      if (this.seen.has(one.candidate) || pending.has(one.candidate)) continue
      if (this.seen.size + fresh.length >= this.limit) return null
      pending.add(one.candidate)
      fresh.push(one)
    }
    const assigned: LineFrame<T>[] = []
    for (const value of fresh) {
      const id = this.seen.size + 1
      this.seen.set(value.candidate, id)
      assigned.push({ id, value })
    }
    assert(this.seen.size <= this.limit, 'reserved frames stay within the bound')
    assert(assigned.length === fresh.length, 'each fresh frame gets an id')
    return assigned
  }
}

export class LinePoll {
  private heard = 0
  private delay = 1

  constructor(
    private acknowledged: number,
    private readonly interval_ms: number,
  ) {
    assert(Number.isInteger(acknowledged) && acknowledged >= 0, 'what was told is counted')
    assert(Number.isFinite(interval_ms) && interval_ms > 0, 'a poll interval is positive')
  }

  get wait_ms(): number {
    assert(this.delay >= 1 && this.delay <= poll_backoff_max, 'poll backoff stays bounded')
    return this.interval_ms * this.delay
  }

  snapshot<T>(found: readonly T[]): PollSnapshot<T> {
    assert(Array.isArray(found), 'found places are a list')
    assert(this.acknowledged <= found.length, 'what was told was found')
    const end = found.length
    return { batch: found.slice(this.acknowledged, end), from: this.heard, end }
  }

  miss(): void {
    assert(this.delay >= 1 && this.delay <= poll_backoff_max, 'poll backoff starts within bounds')
    this.delay = this.delay < poll_backoff_max ? this.delay * 2 : poll_backoff_max
    assert(this.delay >= 2 && this.delay <= poll_backoff_max, 'a miss backs off within bounds')
  }

  answer(end: number, count: number): void {
    assert(Number.isInteger(end) && end >= this.acknowledged, 'only what was sent is acknowledged')
    assert(Number.isInteger(count) && count >= 0, 'what was heard is counted')
    this.acknowledged = end
    this.heard += count
    this.delay = 1
  }
}
