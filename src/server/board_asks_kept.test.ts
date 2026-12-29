// A board keeps the person's asks past its last 64 requests, so Home counts weeks past them.

import { expect, test } from 'bun:test'
import { ask_title, asks_kept_max, type AskKept } from '../shared/board_asks'
import { events_count_max } from '../shared/whiteboard'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { asks_kept_add, asks_kept_read, asks_kept_write } from './board_asks_kept'
import { BoardEvents } from './board_events'
import { envelope_encode, StorageError } from './storage'

const hash = 'f'.repeat(16)
const id = (n: number) => n.toString(16).padStart(36, '0')
const request = (n: number) => ({
  request_id: `00000000-${n.toString(16).padStart(4, '0')}-7000-8000-000000000000`,
  text: `Ask number ${n} please`,
})

function answered(events: BoardEvents, n: number): void {
  const now_ms = 1000 + n
  expect(events.queue('sketch_notify', hash, now_ms, id(n), request(n))).toMatchObject({
    id: id(n),
  })
  events.poll()
  events.ack(id(n), 'received')
  events.ack(id(n), 'updated', `Title: Answer ${n}\n\nDone.`, { revision: 0, now_ms })
}

test('an ask is kept when the board lets its request go, by its title, and read back', () => {
  const disk = new SimulatedDisk()
  const events = BoardEvents.open(disk)
  const count = events_count_max + 6

  for (let n = 0; n < events_count_max; n++) answered(events, n)

  expect(disk.read('asks.state')).toBeNull()

  for (let n = events_count_max; n < count; n++) answered(events, n)

  expect(events.chat().events.some((event) => event.id === id(0))).toBe(false)
  const kept = events.asks_kept()
  expect(kept.map((one) => one.id)).toEqual([5, 4, 3, 2, 1, 0].map(id))
  expect(kept[0]).toMatchObject({ title: 'Answer 5', closed: false, checked_at_ms: null })
  expect(BoardEvents.open(disk).asks_kept()).toEqual(kept)
  expect(asks_kept_read(disk)).toEqual(kept)
})

test('a tick reaches an ask the board has let go of, and lasts', () => {
  const disk = new SimulatedDisk()
  const events = BoardEvents.open(disk)

  for (let n = 0; n < events_count_max + 1; n++) answered(events, n)

  expect(events.check(id(0), true, 5000)).toMatchObject({ id: id(0), checked_at_ms: 5000 })
  expect(events.check(id(0), true, 6000)).toMatchObject({ checked_at_ms: 5000 })
  expect(events.check('f'.repeat(36), true, 6000)).toBe('missing')
  const reopened = BoardEvents.open(disk)
  expect(reopened.asks_kept().find((one) => one.id === id(0))?.checked_at_ms).toBe(5000)
  expect(reopened.check(id(0), false, 7000)).toMatchObject({ checked_at_ms: null })
})

test('a damaged asks file is left as it is, and the board goes on without it', () => {
  const disk = new SimulatedDisk()
  const payload = new TextEncoder().encode(JSON.stringify({ asks: [{ id: 'not an ask' }] }))
  const damaged = envelope_encode({ kind: 'asks', label: '-', payload })
  disk.write_atomic('asks.state', damaged)
  expect(() => asks_kept_read(disk)).toThrow(StorageError)
  const events = BoardEvents.open(disk)

  for (let n = 0; n <= events_count_max; n++) answered(events, n)

  expect(events.asks_kept()).toEqual([])
  expect(events.check(id(0), true, 5000)).toBe('missing')
  expect(disk.read('asks.state')).toEqual(damaged)

  disk.write_atomic('asks.state', new TextEncoder().encode('tldraw-sync 1 asks - 3 x\nabc'))
  expect(() => asks_kept_read(disk)).toThrow('Damaged asks file.')
})

test('a board keeps its newest asks, each once', () => {
  const disk = new SimulatedDisk()
  const events = BoardEvents.open(disk)
  answered(events, 5000)
  const [event] = events.chat().events
  const [newest] = asks_kept_add([], event!) as [AskKept]
  const full = Array.from({ length: asks_kept_max }, (_, n) => ({
    ...newest,
    id: `00000000-0000-7000-9000-${n.toString(16).padStart(12, '0')}`,
    at_ms: n,
  }))
  const next = asks_kept_add(full, event!)
  expect(next).toHaveLength(asks_kept_max)
  expect(next[0]!.id).toBe(id(5000))
  expect(next.some((one) => one.at_ms === 0)).toBe(false)
  expect(asks_kept_add(next, event!)).toEqual(next)
})

test('Stop settles only the echoed members of the turn, including across restart', () => {
  const disk = new SimulatedDisk()
  const events = BoardEvents.open(disk)
  for (const n of [1, 2, 3]) events.queue('sketch_notify', hash, 1000, id(n), request(n))
  events.poll()
  for (const n of [1, 2, 3]) events.ack(id(n), 'received')
  const turn = { id: id(1), part: 'active' } as const
  const working = { turn, now_ms: 1100, revision: 1 }
  for (const n of [2, 1]) {
    expect(events.ack(id(n), 'working', undefined, working)).toMatchObject({ turn })
  }
  expect(events.ack(id(2), 'working', undefined, {
    ...working, turn: { id: id(3), part: 'active' },
  })).toBe('transition')
  const reopened = BoardEvents.open(disk)
  reopened.stop(id(2), 1200)
  const after = BoardEvents.open(disk).chat().events
  expect(after.map(one => one.stopped)).toEqual([true, true, undefined])
  expect(after[2]?.state).toBe('received')
})

test('two acknowledgements racing on different requests cannot both own the answer', () => {
  const events = BoardEvents.open(new SimulatedDisk())
  for (const n of [1, 2]) events.queue('sketch_notify', hash, 1000, id(n), request(n))
  events.poll()
  for (const n of [1, 2]) events.ack(id(n), 'received')
  const turn = { id: id(1), part: 'answer' } as const
  const stamp = { turn, now_ms: 1100, revision: 1 }
  expect(events.ack(id(2), 'updated', 'Answer', stamp)).toMatchObject({ turn })
  expect(events.ack(id(1), 'updated', 'Other answer', stamp)).toBe('transition')
  expect(events.ack(id(1), 'updated', 'Followed', {
    ...stamp, turn: { ...turn, part: 'carried' },
  })).toMatchObject({ turn: { ...turn, part: 'carried' } })
})

test('a full history fits with turns, four-byte titles, escaped names and check times', () => {
  const disk = new SimulatedDisk()
  const kept = Array.from({ length: asks_kept_max }, (_, n): AskKept => ({
    id: id(n),
    turn: { id: id(n), part: 'carried' },
    title: '📕'.repeat(60),
    who: '字'.repeat(64),
    page: 'page:' + 'p'.repeat(128),
    page_name: '\u0001'.repeat(60),
    at_ms: Number.MAX_SAFE_INTEGER - 2,
    ended_ms: Number.MAX_SAFE_INTEGER - 1,
    closed: false,
    checked_at_ms: Number.MAX_SAFE_INTEGER,
  }))
  asks_kept_write(disk, kept)
  expect(asks_kept_read(disk)).toEqual(kept)
})

test('an agent answer title keeps out bidi override and tag marks on Home', () => {
  const events = BoardEvents.open(new SimulatedDisk())
  const rid = '00000000-0000-7000-8000-000000000000'
  const asked = events.queue('sketch_notify', hash, 1000, rid, {
    request_id: rid,
    text: 'Please \u202efinish\u202c the board',
  })
  expect(asked).toMatchObject({ id: rid })
  events.poll()
  events.ack(rid, 'received')
  const ended = events.ack(rid, 'updated', 'Title: Safe safe\u202eevil\u202c Done\n\nFinished.', {
    revision: 0,
    now_ms: 1001,
  })
  expect(ended).toMatchObject({ state: 'updated' })
  if (typeof ended === 'string') return
  expect(ended.title).toBeUndefined()
  expect(ask_title(ended)).toBe('Please finish the board')
})

test('a kept ask saved under old refused marks is repaired and kept on Home', () => {
  const disk = new SimulatedDisk()
  const ask = {
    id: id(1),
    title: 'Please\u200ffinish\u202e the board',
    who: '\u200f',
    page: 'page:abc',
    page_name: 'Login\u200f flow',
    at_ms: 10,
    ended_ms: 20,
    closed: false,
    checked_at_ms: null,
  }
  const payload = new TextEncoder().encode(JSON.stringify({ asks: [ask] }))
  disk.write_atomic('asks.state', envelope_encode({ kind: 'asks', label: '-', payload }))
  const events = BoardEvents.open(disk)
  const kept = events.asks_kept()
  expect(kept).toHaveLength(1)
  expect(kept[0]).toMatchObject({
    title: 'Pleasefinish the board',
    who: null,
    page_name: 'Login flow',
  })
  expect(events.check(id(1), true, 30)).toMatchObject({ id: id(1), checked_at_ms: 30 })
})

test('a kept workflow ask reads on 1.13.0 and keeps its workflow id', () => {
  const disk = new SimulatedDisk()
  const workflow_id = '0123456789abcdef'
  const ask: AskKept = {
    workflow: true,
    workflow_id,
    id: id(1),
    title: 'Weekly',
    who: null,
    page: null,
    page_name: null,
    at_ms: 10,
    ended_ms: 20,
    closed: false,
    checked_at_ms: null,
  }
  asks_kept_write(disk, [ask])
  const saved = new TextDecoder().decode(disk.read('asks.state')!)
  expect(saved).not.toContain('"workflow_id"')
  expect(asks_kept_read(disk)).toEqual([ask])
})
