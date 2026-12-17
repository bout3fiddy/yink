import { afterEach, expect, jest, test } from 'bun:test'
import { board_default_id } from '../shared/board_session'
import { guest_ttl_ms } from '../shared/multiplayer'
import { Guests } from './guests'
import { guest_socket_track, guests_reset } from './http_guest_gate'

afterEach(() => {
  jest.useRealTimers()
  guests_reset()
})

function guest_admitted(guests: Guests): string {
  const invite = guests.invite_create(board_default_id, Date.now())
  const knock = guests.knock(invite.code, 'Sam', [], null, Date.now())
  if (typeof knock === 'string') throw Error(knock)
  const guest = guests.admit(board_default_id, knock.id, Date.now())
  if (typeof guest === 'string') throw Error(guest)
  return guest.id
}

// A guest who only keeps a socket open sends no request that would sweep an ended lease.
test('a guest lease that ends closes its live socket and its credential', () => {
  jest.useFakeTimers()
  jest.setSystemTime(0)
  const guests = guests_reset(new Guests())
  const guest_id = guest_admitted(guests)
  const closed: (number | undefined)[] = []
  guest_socket_track(guest_id, { close: (code) => closed.push(code) })

  jest.advanceTimersByTime(guest_ttl_ms - 1)
  expect(closed).toEqual([])
  expect(guests.expiry(guest_id)).toBe(guest_ttl_ms)

  jest.advanceTimersByTime(1)
  expect(closed).toEqual([4002])
  expect(guests.expiry(guest_id)).toBeNull()
})

test('a socket that opens after its guest was removed closes at once', () => {
  jest.useFakeTimers()
  jest.setSystemTime(0)
  const guests = guests_reset(new Guests())
  const guest_id = guest_admitted(guests)
  expect(guests.kick(board_default_id, guest_id)).toBe(true)
  const closed: (number | undefined)[] = []
  guest_socket_track(guest_id, { close: (code) => closed.push(code) })

  jest.advanceTimersByTime(1)
  expect(closed).toEqual([4002])
})

test('a socket that opens after its guest was removed closes before any message', () => {
  const guests = guests_reset(new Guests())
  const guest_id = guest_admitted(guests)
  expect(guests.kick(board_default_id, guest_id)).toBe(true)
  const closed: (number | undefined)[] = []
  guest_socket_track(guest_id, { close: (code) => closed.push(code) })
  expect(closed).toEqual([4002])
})
