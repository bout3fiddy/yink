import { assert } from '../shared/assert'
import { native_trail_max, type NativeMarker, type NativeTrail } from '../shared/native_scene'

export type NativeStep = { readonly sequence: number; readonly at: number }

export type NativeTimeline = {
  readonly undos: readonly NativeStep[]
  readonly redos: readonly NativeStep[]
  readonly undo_floor: number
  readonly redo_floor: number
  readonly seen: number
}

export type Counts = { readonly undos: number; readonly redos: number }
export type Next = 'agent' | 'person' | 'none'

export const native_steps_max = 8

assert(native_trail_max <= native_steps_max, 'every revision a trail names can be held')

export type Interruption = 'missed' | 'out_of_order'

export type Arrival = {
  readonly timeline: NativeTimeline
  readonly interruption: Interruption | null
}

export function timeline_create(seen: number): NativeTimeline {
  assert(Number.isSafeInteger(seen) && seen >= 0, 'a seen sequence is a count')

  const timeline = {
    undos: [],
    redos: [],
    undo_floor: 0,
    redo_floor: 0,
    seen,
  }
  assert(timeline.undos.length === 0 && timeline.redos.length === 0, 'history starts empty')
  return timeline
}

export function undo_next(timeline: NativeTimeline, undos: number): Next {
  const top = timeline.undos[timeline.undos.length - 1]
  assert(top === undefined || top.at >= timeline.undo_floor, 'a step lies above the floor')

  if (top !== undefined && undos <= top.at) return 'agent'

  return undos > timeline.undo_floor ? 'person' : 'none'
}

export function redo_next(timeline: NativeTimeline, redos: number): Next {
  const top = timeline.redos[timeline.redos.length - 1]
  assert(top === undefined || top.at >= timeline.redo_floor, 'a step lies above the floor')

  if (top !== undefined && redos <= top.at) return 'agent'

  return redos > timeline.redo_floor ? 'person' : 'none'
}

export function timeline_arrived(
  timeline: NativeTimeline,
  marker: NativeMarker,
  trail: NativeTrail | null,
  counts: Counts,
  reverting: number | null = null,
): Arrival {
  if (marker.sequence <= timeline.seen) return { timeline, interruption: null }

  const arrived_count = marker.sequence - timeline.seen
  const own = marker.reverts !== null && marker.reverts === reverting

  if (arrived_count === 1 && own) {
    return { timeline: { ...timeline, seen: marker.sequence }, interruption: null }
  }

  const arrived = arrived_count === 1 ? [marker] : (trail ?? []).slice(-arrived_count)

  if (arrived.length !== arrived_count) {
    return { timeline: barrier(timeline, counts, marker.sequence), interruption: 'missed' }
  }

  assert(arrived_count <= native_trail_max, 'a trail covers a bounded number of revisions')
  assert(arrived[0]?.sequence === timeline.seen + 1, 'a trail is unbroken up to its marker')
  let placed = timeline

  for (const revision of arrived) {
    const next = revision_placed(placed, revision, counts)

    if (next === null) {
      const ended = barrier(timeline, counts, marker.sequence)
      return { timeline: ended, interruption: 'out_of_order' }
    }

    placed = next
  }

  assert(placed.seen === marker.sequence, 'every arrived revision was placed')
  return { timeline: placed, interruption: null }
}

function revision_placed(
  timeline: NativeTimeline,
  revision: NativeMarker,
  counts: Counts,
): NativeTimeline | null {
  assert(revision.sequence === timeline.seen + 1, 'revisions are placed in the board’s order')

  const sequence = revision.sequence
  const holds = (step: NativeStep) => step.sequence === revision.reverts

  if (revision.reverts !== null && timeline.undos.some(holds)) {
    if (timeline.undos[timeline.undos.length - 1]?.sequence !== revision.reverts) return null

    const redos = [
      ...timeline.redos,
      { sequence, at: Math.max(counts.redos, timeline.redo_floor) },
    ].slice(-native_steps_max)
    return { ...timeline, undos: timeline.undos.slice(0, -1), redos, seen: sequence }
  }

  if (revision.reverts !== null && timeline.redos.some(holds)) {
    if (timeline.redos[timeline.redos.length - 1]?.sequence !== revision.reverts) return null

    return undo_pushed({ ...timeline, redos: timeline.redos.slice(0, -1) }, sequence, counts)
  }

  const pushed = undo_pushed(timeline, sequence, counts)
  assert(pushed.undos[pushed.undos.length - 1]?.sequence === sequence, 'the revision is on top')
  return { ...pushed, redos: [], redo_floor: counts.redos }
}

function undo_pushed(timeline: NativeTimeline, sequence: number, counts: Counts): NativeTimeline {
  const kept = timeline.undos.slice(Math.max(0, timeline.undos.length + 1 - native_steps_max))
  const dropped = timeline.undos[timeline.undos.length - kept.length - 1]
  const undo_floor =
    dropped === undefined
      ? timeline.undo_floor
      : Math.min(dropped.at, ...kept.map((step) => step.at))
  const undos = [...kept, { sequence, at: Math.max(counts.undos, undo_floor) }]
  assert(undos.length <= native_steps_max, 'steps are bounded')
  assert(sequence > timeline.seen, 'a placed revision is newer than any seen')
  return { ...timeline, undos, undo_floor, seen: sequence }
}

function barrier(timeline: NativeTimeline, counts: Counts, seen: number): NativeTimeline {
  assert(seen > timeline.seen, 'a barrier follows a newer marker')

  const ended = { ...timeline, undos: [], redos: [], seen }
  assert(counts.undos >= 0 && counts.redos >= 0, 'counts are counts')
  return { ...ended, undo_floor: counts.undos, redo_floor: counts.redos }
}

export function timeline_edited(timeline: NativeTimeline): NativeTimeline {
  if (timeline.redos.length === 0 && timeline.redo_floor === 0) return timeline

  return { ...timeline, redos: [], redo_floor: 0 }
}

export function timeline_reverted(
  timeline: NativeTimeline,
  direction: 'undo' | 'redo',
  target: number,
  sequence: number,
  counts: Counts,
): NativeTimeline {
  assert(target >= 1, 'a revert names a revision')
  assert(sequence > target, 'a revert is a newer revision')

  const from = direction === 'undo' ? timeline.undos : timeline.redos
  const top = from[from.length - 1]
  const rest = from.slice(0, -1)
  const base = timeline

  if (top === undefined || top.sequence !== target) {
    const ended = { ...base, undos: [], redos: [] }
    return { ...ended, undo_floor: counts.undos, redo_floor: counts.redos }
  }

  if (direction === 'undo') {
    const redos = [
      ...timeline.redos,
      { sequence, at: Math.max(counts.redos, timeline.redo_floor) },
    ].slice(-native_steps_max)
    return { ...base, undos: rest, redos }
  }

  const undos = [
    ...timeline.undos,
    { sequence, at: Math.max(counts.undos, timeline.undo_floor) },
  ].slice(-native_steps_max)
  return { ...base, redos: rest, undos }
}

export function timeline_ended(
  timeline: NativeTimeline,
  direction: 'undo' | 'redo',
  counts: Counts,
): NativeTimeline {
  assert(counts.undos >= 0 && counts.redos >= 0, 'counts are counts')

  if (direction === 'undo') return { ...timeline, undos: [], undo_floor: counts.undos }

  return { ...timeline, redos: [], redo_floor: counts.redos }
}

export function step_expired(timeline: NativeTimeline, direction: 'undo' | 'redo'): boolean {
  const steps = direction === 'undo' ? timeline.undos : timeline.redos
  const top = steps[steps.length - 1]
  assert(top === undefined || top.sequence <= timeline.seen, 'a held step has been seen')
  return top !== undefined && top.sequence <= timeline.seen - native_trail_max
}
