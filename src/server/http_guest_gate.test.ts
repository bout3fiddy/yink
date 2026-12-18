import { afterEach, expect, test } from 'bun:test'
import { board_default_id } from '../shared/board_session'
import { guest_ttl_ms } from '../shared/multiplayer'
import { VirtualTime } from '../simulation/virtual_time'
import { time_real, type TimerHandle } from '../shared/time'
import { Guests } from './guests'
import { guest_socket_track, guests_reset } from './http_guest_gate'

afterEach(() => {
  guests_reset()
})

function guest_admitted(guests: Guests): string {
  const invite = guests.invite_create(board_default_id)
  const knock = guests.knock(invite.code, 'Sam', [], null)
  if (typeof knock === 'string') throw Error(knock)
  const guest = guests.admit(board_default_id, knock.id)
  if (typeof guest === 'string') throw Error(guest)
  return guest.id
}

// A guest who only keeps a socket open sends no request that would sweep an ended lease.
test('a guest lease that ends closes its live socket and its credential', () => {
  const time = new VirtualTime()
  time.wall_step(-time.now_ms())
  const guests = guests_reset(new Guests(time))
  const guest_id = guest_admitted(guests)
  const closed: (number | undefined)[] = []
  guest_socket_track(guest_id, { close: (code) => closed.push(code) })

  time.advance(guest_ttl_ms - 1)
  expect(closed).toEqual([])
  expect(guests.expiry(guest_id)).toBe(guest_ttl_ms)

  time.advance(1)
  expect(closed).toEqual([4002])
  expect(guests.expiry(guest_id)).toBeNull()
})

// An early callback cannot shorten the lease (InFlight's Kept).
test('a clock set back leaves a guest its whole lease', () => {
  const timers: (() => void)[] = []
  let now_ms = 60 * 60_000
  const guests = guests_reset(new Guests({
    ...time_real,
    now_ms: () => now_ms,
    elapsed_ms: () => now_ms,
    timeout_set(run) {
      timers.push(run)
      return timers.length as unknown as TimerHandle
    },
    timeout_clear() {},
  }))
  const guest_id = guest_admitted(guests)
  const closed: (number | undefined)[] = []
  guest_socket_track(guest_id, { close: (code) => closed.push(code) })

  // The timer fires with ten minutes left on the clock.
  now_ms = 50 * 60_000 + guest_ttl_ms
  timers.shift()!()
  expect(closed).toEqual([])
  expect(guests.expiry(guest_id)).toBe(60 * 60_000 + guest_ttl_ms)

  now_ms = 60 * 60_000 + guest_ttl_ms
  timers.shift()!()
  expect(closed).toEqual([4002])
  expect(guests.expiry(guest_id)).toBeNull()
})

test('a socket that opens after its guest was removed closes at once', () => {
  const time = new VirtualTime()
  time.wall_step(-time.now_ms())
  const guests = guests_reset(new Guests(time))
  const guest_id = guest_admitted(guests)
  expect(guests.kick(board_default_id, guest_id)).toBe(true)
  const closed: (number | undefined)[] = []
  guest_socket_track(guest_id, { close: (code) => closed.push(code) })

  time.advance(1)
  expect(closed).toEqual([4002])
})

test('a socket that opens after its guest was removed closes before any message', () => {
  const guests = guests_reset(new Guests(new VirtualTime()))
  const guest_id = guest_admitted(guests)
  expect(guests.kick(board_default_id, guest_id)).toBe(true)
  const closed: (number | undefined)[] = []
  guest_socket_track(guest_id, { close: (code) => closed.push(code) })
  expect(closed).toEqual([4002])
})
