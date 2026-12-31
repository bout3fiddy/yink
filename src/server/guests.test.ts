import { afterAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guest_ttl_ms, invite_ttl_ms } from '../shared/multiplayer'
import { VirtualTime } from '../simulation/virtual_time'
import { Guests, guests_total_max, invites_per_board_max, knocks_per_board_max } from './guests'
import { profile_name_read, profile_name_write } from './profile'

const board_a = '0123456789abcdef'
const board_b = 'fedcba9876543210'
const temp_dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-guests-'))

afterAll(() => {
  fs.rmSync(temp_dir, { recursive: true })
})

test('1-time invite spends on knock, delivers token once on admit, and authenticates', () => {
  const time = new VirtualTime()
  const guests = new Guests(time)
  time.wall_step(1_000_000 - time.now_ms())
  const invite = guests.invite_create(board_a)
  expect(guests.invite_board(invite.code)).toBe(board_a)

  expect(guests.knock(invite.code, 'Owner', ['Birch'], 'Maya')).toBe('invalid_name')
  expect(guests.knock(invite.code, 'Birch', ['Birch'], 'Maya')).toBe('invalid_name')
  expect(guests.invite_board(invite.code)).toBe(board_a)

  const knock = guests.knock(invite.code, 'Sam', ['Birch'], 'Maya')
  expect(typeof knock).toBe('object')
  if (typeof knock !== 'object') return

  expect(guests.invite_board(invite.code)).toBeNull()
  expect(guests.knock(invite.code, 'Lee', ['Birch'], 'Maya')).toBe('invalid_code')
  expect(guests.knock_poll(knock.id, '00'.repeat(32))).toBeNull()
  expect(guests.knock_poll(knock.id, knock.secret)).toEqual({ state: 'waiting' })

  time.advance(100)
  expect(guests.admit(board_b, knock.id)).toBe('missing')
  expect(typeof guests.admit(board_a, knock.id)).toBe('object')

  time.advance(100)
  const poll1 = guests.knock_poll(knock.id, knock.secret)
  expect(poll1?.state).toBe('admitted')
  if (poll1?.state !== 'admitted') return

  time.advance(1)
  expect(guests.knock_poll(knock.id, knock.secret)).toBeNull()
  time.advance(99)
  const session = guests.authenticate(poll1.token)
  expect(session?.name).toBe('Sam')
  expect(session?.board).toBe(board_a)
  time.advance(guest_ttl_ms - 200)
  expect(guests.authenticate(poll1.token)).toBeNull()
})

test('invites expire, deny blocks knock, and kick/end_board fire revoke callbacks', () => {
  const time = new VirtualTime()
  const guests = new Guests(time)
  const revoked: string[] = []
  guests.on_revoke((id) => revoked.push(id))

  time.wall_step(5_000_000 - time.now_ms())
  const old_invite = guests.invite_create(board_a)
  time.advance(invite_ttl_ms)
  expect(guests.invite_board(old_invite.code)).toBeNull()

  time.wall_step(-invite_ttl_ms)
  const inv1 = guests.invite_create(board_a)
  const k1 = guests.knock(inv1.code, 'Sam', [], null)
  if (typeof k1 !== 'object') throw new Error('expected knock')
  expect(guests.deny(board_a, k1.id)).toBe(true)
  time.advance(10)
  expect(guests.knock_poll(k1.id, k1.secret)).toEqual({ state: 'denied' })

  time.wall_step(-10)
  const inv2 = guests.invite_create(board_a)
  const k2 = guests.knock(inv2.code, 'Alex', [], null)
  if (typeof k2 !== 'object') throw new Error('expected knock')
  time.advance(20)
  const g2 = guests.admit(board_a, k2.id)
  if (typeof g2 !== 'object') throw new Error('expected admitted')
  time.advance(10)
  const polled = guests.knock_poll(k2.id, k2.secret)
  if (polled?.state !== 'admitted') throw new Error('expected token')

  expect(guests.kick(board_b, g2.id)).toBe(false)
  expect(guests.kick(board_a, g2.id)).toBe(true)
  expect(revoked).toEqual([g2.id])
  time.advance(10)
  expect(guests.authenticate(polled.token)).toBeNull()
})

test('enforces strict bounds on invites, knocks, and total admitted guests', () => {
  const time = new VirtualTime()
  const guests = new Guests(time)
  time.wall_step(9_000_000 - time.now_ms())

  const at = (ms: number) => time.advance(ms - time.elapsed_ms())
  for (let i = 0; i < invites_per_board_max + 2; i += 1) {
    at(i)
    guests.invite_create(board_a)
  }
  at(10)
  expect(guests.invites_active(board_a).length).toBe(invites_per_board_max)

  const knock_ids: string[] = []
  for (let i = 0; i < knocks_per_board_max; i += 1) {
    at(20 + i)
    const inv = guests.invite_create(board_a)
    const k = guests.knock(inv.code, `Guest ${i}`, [], null)
    if (typeof k !== 'object') throw new Error('expected knock')
    knock_ids.push(k.id)
  }
  at(100)
  const extra_inv = guests.invite_create(board_a)
  expect(guests.knock(extra_inv.code, 'Overflow', [], null)).toBe('full')

  for (let i = 0; i < guests_total_max; i += 1) {
    at(200 + i)
    expect(typeof guests.admit(board_a, knock_ids[i]!)).toBe('object')
  }
  at(300)
  const over_inv = guests.invite_create(board_b)
  const over_k = guests.knock(over_inv.code, 'TooMany', [], null)
  if (typeof over_k !== 'object') throw new Error('expected knock')
  at(301)
  expect(guests.admit(board_b, over_k.id)).toBe('full')

  expect(guests.end_board(board_a)).toBe(guests_total_max)
  at(400)
  expect(guests.list(board_a)).toEqual([])
})

describe('owner display name storage (profile.ts)', () => {
  test('writes atomically, reads back, clears when empty, and rejects unplain names', () => {
    const home = path.join(temp_dir, 'home-1')
    expect(profile_name_read(home)).toBeNull()
    expect(profile_name_write(home, '  Maya   Lin ')).toBe('Maya Lin')
    expect(profile_name_read(home)).toBe('Maya Lin')
    expect(profile_name_write(home, 'Bad\nName')).toBeNull()
    expect(profile_name_read(home)).toBe('Maya Lin')
    expect(profile_name_write(home, '   ')).toBe('')
    expect(profile_name_read(home)).toBeNull()
  })
})

test('an unchanged invite keeps its expiry date across wall clock readings', () => {
  const time = new VirtualTime()
  const guests = new Guests(time)
  const invite = guests.invite_create(board_a)
  const first = guests.invites_active(board_a)
  expect(first).toEqual([invite])

  time.wall_step(1)
  expect(guests.invites_active(board_a)).toEqual(first)

  time.wall_step(-60 * 60_000)
  expect(guests.invites_active(board_a)).toEqual(first)
  time.advance(invite_ttl_ms)
  expect(guests.invite_board(invite.code)).toBeNull()
  expect(guests.knock(invite.code, 'Sam', [], null)).toBe('invalid_code')
  expect(guests.invites_active(board_a)).toEqual(first)
  expect(guests.admitted_digests().codes).toEqual([])
  time.wall_step(60 * 60_000)
  expect(guests.invites_active(board_a)).toEqual([])
})

test('a retried knock with the same code and name resumes the waiting knock', () => {
  const time = new VirtualTime()
  const guests = new Guests(time)
  time.wall_step(12_000_000 - time.now_ms())
  const invite = guests.invite_create(board_a)
  const first = guests.knock(invite.code, ' Sam ', [], null)
  expect(typeof first).toBe('object')
  if (typeof first !== 'object') return
  expect(guests.knocks_waiting(board_a)).toHaveLength(1)

  const resumed = guests.knock(invite.code, 'Sam', [], null)
  expect(resumed).toEqual(first)
  expect(guests.knocks_waiting(board_a)).toHaveLength(1)
  expect(guests.knock(invite.code, 'Lee', [], null)).toBe('invalid_code')
  expect(guests.invite_board(invite.code)).toBeNull()

  const admitted = guests.admit(board_a, first.id)
  expect(typeof admitted).toBe('object')
  const polled = guests.knock_poll(first.id, first.secret, 'retry')
  expect(polled?.state).toBe('admitted')
  expect(guests.list(board_a)).toHaveLength(1)
  expect(guests.knock(invite.code, 'Sam', [], null)).toEqual(first)
  expect(guests.list(board_a)).toHaveLength(1)

  time.advance(invite_ttl_ms)
  expect(guests.knock(invite.code, 'Sam', [], null)).toBe('invalid_code')
})

test('an invisible character cannot hide an owner, reserved or agent name at knock', () => {
  const guests = new Guests(new VirtualTime())
  const invite = guests.invite_create(board_a)
  expect(guests.knock(invite.code, 'Maya\u200b', ['Birch'], 'Maya')).toBe('invalid_name')
  const reserved = guests.invite_create(board_a)
  expect(guests.knock(reserved.code, 'Host\u2060', ['Birch'], 'Maya')).toBe('invalid_name')
  const agent = guests.invite_create(board_a)
  expect(guests.knock(agent.code, 'Birch\u200d', ['Birch'], 'Maya')).toBe('invalid_name')
  const invite2 = guests.invite_create(board_a)
  expect(typeof guests.knock(invite2.code, 'Sam', ['Birch'], 'Maya')).toBe('object')
})


test('a guest cannot take another guest name with case or an invisible character', () => {
  const guests = new Guests(new VirtualTime())
  const first = guests.knock(guests.invite_create(board_a).code, 'Sam', [], 'Maya')
  if (typeof first !== 'object') throw new Error('expected knock')
  expect(typeof guests.admit(board_a, first.id)).toBe('object')
  expect(guests.knock(guests.invite_create(board_a).code, 'Sam\u200b', [], 'Maya'))
    .toBe('invalid_name')
  const upper = guests.knock(guests.invite_create(board_a).code, 'İ', [], 'Maya')
  if (typeof upper !== 'object') throw new Error('expected knock')
  expect(guests.knock(guests.invite_create(board_a).code, 'i\u0307', [], 'Maya'))
    .toBe('invalid_name')
})
