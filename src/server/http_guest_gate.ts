// Server-wide guest gate state: holds the active Guests registry, extracts guest tokens from
// cookies or headers (never mixing with owner device cookies), and tracks guest live sockets so
// a Kick or End Room closes every connection immediately.

import { assert } from '../shared/assert'
import { board_id_pattern, board_page_parse } from '../shared/board_session'
import {
  guest_cookie_plain,
  guest_cookie_secure,
  guest_header,
  guest_ttl_ms,
} from '../shared/multiplayer'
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

export const guest_board_from_request = (request: Request): string | null => {
  const url = new URL(request.url)
  const page = board_page_parse(url.pathname)
  if (page !== null) return page.id
  const session = url.searchParams.get('session')
  return session !== null && board_id_pattern.test(session) ? session : null
}

const guest_cookie_name = (board: string, secure: boolean): string => {
  assert(board_id_pattern.test(board), 'a guest cookie names one valid board')
  return `${secure ? guest_cookie_secure : guest_cookie_plain}-${board}`
}

const guest_cookie_read = (header: string | null, name: string): string | null => {
  assert(name.length > 0, 'a guest cookie has a name')
  if (header === null || header.length > 16 * 1024) return null
  const found = header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`))
    .map((part) => part.slice(name.length + 1))
  if (found.length !== 1 || !token_pattern.test(found[0]!)) return null
  return found[0]!
}

const guest_cookie_names = (header: string | null, relay: boolean): string[] => {
  if (header === null || header.length > 16 * 1024) return []
  const bases = relay ? [guest_cookie_secure] : [guest_cookie_secure, guest_cookie_plain]
  const names = new Set<string>()
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at < 0) continue
    const name = part.slice(0, at).trim()
    for (const base of bases) {
      if (name !== base && !name.startsWith(`${base}-`)) continue
      const suffix = name.slice(base.length)
      if (suffix === '') names.add(name)
      else if (suffix.startsWith('-') && board_id_pattern.test(suffix.slice(1))) names.add(name)
    }
  }
  return [...names]
}

// Extract the guest token from the request's guest cookie or header, and authenticate it.
// Over the handshake server only the __Host- guest cookie is read.
export function guest_from_request(
  request: Request,
  relay: boolean,
  board: string | null = guest_board_from_request(request),
): GuestSession | null {
  assert(typeof relay === 'boolean', 'relay flag is boolean')
  assert(board === null || board_id_pattern.test(board), 'a request names a valid board')
  const cookies = request.headers.get('cookie')
  const names = guest_cookie_names(cookies, relay)
  const preferred = board === null
    ? []
    : [guest_cookie_name(board, true), ...(relay ? [] : [guest_cookie_name(board, false)])]
  const ordered = [
    ...preferred.filter((name) => names.includes(name)),
    ...names.filter((name) => !preferred.includes(name)),
  ]
  assert(ordered.length === names.length, 'every guest cookie is tried once')
  const candidates = [
    relay ? null : request.headers.get(guest_header),
    ...ordered.map((name) => guest_cookie_read(cookies, name)),
  ]

  for (const token of candidates) {
    if (token === null) continue
    const session = active_guests.authenticate(token)
    if (session === null || (board !== null && session.board !== board)) continue
    return session
  }
  return null
}

// Whether the request carries a guest cookie or, on this board's own listener, the guest header
// (even if revoked/expired), so a kicked guest on localhost never silently escalates into the
// computer's own owner session. The header never crosses the handshake server, so there it names
// nobody and the stranger falls to the gate as anyone else.
export function guest_credential_present(request: Request, relay: boolean): boolean {
  assert(typeof relay === 'boolean', 'relay flag is boolean')
  const cookies = request.headers.get('cookie')
  const present =
    (!relay && request.headers.has(guest_header)) ||
    guest_cookie_names(cookies, relay).length > 0
  assert(typeof present === 'boolean', 'credential presence is boolean')
  return present
}

const guest_cookie_line = (name: string, token: string, secure: boolean): string => {
  assert(token_pattern.test(token), 'guest cookie carries a 256-bit token')
  const age_s = Math.floor(guest_ttl_ms / 1000)
  assert(!name.startsWith('__Host-') || secure, 'a __Host- guest cookie requires https')
  const secure_attr = secure ? '; Secure' : ''
  const line = `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age_s}${secure_attr}`
  assert(guest_cookie_read(line, name) === token, 'a guest cookie reads back as written')
  return line
}

export function guest_cookie_header(token: string, board: string, secure: boolean): string {
  const line = guest_cookie_line(guest_cookie_name(board, secure), token, secure)
  assert(guest_cookie_names(line, secure).length === 1, 'the gate finds the cookie it sets')
  return line
}

export function guest_cookie_legacy_header(token: string, secure: boolean): string {
  const name = secure ? guest_cookie_secure : guest_cookie_plain
  const line = guest_cookie_line(name, token, secure)
  assert(guest_cookie_names(line, secure).length === 1, 'the gate finds the older name as well')
  return line
}

export function guest_cookie_clear(board: string, secure: boolean): string {
  assert(typeof secure === 'boolean', 'cookie clearing knows secure flag')
  const name = guest_cookie_name(board, secure)
  assert(name.length > 0, 'cookie has a name')
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`
}
