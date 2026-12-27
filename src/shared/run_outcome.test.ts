// How agent work ended, read from a request that ended: the table in formal/Workflows.md.

import { expect, test } from 'bun:test'
import { run_outcome_of, run_output_code_points_max, run_steps_max } from './run_outcome'
import type { BoardEvent } from './whiteboard'

const request = (fields: Partial<BoardEvent>): BoardEvent => ({
  id: 'e1',
  kind: 'sketch_notify',
  sketch_hash: 'h',
  created_at_ms: 1,
  state: 'working',
  ...fields,
})

test('an open request has no outcome yet', () => {
  for (const state of ['queued', 'received', 'working'] as const) {
    expect(run_outcome_of(request({ state }), 5)).toBeNull()
  }
})

test('answered is done, the person stopping it is stopped, every other end is failed', () => {
  const at = (fields: Partial<BoardEvent>) => run_outcome_of(request(fields), 9)?.outcome
  expect(at({ state: 'updated', message: 'Here it is.' })).toBe('done')
  expect(at({ state: 'failed', stopped: true, message: 'Stopped.' })).toBe('stopped')
  expect(at({ state: 'failed', interrupted: true })).toBe('failed')
  expect(at({ state: 'failed', message: 'Could not reach the page.' })).toBe('failed')
  expect(at({ state: 'failed', message: 'Ada left the board.' })).toBe('failed')
})

test('the output and the log are the answer and the newest steps, bounded', () => {
  const steps = Array.from({ length: 30 }, (_, i) => ({ at_ms: i, text: `step ${i}` }))
  const message = 'x'.repeat(run_output_code_points_max + 50)
  const outcome = run_outcome_of(
    request({ state: 'updated', message, steps, title: 'Weekly', answered_at_ms: 77 }),
    99,
  )!
  expect(outcome.output.length).toBe(run_output_code_points_max)
  expect(outcome.steps.length).toBe(run_steps_max)
  expect(outcome.steps.at(-1)!.text).toBe('step 29')
  expect(outcome.title).toBe('Weekly')
  expect(outcome.ended_at_ms).toBe(77)
  expect(run_outcome_of(request({ state: 'failed', interrupted: true }), 99)!.ended_at_ms).toBe(99)
})

test('an answer or title cut to fit its bound is marked as cut', () => {
  const exact = 'a'.repeat(run_output_code_points_max)
  expect(run_outcome_of(request({ state: 'updated', message: exact }), 9)!.output).toBe(exact)
  const long = `${exact}b`
  const cut = run_outcome_of(request({ state: 'updated', message: long }), 9)!
  expect(cut.output.endsWith('…')).toBe(true)
  expect([...cut.output].length).toBe(run_output_code_points_max)
  const emoji = '😀'.repeat(run_output_code_points_max + 3)
  const cut_emoji = run_outcome_of(request({ state: 'updated', message: emoji }), 9)!
  expect(cut_emoji.output.endsWith('…')).toBe(true)
  expect([...cut_emoji.output].length).toBe(run_output_code_points_max)
  const title = 't'.repeat(81)
  expect(run_outcome_of(request({ state: 'updated', message: 'ok', title }), 9)!.title).toBe(
    `${'t'.repeat(79)}…`,
  )
})
