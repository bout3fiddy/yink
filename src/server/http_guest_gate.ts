// Server-wide guest gate state: holds the active Guests registry, extracts guest tokens from
// cookies or headers (never mixing with owner device cookies), and tracks guest live sockets so
// a Kick or End Room closes every connection immediately.

import { assert } from '../shared/assert'
import {
  guest_cookie_plain,
  guest_cookie_secure,
  guest_header,
  guest_ttl_ms,
} from '../shared/multiplayer'
import { cookie_read } from '../shared/relay_frames'
import { grant_end, grant_open, grant_own, type Grant } from './grant'
import { Guests, type GuestSession } from './guests'

const token_pattern = /^[0-9a-f]{64}$/
const id_pattern = /^[0-9a-f]{16}$/

let active_guests = new Guests()

type Closable = { close(code?: number, reason?: string): void }
const guest_leases = new Map<string, Grant>()

export function guests_store(): Guests {
  assert(active_guests instanceof Guests, 'a guests store is always present')
  assert(typeof active_guests.authenticate === 'function', 'guests store authenticates tokens')
  return active_guests
}

const guest_end = (guest_id: string) => {
  assert(id_pattern.test(guest_id), 'closing sockets names a valid guest id')
  const grant = guest_leases.get(guest_id)
  if (grant) grant_end(grant)
  assert(!guest_leases.has(guest_id), 'revocation releases the watched lease')
}

// Used by tests to isolate each run with a fresh Guests instance.
export function guests_reset(replacement: Guests = new Guests()): Guests {
  assert(replacement instanceof Guests, 'replacement is a Guests instance')
  for (const grant of [...guest_leases.values()]) grant_end(grant)
  assert(guest_leases.size === 0, 'reset ends even guests with no socket')
  active_guests = replacement
  active_guests.on_revoke(guest_end)
  return active_guests
}

active_guests.on_revoke(guest_end)

export function guest_socket_track(guest_id: string, socket: Closable) {
  assert(id_pattern.test(guest_id), 'tracked socket names a valid guest id')
  const grant = guest_grant(guest_id)
  const release = grant_own(grant, () => socket.close(4002, 'Your guest session ended.'))
  assert(release !== null || !grant.live, 'late opens close synchronously')
  return { grant, release }
}

export function guest_lease_holds(guest_id: string, grant = guest_grant(guest_id)): boolean {
  assert(grant.kind === 'guest' && grant.id === guest_id, 'a page has its own guest lease')
  const live = grant.live
  assert(!live || guest_leases.get(guest_id) === grant, 'only the current lease can send')
  return live
}

// The first request or socket starts the single lease on the admitting clock.
// Expiry withdraws the credential even when a socket notices before the timer.
export function guest_grant(guest_id: string): Grant {
  assert(id_pattern.test(guest_id), 'a watched lease names a valid guest id')
  const existing = guest_leases.get(guest_id)
  if (existing) {
    assert(existing.time === active_guests.time, 'the lease stays on the admitting clock')
    return existing
  }
  const guest = active_guests.session(guest_id)
  const grant = grant_open({
    kind: 'guest', id: guest_id, time: active_guests.time, board: guest?.board,
    until_ms: active_guests.expiry_elapsed_ms(guest_id) ?? 0,
  })
  if (!guest) {
    assert(!grant.live, 'a removed guest receives no lease')
    return grant
  }
  assert(grant.until_ms !== null && grant.until_ms > 0, 'an admitted guest has a lease end')
  guest_leases.set(guest_id, grant)
  // Ownership runs the same cleanup immediately if the lease has already elapsed.
  grant_own(grant, () => {
    guest_leases.delete(guest_id)
    active_guests.kick(guest.board, guest_id)
    assert(active_guests.expiry(guest_id) === null, 'an ended lease is gone')
  })
  return grant
}

// Extract the guest token from the request's guest cookie or header, and authenticate it.
// Over the handshake server only the __Host- guest cookie is read.
export function guest_from_request(
  request: Request,
  relay: boolean,
): GuestSession | null {
  assert(typeof relay === 'boolean', 'relay flag is boolean')
  const cookies = request.headers.get('cookie')
  const candidates = [
    request.headers.get(guest_header),
    cookie_read(cookies, guest_cookie_secure),
    relay ? null : cookie_read(cookies, guest_cookie_plain),
  ]

  for (const token of candidates) {
    if (token === null) continue
    const session = active_guests.authenticate(token)
    if (session !== null) return session
  }
  return null
}

// Whether the request carries any guest cookie or guest header (even if revoked/expired), so a
// kicked guest on localhost never silently escalates into the computer's own owner session.
export function guest_credential_present(request: Request, relay: boolean): boolean {
  assert(typeof relay === 'boolean', 'relay flag is boolean')
  const cookies = request.headers.get('cookie')
  const present =
    request.headers.has(guest_header) ||
    cookie_read(cookies, guest_cookie_secure) !== null ||
    (!relay && cookie_read(cookies, guest_cookie_plain) !== null)
  assert(typeof present === 'boolean', 'credential presence is boolean')
  return present
}

export function guest_cookie_header(token: string, secure: boolean): string {
  assert(token_pattern.test(token), 'guest cookie carries a 256-bit token')
  const name = secure ? guest_cookie_secure : guest_cookie_plain
  const age_s = Math.floor(guest_ttl_ms / 1000)
  assert(!name.startsWith('__Host-') || secure, 'a __Host- guest cookie requires https')
  const secure_attr = secure ? '; Secure' : ''
  return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age_s}${secure_attr}`
}

export function guest_cookie_clear(secure: boolean): string {
  assert(typeof secure === 'boolean', 'cookie clearing knows secure flag')
  const name = secure ? guest_cookie_secure : guest_cookie_plain
  assert(name.length > 0, 'cookie has a name')
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`
}
