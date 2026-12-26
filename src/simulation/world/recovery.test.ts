import { expect, test } from 'bun:test'
import { Recovery } from './recovery'

const view = (json: Record<string, unknown>, status = 200) =>
  ({ ok: status === 200, json, status })

function trial() {
  const keys: string[] = []
  const world = {
    not_simulated: new Set<string>(),
    comparison: () => {},
    finding: (_: string, key: string) => {
      keys.push(key)
      return null
    },
  }
  const recovery = new Recovery()
  const check = (status: number | null, on = true, body = { items: [] } as object) => {
    const seen = new Map([
      ['/api/features', view({ features: { todos: on, workflows: true, follow: true } })],
      ['/api/todos', status === null ? null : view({ ...body }, status)],
    ] as const)
    recovery.check(world, seen)
    return world.not_simulated.has('unverified read of /api/todos')
  }
  return { check, keys, recovery }
}

test('recovery requires a successful read, even with no previous records', () => {
  const { check, keys } = trial()
  expect(check(null)).toBe(true)
  expect(check(503)).toBe(true)
  expect(check(200)).toBe(false)
  expect(check(503)).toBe(true)
  expect(keys).toEqual([])
})

test('an empty list works, an empty reply or repeated refusal does not', () => {
  const { check, keys } = trial()
  check(200)
  check(200, true, {})
  expect(keys).toEqual(['incomplete read: /api/todos'])
  check(405)
  check(405)
  expect(keys).toContain('unavailable read: /api/todos')
})

test('a disabled feature owes no read and breaks the sequence of refusals', () => {
  const { check, keys } = trial()
  check(404, false)
  check(404, false)
  check(503)
  check(404, false)
  check(503)
  check(200)
  expect(keys).toEqual([])
})

test('a slow first read gets a full retry, a missing observation never counts as a timeout', () => {
  const { check, keys, recovery } = trial()
  check(null)
  expect(recovery.needs_time('/api/todos')).toBe(true)
  expect(recovery.needs_time('/api/sessions')).toBe(false)
  expect(keys).toEqual([])
  check(null)
  expect(keys).toEqual(['read times out: /api/todos'])
  check(200)
  expect(recovery.needs_time('/api/todos')).toBe(false)
})
