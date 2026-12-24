// Deterministic simulation of workflow schedules across DST transitions, disk faults, crashes,
// and clock jumps. Drives the real Workflows store, BoardEvents, BoardStream, and pure schedule
// arithmetic from one seed with zero real clock or disk calls.

import { BoardEvents } from '../server/board_events'
import { BoardStream } from '../server/board_stream'
import { Workflows } from '../server/workflow_store'
import { assert } from '../shared/assert'
import { run_outcome_of } from '../shared/run_outcome'
import {
  day_ms,
  schedule_after,
  schedule_day_start_ms,
  schedule_ended,
  schedule_times_max,
  schedule_within,
  type ScheduleDate,
  type Weekday,
  type ZoneOffset,
} from '../shared/workflow_schedule'
import type { Prng } from './prng'
import { SimulatedCrash, SimulatedDisk } from './simulated_disk'
import { VirtualTime } from './virtual_time'

const schedule_board = 'a1b2c3d4e5f60009'

type DstCase = {
  readonly name: string
  readonly date: ScheduleDate
  readonly next_date: ScheduleDate
  readonly zone: ZoneOffset
  readonly minutes: readonly number[]
}

const dst_cases: readonly DstCase[] = [
  {
    name: 'ny_fall',
    date: '2026-11-01',
    next_date: '2026-11-02',
    zone: (at_ms) => (at_ms < Date.UTC(2026, 10, 1, 6, 0) ? -240 : -300),
    minutes: [0, 90, 120, 23 * 60 + 30],
  },
  {
    name: 'ny_spring',
    date: '2026-03-08',
    next_date: '2026-03-09',
    zone: (at_ms) => (at_ms < Date.UTC(2026, 2, 8, 7, 0) ? -300 : -240),
    minutes: [0, 120, 150, 23 * 60 + 30],
  },
  {
    name: 'havana_spring',
    date: '2026-03-08',
    next_date: '2026-03-09',
    zone: (at_ms) => (at_ms < Date.UTC(2026, 2, 8, 5, 0) ? -300 : -240),
    minutes: [0, 30, 60, 23 * 60 + 30],
  },
  {
    name: 'beirut_fall',
    date: '2026-10-25',
    next_date: '2026-10-26',
    zone: (at_ms) => (at_ms < Date.UTC(2026, 9, 24, 22, 0) ? 180 : 120),
    minutes: [0, 30, 60, 23 * 60 + 30],
  },
  {
    name: 'auckland_spring',
    date: '2026-09-27',
    next_date: '2026-09-28',
    zone: (at_ms) => (at_ms < Date.UTC(2026, 8, 26, 14, 0) ? 720 : 780),
    minutes: [0, 120, 150, 23 * 60 + 30],
  },
  {
    name: 'casey_spring',
    date: '2020-10-04',
    next_date: '2020-10-05',
    zone: (at_ms) => (at_ms < Date.UTC(2020, 9, 3, 16, 1) ? 480 : 660),
    minutes: [0, 60, 180, 23 * 60 + 30],
  },
  {
    name: 'cross_midnight_spring',
    date: '2026-06-16',
    next_date: '2026-06-17',
    zone: (at_ms) => (at_ms < Date.UTC(2026, 5, 16, 1, 30) ? -120 : -60),
    minutes: [0, 15, 30, 60, 23 * 60 + 30],
  },
  {
    name: 'rollback_midnight',
    date: '2026-01-12',
    next_date: '2026-01-13',
    zone: (at_ms) => (at_ms < Date.UTC(2026, 0, 11, 16, 0) ? 510 : 420),
    minutes: [0, 15, 30, 45, 23 * 60 + 30],
  },
]

function date_format(utc_ms: number): ScheduleDate {
  return new Date(utc_ms).toISOString().slice(0, 10)
}

function random_dst_case(prng: Prng): DstCase {
  const day_index = prng.between(1, 360)
  const local_midnight = Date.UTC(2026, 0, 1) + day_index * day_ms
  const base_offset = prng.between(-22, 24) * 30
  const shifts = [-90, -60, 30, 60] as const
  const shift = shifts[prng.below(shifts.length)]!
  const offsets = [0, 30, 60, 120, 180] as const
  const at_min = offsets[prng.below(offsets.length)]!
  const transition_ms = local_midnight + at_min * 60_000 - base_offset * 60_000
  const zone: ZoneOffset = (at_ms) => (at_ms < transition_ms ? base_offset : base_offset + shift)
  const minutes = [0, at_min, at_min + 30, prng.below(24 * 60), 23 * 60 + 30]
  return {
    name: `rand_${day_index}_${base_offset}_${shift}_${at_min}`,
    date: date_format(local_midnight),
    next_date: date_format(local_midnight + day_ms),
    zone,
    minutes,
  }
}

function schedule_case_check(item: DstCase, prng: Prng): void {
  const local_midnight = Date.parse(`${item.date}T00:00:00Z`)
  const weekday = new Date(local_midnight).getUTCDay() as Weekday
  const start_ms = schedule_day_start_ms(item.date, item.zone)
  const end_ms = schedule_day_start_ms(item.next_date, item.zone)
  assert(start_ms + item.zone(start_ms) * 60_000 >= local_midnight, `${item.name} day start`)
  for (let back = 60_000; back <= 4 * 60 * 60_000; back += 60_000) {
    const earlier_ms = start_ms - back
    assert(
      earlier_ms + item.zone(earlier_ms) * 60_000 < local_midnight,
      `${item.name} day start is earliest`,
    )
  }
  assert(end_ms > start_ms, `${item.name} day end follows start`)

  for (const minute of item.minutes) {
    const after_ms = start_ms - prng.between(60_000, 8 * 60 * 60_000)
    const due_ms = schedule_after([weekday], [minute], after_ms, item.zone)
    const target = local_midnight + minute * 60_000
    assert(due_ms > after_ms, `${item.name}:${minute} due after now`)
    assert(due_ms >= start_ms && due_ms < end_ms, `${item.name}:${minute} due inside its day`)
    assert(due_ms + item.zone(due_ms) * 60_000 >= target, `${item.name}:${minute} not early`)
    const prev_ms = due_ms - 60_000
    assert(
      prev_ms < start_ms || prev_ms + item.zone(prev_ms) * 60_000 < target,
      `${item.name}:${minute} first valid minute`,
    )

    const sched = {
      days: [weekday] as const,
      minute,
      due_ms,
      on: true,
      from: item.date,
      until: item.date,
    }
    assert(schedule_within(sched, due_ms, due_ms, item.zone), `${item.name}:${minute} in window`)
    assert(!schedule_ended(sched, due_ms, item.zone), `${item.name}:${minute} open at due`)
    assert(schedule_ended(sched, end_ms, item.zone), `${item.name}:${minute} ended at next day`)
    assert(!schedule_within(sched, end_ms, end_ms, item.zone), `${item.name}:${minute} past end`)

    const next_due = schedule_after([weekday], [minute], due_ms, item.zone)
    assert(next_due >= end_ms, `${item.name}:${minute} does not double-fire same day`)
    if (due_ms + 60 * 60_000 < end_ms) {
      const later = schedule_after([weekday], [minute], due_ms + 60 * 60_000, item.zone)
      assert(later >= end_ms, `${item.name}:${minute} skips repeated occurrence after rollback`)
    }
  }
}

// Every time of the day in turn, each due once, in order, and none stepped over.
function schedule_day_check(item: DstCase): void {
  const weekday = new Date(`${item.date}T00:00:00Z`).getUTCDay() as Weekday
  const start_ms = schedule_day_start_ms(item.date, item.zone)
  const end_ms = schedule_day_start_ms(item.next_date, item.zone)
  const minutes = [...new Set(item.minutes)].sort((a, b) => a - b).slice(0, schedule_times_max)
  const alone = minutes.map((m) => schedule_after([weekday], [m], start_ms - 1, item.zone))
  const due = [...new Set(alone.filter((at_ms) => at_ms < end_ms))].sort((a, b) => a - b)
  assert(due.length > 0, `${item.name} has a time that day`)
  let at_ms = start_ms - 1
  for (const next_ms of due) {
    at_ms = schedule_after([weekday], minutes, at_ms, item.zone)
    assert(at_ms === next_ms, `${item.name} runs each time in turn`)
  }
  assert(schedule_after([weekday], minutes, at_ms, item.zone) >= end_ms, `${item.name} day over`)
}

function store_open(disk: SimulatedDisk, time: VirtualTime, zone: ZoneOffset, seq: { n: number }) {
  const events = BoardEvents.open(disk)
  const stream = new BoardStream(disk)
  stream.open(time.now_ms())
  events.observed_by((list) => stream.observe(schedule_board, list, time.now_ms()))
  const find = (req: string) => events.chat().events.find((e) => e.request_id === req)
  const workflows = new Workflows(disk, stream, {
    start: (run, workflow, text, held_for) => {
      const id = `00000000-0000-4000-8000-${(++seq.n).toString(16).padStart(12, '0')}`
      const req = {
        request_id: run.request_id,
        text,
        include_sketch: false,
        workflow: { id: workflow.id, name: workflow.name },
        held_for,
      }
      const made = events.queue('sketch_notify', 'a'.repeat(16), time.now_ms(), id, req)
      if (typeof made !== 'string' && made.held_for?.id !== held_for.id) return 'taken'
      return typeof made === 'string' && made !== 'expired' ? made : 'queued'
    },
    launch: (run, thinking) => {
      const k = ++seq.n
      const member = { id: `m-${k.toString(16).padStart(16, '0')}-1`, label: `Sched${k}` }
      workflows.take(run.request_id, member, thinking?.agent ?? 'Claude')
      return 'launched'
    },
    agent_default: () => 'Claude',
    stop: (_, req) => void events.stop(find(req)!.id, time.now_ms()),
    journal: (_, req) => {
      const event = find(req)
      return event === undefined ? 'missing' : (run_outcome_of(event, time.now_ms()) ?? 'open')
    },
    open: () => void stream.observe(schedule_board, events.chat().events, time.now_ms()),
    on: () => true,
    now_ms: () => time.now_ms(),
    zone,
    ids: () => {
      const k = (++seq.n).toString(16).padStart(12, '0')
      const t = time.now_ms().toString(16).padStart(12, '0')
      const request_id = `${t.slice(0, 8)}-${t.slice(8)}-7000-8000-${k}`
      return { id: k.padStart(16, 'd'), request_id }
    },
  })
  return { events, workflows }
}

function fault_try(disk: SimulatedDisk, prng: Prng, run: () => void, reopen: () => void): void {
  if (prng.chance(0.5)) {
    disk.dies_on_fault = prng.chance(0.5)
    disk.write_fault_armed = true
  }
  try {
    run()
  } catch (error) {
    if (!(error instanceof SimulatedCrash)) throw error
    reopen()
  }
  disk.write_fault_armed = false
  if (disk.dead) reopen()
}

function store_dst_run(item: DstCase, minute: number, prng: Prng): void {
  const local_midnight = Date.parse(`${item.date}T00:00:00Z`)
  const weekday = new Date(local_midnight).getUTCDay() as Weekday
  const start_ms = schedule_day_start_ms(item.date, item.zone)
  const end_ms = schedule_day_start_ms(item.next_date, item.zone)
  const time = new VirtualTime()
  const begin_ms = start_ms - prng.between(60 * 60_000, 6 * 60 * 60_000)
  time.wall_step(begin_ms - time.now_ms())
  const disk = new SimulatedDisk()
  const seq = { n: 0 }
  let host = store_open(disk, time, item.zone, seq)
  const reopen = () => {
    disk.revive()
    host = store_open(disk, time, item.zone, seq)
    host.workflows.recover()
  }

  const input = {
    name: `DST ${item.name}`,
    board: schedule_board,
    recipe: 'Run on time.',
    schedule: { days: [weekday], minute, from: item.date, until: item.date, on: true },
  }
  fault_try(disk, prng, () => void host.workflows.add(input), reopen)
  if (host.workflows.read().workflows.length === 0) {
    const added = host.workflows.add(input)
    assert(added.ok, `${item.name} workflow added`)
  }

  const initial_due = host.workflows.read().workflows[0]!.schedule!.due_ms
  assert(initial_due >= start_ms && initial_due < end_ms, `${item.name} store due inside window`)

  // Advance into the window at or slightly after due_ms with optional disk fault and crash.
  const wake_ms = Math.min(end_ms - 1, initial_due + prng.below(5 * 60_000))
  time.run_next(wake_ms)
  fault_try(disk, prng, () => host.workflows.pump(), reopen)
  host.workflows.pump()
  host.workflows.pump()

  const runs = host.workflows.read().runs.filter((r) => r.by.kind === 'schedule')
  assert(runs.length === 1, `${item.name}:${minute} fired exactly once (got ${runs.length})`)
  assert(runs[0]!.cause === `due:${initial_due}`, `${item.name} cause matches initial due`)
  assert(host.events.chat().events.length === 1, `${item.name} queued one request`)

  // Advance past the last day (including 30m after a 23h spring-forward day): no extra run.
  time.run_next(end_ms + 30 * 60_000)
  host.workflows.pump()
  const after_end = host.workflows.read().runs.filter((r) => r.by.kind === 'schedule')
  assert(after_end.length === 1, `${item.name} no run past window end`)
  const sched = host.workflows.read().workflows[0]!.schedule!
  assert(sched.due_ms > time.now_ms(), `${item.name} due moved past now`)
  assert(schedule_ended(sched, time.now_ms(), item.zone), `${item.name} schedule ended`)
}

function skipped_day_check(
  name: string,
  prev_date: ScheduleDate,
  date: ScheduleDate,
  next_date: ScheduleDate,
  zone: ZoneOffset,
  prng: Prng,
): void {
  const local_midnight = Date.parse(`${date}T00:00:00Z`)
  const weekday = new Date(local_midnight).getUTCDay() as Weekday
  const start_ms = schedule_day_start_ms(date, zone)
  const end_ms = schedule_day_start_ms(next_date, zone)
  assert(start_ms === end_ms, `${name} skipped day has zero length`)

  const minute = prng.below(24 * 60)
  const before_ms = start_ms - prng.between(60_000, 12 * 60 * 60_000)
  const due_ms = schedule_after([weekday], [minute], before_ms, zone)
  assert(due_ms === end_ms, `${name} due lands at the moment after the skipped day`)

  const empty = { days: [weekday] as const, minute, due_ms, on: true, from: date, until: date }
  assert(!schedule_ended(empty, end_ms - 60_000, zone), `${name} open before dateline jump`)
  assert(schedule_ended(empty, end_ms, zone), `${name} ended once skipped day passed`)
  assert(!schedule_within(empty, end_ms, end_ms, zone), `${name} never within empty day`)

  const trailing = { ...empty, from: prev_date, until: date }
  assert(schedule_within(trailing, end_ms - 60_000, end_ms - 60_000, zone), `${name} prev day in`)
  assert(schedule_ended(trailing, end_ms, zone), `${name} trailing skip ended`)
  const leading = { ...empty, from: date, until: next_date }
  assert(schedule_within(leading, end_ms, end_ms, zone), `${name} next day in`)
  assert(schedule_ended(leading, end_ms + day_ms, zone), `${name} leading skip ended`)

  const time = new VirtualTime()
  time.wall_step(before_ms - time.now_ms())
  const disk = new SimulatedDisk()
  const seq = { n: 0 }
  let host = store_open(disk, time, zone, seq)
  const reopen = () => {
    disk.revive()
    host = store_open(disk, time, zone, seq)
    host.workflows.recover()
  }
  const input = {
    name: `Skip ${name}`,
    board: schedule_board,
    recipe: 'Run on time.',
    schedule: { days: [weekday], minute, from: date, until: date, on: true },
  }
  fault_try(disk, prng, () => void host.workflows.add(input), reopen)
  if (host.workflows.read().workflows.length === 0) {
    const added = host.workflows.add(input)
    assert(added.ok, `${name} skipped-day workflow added`)
  }
  time.run_next(end_ms + prng.below(60 * 60_000))
  fault_try(disk, prng, () => host.workflows.pump(), reopen)
  host.workflows.pump()
  const runs = host.workflows.read().runs.filter((r) => r.by.kind === 'schedule')
  assert(runs.length === 0, `${name} skipped day never fires`)
  const sched = host.workflows.read().workflows[0]!.schedule!
  assert(sched.due_ms > time.now_ms(), `${name} skipped day due moves past now`)
  assert(schedule_ended(sched, time.now_ms(), zone), `${name} skipped day shows ended`)
}

export function schedule_simulate(prng: Prng, trace: (event: string) => void): void {
  const random_case = random_dst_case(prng)
  trace(`schedule ${random_case.name}`)
  for (const item of dst_cases) schedule_case_check(item, prng)
  for (const item of [...dst_cases, random_case]) schedule_day_check(item)
  schedule_case_check(random_case, prng)

  const apia: ZoneOffset = (at_ms) => (at_ms < Date.UTC(2011, 11, 30, 10) ? -600 : 840)
  skipped_day_check('apia_skip', '2011-12-29', '2011-12-30', '2011-12-31', apia, prng)
  const skip_day = Date.UTC(2026, 0, 1) + prng.between(2, 360) * day_ms
  const skip_base = -60 * prng.between(10, 12)
  const skip_at = skip_day - skip_base * 60_000
  const rand_skip: ZoneOffset = (at_ms) => (at_ms < skip_at ? skip_base : skip_base + 1440)
  skipped_day_check(
    `rand_skip_${skip_base}`,
    date_format(skip_day - day_ms),
    date_format(skip_day),
    date_format(skip_day + day_ms),
    rand_skip,
    prng,
  )

  store_dst_run(dst_cases[0]!, 23 * 60 + 30, prng) // ny_fall 25h last-day final hour
  store_dst_run(dst_cases[1]!, 2 * 60 + 30, prng) // ny_spring skipped 02:30 & 23h end
  store_dst_run(dst_cases[2]!, 0, prng) // havana_spring skipped midnight
  store_dst_run(random_case, random_case.minutes[prng.below(random_case.minutes.length)]!, prng)
}
