import { expect, test } from 'bun:test'
import { result_check } from '../agents/outcomes'
import { removed_workflow, suggestion_check, suggestion_limits } from './lists'

function observer() {
  const keys: string[] = []
  return {
    keys, comparison: () => {},
    finding: (_: string, key: string) => {
      keys.push(key)
      return null
    },
  }
}

test('deleting a workflow may leave a running request until it finishes', () => {
  const world = observer()
  const run = { workflow: 'a', phase: 'started' }
  const done = { workflow: 'a', phase: 'ended' }
  const shared = { workflows: [{ id: 'b' }], runs: [run, { ...done, workflow: 'b' }] }
  removed_workflow(world, 'a', shared)
  expect(world.keys).toEqual([])
  removed_workflow(world, 'a', { ...shared, runs: [done] })
  removed_workflow(world, 'a', { ...shared, workflows: [{ id: 'a' }] })
  removed_workflow(world, 'a', null)
  expect(world.keys.length).toBe(3)
})

test('Keep can acknowledge a repeated tap after Done, but cannot leave an expiring item', () => {
  const world = observer()
  const item = { id: 'a', status: 'done', expires_at_ms: null }
  suggestion_check(world, 'keep', 'a', { item, changed: false }, [item])
  suggestion_check(world, 'skip', 'b', {}, [item])
  expect(world.keys).toEqual([])
  const later = { ...item, status: 'open', expires_at_ms: 123 }
  suggestion_check(world, 'keep', 'a', { item: later }, [later])
  suggestion_check(world, 'skip', 'a', {}, [item])
  suggestion_check(world, 'delete', 'a', {}, null)
  expect(world.keys.length).toBe(3)
})

test('suggestion limits apply per board and across boards and exclude ordinary to-dos', () => {
  const world = observer()
  const six = ['a', 'b', 'c', 'c', 'b', 'a'].map((board) => ({ board, status: 'suggested' }))
  suggestion_limits(world, [...six, { board: 'a', status: 'open' }])
  expect(world.keys).toEqual([])
  suggestion_limits(world, [...six, { board: 'd', status: 'suggested' }])
  suggestion_limits(world, Array(3).fill(six[0]))
  expect(world.keys.length).toBe(2)
})

test('a workflow reports the answer prefix by character, and the newest steps', () => {
  const world = observer()
  const output = 'a'.repeat(999) + '🍏'
  const steps = Array.from({ length: 14 }, (_, i) => ({ text: String(i) }))
  const item = {
    request_id: 'r', workflow: { id: 'w' }, state: 'updated', reply: output + 'b', steps,
  }
  const outcome = { outcome: 'done', output, steps: steps.slice(2) }
  const run = { id: 'one', request_id: 'r', workflow: 'w', phase: 'ended', outcome }
  result_check(world, run, item)
  result_check(world, run, { ...item, state: 'working', steps: [] })
  result_check(world, run, undefined)
  expect(world.keys).toEqual([])
  result_check(world, run, { ...item, state: 'failed', stopped: true, steps: [], reply: 'b' })
  expect(world.keys).toEqual(['workflow: inconsistent outcome',
    'workflow: inconsistent answer excerpt', 'workflow: inconsistent last steps'])
})

test('stopped and interrupted requests have different outcomes', () => {
  const world = observer()
  const item = { request_id: 'r', workflow: { id: 'w' }, state: 'failed', reply: null }
  const outcome = { outcome: 'failed', output: '', steps: [] }
  const run = { id: 'one', request_id: 'r', workflow: 'w', phase: 'ended', outcome }
  result_check(world, run, item)
  const stopped = { ...run, outcome: { ...outcome, outcome: 'stopped' } }
  result_check(world, stopped, { ...item, stopped: true })
  expect(world.keys).toEqual([])
  result_check(world, stopped, item)
  expect(world.keys).toEqual(['workflow: inconsistent outcome'])
})
