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

import { guest_cookie_header, guest_from_request } from './http_guest_gate'

function guest_token(guests: Guests, board: string): { id: string; token: string } {
  const invite = guests.invite_create(board)
  const knock = guests.knock(invite.code, 'Sam', [], null)
  if (typeof knock === 'string') throw Error(knock)
  const guest = guests.admit(board, knock.id)
  if (typeof guest === 'string') throw Error(guest)
  const polled = guests.knock_poll(knock.id, knock.secret)
  if (polled?.state !== 'admitted') throw Error('admission')
  return { id: guest.id, token: polled.token }
}

test('a browser keeps the guest session of every board it joins', () => {
  const guests = guests_reset(new Guests(new VirtualTime()))
  const other = '0123456789abcdef'
  const a = guest_token(guests, board_default_id)
  const b = guest_token(guests, other)
  const cookieA = guest_cookie_header(a.token, board_default_id, false).split(';')[0]!
  const cookieB = guest_cookie_header(b.token, other, false).split(';')[0]!
  const both = `${cookieA}; ${cookieB}`
  const read = (board: string, cookie: string) =>
    guest_from_request(
      new Request(`http://board/api/multiplayer/chat?session=${board}`, {
        headers: { cookie },
      }),
      false,
    )

  expect(read(board_default_id, both)?.id).toBe(a.id)
  expect(read(other, both)?.id).toBe(b.id)
  expect(read(other, cookieA)).toBeNull()
  expect(read(board_default_id, cookieB)).toBeNull()
})

import { guest_credential_present } from './http_guest_gate'

test('a duplicated guest cookie still counts as a guest credential', () => {
  const token = '00'.repeat(32)
  const shadow = '11'.repeat(32)
  const present = (cookie: string, relay = false) =>
    guest_credential_present(
      new Request('http://board/api/sessions', { headers: { cookie } }),
      relay,
    )

  expect(present(`tldraw-sync-guest=${token}; tldraw-sync-guest=${shadow}`)).toBe(true)
  expect(
    present(`__Host-tldraw-sync-guest=${token}; __Host-tldraw-sync-guest=${shadow}`, true),
  ).toBe(true)
  const scoped = `tldraw-sync-guest-${board_default_id}`
  expect(present(`${scoped}=${token}; ${scoped}=${shadow}`)).toBe(true)
  expect(present('unrelated=1')).toBe(false)
})

import { guest_header } from '../shared/multiplayer'

test('the guest header is not a credential that crosses the handshake server', () => {
  const guests = guests_reset(new Guests(new VirtualTime()))
  const { id, token } = guest_token(guests, board_default_id)
  const page = `http://board/api/multiplayer/me?session=${board_default_id}`
  const shown = new Request(page, { headers: { [guest_header]: token } })

  expect(guest_from_request(shown, false, board_default_id)?.id).toBe(id)
  expect(guest_credential_present(shown, false)).toBe(true)

  expect(guest_from_request(shown, true, board_default_id)).toBeNull()
  expect(guest_credential_present(shown, true)).toBe(false)

  const line = guest_cookie_header(token, board_default_id, true).split(';')[0]!
  const cookied = new Request(page, { headers: { cookie: line } })
  expect(guest_from_request(cookied, true, board_default_id)?.id).toBe(id)
})
