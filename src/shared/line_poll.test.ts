import { expect, test } from 'bun:test'

// Each end of a meeting numbers the frames it accepts. The HTTP adapter keeps
// the existing candidate list on the wire. Only new frames go to RTC.
type Place = { readonly candidate: string }
type LineFrame<T> = { readonly id: number; readonly value: T }
type LineFrames = {
  readonly size: number
  reserve<T extends Place>(batch: readonly T[]): readonly LineFrame<T>[] | null
}

test('one meeting assigns frame ids at admission, before any RTC work', async () => {
  // Load at the test boundary so the production paths can run before the module exists.
  const module_path = './line_poll'
  const { LineFrames }: { LineFrames: new (limit: number) => LineFrames } =
    await import(module_path)
  const line = new LineFrames(3)
  const a = { candidate: 'a', sdpMid: '0' }
  const b = { candidate: 'b', sdpMid: '0' }
  const c = { candidate: 'c', sdpMid: '0' }
  expect(line.reserve([a])).toEqual([{ id: 1, value: a }])
  expect(line.reserve([{ ...a }, b])).toEqual([{ id: 2, value: b }])
  expect(line.reserve([c, { candidate: 'd' }])).toBeNull()
  expect(line.size).toBe(2)
  expect(line.reserve([c])).toEqual([{ id: 3, value: c }])
  expect(line.reserve([{ ...a }, { ...b }])).toEqual([])
  expect(line.reserve([a])).toEqual([])
  expect(line.reserve([])).toEqual([])
  expect(line.size).toBe(3)
  expect(new LineFrames(3).reserve([a])).toEqual([{ id: 1, value: a }])
})

test('duplicates within one batch count once and a zero limit admits nothing', async () => {
  const { LineFrames, LinePoll } = await import('./line_poll')
  const line = new LineFrames(2)
  const a = { candidate: 'a', sdpMid: '0' }
  const b = { candidate: 'b', sdpMid: '0' }
  expect(line.reserve([a, { ...a }, b])).toEqual([{ id: 1, value: a }, { id: 2, value: b }])
  expect(line.size).toBe(2)

  const empty = new LineFrames(0)
  expect(empty.reserve([])).toEqual([])
  expect(empty.reserve([a])).toBeNull()

  const poll = new LinePoll(1, 1200)
  const found = ['offer', 'late-1']
  expect(poll.wait_ms).toBe(1200)
  const first = poll.snapshot(found)
  expect(first).toEqual({ batch: ['late-1'], from: 0, end: 2 })
  poll.miss()
  expect(poll.wait_ms).toBe(2400)
  poll.miss()
  expect(poll.wait_ms).toBe(4800)
  poll.miss()
  expect(poll.wait_ms).toBe(4800)
  found.push('late-2')
  expect(poll.snapshot(found)).toEqual({ batch: ['late-1', 'late-2'], from: 0, end: 3 })
  poll.answer(first.end, 2)
  expect(poll.wait_ms).toBe(1200)
  expect(poll.snapshot(found)).toEqual({ batch: ['late-2'], from: 2, end: 3 })
})
