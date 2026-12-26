import { expect, test } from 'bun:test'
import { prng_named } from '../outside/chance'
import type { Comparison } from '../world/comparisons'
import { next_choice } from './explore'
import { length_check, round_trip_check, stale_check } from './explore_edits'
import { replay_check } from './explore_play'

function observer() {
  const keys: string[] = []
  const compared = new Set<Comparison>()
  return {
    keys, compared, comparison: (name: Comparison) => compared.add(name),
    finding: (_: string, key: string) => {
      keys.push(key)
      return null
    },
  }
}

test('the guide prioritizes unverified transitions, reproducibly', () => {
  const sequence = (seed: number) => {
    const tried = new Set<Comparison>()
    const prng = prng_named(seed, 'next')
    for (let i = 0; i < 4; i++) tried.add(next_choice(tried, prng, true, true).checked)
    return [...tried]
  }
  expect(sequence(1).length).toBe(4)
  expect(sequence(1)).toEqual(sequence(1))
  expect(sequence(1)).not.toEqual(sequence(2))
  const chosen = next_choice(new Set(), prng_named(1, 'limited'), false, false)
  expect(chosen.checked).toBe('to-do round trip')
})

const ok = { status: 200, ok: true }
const conflict = { status: 409, ok: false }

test('a stale edit must both signal the conflict and preserve the winning words', () => {
  const world = observer()
  stale_check(world, conflict, 'new', 'new')
  expect(world.keys).toEqual([])
  stale_check(world, ok, 'new', 'new')
  stale_check(world, conflict, 'new', 'stale')
  expect(world.keys).toEqual(['board prompt: missing conflict',
    'board prompt: conflict lost the first edit'])
})

test('the documented limit is inclusive and refusal leaves the last good text', () => {
  const world = observer()
  const refused = { status: 413, ok: false }
  length_check(world, 7999, ok, 'old', 'old')
  length_check(world, 8000, ok, 'new', 'new')
  length_check(world, 8001, refused, 'new', 'new')
  expect(world.keys).toEqual([])
  length_check(world, 8000, refused, 'new', 'old')
  length_check(world, 8001, ok, 'new', 'new')
  expect(world.keys.length).toBe(3)
})

test('timestamps can change when reopening a to-do, the note and status cannot', () => {
  const world = observer()
  const item = { id: 'a', status: 'open', updated_at_ms: 10, note: 'kept' }
  const completed = { ...item, status: 'done' }
  round_trip_check(world, item, completed, { ...item, updated_at_ms: 20 })
  expect(world.keys).toEqual([])
  round_trip_check(world, item, completed, { ...item, note: '' })
  round_trip_check(world, item, completed, { ...item, status: 'done' })
  round_trip_check(world, item, completed, undefined)
  round_trip_check(world, item, item, item)
  expect(world.keys.length).toBe(4)
})

test('retry may observe progress, never a fresh request, and silence verifies nothing', () => {
  const world = observer()
  const run = { workflow: 'a', id: 'b', cause: 'play:c', request_id: 'd' }
  replay_check(world, run, undefined, 0)
  expect(world.compared.size).toBe(0)
  replay_check(world, run, { ...run, phase: 'ended' }, 200)
  expect(world.keys).toEqual([])
  replay_check(world, run, { ...run, request_id: 'other' }, 200)
  replay_check(world, run, undefined, 409)
  expect(world.keys.length).toBe(2)
})
