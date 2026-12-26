// Who may end an agent at the route a board uses: the Mac's own person, never an agent's binding.
// Method: drive `whiteboard_route` on a simulated registry.

import { expect, test } from 'bun:test'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'
import { whiteboard_route } from './http_whiteboard'

const key = '3'.repeat(64)

function post(session: string, body: object, headers: Record<string, string> = {}) {
  const text = JSON.stringify(body)
  return new Request(`http://mac.local/api/whiteboard/agent/end?session=${session}`, {
    method: 'POST',
    body: text,
    headers: {
      'content-type': 'application/json',
      'content-length': `${Buffer.byteLength(text)}`,
      ...headers,
    },
  })
}

test('an agent binding cannot end another agent as the Mac can', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const created = registry.create('Board')
  if (created.kind !== 'created') throw Error('expected a board')
  const session = created.session.id
  const birch = registry.change_members(key, session, 'Birch')
  const wren = registry.change_members(key, session, 'Wren')
  if (typeof birch === 'string' || typeof wren === 'string') throw Error('expected members')
  if (birch.member === null || wren.member === null) throw Error('expected members')
  const token = registry.credential(key, session, birch.member.id)
  const route = (request: Request, local: boolean) =>
    whiteboard_route(request, registry, session, key, local)
  const labels = () => registry.members(session).map((member) => member.label)
  const body = { agent: 'Wren' }

  const claimed = await route(
    post(session, body, { authorization: `Bearer ${token}`, 'x-board-owner': birch.member.id }),
    true,
  )
  expect(claimed.status).toBe(403)
  expect(labels()).toEqual(['Birch', 'Wren'])

  const bearer = await route(post(session, body, { authorization: `Bearer ${token}` }), true)
  expect(bearer.status).toBe(403)
  expect(labels()).toEqual(['Birch', 'Wren'])

  const person = await route(post(session, body), true)
  expect(person.status).toBe(200)
  expect(labels()).toEqual(['Birch'])
  registry.close()
})
