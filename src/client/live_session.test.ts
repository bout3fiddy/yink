import { expect, test } from 'bun:test'
import type { TLShapeId } from 'tldraw'
import { live_source_bytes_max } from './live_frame'
import { live_count_max, LiveSession, read_source, same_file, source_fits } from './live_session'

const starter = { name: 'One.tsx', source: '<b>One</b>' }
const id = (n: number) => ('shape:' + n) as TLShapeId

test('only bounded files and flat example data can be loaded', () => {
  expect(read_source(starter)).toEqual(starter)
  expect(source_fits('x'.repeat(live_source_bytes_max))).toBe(true)
  expect(source_fits('x'.repeat(live_source_bytes_max + 1))).toBe(false)
  expect(source_fits('🌱'.repeat(live_source_bytes_max / 4 + 1))).toBe(false)
  expect(source_fits('\t'.repeat(live_source_bytes_max))).toBe(false)
  for (const name of ['', 'file.exe', 'folder/file.tsx', '\u202efoo.tsx']) {
    expect(read_source({ ...starter, name })).toBe(null)
  }
  for (const data of [[2], null, { nested: {} }, { long: 'x'.repeat(8192) }]) {
    expect(read_source({ ...starter, data })).toBe(null)
  }
  const file = { ...starter, data: { name: 'Iris', count: 10, done: true } }
  expect(read_source(file)).toEqual(file)
  expect(same_file(file, structuredClone(file))).toBe(true)
  expect(same_file(file, { ...file, source: '<b/>' })).toBe(false)
  expect(same_file(file, { ...file, data: {} })).toBe(false)
})

test('views retain separate mounts and only the active view takes input', () => {
  const board = new LiveSession()
  for (let n = 0; n < live_count_max; n++) expect(board.play(id(n), starter)).toBe(true)
  expect(board.play(id(live_count_max), starter)).toBe(false)
  const first = board.state.get().runs.get(id(0))!
  board.focus({ id: id(0), mode: 'view' })
  expect(board.state.get().focus?.id).toBe(id(0))
  board.focus(null)
  expect(board.state.get().focus).toBeNull()
  expect(board.owns(id(0), first)).toBe(true)
  board.stop(id(0), first)
  board.focus({ id: id(0), mode: 'view' })
  expect(board.state.get().focus).toBeNull()
  expect(board.play(id(0), starter)).toBe(true)
  const replacement = board.state.get().runs.get(id(0))!
  board.stop(id(0), first)
  expect(board.owns(id(0), replacement)).toBe(true)
  expect(board.owns(id(0), first)).toBe(false)
  board.clear()
  expect(board.state.get().runs.size).toBe(0)
  expect(board.state.get().focus).toBeNull()
})
