import { expect, test } from 'bun:test'
import { whiteboard_protocol } from '../shared/whiteboard'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'
import { whiteboard_route } from './http_whiteboard'

const key = '3'.repeat(64)
const owner = 'http-native-owner'

function request(action: string, token: string, value?: unknown): Request {
  const body = value !== undefined ? JSON.stringify(value) : undefined
  return new Request(`http://127.0.0.1/api/whiteboard/${action}`, {
    method: body ? 'POST' : 'GET',
    body,
    headers: {
      authorization: `Bearer ${token}`,
      'x-board-owner': owner,
      ...(body && {
        'content-type': 'application/json',
        'content-length': `${Buffer.byteLength(body)}`,
      }),
    },
  })
}

async function linked(): Promise<{
  registry: BoardRegistry
  session: string
  token: string
}> {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const link = request('link', key, { owner, protocol: whiteboard_protocol })
  const binding = (await (await whiteboard_route(link, registry, 'default', key, true)).json()) as {
    session: string
    token: string
  }
  return { registry, session: binding.session, token: binding.token }
}

test('an edit with a non-string record id is refused as an invalid edit', async () => {
  const { registry, session, token } = await linked()
  const edit = {
    request_id: 'weird_id_0001',
    base_sequence: 1,
    adds: [{ id: { toString: null } }],
    updates: [{ record: { id: { toString: null }, type: 'geo' }, base_hash: '0'.repeat(64) }],
    deletes: [],
  }
  const asked = request(`native/edit?session=${session}`, token, edit)
  let threw = false
  let status = 0
  let body: { code?: string; errors?: string[] } = {}
  try {
    const answer = await whiteboard_route(asked, registry, session, key, true)
    status = answer.status
    body = (await answer.json()) as { code?: string; errors?: string[] }
  } catch {
    threw = true
  }
  registry.close()
  expect(threw).toBe(false)
  expect(status).toBe(400)
  expect(body.code).toBe('invalid_request')
  expect(
    (body.errors ?? []).some((error) =>
      error.includes('a record id must start with shape:, binding: or page:'),
    ),
  ).toBe(true)
})
