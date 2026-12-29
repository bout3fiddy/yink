// A grant lasts for one admission. A release forgets completed work without stopping it.
// Ending the grant first makes it unavailable, even to callbacks that run during teardown.
import { assert } from '../shared/assert'
import { elapsed_monotonic_ms, type Time, type TimerHandle } from '../shared/time'

type Stop = () => void
type Admission = {
  kind: 'device' | 'guest' | 'agent' | 'worker'
  id: string
  time: Time
  board?: string
  until_ms?: number // Deadline in elapsed milliseconds on this grant’s clock.
}

export type Grant = Readonly<Pick<Admission, 'kind' | 'id' | 'time'> & {
  board: string | null
  until_ms: number | null
  live: boolean
  signal: AbortSignal
  owned: number
  end: Stop
  own: (stop: Stop) => Stop | null
}>

export function grant_open({ kind, id, time, board, until_ms }: Admission): Grant {
  assert(id.length > 0, 'a grant names its holder')
  assert(until_ms === undefined || Number.isFinite(until_ms), 'a lease has a deadline')
  const controller = new AbortController()
  const { signal } = controller
  const work = new Set<{ stop: Stop }>()
  let timer: TimerHandle | undefined

  const end = () => {
    if (signal.aborted) return
    if (timer !== undefined) time.timeout_clear(timer)
    controller.abort()
    // Set iteration skips work released by a preceding callback.
    let failed: unknown
    let threw = false
    for (const item of work) {
      try {
        item.stop()
      } catch (error) {
        if (!threw) [failed, threw] = [error, true]
      }
    }
    work.clear()
    if (threw) throw failed
  }
  // The platform bounds a single wait. An early callback also waits out the remainder.
  const watch = () => {
    if (until_ms === undefined) return
    const left_ms = until_ms - elapsed_monotonic_ms(time)
    if (left_ms <= 0) return end()
    timer = time.timeout_set(watch, Math.min(left_ms, 2 ** 31 - 1), true)
  }
  watch()
  return {
    kind, id, time, board: board ?? null, until_ms: until_ms ?? null, signal, end,
    get live() {
      // A late timer must not leave the lease open for one more turn.
      if (until_ms !== undefined && elapsed_monotonic_ms(time) >= until_ms) end()
      return !signal.aborted
    },
    get owned() {
      return signal.aborted ? 0 : work.size
    },
    own(stop) {
      if (!this.live) {
        stop()
        return null
      }
      const item = { stop }
      assert(!signal.aborted, 'only a live grant can take work')
      work.add(item)
      return () => work.delete(item)
    },
  }
}

export const grant_end = (grant: Grant) => grant.end()
export const grant_own = (grant: Grant, stop: Stop) => grant.own(stop)

export function grant_timer(grant: Grant, run: Stop, delay_ms: number): Stop | null {
  assert(Number.isFinite(delay_ms) && delay_ms >= 0, 'a timer waits a finite interval')
  const { time } = grant
  let timer: TimerHandle | undefined
  const clear = () => {
    if (timer !== undefined) time.timeout_clear(timer)
    timer = undefined
  }
  const release = grant_own(grant, clear)
  if (!release) return null
  timer = time.timeout_set(() => {
    const live = timer !== undefined
    timer = undefined
    release()
    if (live && grant.live) run()
  }, delay_ms, true)
  return () => { release(); clear() }
}

type Place<T> = { grant: Grant; release: Stop; close: Stop; data: T }
type Taken = { ok: true; release: Stop } | { ok: false; reason: 'taken' | 'full' | 'ended' }

const owner_share = (grant: Grant) => grant.kind === 'device'

export function grant_places_open<T = undefined>(total_max: number, guests_max: number) {
  assert(Number.isSafeInteger(total_max) && total_max > 0, 'a board has room')
  assert(guests_max >= 0 && guests_max < total_max, 'guests leave owner room')
  assert(Number.isSafeInteger(guests_max), 'guest places are whole')
  const sessions = new Map<string, Place<T>>()
  return {
    sessions, total_max, guests_max,
    get total() { return sessions.size },
    get guests() {
      let count = 0
      for (const one of sessions.values()) if (!owner_share(one.grant)) count++
      return count
    },
  }
}

export function grant_place_take<T>(
  places: ReturnType<typeof grant_places_open<T>>,
  grant: Grant,
  session_id: string,
  close: Stop,
  ...data: undefined extends T ? [] : [T]
): Taken {
  if (!grant.live) {
    close()
    return { ok: false, reason: 'ended' }
  }
  const { sessions, total_max, guests_max } = places
  assert(session_id.length > 0, 'a connection names its session')
  const prior = sessions.get(session_id)
  if (prior) {
    if (prior.grant !== grant) return { ok: false, reason: 'taken' }
  } else if (places.total >= total_max || (!owner_share(grant) && places.guests >= guests_max)) {
    return { ok: false, reason: 'full' }
  }
  const release = () => {
    if (sessions.get(session_id)?.release !== release) return
    sessions.delete(session_id)
    detach?.()
  }
  const detach = grant_own(grant, () => { release(); close() })
  if (!detach) return { ok: false, reason: 'ended' }
  prior?.release()
  assert(!sessions.has(session_id), 'the prior socket has given up its place')
  sessions.set(session_id, { grant, release, close, data: data[0] as T })
  assert(places.total <= total_max, 'each connection has a place')
  assert(places.guests <= guests_max, 'guest places are shared across grants')
  prior?.close()
  return { ok: true, release }
}
