import { expect, test } from 'bun:test'
import type { Comparison } from '../../world/comparisons'
import { Plays } from './plays'

const run = {
  id: 'one', workflow: 'flow', cause: 'play:key', request_id: 'request', board: 'a',
  phase: 'started', outcome: null as unknown,
}
const ended = { ...run, phase: 'ended', outcome: { outcome: 'done', output: 'finished' } }

function trial() {
  const keys: string[] = []
  const compared = new Set<Comparison>()
  const world = {
    comparison: (name: Comparison) => compared.add(name),
    finding: (_: string, key: string) => {
      keys.push(key)
      return null
    },
  }
  const server = {}
  const plays = new Plays()
  const accept = (item: unknown, at_ms = 1) =>
    plays.accepted(world, 'flow', 'key', item, server, at_ms)
  const read = (rows: typeof run[], at_ms = 2, crowded = false, exists = true) =>
    plays.read(world, exists ? [{ id: 'flow' }] : [], rows, {}, at_ms, crowded)
  return { accept, read, keys, compared }
}

test('even a Play with no earlier observed run owes a row after restart', () => {
  const { accept, read, keys, compared } = trial()
  accept(run)
  read([], 0)
  expect(keys).toEqual([])
  expect(compared.size).toBe(0)
  read([], 2)
  expect(keys).toEqual(['workflow: missing Play'])
})

test('retries can arrive late but cannot change the run, board or queue identity', () => {
  const { accept, read, keys, compared } = trial()
  accept(ended)
  accept(run)
  read([ended])
  expect(keys).toEqual([])
  expect(compared.has('Play retry')).toBe(true)
  expect(compared.has('Play after restart')).toBe(true)
  accept({ ...run, request_id: 'two' }, 3)
  expect(keys).toEqual(['workflow: changed identity'])
})

test('an outcome is final even when the new result is valid on its own', () => {
  const { accept, read, keys } = trial()
  accept(run)
  read([ended])
  read([{ ...ended, outcome: { outcome: 'failed' } }], 3)
  expect(keys).toEqual(['workflow: changed final result'])
})

test('removal or eviction can end a promise, a retry while retained cannot', () => {
  for (const crowded of [true, false]) {
    const { accept, read, keys } = trial()
    accept(run)
    read([], 2, crowded, crowded)
    accept({ ...run, id: 'new', request_id: 'new' }, 3)
    expect(keys).toEqual([])
  }
})

test('distinct workflows may use the same key but never share a board request', () => {
  const { read, keys } = trial()
  const other = { ...run, id: 'two', workflow: 'other', request_id: 'other' }
  read([run, other])
  expect(keys).toEqual([])
  read([run, { ...other, request_id: run.request_id }], 3)
  expect(keys).toContain('workflow: reused board request')
})
