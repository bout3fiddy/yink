import { expect, test } from 'bun:test'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { FollowStore } from './follow_store'
import { envelope_decode, envelope_encode } from './storage'

// A place an earlier release could keep, since retired, costs the place and nothing more.
test('a saved place since retired keeps every read mark and draft', () => {
  const disk = new SimulatedDisk()
  const before = new FollowStore(disk)
  before.apply({ kind: 'draft', board: 'default', text: 'not sent yet', writer: 'tab_before' })
  before.apply({ kind: 'read', board: 'default', all: 2, writer: 'tab_before' })
  before.apply({ kind: 'place', board: null, place: 'home', writer: 'tab_before' })

  const decoded = envelope_decode(disk.read('follow.state')!, 'follow')
  if (!decoded.ok) throw new Error('the saved state does not decode')
  const old = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
  old.place.place = 'packs'
  const payload = new TextEncoder().encode(JSON.stringify(old))
  disk.write_atomic('follow.state', envelope_encode({ kind: 'follow', label: '-', payload }))

  const after = new FollowStore(disk).read()
  expect(after.drafts.default?.text).toBe('not sent yet')
  expect(after.reads.default?.all).toBe(2)
  expect(after.version).toBe(3)
  expect(after.place.place).toBeNull()
})

test('turning away and restarting preserves every chat read on both devices', () => {
  const disk = new SimulatedDisk()
  const host = new FollowStore(disk)
  const lanes = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`chat-${i}`, 34]))
  host.apply({ kind: 'read', board: 'default', all: 0, lanes, writer: 'tab_first' })
  host.apply({ kind: 'read', board: 'default', chat: 'later', seq: 34, writer: 'tab_other' })
  host.apply({ kind: 'place', board: null, place: 'home', writer: 'tab_other' })
  expect(new FollowStore(disk).read().reads.default).toEqual({
    all: 0, lanes: { ...lanes, later: 34 },
  })
})
