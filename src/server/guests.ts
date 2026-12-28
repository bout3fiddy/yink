// Board-scoped guest passes, 1-time invites, and Knock-to-Admit state. Kept in memory (guests
// are session-bound, never written to devices.registry), with strict bounds on active invites,
// pending knocks, and admitted guests.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { assert } from '../shared/assert'
import { elapsed_monotonic_ms, time_real, type Time } from '../shared/time'
import { board_id_pattern } from '../shared/board_session'
import {
  guest_name_clean,
  guest_ttl_ms,
  invite_ttl_ms,
  type GuestListed,
  type KnockListed,
} from '../shared/multiplayer'

export const invites_per_board_max = 2
export const knocks_per_board_max = 8
export const guests_total_max = 8

const code_pattern = /^[0-9a-f]{32}$/
const token_pattern = /^[0-9a-f]{64}$/
const id_pattern = /^[0-9a-f]{16}$/

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

export type GuestSession = GuestListed & {
  readonly board: string
  readonly admitted_order: number
}

// Only the dates and public identity cross the wire.
export function guest_public(guest: GuestSession) {
  const { id, board, name, admitted_ms, expires_ms } = guest
  assert(id_pattern.test(id) && board_id_pattern.test(board), 'guest session is well formed')
  return { id, board, name, admitted_ms, expires_ms }
}

type Invite = {
  readonly code: string
  readonly digest: string
  readonly board: string
  readonly until_elapsed_ms: number
}

type Knock = {
  readonly id: string
  readonly board: string
  readonly name: string
  readonly secret_digest: string
  readonly knocked_ms: number
  readonly until_elapsed_ms: number
  decision:
    | { state: 'waiting' }
    | { state: 'denied' }
    | { state: 'admitted'; token: string; guest_id: string }
}

type ActiveGuest = Omit<GuestSession, 'expires_ms'> & {
  readonly digest: string
  readonly until_elapsed_ms: number
}

export type KnockStarted = {
  readonly id: string
  readonly secret: string
  readonly board: string
  readonly name: string
}

export type KnockPoll =
  | { readonly state: 'waiting' }
  | { readonly state: 'denied' }
  | { readonly state: 'admitted'; readonly token: string; readonly guest: GuestSession }

export class Guests {
  private readonly invites = new Map<string, Invite>()
  private readonly knocks = new Map<string, Knock>()
  private readonly active = new Map<string, ActiveGuest>()
  private on_change_cb: (() => void) | null = null
  private on_revoke_cb: ((guest_id: string) => void) | null = null

  constructor(readonly time: Time = time_real) {}

  private wall_deadline(until_elapsed_ms: number): number {
    const remaining = until_elapsed_ms - elapsed_monotonic_ms(this.time)
    const date = Math.floor(this.time.now_ms()) + remaining
    assert(Number.isSafeInteger(date), 'an expiry is a whole wall date')
    return date
  }

  private describe(guest: ActiveGuest): GuestSession {
    const { id, board, name, admitted_ms, admitted_order } = guest
    assert(admitted_order > 0 && Number.isSafeInteger(admitted_order), 'zero is for the owner')
    // Admission and poll describe the same date even when the two clocks tick apart.
    // Only until_elapsed_ms determines whether the lease still holds.
    const expires_ms = admitted_ms + guest_ttl_ms
    assert(Number.isSafeInteger(expires_ms), 'an expiry is a whole wall date')
    return { id, board, name, admitted_ms, expires_ms, admitted_order }
  }

  on_change(cb: () => void): () => void {
    assert(typeof cb === 'function', 'change listener is a function')
    this.on_change_cb = cb
    assert(this.on_change_cb === cb, 'change listener is registered')
    return () => {
      if (this.on_change_cb === cb) this.on_change_cb = null
    }
  }

  on_revoke(cb: (guest_id: string) => void): () => void {
    assert(typeof cb === 'function', 'revoke listener is a function')
    this.on_revoke_cb = cb
    assert(this.on_revoke_cb === cb, 'revoke listener is registered')
    return () => {
      if (this.on_revoke_cb === cb) this.on_revoke_cb = null
    }
  }

  session(id: string): GuestSession | null {
    const guest = this.active.get(id)
    assert(!guest || guest.id === id, 'the lease belongs to this guest')
    return guest ? this.describe(guest) : null
  }

  expiry(guest_id: string): number | null {
    assert(id_pattern.test(guest_id), 'expiry names one guest')
    return this.session(guest_id)?.expires_ms ?? null
  }

  expiry_elapsed_ms(guest_id: string): number | null {
    assert(id_pattern.test(guest_id), 'expiry names one guest')
    const deadline = this.active.get(guest_id)?.until_elapsed_ms ?? null
    assert(deadline === null || Number.isSafeInteger(deadline), 'a lease ends at a time')
    return deadline
  }

  // Expiry, removal and ending a room all withdraw credentials before closing sockets.
  private revoke(id: string) {
    assert(id_pattern.test(id), 'revocation names one guest')
    if (!this.active.delete(id)) return

    assert(!this.active.has(id), 'a revoked guest is absent before the callback')
    this.on_revoke_cb?.(id)
  }

  sweep(): number {
    const elapsed = elapsed_monotonic_ms(this.time)
    assert(Number.isSafeInteger(elapsed) && elapsed >= 0, 'expiry uses an elapsed reading')
    let changed = false

    for (const [code, inv] of this.invites) {
      if (inv.until_elapsed_ms <= elapsed) {
        this.invites.delete(code)
        changed = true
      }
    }
    for (const [id, knock] of this.knocks) {
      if (knock.until_elapsed_ms <= elapsed) this.knocks.delete(id)
    }
    for (const [id, guest] of this.active) {
      if (guest.until_elapsed_ms <= elapsed) {
        this.revoke(id)
        changed = true
      }
    }

    assert(this.active.size <= guests_total_max, 'active guests stay bounded')
    if (changed) this.on_change_cb?.()
    return elapsed
  }

  // Mint a 1-time 10-minute invite code bound to one specific board.
  invite_create(board: string): { code: string; expires_ms: number } {
    assert(board_id_pattern.test(board), 'invite targets one valid board')
    this.sweep()

    const mine = [...this.invites.values()].filter((inv) => inv.board === board)
    if (mine.length >= invites_per_board_max) this.invites.delete(mine[0]!.code)

    const code = randomBytes(16).toString('hex')
    const now_ms = elapsed_monotonic_ms(this.time)
    const until_elapsed_ms = now_ms + invite_ttl_ms
    assert(!this.invites.has(code), 'a new code cannot replace another invitation')
    this.invites.set(code, { code, digest: sha256(code), board, until_elapsed_ms })
    this.on_change_cb?.()
    return { code, expires_ms: this.wall_deadline(until_elapsed_ms) }
  }

  // Look up an unspent invite code to display the Knock screen (does not spend the code).
  invite_board(code: unknown): string | null {
    if (typeof code !== 'string' || !code_pattern.test(code)) return null
    const at = this.sweep()
    const invite = this.invites.get(code)
    assert(!invite || invite.until_elapsed_ms > at, 'only a fresh invite reveals the board')
    return invite?.board ?? null
  }

  // Spend a 1-time invite code to open a Knock waiting for the owner's Admit tap.
  knock(
    code: unknown,
    raw_name: unknown,
    agent_names: readonly string[],
    owner_name: string | null,
  ): KnockStarted | 'invalid_code' | 'invalid_name' | 'full' {
    this.sweep()

    if (typeof code !== 'string' || !code_pattern.test(code)) return 'invalid_code'
    const invite = this.invites.get(code)
    if (invite === undefined) return 'invalid_code'

    const name = guest_name_clean(raw_name, agent_names, owner_name)
    if (name === null) return 'invalid_name'

    const waiting = [...this.knocks.values()].filter(
      (k) => k.board === invite.board && k.decision.state === 'waiting',
    )
    if (waiting.length >= knocks_per_board_max) return 'full'

    // Spend the 1-time code now so a forwarded QR cannot open a second knock.
    this.invites.delete(code)
    const id = randomBytes(8).toString('hex')
    const secret = randomBytes(32).toString('hex')
    assert(!this.invites.has(code), 'a waiting knock has spent its invitation')
    this.knocks.set(id, {
      id,
      board: invite.board,
      name,
      secret_digest: sha256(secret),
      knocked_ms: Math.floor(this.time.now_ms()),
      until_elapsed_ms: elapsed_monotonic_ms(this.time) + invite_ttl_ms,
      decision: { state: 'waiting' },
    })
    assert(this.knocks.has(id), 'knock is recorded')
    this.on_change_cb?.()
    return { id, secret, board: invite.board, name }
  }

  knocks_waiting(board: string): KnockListed[] {
    assert(board_id_pattern.test(board), 'knocks are read for one board')
    this.sweep()
    const list = [...this.knocks.values()]
      .filter((k) => k.board === board && k.decision.state === 'waiting')
      .map(({ id, name, knocked_ms }) => ({ id, name, knocked_ms }))
    assert(list.length <= knocks_per_board_max, 'waiting knocks stay bounded')
    return list
  }

  knock_board(id: unknown, secret: unknown): string | null {
    if (typeof id !== 'string' || !id_pattern.test(id)) return null
    if (typeof secret !== 'string' || !token_pattern.test(secret)) return null
    this.sweep()

    const knock = this.knocks.get(id)
    if (knock === undefined) return null
    const expected = Buffer.from(knock.secret_digest, 'hex')
    const actual = Buffer.from(sha256(secret), 'hex')
    if (!timingSafeEqual(expected, actual)) return null
    assert(knock.id === id, 'a knock is found by its own id')
    assert(board_id_pattern.test(knock.board), 'a knock belongs to one board')
    return knock.board
  }

  // Guest polls its own knock using its one-time knock secret. Ordinary admission pickup clears
  // the token; a retrying browser can ask again without making another guest.
  knock_poll(id: unknown, secret: unknown, delivery: 'once' | 'retry' = 'once'): KnockPoll | null {
    if (typeof id !== 'string' || !id_pattern.test(id)) return null
    if (typeof secret !== 'string' || !token_pattern.test(secret)) return null
    const at = this.sweep()

    const knock = this.knocks.get(id)
    if (knock === undefined) return null
    const expected = Buffer.from(knock.secret_digest, 'hex')
    const actual = Buffer.from(sha256(secret), 'hex')
    if (!timingSafeEqual(expected, actual)) return null

    const decision = knock.decision
    if (decision.state === 'waiting') return { state: 'waiting' }
    if (decision.state === 'denied') return { state: 'denied' }

    const token = decision.token
    const guest = this.active.get(decision.guest_id)
    if (guest === undefined) return { state: 'denied' }

    assert(guest.board === knock.board, 'a knock delivers admission to its own board')
    assert(guest.until_elapsed_ms > at, 'a poll never hands out an expired credential')
    if (delivery === 'once') this.knocks.delete(id)
    assert(token_pattern.test(token), 'admitted guest receives a 256-bit token')
    return { state: 'admitted', token, guest: this.describe(guest) }
  }

  admit(board: string, knock_id: unknown): GuestSession | 'missing' | 'full' {
    assert(board_id_pattern.test(board), 'admit scopes to one board')
    this.sweep()
    if (typeof knock_id !== 'string' || !id_pattern.test(knock_id)) return 'missing'

    const knock = this.knocks.get(knock_id)
    if (!knock || knock.board !== board || knock.decision.state !== 'waiting') return 'missing'
    if (this.active.size >= guests_total_max) return 'full'

    const token = randomBytes(32).toString('hex')
    const digest = sha256(token)
    const id = sha256(`guest:${digest}`).slice(0, 16)
    const entry: ActiveGuest = {
      id,
      board,
      name: knock.name,
      admitted_ms: Math.floor(this.time.now_ms()),
      admitted_order: this.time.order_next(),
      until_elapsed_ms: elapsed_monotonic_ms(this.time) + guest_ttl_ms,
      digest,
    }
    assert(!this.active.has(id), 'admission cannot take over an existing guest lease')
    this.active.set(id, entry)
    knock.decision = { state: 'admitted', token, guest_id: id }
    assert(this.active.size <= guests_total_max, 'active guests fit the computer cap')
    this.on_change_cb?.()
    return this.describe(entry)
  }

  deny(board: string, knock_id: unknown): boolean {
    assert(board_id_pattern.test(board), 'deny scopes to one board')
    if (typeof knock_id !== 'string' || !id_pattern.test(knock_id)) return false
    const knock = this.knocks.get(knock_id)
    if (!knock || knock.board !== board || knock.decision.state !== 'waiting') return false
    knock.decision = { state: 'denied' }
    assert(!('token' in knock.decision), 'a denied knock holds no token')
    return true
  }

  // Constant-time token lookup across all active guest tokens.
  authenticate(token: string | null): GuestSession | null {
    if (token === null || !token_pattern.test(token)) return null
    const at = this.sweep()

    const wanted = Buffer.from(sha256(token), 'hex')
    let matched: ActiveGuest | null = null
    for (const guest of this.active.values()) {
      if (timingSafeEqual(Buffer.from(guest.digest, 'hex'), wanted)) matched = guest
    }
    assert(!matched || matched.until_elapsed_ms > at, 'expired guests never authenticate')
    return matched === null ? null : this.describe(matched)
  }

  kick(board: string, guest_id: unknown): boolean {
    assert(board_id_pattern.test(board), 'kick scopes to one board')
    if (typeof guest_id !== 'string' || !id_pattern.test(guest_id)) return false
    const found = this.active.get(guest_id)
    if (found === undefined || found.board !== board) return false

    this.revoke(guest_id)
    this.on_change_cb?.()
    assert(!this.active.has(guest_id), 'kicked guest is removed immediately')
    return true
  }

  // Close the room for a board: revokes every active guest, pending knock, and open invite.
  end_board(board: string): number {
    assert(board_id_pattern.test(board), 'closing a room names one board')
    for (const [code, inv] of this.invites) if (inv.board === board) this.invites.delete(code)
    for (const [id, knock] of this.knocks) if (knock.board === board) this.knocks.delete(id)

    let removed = 0
    for (const [id, guest] of [...this.active.entries()]) {
      if (guest.board !== board) continue
      this.revoke(id)
      removed += 1
    }
    assert(removed >= 0, 'removed count is non-negative')
    this.on_change_cb?.()
    return removed
  }

  end_all(): number {
    const changed = this.invites.size > 0 || this.knocks.size > 0 || this.active.size > 0
    this.invites.clear()
    this.knocks.clear()
    assert(
      this.invites.size === 0 && this.knocks.size === 0,
      'no invite or knock outlives the guests',
    )

    let removed = 0
    for (const id of [...this.active.keys()]) {
      this.revoke(id)
      removed += 1
    }
    assert(this.active.size === 0, 'every guest is revoked')
    if (changed) this.on_change_cb?.()
    return removed
  }

  list(board: string): GuestListed[] {
    assert(board_id_pattern.test(board), 'listing guests names one board')
    this.sweep()
    const listed = [...this.active.values()]
      .filter((guest) => guest.board === board)
      .map((guest) => guest_public(this.describe(guest)))
    assert(listed.length <= guests_total_max, 'listed guests are bounded')
    return listed
  }

  invites_active(board: string): { code: string; expires_ms: number }[] {
    assert(board_id_pattern.test(board), 'listing invites names one board')
    this.sweep()
    const listed = [...this.invites.values()]
      .filter((inv) => inv.board === board)
      .map((inv) => ({ code: inv.code, expires_ms: this.wall_deadline(inv.until_elapsed_ms) }))
    assert(listed.length <= invites_per_board_max, 'active invites per board stay bounded')
    return listed
  }

  admitted_digests(): { tokens: string[]; codes: [string, number][] } {
    this.sweep()
    const tokens = [...this.active.values()].map((guest) => guest.digest)
    const codes: [string, number][] = [...this.invites.values()].map((inv) => [
      inv.digest,
      this.wall_deadline(inv.until_elapsed_ms),
    ])
    assert(tokens.length <= guests_total_max, 'guest digests are bounded')
    return { tokens, codes }
  }
}
