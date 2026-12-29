import { expect, test } from 'bun:test'
import {
  redo_next,
  timeline_arrived,
  timeline_create,
  timeline_ended,
  timeline_reverted,
  undo_next,
  type Counts,
  type NativeTimeline,
} from './native_timeline'

function arrive(timeline: NativeTimeline, sequence: number, counts: Counts): NativeTimeline {
  return timeline_arrived(timeline, { sequence, reverts: null }, null, counts).timeline
}

test('a step placed in history never lies below its floor', () => {
  const arrived = arrive(timeline_create(0), 1, { undos: 8, redos: 2 })
  expect(arrived.redo_floor).toBe(2)

  const undone = timeline_reverted(arrived, 'undo', 1, 2, { undos: 8, redos: 1 })
  expect(undone.redos.at(-1)).toEqual({ sequence: 2, at: 2 })
  expect(redo_next(undone, 1)).toBe('agent')

  const elsewhere = timeline_arrived(
    arrived,
    { sequence: 2, reverts: 1 },
    null,
    { undos: 8, redos: 1 },
  )
  expect(elsewhere.timeline.redos.at(-1)).toEqual({ sequence: 2, at: 2 })
  expect(redo_next(elsewhere.timeline, 1)).toBe('agent')

  const ended = timeline_ended(arrived, 'undo', { undos: 5, redos: 0 })
  const placed = arrive(ended, 2, { undos: 3, redos: 0 })
  expect(placed.undos.at(-1)).toEqual({ sequence: 2, at: 5 })
  expect(undo_next(placed, 3)).toBe('agent')

  const closed = timeline_ended(undone, 'undo', { undos: 5, redos: 1 })
  const redone = timeline_reverted(closed, 'redo', 2, 3, { undos: 3, redos: 1 })
  expect(redone.undos.at(-1)).toEqual({ sequence: 3, at: 5 })
  expect(undo_next(redone, 3)).toBe('agent')

  let full = timeline_create(0)

  for (let sequence = 1; sequence <= 8; sequence += 1) {
    full = arrive(full, sequence, { undos: sequence + 1, redos: 0 })
  }

  const overflowed = arrive(full, 9, { undos: 0, redos: 0 })
  expect(overflowed.undo_floor).toBe(2)
  expect(overflowed.undos.at(-1)).toEqual({ sequence: 9, at: 2 })
  expect(undo_next(overflowed, 0)).toBe('agent')

  let uneven = arrive(timeline_create(0), 1, { undos: 5, redos: 0 })

  for (let sequence = 2; sequence <= 8; sequence += 1) {
    uneven = arrive(uneven, sequence, { undos: 4, redos: 0 })
  }

  const risen = arrive(uneven, 9, { undos: 5, redos: 0 })
  expect(risen.undos.every((step) => step.at >= risen.undo_floor)).toBe(true)
  const lifted = arrive(risen, 10, { undos: 5, redos: 0 })
  expect(lifted.undo_floor).toBe(4)
  expect(lifted.undos.at(-1)).toEqual({ sequence: 10, at: 5 })
  const once = timeline_reverted(lifted, 'undo', 10, 11, { undos: 5, redos: 0 })
  const twice = timeline_reverted(once, 'undo', 9, 12, { undos: 5, redos: 1 })
  expect(undo_next(twice, 5)).toBe('person')
})
