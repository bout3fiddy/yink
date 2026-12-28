import { expect, test } from 'bun:test'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from '../server/board_registry'
import { envelope_decode, envelope_encode } from '../server/storage'
import { member_saved } from './board_member'
import { board_name_clean } from './board_session'

const key = 'a'.repeat(64)

test('blank saved member labels are repaired while malformed labels are refused', () => {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const linked = registry.link('owner')
  if (linked.kind !== 'created') throw Error(linked.kind)
  const id = linked.session.id
  const members = ['Member', 'Birch', 'Cedar'].map((label) => {
    const added = registry.change_members(key, id, label)
    if (typeof added === 'string' || added.member === null) throw Error('member')
    return added.member.id
  })
  registry.close()
  const decoded = envelope_decode(env.disk.read('sessions.registry')!, 'registry')
  if (!decoded.ok) throw Error(decoded.reason)
  const json = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
  for (const [index, member_id] of members.entries()) {
    const label = index === 0 ? 'Member' : index === 1 ? '\u200f' : '\u200b'
    json.rosters[id].members.find((one: { id: string }) => one.id === member_id).label = label
  }
  const payload = new TextEncoder().encode(JSON.stringify(json))
  env.disk.write_atomic('sessions.registry', envelope_encode({ ...decoded.envelope, payload }))
  let reopened: BoardRegistry | null = null
  try {
    reopened = BoardRegistry.open(env)
  } catch {
    reopened = null
  }
  expect(reopened).not.toBeNull()
  if (reopened === null) return
  const labels = reopened.members(id).slice(1).map((one) => one.label)
  expect(labels).toHaveLength(3)
  expect(new Set(labels).size).toBe(3)
  for (const label of labels) {
    expect(label.length).toBeGreaterThan(0)
    expect(board_name_clean(label, 64)).toBe(label)
    expect(label).not.toMatch(/[\p{Bidi_Control}\u{e0000}-\u{e007f}]/u)
  }
  reopened.close()
  expect(member_saved({ id: members[1]!, label: 'Alice', chat: '\u200f' })).toEqual({
    id: members[1]!, label: 'Alice',
  })

  const malformed = [' padded ', 'two\nlines', 'x'.repeat(65)]
  for (const label of malformed) {
    const damaged = envelope_decode(env.disk.read('sessions.registry')!, 'registry')
    if (!damaged.ok) throw Error(damaged.reason)
    const broken = JSON.parse(new TextDecoder().decode(damaged.envelope.payload))
    broken.rosters[id].members.find((one: { id: string }) => one.id === members[1]!).label = label
    const bytes = new TextEncoder().encode(JSON.stringify(broken))
    env.disk.write_atomic(
      'sessions.registry',
      envelope_encode({ ...damaged.envelope, payload: bytes }),
    )
    expect(() => BoardRegistry.open(env)).toThrow()
  }
})
