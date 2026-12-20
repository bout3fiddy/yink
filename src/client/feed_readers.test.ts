// Feeds read only while a page shows them and is in sight: joining while hidden waits for the
// page to become visible before waking, and leaving stops listening.

import { expect, test } from 'bun:test'
import { feed_readers } from './feed_readers'

function with_document(
  initial: 'visible' | 'hidden',
  run: (doc: EventTarget & { visibilityState: string }) => void,
): void {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const doc = Object.assign(new EventTarget(), { visibilityState: initial })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc })
  try {
    run(doc)
  } finally {
    if (prior) Object.defineProperty(globalThis, 'document', prior)
    else Reflect.deleteProperty(globalThis, 'document')
  }
}

test('a feed joining while hidden waits until the page becomes visible to wake', () => {
  with_document('hidden', (doc) => {
    let wakes = 0
    let rests = 0
    let hides = 0
    const feed = feed_readers({
      wake: () => { wakes += 1 },
      rest: () => { rests += 1 },
      hidden: () => { hides += 1 },
    })
    const leave_a = feed.join()
    const leave_b = feed.join()
    expect(feed.count()).toBe(2)
    expect([wakes, rests, hides]).toEqual([0, 0, 0])

    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    expect([wakes, rests, hides]).toEqual([1, 0, 0])

    doc.visibilityState = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    expect([wakes, rests, hides]).toEqual([1, 0, 1])

    leave_a()
    expect([feed.count(), rests]).toEqual([1, 0])
    leave_b()
    expect([feed.count(), rests]).toEqual([0, 1])

    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(wakes).toBe(1)
  })
})

test('a visible join wakes at once and a hidden leave never wakes later', () => {
  with_document('visible', (doc) => {
    let wakes = 0
    let rests = 0
    const feed = feed_readers({
      wake: () => { wakes += 1 },
      rest: () => { rests += 1 },
    })
    const leave = feed.join()
    expect([wakes, rests]).toEqual([1, 0])
    leave()
    expect([wakes, rests]).toEqual([1, 1])

    doc.visibilityState = 'hidden'
    const leave_hidden = feed.join()
    expect(wakes).toBe(1)
    leave_hidden()
    expect(rests).toBe(2)
    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(wakes).toBe(1)
  })
})
