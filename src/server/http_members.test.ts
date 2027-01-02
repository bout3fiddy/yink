import { expect, test } from 'bun:test'
import { VirtualTime } from '../simulation/virtual_time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { whiteboard_route } from './http_whiteboard'

const key = '4'.repeat(64)

function members_post(session: string, body: object) {
  const text = JSON.stringify(body)
  return new Request(`http://mac.local/api/whiteboard/members?session=${session}`, {
    method: 'POST',
    body: text,
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      'content-length': `${Buffer.byteLength(text)}`,
    },
  })
}

async function membership(registry: BoardRegistry, session: string, body: object) {
  const response = await whiteboard_route(members_post(session, body), registry, session, key, true)
  return { status: response.status, body: await response.json() }
}

test('a carried chat is named by the id of the agent that began it', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const created = registry.create('Board')
  if (created.kind !== 'created') throw Error('expected a board')
  const session = created.session.id

  const fern = await membership(registry, session, { action: 'join', label: 'Fern' })
  expect(fern.status).toBe(200)
  const fern_id = fern.body.owner as string
  const revision = registry.membership_revision(key, session)
  expect(
    (await membership(registry, session, { action: 'revoke', member: fern_id, revision })).status,
  ).toBe(200)
  expect((await membership(registry, session, { action: 'join', label: 'Fern' })).status).toBe(200)

  const named = await membership(registry, session, { action: 'join', label: 'Ivy', chat: 'Fern' })
  expect(named.status).toBe(400)
  const by_id = await membership(registry, session, { action: 'join', label: 'Ivy', chat: fern_id })
  expect(by_id.status).toBe(200)
  expect(registry.members(session).find((m) => m.label === 'Ivy')?.chat).toBe(fern_id)
  registry.close()
})

test('the membership list names a legacy carried chat by the id join accepts', async () => {
  const { envelope_decode, envelope_encode } = await import('./storage')
  const env = registry_environment_simulated(new VirtualTime())
  const opened = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const created = opened.create('Board')
  if (created.kind !== 'created') throw Error('expected a board')
  const session = created.session.id
  opened.close()
  const fern = 'm-0000000000000001-1'
  const ash = 'm-0000000000000002-2'
  const decoded = envelope_decode(env.disk.read('sessions.registry')!, 'registry')
  if (!decoded.ok) throw Error(decoded.reason)
  const json = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
  json.format = 'tldraw-sync.sessions.v7'
  json.rosters = {
    [session]: {
      version: 2,
      members: [{ id: fern, label: 'Fern' }, { id: ash, label: 'Ash', chat: 'Fern' }],
    },
  }
  env.disk.write_atomic(
    'sessions.registry',
    envelope_encode({
      ...decoded.envelope,
      payload: new TextEncoder().encode(JSON.stringify(json)),
    }),
  )
  const registry = BoardRegistry.open(env)
  try {
    const listed = await membership(registry, session, { action: 'list' })
    expect(listed.status).toBe(200)
    const members = listed.body.members as { id: string; chat?: string }[]
    expect(members.find((one) => one.id === ash)?.chat).toBe(fern)
    const joined = await membership(registry, session, { action: 'join', label: 'Ivy', chat: fern })
    expect(joined.status).toBe(200)
  } finally {
    registry.close()
  }
})

test('a member label carrying the machine key is refused', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const created = registry.create('Board')
  if (created.kind !== 'created') throw Error('expected a board')
  const session = created.session.id
  try {
    const fern = await membership(registry, session, { action: 'join', label: 'Fern' })
    expect(fern.status).toBe(200)
    const owner = fern.body.owner as string
    const revision = registry.membership_revision(key, session)
    expect((await membership(registry, session, { action: 'join', label: key })).status).toBe(400)
    expect((await membership(registry, session, {
      action: 'replace', label: key, member: owner, revision,
    })).status).toBe(400)
    const listed = await membership(registry, session, { action: 'list' })
    const members = listed.body.members as { label: string }[]
    expect(members.map((member) => member.label)).toContain('Fern')
    expect(members.map((member) => member.label)).not.toContain(key)
  } finally {
    registry.close()
  }
})

test('a board with more than sixty-four members still lists them', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const created = registry.create('Board')
  if (created.kind !== 'created') throw Error('expected a board')
  const session = created.session.id

  try {
    for (let at = 0; at < 65; at += 1) {
      const joined = await membership(registry, session, { action: 'join', label: `Agent ${at}` })
      expect(joined.status).toBe(200)
    }
    const listed = await membership(registry, session, { action: 'list' })
    expect(listed.status).toBe(200)
    expect(listed.body.members).toHaveLength(65)
  } finally {
    registry.close()
  }
})
