// The board event stream: a request arrives once and ends once, however often its journal is
// looked at; a reader resumes after its cursor and learns when it fell behind.

import { expect, test } from 'bun:test'
import { stream_after, stream_empty, stream_entries_max, stream_observe } from './board_stream'
import type { BoardEvent } from './whiteboard'

const board = 'aaaaaaaaaaaaaaa1'
const request = (id: string, fields: Partial<BoardEvent> = {}): BoardEvent => ({
  id,
  kind: 'sketch_notify',
  sketch_hash: 'h',
  created_at_ms: 10,
  state: 'queued',
  ...fields,
})

test('a request arrives once and ends once with its outcome', () => {
  let state = stream_empty(5)
  state = stream_observe(state, board, [request('a')], 11)
  expect(stream_observe(state, board, [request('a')], 12)).toBe(state)
  state = stream_observe(state, board, [request('a', { state: 'working' })], 13)
  expect(state.entries.map((e) => e.kind)).toEqual(['request_arrived'])
  const ended = request('a', { state: 'updated', message: 'Done.' })
  state = stream_observe(state, board, [ended], 14)
  state = stream_observe(state, board, [ended], 15)
  expect(state.entries.map((e) => [e.seq, e.kind])).toEqual([
    [1, 'request_arrived'],
    [2, 'request_ended'],
  ])
  expect(state.entries[1]!.outcome).toMatchObject({ outcome: 'done', output: 'Done.' })
})

test('a request seen first already ended, as after a crash, arrives and ends in one look', () => {
  const state = stream_observe(stream_empty(5), board, [request('a', { state: 'failed' })], 9)
  expect(state.entries.map((e) => e.kind)).toEqual(['request_arrived', 'request_ended'])
  expect(state.entries[1]!.outcome!.outcome).toBe('failed')
})

test('what was asked before the stream began is noted and not said', () => {
  const old = request('old', { created_at_ms: 1 })
  let state = stream_observe(stream_empty(5), board, [old], 6)
  state = stream_observe(state, board, [{ ...old, state: 'updated', message: 'Late.' }], 7)
  expect(state.entries).toEqual([])
})

test('a request let go of by its journal is forgotten, and the rest still end once', () => {
  let state = stream_observe(stream_empty(5), board, [request('a'), request('b')], 6)
  state = stream_observe(state, board, [request('b', { state: 'updated', message: 'B' })], 7)
  expect(Object.keys(state.noted[board]!)).toEqual(['b'])
  state = stream_observe(state, board, [request('b', { state: 'updated', message: 'B' })], 8)
  expect(state.entries.filter((e) => e.kind === 'request_ended').length).toBe(1)
})

test('a reader resumes after its cursor, and is told of a gap when it fell behind', () => {
  let state = stream_empty(5)
  const count = stream_entries_max + 4
  for (let i = 0; i < count; i++) state = stream_observe(state, board, [request(`r${i}`)], 6 + i)
  expect(state.entries.length).toBe(stream_entries_max)
  const behind = stream_after(state, 0, 10)
  expect(behind.gap).toBe(true)
  expect(behind.entries[0]!.seq).toBe(5)
  const current = stream_after(state, count - 2, 10)
  expect(current.gap).toBe(false)
  expect(current.entries.map((e) => e.seq)).toEqual([count - 1, count])
  expect(stream_after(state, count, 10).entries).toEqual([])
})

test('requests made after the clock is put back are said, not taken for the past', () => {
  const board = 'aaaaaaaaaaaaaaa2'
  let state = stream_empty(1000)
  state = stream_observe(state, board, [request('seen', { created_at_ms: 1000 })], 1000)
  expect(state.entries.map((e) => e.kind)).toEqual(['request_arrived'])
  const fresh = request('fresh', { created_at_ms: 900 })
  state = stream_observe(state, board, [request('seen', { created_at_ms: 1000 }), fresh], 900)
  expect(state.entries.slice(1).map((e) => [e.kind, e.request])).toEqual([
    ['request_arrived', 'fresh'],
  ])
  state = stream_observe(
    state,
    board,
    [{ ...fresh, state: 'updated', message: 'Done.' }],
    910,
  )
  expect(state.entries.slice(2).map((e) => e.kind)).toEqual(['request_ended'])
})

test('a stream that began again says the end of work older than it', () => {
  const old = request('old', { created_at_ms: 1 })
  let state = stream_observe(stream_empty(5, true), board, [old], 6)
  expect(state.entries).toEqual([])
  state = stream_observe(state, board, [{ ...old, state: 'updated', message: 'Late.' }], 7)
  expect(state.entries.map((e) => [e.kind, e.outcome!.outcome])).toEqual([
    ['request_ended', 'done'],
  ])
  const done = request('done', { created_at_ms: 1, state: 'updated', message: 'Done.' })
  const past = stream_observe(stream_empty(5, true), board, [done], 6)
  expect(past.entries).toEqual([])
})
