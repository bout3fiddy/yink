// What the Workflows tab says of a workflow, from the state alone: when it runs, where it
// stands, two weeks of bars, the week's count, a run's title, length and who started it, and
// the schedule the When sheet asks for.

import { expect, test } from 'bun:test'
import type { ChatItem } from '../shared/board_chat'
import type { RunOutcome } from '../shared/run_outcome'
import type { Schedule } from '../shared/workflow_schedule'
import type { Run, Workflow, WorkflowState } from '../shared/workflows'
import {
  ago_said,
  chat_seen,
  chat_since,
  clock_said,
  count_said,
  date_said,
  day_ms,
  minute_said,
  minute_text,
  run_by_said,
  run_open,
  run_title,
  run_when_said,
  runs_of,
  runs_this_week,
  schedule_chosen,
  schedule_hint,
  schedule_stands,
  schedule_write,
  standing,
  took_said,
  two_weeks,
  when_words,
  window_said,
} from './workflow_words'

const hour_ms = 60 * 60_000
// A Wednesday, at noon on this computer's clock.
const now_ms = new Date(2026, 11, 16, 12, 0).getTime()

const id = (n: number) => n.toString(16).padStart(16, '0')

function workflow(n: number, schedule: Schedule | null = null): Workflow {
  return { id: id(n), name: `Flow ${n}`, board: 'b', recipe: 'Do it.', schedule, created_at_ms: 0 }
}

function run(
  n: number,
  workflow_n: number,
  started_at_ms: number,
  outcome?: Partial<RunOutcome>,
): Run {
  const ended = outcome === undefined
  return {
    id: id(1000 + n),
    workflow: id(workflow_n),
    board: 'b',
    request_id: `r${n}`,
    cause: `k${n}`,
    by: { kind: 'person' },
    phase: ended ? 'started' : 'ended',
    started_at_ms,
    outcome: ended
      ? null
      : {
          outcome: 'done',
          title: null,
          output: '',
          steps: [],
          ended_at_ms: started_at_ms + 38_000,
          ...outcome,
        },
  }
}

const state = (workflows: Workflow[], runs: Run[] = []): WorkflowState => ({
  version: 1,
  cursor: 0,
  workflows,
  runs,
})

const daily: Schedule = {
  days: [0, 1, 2, 3, 4, 5, 6],
  minute: 9 * 60,
  due_ms: 0,
  on: true,
  from: null,
  until: null,
}

test('when it runs is said as the list says it, and who started a run', () => {
  expect(when_words(workflow(1), now_ms)).toBe('Manual')
  expect(when_words(workflow(2, daily), now_ms)).toBe('Daily 9 am')
  expect(when_words(workflow(2, { ...daily, on: false }), now_ms)).toBe('Manual')
  expect(when_words(workflow(2, { ...daily, until: '2026-12-31' }), now_ms)).toBe('Daily 9 am')
  expect(when_words(workflow(2, { ...daily, until: '2026-12-11' }), now_ms)).toBe('Ended 11 Dec')
  expect(schedule_stands(null, now_ms)).toBe('none')
  expect(schedule_stands({ ...daily, on: false, until: '2026-12-11' }, now_ms)).toBe('off')
  expect(schedule_stands({ ...daily, until: '2026-12-16' }, now_ms)).toBe('on')
  expect(schedule_stands({ ...daily, until: '2026-12-15' }, now_ms)).toBe('ended')
  expect(run_by_said({ kind: 'person' })).toBe('You')
  expect(run_by_said({ kind: 'agent', name: 'Fern' })).toBe('Fern')
  expect(run_by_said({ kind: 'schedule' })).toBe('Schedule')
})

test('times are said in few words', () => {
  expect(ago_said(now_ms - 2 * hour_ms, now_ms)).toBe('2 h ago')
  expect(ago_said(now_ms - 10_000, now_ms)).toBe('just now')
  expect(ago_said(now_ms - 5 * 60_000, now_ms)).toBe('5 min ago')
  expect(ago_said(now_ms - 30 * hour_ms, now_ms)).toBe('yesterday')
  expect(ago_said(new Date(2026, 11, 11, 9).getTime(), now_ms)).toBe('11 Dec')
  expect(clock_said(new Date(2026, 11, 16, 14, 20).getTime())).toBe('2:20 pm')
  expect(clock_said(new Date(2026, 11, 16, 0, 0).getTime())).toBe('12 am')
  expect(run_when_said(new Date(2026, 11, 16, 14, 20).getTime(), now_ms)).toBe('Today 2:20 pm')
  expect(run_when_said(new Date(2026, 11, 15, 18).getTime(), now_ms)).toBe('Yesterday 6 pm')
  expect(run_when_said(new Date(2026, 11, 11, 18).getTime(), now_ms)).toBe('Friday 6 pm')
  expect(run_when_said(new Date(2026, 11, 1, 18).getTime(), now_ms)).toBe('1 Dec')
  expect(took_said(0, 38_000)).toBe('38 s')
  expect(took_said(0, 200)).toBe('1 s')
  expect(took_said(0, 4 * 60_000)).toBe('4 min')
  expect(took_said(0, 2 * hour_ms)).toBe('2 h')
})

test('a run is titled by its answer, else its first line, else how it ended', () => {
  expect(run_title(run(1, 1, now_ms))).toBe('Running')
  expect(run_title(run(1, 1, now_ms, { title: 'Updated README' }))).toBe('Updated README')
  expect(run_title(run(1, 1, now_ms, { output: '\n# Nothing changed\nMore.' }))).toBe(
    'Nothing changed',
  )
  expect(run_title(run(1, 1, now_ms, { outcome: 'failed' }))).toBe('Failed')
})

test('a workflow stands running, failed or done, in that order', () => {
  const failed = run(1, 1, now_ms - 3 * hour_ms, {
    outcome: 'failed',
    ended_at_ms: now_ms - 2 * hour_ms,
  })
  expect(standing([], now_ms)).toEqual({ kind: 'none' })
  expect(standing([failed], now_ms)).toEqual({ kind: 'failed', words: 'Failed 2 h ago' })
  const open = run(2, 1, now_ms)
  expect(standing([open, failed], now_ms)).toEqual({ kind: 'running' })
  const done = run(3, 1, now_ms - hour_ms, {
    title: 'Updated README',
    ended_at_ms: now_ms - hour_ms,
  })
  expect(standing([done, failed], now_ms)).toEqual({
    kind: 'done',
    words: 'Updated README 1 h ago',
  })
})

test('two weeks of bars count each day, today last, and mark the days a run failed', () => {
  const runs = [
    run(1, 1, now_ms - hour_ms),
    run(2, 1, now_ms - 2 * hour_ms, { outcome: 'failed' }),
    run(3, 1, now_ms - 3 * day_ms),
    run(4, 1, now_ms - 13 * day_ms),
    run(5, 1, now_ms - 14 * day_ms),
  ]
  const bars = two_weeks(runs, now_ms)
  expect(bars).toHaveLength(14)
  expect(bars[13]).toEqual({ count: 2, failed: true, today: true })
  expect(bars[10]).toEqual({ count: 1, failed: false, today: false })
  expect(bars[0]!.count).toBe(1)
  expect(bars.reduce((sum, bar) => sum + bar.count, 0)).toBe(4)
  expect(runs_this_week(runs, now_ms)).toBe(3)
})

test('runs are newest first, and the open one is found', () => {
  const all = state(
    [workflow(1), workflow(2)],
    [run(1, 1, 10, {}), run(2, 1, 30), run(3, 2, 20, {})],
  )
  expect(runs_of(all, id(1)).map((r) => r.started_at_ms)).toEqual([30, 10])
  expect(run_open(runs_of(all, id(1)))?.started_at_ms).toBe(30)
  expect(run_open(runs_of(all, id(2)))).toBeNull()
})

test('the When sheet asks for days and a time, or says what is missing', () => {
  expect(schedule_chosen([5, 1, 5], '18:30')).toEqual({ days: [1, 5], minute: 18 * 60 + 30 })
  expect(schedule_chosen([], '18:30')).toEqual({ missing: 'Choose at least one day.' })
  expect(schedule_chosen([1], '')).toEqual({ missing: 'Choose a time of day.' })
  expect(minute_text(9 * 60)).toBe('09:00')
  expect(minute_text(18 * 60 + 5)).toBe('18:05')
})

test('a choice’s hint says a schedule with "at"; a count of none is not said', () => {
  expect(schedule_hint([5], 18 * 60)).toBe('Fridays at 6 pm')
  expect(schedule_hint([0, 1, 2, 3, 4, 5, 6], 9 * 60)).toBe('Daily at 9 am')
  expect(schedule_hint([1, 4], 8 * 60 + 30)).toBe('Mon, Thu at 8:30 am')
  expect(count_said(0, false)).toBeNull()
  expect(count_said(2, false)).toBe('2 this week')
  expect(count_said(1, true)).toBe('1 run')
  expect(count_said(6, true)).toBe('6 runs')
})

test('Edit and Investigate show only what is said after they open, never a workflow run', () => {
  const item = (n: number, more = {}) =>
    ({ id: `i${n}`, created_at_ms: n, ...more }) as unknown as ChatItem
  const message = (seq: number) => ({ text: `m${seq}`, answer_seq: seq, created_at_ms: seq })
  const before = { items: [item(1), item(2)], messages: [message(1)], asked: [] }
  const seen = chat_seen(before)
  const mark = { id: id(1), name: 'Flow 1' }
  const after = {
    items: [item(1), item(2), item(3), item(4, { workflow: mark })],
    messages: [message(1), message(2)],
    asked: [],
  }
  const shown = chat_since(after, seen)
  expect(shown.items!.map((one) => one.id)).toEqual(['i3'])
  expect(shown.messages.map((one) => one.answer_seq)).toEqual([2])
  expect(chat_since({ ...after, items: null }, seen).items).toBeNull()
})

test('the days of a window, and a time, are said as the schedule says them', () => {
  expect(date_said('2026-01-31', now_ms)).toBe('31 Jan')
  expect(date_said('2027-01-31', now_ms)).toBe('31 Jan 2027')
  expect(minute_said(18 * 60)).toBe('6 pm')
  expect(minute_said(8 * 60 + 30)).toBe('8:30 am')
  expect(minute_said(0)).toBe('12 am')
  expect(window_said(null, null, now_ms)).toBeNull()
  expect(window_said('2026-12-20', null, now_ms)).toBe('From 20 Dec')
  expect(window_said(null, '2027-01-31', now_ms)).toBe('Until 31 Jan 2027')
  expect(window_said('2026-12-20', '2027-01-31', now_ms)).toBe('20 Dec to 31 Jan 2027')
})

test('Done switches a kept schedule, keeping its settings, or sets them as asked', () => {
  const kept = { ...daily, days: [5] as const, minute: 18 * 60, until: '2027-01-31' }
  const asked = { on: true, days: [5], time: '18:00', from: null, until: '2027-01-31' }
  expect(schedule_write(kept, asked)).toEqual({ kind: 'none' })
  expect(schedule_write(kept, { ...asked, on: false })).toEqual({ kind: 'switch', on: false })
  expect(schedule_write({ ...kept, on: false }, asked)).toEqual({ kind: 'switch', on: true })
  expect(schedule_write(kept, { ...asked, time: '09:30' })).toEqual({
    kind: 'set',
    days: [5],
    minute: 9 * 60 + 30,
    from: null,
    until: '2027-01-31',
    on: true,
  })
  expect(schedule_write(null, { ...asked, on: false })).toEqual({ kind: 'none' })
  expect(schedule_write(null, asked)).toMatchObject({ kind: 'set', on: true })
  expect(schedule_write(kept, { ...asked, days: [] })).toEqual({
    kind: 'missing',
    missing: 'Choose at least one day.',
  })
  expect(schedule_write(kept, { ...asked, on: false, days: [] })).toEqual({
    kind: 'switch',
    on: false,
  })
  expect(schedule_write(kept, { ...asked, from: '2027-02-01' })).toEqual({
    kind: 'missing',
    missing: 'The first day comes before the last.',
  })
})
