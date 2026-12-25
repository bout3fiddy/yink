import { expect, test } from 'bun:test'
import { invite_ttl_ms } from '../shared/multiplayer'
import { VirtualTime } from '../simulation/virtual_time'
import { Guests } from '../server/guests'
test('a retrying knock poll returns one admission until the knock expires', () => {
  const time = new VirtualTime()
  const guests = new Guests(time)
  const board = '0123456789abcdef'
  const invite = guests.invite_create(board)
  const knock = guests.knock(invite.code, 'Sam', [], null)
  if (typeof knock !== 'object') throw new Error('expected knock')
  const admitted = guests.admit(board, kick_id(knock))
  if (typeof admitted !== 'object') throw new Error('expected admission')
  const first = guests.knock_poll(knock.id, knock.secret, 'retry')
  if (first?.state !== 'admitted') throw new Error('expected token')
  const second = guests.knock_poll(knock.id, knock.secret, 'retry')
  expect(second).toEqual(first)
  expect(guests.list(board).map((guest) => guest.id)).toEqual([admitted.id])
  expect(guests.knock_poll(knock.id, '00'.repeat(32), 'retry')).toBeNull()
  time.advance(invite_ttl_ms)
  expect(guests.knock_poll(knock.id, knock.secret, 'retry')).toBeNull()
})

function kick_id(knock: { id: string }): string {
  return knock.id
}
