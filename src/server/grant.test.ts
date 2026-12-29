// Specification tests for Grant (formal/Grant.tla): one grant per device, guest, agent or
// worker, on an injected clock. A grant owns every socket, held read, wait, timer, upload and
// board connection place made under it. Ending a grant or reaching its lease end aborts all
// owned work synchronously and returns its space at once.

import { expect, spyOn, test } from 'bun:test'
import type { Time, TimerHandle } from '../shared/time'
import { VirtualTime } from '../simulation/virtual_time'
import {
  grant_end,
  grant_open,
  grant_own,
  grant_place_take,
  grant_places_open,
  grant_timer,
  type Grant,
} from './grant'

function manual_clock(start_ms = 0) {
  let now = start_ms
  let next_id = 0
  const timers = new Map<number, { run: () => void; delay_ms: number }>()
  let order = 0
  const time: Time = {
    now_ms: () => now,
    elapsed_ms: () => now,
    order_next: () => ++order,
    timeout_set(run, delay_ms) {
      const id = ++next_id
      timers.set(id, { run, delay_ms })
      return id as unknown as TimerHandle
    },
    timeout_clear(handle) {
      timers.delete(handle as unknown as number)
    },
  }
  return {
    time,
    set_now: (ms: number) => {
      now = ms
    },
    pending: () => timers.size,
    delays: () => [...timers.values()].map((entry) => entry.delay_ms),
    fire_all() {
      for (const [id, entry] of [...timers.entries()]) {
        if (!timers.delete(id)) continue
        entry.run()
      }
    },
    fire_last() {
      const entries = [...timers.entries()]
      const last = entries[entries.length - 1]
      if (!last) return
      timers.delete(last[0])
      last[1].run()
    },
  }
}

function take_ok(
  places: ReturnType<typeof grant_places_open>,
  grant: Grant,
  session_id: string,
  close: () => void,
) {
  const outcome = grant_place_take(places, grant, session_id, close)
  expect(outcome.ok).toBe(true)
  if (!outcome.ok) throw new Error(`expected place ${session_id}, got ${outcome.reason}`)
  return outcome.release
}

test('grant_open binds identity, scope and optional lease on an injected clock', () => {
  const clock = manual_clock(1_000)
  const device = grant_open({ kind: 'device', id: 'dev-1', time: clock.time })
  const guest = grant_open({
    kind: 'guest', id: 'guest-1', board: 'board-a', time: clock.time, until_ms: 5_000,
  })
  const agent = grant_open({ kind: 'agent', id: 'agent-1', board: 'board-a', time: clock.time })
  const worker = grant_open({ kind: 'worker', id: 'direct-1', time: clock.time })

  expect(device).toMatchObject({ kind: 'device', id: 'dev-1', board: null, until_ms: null })
  expect(guest).toMatchObject({ kind: 'guest', id: 'guest-1', board: 'board-a', until_ms: 5_000 })
  expect(agent).toMatchObject({ kind: 'agent', id: 'agent-1', board: 'board-a', until_ms: null })
  expect(worker).toMatchObject({ kind: 'worker', id: 'direct-1', board: null, until_ms: null })
  expect([device, guest, agent, worker].every((one) => one.live && !one.signal.aborted)).toBe(true)
  expect([device, guest, agent, worker].every((one) => one.owned === 0)).toBe(true)
  expect(clock.pending()).toBe(1)
  expect(clock.delays()).toEqual([4_000])

  grant_end(guest)
  expect(clock.pending()).toBe(0)
})

test('grants never call Date.now, setTimeout or clearTimeout directly', () => {
  const clock = new VirtualTime()
  const now_spy = spyOn(Date, 'now')
  const set_spy = spyOn(globalThis, 'setTimeout')
  const clear_spy = spyOn(globalThis, 'clearTimeout')
  try {
    const start = clock.now_ms()
    const until_ms = clock.elapsed_ms() + 1_000
    const grant = grant_open({ kind: 'guest', id: 'g1', time: clock, until_ms })
    const places = grant_places_open(4, 2)
    let closed = 0
    let timed = 0
    const release = grant_own(grant, () => { closed += 1 })
    const cancel = grant_timer(grant, () => { timed += 1 }, 200)
    const release_place = take_ok(places, grant, 'tab-1', () => { closed += 1 })
    expect(release).not.toBeNull()
    expect(cancel).not.toBeNull()

    while (clock.run_next(start + 200)) {}
    expect(timed).toBe(1)
    release!()
    release_place()
    grant_end(grant)

    expect(closed).toBe(0)
    expect(now_spy).not.toHaveBeenCalled()
    expect(set_spy).not.toHaveBeenCalled()
    expect(clear_spy).not.toHaveBeenCalled()
  } finally {
    now_spy.mockRestore()
    set_spy.mockRestore()
    clear_spy.mockRestore()
  }
})

test('grant_end aborts signal and every owned resource synchronously once', () => {
  const clock = manual_clock(0)
  const grant = grant_open({ kind: 'device', id: 'dev-1', time: clock.time })
  const events: string[] = []
  grant.signal.addEventListener('abort', () => events.push('signal'))

  const r1 = grant_own(grant, () => events.push('socket'))
  const r2 = grant_own(grant, () => events.push('held'))
  const r3 = grant_own(grant, () => events.push('upload'))
  expect(r1 && r2 && r3).toBeTruthy()
  expect(grant.owned).toBe(3)

  // Normal completion detaches without stopping; repeated release is a no-op.
  r2!()
  r2!()
  expect(grant.owned).toBe(2)

  grant_end(grant)
  grant_end(grant)
  expect(grant.live).toBe(false)
  expect(grant.signal.aborted).toBe(true)
  expect(grant.owned).toBe(0)
  expect(events).toEqual(['signal', 'socket', 'upload'])

  // Releasing after end does nothing.
  r1!()
  r3!()
  expect(events).toEqual(['signal', 'socket', 'upload'])
})

test('identical stop callbacks own independent slots on the grant', () => {
  const clock = manual_clock(0)
  const grant = grant_open({ kind: 'device', id: 'dev-1', time: clock.time })
  let stops = 0
  const stop = () => {
    stops += 1
  }
  const first = grant_own(grant, stop)
  const second = grant_own(grant, stop)
  expect(grant.owned).toBe(2)

  first!()
  expect(grant.owned).toBe(1)
  grant_end(grant)
  expect(stops).toBe(1)
  second!()
  expect(stops).toBe(1)
})

test('re-entrant release, own and end during grant_end stay consistent', () => {
  const clock = manual_clock(0)
  const grant = grant_open({ kind: 'device', id: 'dev-1', time: clock.time })
  const seen: string[] = []
  let release_second: (() => void) | null = null

  grant.signal.addEventListener('abort', () => {
    expect(grant.live).toBe(false)
    expect(grant.owned).toBe(0)
    seen.push('abort')
  })
  grant_own(grant, () => {
    seen.push('first')
    expect(grant.live).toBe(false)
    expect(grant.signal.aborted).toBe(true)
    release_second?.()
    grant_end(grant)
    const late = grant_own(grant, () => seen.push('late-sync'))
    expect(late).toBeNull()
  })
  release_second = grant_own(grant, () => seen.push('second'))

  grant_end(grant)
  expect(grant.owned).toBe(0)
  expect(seen).toEqual(['abort', 'first', 'late-sync'])
})

test('a self-revoking request can detach itself while ending all other owned work', () => {
  const clock = manual_clock(0)
  const grant = grant_open({ kind: 'device', id: 'dev-1', time: clock.time })
  let self_aborted = 0
  let other_closed = 0
  const release_self = grant_own(grant, () => { self_aborted += 1 })
  grant_own(grant, () => { other_closed += 1 })

  release_self!()
  grant_end(grant)
  expect(self_aborted).toBe(0)
  expect(other_closed).toBe(1)
  expect(grant.live).toBe(false)
})

test('ending a guest grant aborts its waiting held read before a board change wakes it', () => {
  const clock = manual_clock(0)
  const guest = grant_open({
    kind: 'guest', id: 'g1', board: 'b1', time: clock.time, until_ms: 500,
  })
  const state: { woke: 'none' | 'data' | 'aborted'; listener: (() => void) | null } = {
    woke: 'none',
    listener: null,
  }
  state.listener = () => { state.woke = 'data' }

  const release = grant_own(guest, () => {
    state.listener = null
    state.woke = 'aborted'
  })
  expect(release).not.toBeNull()

  grant_end(guest)
  // A board change arrives immediately after kick: the detached reader never delivers fresh data.
  state.listener?.()
  expect(state.woke).toBe('aborted')
  expect(guest.signal.aborted).toBe(true)
})

test('ending a device grant aborts multi-step async writes and persistent refreshes', async () => {
  const clock = manual_clock(0)
  const device = grant_open({ kind: 'device', id: 'dev-1', time: clock.time })
  const step_one = Promise.withResolvers<void>()
  let committed = 0
  let refreshed = 0

  const install = (async () => {
    const state = { aborted: false }
    const release = grant_own(device, () => { state.aborted = true })
    if (release === null) return
    await step_one.promise
    if (state.aborted || device.signal.aborted) return
    committed += 1
    release()
  })()

  const refresh = (async () => {
    const state = { aborted: false }
    const release = grant_own(device, () => { state.aborted = true })
    if (release === null) return
    await step_one.promise
    if (state.aborted || device.signal.aborted) return
    refreshed += 1
    release()
  })()

  expect(device.owned).toBe(2)
  grant_end(device)
  step_one.resolve()
  await Promise.all([install, refresh])
  expect(committed).toBe(0)
  expect(refreshed).toBe(0)
})

test('ending a device grant removes queued work before its turn runs', async () => {
  const clock = manual_clock(0)
  const device = grant_open({ kind: 'device', id: 'dev-1', time: clock.time })
  const blocker = Promise.withResolvers<void>()
  const queue: Array<() => void> = []
  let ran = 0

  const job = () => {
    ran += 1
  }
  queue.push(job)
  const release = grant_own(device, () => {
    const at = queue.indexOf(job)
    if (at >= 0) queue.splice(at, 1)
  })
  expect(release).not.toBeNull()

  grant_end(device)
  blocker.resolve()
  await blocker.promise
  for (const next of queue) next()

  expect(queue).toEqual([])
  expect(ran).toBe(0)
})

test('ending a device grant aborts a stalled streaming upload and frees its space at once', () => {
  const clock = manual_clock(0)
  const device = grant_open({ kind: 'device', id: 'dev-1', time: clock.time })
  const upload = { reserved_slots: 1, partial_files: 1, cancelled: false }

  const release = grant_own(device, () => {
    upload.cancelled = true
    upload.partial_files -= 1
    upload.reserved_slots -= 1
  })
  expect(release).not.toBeNull()

  // Sender stalls mid-body and never closes; forgetting the device reclaims space synchronously.
  grant_end(device)
  expect(upload.cancelled).toBe(true)
  expect(upload.partial_files).toBe(0)
  expect(upload.reserved_slots).toBe(0)
  expect(device.owned).toBe(0)
})

test('a request bound to device and worker grants ends when either scope stops', () => {
  const clock = manual_clock(0)
  const device = grant_open({ kind: 'device', id: 'dev-1', time: clock.time })
  const worker = grant_open({ kind: 'worker', id: 'direct', time: clock.time })
  const request = grant_open({ kind: 'worker', id: 'req-1', time: clock.time })
  let recorded = 0

  const detach_device = grant_own(device, () => grant_end(request))
  const detach_worker = grant_own(worker, () => grant_end(request))
  grant_own(request, () => {
    detach_device?.()
    detach_worker?.()
  })
  expect(device.owned).toBe(1)
  expect(worker.owned).toBe(1)

  // Stopping the worker scope aborts the request even while the device remains paired.
  grant_end(worker)
  expect(device.live).toBe(true)
  expect(device.owned).toBe(0)
  expect(request.live).toBe(false)
  if (request.live) recorded += 1
  expect(recorded).toBe(0)

  // Stopping the device grant also aborts the request while the worker scope stays live.
  const req_dev = grant_open({ kind: 'worker', id: 'req-dev', time: clock.time })
  const worker2 = grant_open({ kind: 'worker', id: 'direct-2', time: clock.time })
  const dd = grant_own(device, () => grant_end(req_dev))
  const dw = grant_own(worker2, () => grant_end(req_dev))
  grant_own(req_dev, () => {
    dd?.()
    dw?.()
  })
  grant_end(device)
  expect(worker2.live).toBe(true)
  expect(worker2.owned).toBe(0)
  expect(req_dev.live).toBe(false)

  // Normal completion detaches cleanly from both parent grants.
  const device2 = grant_open({ kind: 'device', id: 'dev-2', time: clock.time })
  const req2 = grant_open({ kind: 'worker', id: 'req-2', time: clock.time })
  const d1 = grant_own(device2, () => grant_end(req2))
  const d2 = grant_own(worker2, () => grant_end(req2))
  grant_own(req2, () => {
    d1?.()
    d2?.()
  })
  grant_end(req2)
  expect(device2.owned).toBe(0)
  expect(worker2.owned).toBe(0)
})

test('a leased guest grant closes live sockets when VirtualTime reaches expiry', () => {
  const clock = new VirtualTime()
  const start = clock.now_ms()
  const ttl_ms = 4 * 60 * 60 * 1000
  const until_ms = clock.elapsed_ms() + ttl_ms
  const guest = grant_open({ kind: 'guest', id: 'g1', time: clock, until_ms })
  const closed: string[] = []
  expect(grant_own(guest, () => closed.push('socket-1'))).not.toBeNull()
  expect(grant_own(guest, () => closed.push('held-read'))).not.toBeNull()

  while (clock.run_next(start + ttl_ms - 1)) {}
  expect(guest.live).toBe(true)
  expect(closed).toEqual([])

  while (clock.run_next(start + ttl_ms)) {}
  expect(guest.live).toBe(false)
  expect(guest.signal.aborted).toBe(true)
  expect(guest.owned).toBe(0)
  expect(closed.sort()).toEqual(['held-read', 'socket-1'])
})

test('grant_open with an already-past lease returns an ended grant and arms no timer', () => {
  const clock = manual_clock(5_000)
  const expired = grant_open({ kind: 'guest', id: 'g1', time: clock.time, until_ms: 5_000 })
  expect(expired.live).toBe(false)
  expect(expired.signal.aborted).toBe(true)
  expect(clock.pending()).toBe(0)

  let stopped = 0
  expect(grant_own(expired, () => { stopped += 1 })).toBeNull()
  expect(stopped).toBe(1)
})

test('revocation before open closes a guest or device socket synchronously on grant_own', () => {
  const clock = manual_clock(0)
  const guest = grant_open({ kind: 'guest', id: 'g1', time: clock.time, until_ms: 10_000 })
  const device = grant_open({ kind: 'device', id: 'dev-1', time: clock.time })

  grant_end(guest)
  grant_end(device)

  const closed: number[] = []
  expect(grant_own(guest, () => closed.push(4002))).toBeNull()
  expect(grant_own(device, () => closed.push(4001))).toBeNull()
  expect(closed).toEqual([4002, 4001])
  expect(guest.owned).toBe(0)
  expect(device.owned).toBe(0)
})

test('lease expiry between upgrade and open closes synchronously before the timer runs', () => {
  const clock = manual_clock(0)
  const guest = grant_open({ kind: 'guest', id: 'g1', time: clock.time, until_ms: 1_000 })
  expect(clock.pending()).toBe(1)

  // Clock advances past lease end without the due timer having run yet.
  clock.set_now(1_000)
  const closed: number[] = []
  expect(grant_own(guest, () => closed.push(4002))).toBeNull()

  expect(closed).toEqual([4002])
  expect(guest.live).toBe(false)
  expect(guest.signal.aborted).toBe(true)
  expect(clock.pending()).toBe(0)
})

test('a second socket opening after lease end beside a live socket closes both at once', () => {
  const clock = manual_clock(0)
  const guest = grant_open({ kind: 'guest', id: 'g1', time: clock.time, until_ms: 1_000 })
  const closed: string[] = []
  expect(grant_own(guest, () => closed.push('first'))).not.toBeNull()
  expect(closed).toEqual([])

  // Clock passes deadline while first socket is still live and its lease timer has not fired.
  clock.set_now(1_000)
  expect(grant_own(guest, () => closed.push('second'))).toBeNull()

  expect(closed).toEqual(['first', 'second'])
  expect(guest.live).toBe(false)
  expect(guest.owned).toBe(0)
  expect(clock.pending()).toBe(0)
})

test('reading grant.live after clock jump ends the grant and closes owned sockets at once', () => {
  const clock = manual_clock(0)
  const guest = grant_open({ kind: 'guest', id: 'g1', time: clock.time, until_ms: 1_000 })
  let closed = 0
  expect(grant_own(guest, () => { closed += 1 })).not.toBeNull()

  clock.set_now(1_000)
  expect(guest.live).toBe(false)
  expect(closed).toBe(1)
  expect(guest.signal.aborted).toBe(true)
  expect(clock.pending()).toBe(0)
})

test('an early lease timer after clock setback keeps the grant live and rearms', () => {
  const clock = manual_clock(0)
  const guest = grant_open({ kind: 'guest', id: 'g1', time: clock.time, until_ms: 10_000 })
  let closed = 0
  expect(grant_own(guest, () => { closed += 1 })).not.toBeNull()

  // Clock was set back: timer fires while now < until_ms.
  clock.set_now(6_000)
  clock.fire_all()
  expect(guest.live).toBe(true)
  expect(guest.signal.aborted).toBe(false)
  expect(closed).toBe(0)
  expect(clock.pending()).toBe(1)
  expect(clock.delays()).toEqual([4_000])

  clock.set_now(10_000)
  clock.fire_all()
  expect(guest.live).toBe(false)
  expect(closed).toBe(1)
  expect(clock.pending()).toBe(0)
})

test('grant_timer runs while live, cancels on grant_end, and never runs after expiry', () => {
  const clock = manual_clock(0)
  const guest = grant_open({ kind: 'guest', id: 'g1', time: clock.time, until_ms: 1_000 })
  const ran: string[] = []

  const c1 = grant_timer(guest, () => ran.push('one'), 100)
  const c2 = grant_timer(guest, () => ran.push('two'), 200)
  expect(c1 && c2).toBeTruthy()
  expect(guest.owned).toBe(2)

  c1!()
  expect(guest.owned).toBe(1)
  clock.set_now(200)
  clock.fire_last()
  expect(ran).toEqual(['two'])
  expect(guest.owned).toBe(0)

  // A timer cleared by grant_end never fires.
  expect(grant_timer(guest, () => ran.push('never'), 100)).not.toBeNull()
  grant_end(guest)
  clock.fire_all()
  expect(ran).toEqual(['two'])
  expect(grant_timer(guest, () => ran.push('late'), 10)).toBeNull()

  // A timer firing after a clock jump past lease end (before the lease timer runs)
  // ends the grant synchronously instead of running its callback.
  const guest2 = grant_open({ kind: 'guest', id: 'g2', time: clock.time, until_ms: 500 })
  expect(grant_timer(guest2, () => ran.push('expired'), 100)).not.toBeNull()
  clock.set_now(500)
  clock.fire_last()
  expect(ran).toEqual(['two'])
  expect(guest2.live).toBe(false)
  expect(clock.pending()).toBe(0)
})

test('grant_place_take binds session ids to their grant and blocks takeover', () => {
  const clock = manual_clock(0)
  const owner = grant_open({ kind: 'device', id: 'owner', time: clock.time })
  const guest_a = grant_open({ kind: 'guest', id: 'ga', time: clock.time, until_ms: 10_000 })
  const guest_b = grant_open({ kind: 'guest', id: 'gb', time: clock.time, until_ms: 10_000 })
  const places = grant_places_open(4, 2)
  const closed: string[] = []

  let owner_release: () => void = () => {}
  owner_release = take_ok(places, owner, 'tab-1', () => {
    closed.push('owner-1')
    // Re-entrant close callback releasing its own prior place must not drop the replacement.
    owner_release()
  })

  // Another grant reusing the same session id is refused and leaves the owner open.
  expect(grant_place_take(places, guest_a, 'tab-1', () => closed.push('guest-a'))).toEqual({
    ok: false, reason: 'taken',
  })
  expect(closed).toEqual([])
  expect(places.total).toBe(1)

  // The owning grant itself can reconnect on the same session id, closing its prior socket.
  const owner_release2 = take_ok(places, owner, 'tab-1', () => closed.push('owner-2'))
  expect(closed).toEqual(['owner-1'])
  expect(places.total).toBe(1)

  // Guest A cannot be evicted by Guest B or by another grant (including owner).
  take_ok(places, guest_a, 'visit-1', () => closed.push('ga-1'))
  expect(grant_place_take(places, guest_b, 'visit-1', () => closed.push('gb-1'))).toEqual({
    ok: false, reason: 'taken',
  })
  expect(grant_place_take(places, owner, 'visit-1', () => closed.push('o-steal'))).toEqual({
    ok: false, reason: 'taken',
  })
  expect(places.total).toBe(2)
  expect(places.guests).toBe(1)

  // Once released or ended, another grant may claim the freed session id.
  owner_release2()
  expect(places.total).toBe(1)
  const gb_release = take_ok(places, guest_b, 'tab-1', () => closed.push('gb-2'))
  expect(places.total).toBe(2)
  expect(places.guests).toBe(2)
  grant_end(guest_a)
  expect(closed).toEqual(['owner-1', 'ga-1'])
  const o_after = take_ok(places, owner, 'visit-1', () => closed.push('o-after'))
  o_after()
  gb_release()
  expect(places.total).toBe(0)
  expect(places.guests).toBe(0)
})

test('guest places share guests_max across guests, leave owner room, and end frees all', () => {
  const clock = manual_clock(0)
  const owner = grant_open({ kind: 'device', id: 'owner', time: clock.time })
  const guest_a = grant_open({ kind: 'guest', id: 'ga', time: clock.time, until_ms: 10_000 })
  const guest_b = grant_open({ kind: 'guest', id: 'gb', time: clock.time, until_ms: 10_000 })
  const places = grant_places_open(4, 2)
  const closed: string[] = []

  take_ok(places, guest_a, 'g-0', () => closed.push('g-0'))
  take_ok(places, guest_b, 'g-1', () => closed.push('g-1'))
  expect(places.guests).toBe(2)

  // Another distinct guest session is refused across all guests, leaving room for the owner.
  expect(grant_place_take(places, guest_a, 'g-2', () => closed.push('g-2'))).toEqual({
    ok: false, reason: 'full',
  })
  expect(closed).toEqual([])

  // Reconnecting an existing session of the same guest succeeds even at guests_max.
  take_ok(places, guest_a, 'g-0', () => closed.push('g-0-next'))
  expect(closed).toEqual(['g-0'])
  expect(places.guests).toBe(2)

  // Owner fills its reserved places, and any further connection hits total_max.
  const o0 = take_ok(places, owner, 'o-0', () => closed.push('o-0'))
  const o1 = take_ok(places, owner, 'o-1', () => closed.push('o-1'))
  expect(places.total).toBe(4)
  expect(grant_place_take(places, owner, 'o-2', () => closed.push('o-2'))).toEqual({
    ok: false, reason: 'full',
  })

  // Ending each guest grant closes its sockets synchronously and returns its places.
  grant_end(guest_a)
  expect(places.guests).toBe(1)
  expect(places.total).toBe(3)
  grant_end(guest_b)
  expect(closed.slice(1).sort()).toEqual(['g-0-next', 'g-1'])
  expect(places.guests).toBe(0)
  expect(places.total).toBe(2)

  // Taking a place on an ended or clock-expired grant closes synchronously and returns ended.
  const late: string[] = []
  expect(grant_place_take(places, guest_a, 'g-late', () => late.push('g-late'))).toEqual({
    ok: false, reason: 'ended',
  })
  expect(late).toEqual(['g-late'])

  const guest2 = grant_open({ kind: 'guest', id: 'g2', time: clock.time, until_ms: 1_000 })
  take_ok(places, guest2, 'g2-a', () => late.push('g2-a'))
  clock.set_now(1_000)
  expect(grant_place_take(places, guest2, 'g2-b', () => late.push('g2-b'))).toEqual({
    ok: false, reason: 'ended',
  })
  expect(late).toEqual(['g-late', 'g2-a', 'g2-b'])
  expect(places.guests).toBe(0)
  expect(places.total).toBe(2)
  o0()
  o1()
})

test('agent and worker grants share the guest places and leave the owner room', () => {
  const clock = manual_clock(0)
  const guest = grant_open({ kind: 'guest', id: 'g1', time: clock.time, until_ms: 10_000 })
  const agent = grant_open({ kind: 'agent', id: 'agent-1', board: 'board-a', time: clock.time })
  const worker = grant_open({ kind: 'worker', id: 'task-1', time: clock.time })
  const device = grant_open({ kind: 'device', id: 'dev-1', time: clock.time })
  const places = grant_places_open(4, 2)
  const closed: string[] = []

  take_ok(places, guest, 'g-1', () => closed.push('g-1'))
  take_ok(places, agent, 'a-1', () => closed.push('a-1'))
  expect(places.guests).toBe(2)
  expect(grant_place_take(places, agent, 'a-2', () => closed.push('a-2'))).toEqual({
    ok: false, reason: 'full',
  })
  expect(grant_place_take(places, worker, 'w-1', () => closed.push('w-1'))).toEqual({
    ok: false, reason: 'full',
  })
  expect(closed).toEqual([])

  const owner = take_ok(places, device, 'o-1', () => closed.push('o-1'))
  grant_end(agent)
  expect(closed).toEqual(['a-1'])
  expect(places.guests).toBe(1)
  const task = take_ok(places, worker, 'w-1', () => closed.push('w-1'))
  owner()
  task()
  grant_end(guest)
  expect(closed).toEqual(['a-1', 'g-1'])
  expect(places.total).toBe(0)
})
