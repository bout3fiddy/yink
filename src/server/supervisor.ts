// One logical worker, one grant per physical attempt (formal/Resume.tla).
// Silence ends the attempt's grant and stops its child once; only its exit starts a replacement,
// while the owner remains live, and quiet persists until genuine progress.

import { assert } from '../shared/assert'
import { grant_open, grant_timer, type Grant } from './grant'

type Stop = () => void

export type Run = {
  readonly grant: Grant
  step(): boolean
  rest(): boolean
  exited(): void
}

export type Worker = {
  readonly step_ms: number | null
  readonly quiet: boolean
  stop(): void
}

type Attempt = {
  readonly grant: Grant
  armed_ms: number | null
  timer: Stop | null
  release_stop: Stop | null
  finished: boolean
}

type WorkerState = {
  readonly owner: Grant
  readonly id: string
  readonly quiet_ms: number
  readonly start: (run: Run) => Stop
  wanted: boolean
  step_ms: number | null
  step_elapsed_ms: number | null
  current: Attempt | null
  release_owner: Stop | null
}

function attempt_disarm(attempt: Attempt): void {
  assert(attempt.armed_ms === null || attempt.armed_ms >= 0, 'an armed time is non-negative')
  assert(attempt.timer === null || typeof attempt.timer === 'function', 'a timer cancels')
  const cancel = attempt.timer
  attempt.timer = null
  attempt.armed_ms = null
  cancel?.()
}

function attempt_silence(state: WorkerState, attempt: Attempt): void {
  assert(state.quiet_ms > 0, 'silence follows a positive interval')
  if (state.current !== attempt || !attempt.grant.live) return

  attempt_disarm(attempt)
  attempt.grant.end()
  assert(!attempt.grant.live, 'silence revokes the attempt grant')
}

function attempt_watch(state: WorkerState, attempt: Attempt): void {
  assert(state.quiet_ms > 0, 'silence follows a positive interval')
  if (!state.owner.live || state.current !== attempt || !attempt.grant.live) return
  if (attempt.armed_ms === null) return

  const left_ms = attempt.armed_ms + state.quiet_ms - state.owner.time.elapsed_ms()
  assert(Number.isFinite(left_ms), 'remaining silence time is finite')
  if (left_ms > 0) {
    const wait_ms = Math.min(left_ms, 2 ** 31 - 1)
    attempt.timer = grant_timer(attempt.grant, () => attempt_watch(state, attempt), wait_ms)
    return
  }
  attempt_silence(state, attempt)
}

function attempt_arm(state: WorkerState, attempt: Attempt): void {
  assert(attempt.grant.live, 'only a live attempt arms a silence clock')
  attempt_disarm(attempt)
  const elapsed_ms = state.owner.time.elapsed_ms()
  assert(Number.isFinite(elapsed_ms) && elapsed_ms >= 0, 'the clock reads a finite elapsed time')
  attempt.armed_ms = elapsed_ms
  const wait_ms = Math.min(state.quiet_ms, 2 ** 31 - 1)
  attempt.timer = grant_timer(attempt.grant, () => attempt_watch(state, attempt), wait_ms)
}

function deadline_check(state: WorkerState): void {
  assert(state.quiet_ms > 0, 'a worker watches a positive interval')
  // Reading owner.live enforces an expired owner lease before checking the worker.
  if (!state.owner.live) return

  const attempt = state.current
  if (attempt === null || attempt.armed_ms === null) return

  const elapsed_ms = state.owner.time.elapsed_ms() - attempt.armed_ms
  assert(Number.isFinite(elapsed_ms) && elapsed_ms >= 0, 'elapsed time does not go backwards')
  if (elapsed_ms >= state.quiet_ms) attempt_silence(state, attempt)
}

function worker_stop(state: WorkerState): void {
  assert(state.quiet_ms > 0, 'a stopped worker had a bound')
  if (!state.wanted) return

  state.wanted = false
  state.step_ms = null
  state.step_elapsed_ms = null
  const attempt = state.current
  state.current = null
  const release = state.release_owner
  state.release_owner = null
  release?.()
  if (attempt !== null) {
    attempt_disarm(attempt)
    attempt.grant.end()
  }
  assert(state.current === null && state.step_ms === null, 'a stopped worker keeps no state')
  assert(state.step_elapsed_ms === null, 'a stopped worker keeps no elapsed step')
}

function attempt_progress(state: WorkerState, attempt: Attempt, working: boolean): boolean {
  assert(typeof working === 'boolean', 'progress says whether the worker is working')
  deadline_check(state)
  if (state.current !== attempt || !attempt.grant.live) return false

  if (working) {
    state.step_ms = state.owner.time.now_ms()
    state.step_elapsed_ms = state.owner.time.elapsed_ms()
    attempt_arm(state, attempt)
  } else {
    state.step_ms = null
    state.step_elapsed_ms = null
    attempt_disarm(attempt)
  }
  assert(
    working
      ? state.step_ms !== null && state.step_elapsed_ms !== null
      : state.step_ms === null && state.step_elapsed_ms === null,
    'step matches work state',
  )
  return true
}

function attempt_exit(state: WorkerState, attempt: Attempt): void {
  assert(state.quiet_ms > 0, 'an exit belongs to a bounded worker')
  deadline_check(state)
  if (state.current !== attempt) return

  if (attempt.grant.live) {
    // A normal exit releases without calling the process stop callback.
    state.wanted = false
    state.step_ms = null
    state.step_elapsed_ms = null
    state.current = null
    attempt.finished = true
    const release_stop = attempt.release_stop
    attempt.release_stop = null
    release_stop?.()
    attempt_disarm(attempt)
    const release_owner = state.release_owner
    state.release_owner = null
    release_owner?.()
    attempt.grant.end()
    assert(!attempt.grant.live, 'normal exit closes the attempt grant')
    return
  }

  if (state.wanted && state.owner.live) attempt_launch(state)
}

function attempt_launch(state: WorkerState): void {
  assert(state.wanted && state.owner.live, 'only a wanted live owner launches a worker')
  const { owner, id } = state
  const grant = grant_open({
    kind: 'worker',
    id,
    time: owner.time,
    ...(owner.board !== null && { board: owner.board }),
  })
  const attempt: Attempt = {
    grant,
    armed_ms: null,
    timer: null,
    release_stop: null,
    finished: false,
  }
  state.current = attempt
  attempt_arm(state, attempt)
  const run: Run = {
    grant,
    step: () => attempt_progress(state, attempt, true),
    rest: () => attempt_progress(state, attempt, false),
    exited: () => attempt_exit(state, attempt),
  }
  let stop_fn: Stop
  try {
    stop_fn = state.start(run)
  } catch (error) {
    attempt.finished = true
    worker_stop(state)
    throw error
  }
  assert(typeof stop_fn === 'function', 'start returns a stop callback')
  if (!attempt.finished) attempt.release_stop = grant.own(stop_fn)
}

export function worker_open(
  owner: Grant,
  id: string,
  quiet_ms: number,
  start: (run: Run) => Stop,
): Worker | null {
  assert(id.length > 0, 'a worker names its role')
  assert(Number.isFinite(quiet_ms) && quiet_ms > 0, 'a worker has a positive quiet limit')
  assert(typeof start === 'function', 'a worker has a start callback')
  if (!owner.live) return null

  const state: WorkerState = {
    owner,
    id,
    quiet_ms,
    start,
    wanted: true,
    step_ms: owner.time.now_ms(),
    step_elapsed_ms: owner.time.elapsed_ms(),
    current: null,
    release_owner: null,
  }
  const release = owner.own(() => worker_stop(state))
  if (release === null) return null

  state.release_owner = release
  attempt_launch(state)
  return {
    get step_ms() {
      deadline_check(state)
      return state.step_ms
    },
    get quiet() {
      deadline_check(state)
      return (
        state.step_elapsed_ms !== null &&
        owner.time.elapsed_ms() - state.step_elapsed_ms >= quiet_ms
      )
    },
    stop: () => worker_stop(state),
  }
}
