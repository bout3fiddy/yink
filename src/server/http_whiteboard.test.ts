import { expect, test } from 'bun:test'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'
import { whiteboard_route } from './http_whiteboard'

const key = '2'.repeat(64)
const request_id = '00000000-0000-7000-8000-000000000001'

// A Send whose bytes are still on their way, finished when the test calls `finish`.
function slow_send(registry: BoardRegistry, session: string) {
  const payload = JSON.stringify({
    kind: 'sketch_notify', request_id, include_sketch: false, text: 'Hold on.',
  })
  let sink: ReadableStreamDefaultController<Uint8Array> | undefined
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      sink = controller
    },
  })
  const request = new Request(`http://mac.local/api/whiteboard/event?session=${session}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)),
    },
    body,
  })
  const answered = whiteboard_route(request, registry, session, key, false)
  const finish = () => {
    if (!sink) throw Error('the send did not start')
    sink.enqueue(new TextEncoder().encode(payload))
    sink.close()
  }
  return { answered, finish }
}

function linked_session() {
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  const linked = registry.link('owner')
  if (linked.kind !== 'created') throw Error(linked.kind)
  return { registry, session: linked.session.id }
}

test('a text send still arriving when a second agent joins is kept', async () => {
  const { registry, session } = linked_session()
  try {
    const { answered, finish } = slow_send(registry, session)
    const joined = registry.change_members(key, session, 'Second')
    expect(typeof joined).toBe('object')
    expect(registry.members(session).map((member) => member.label)).toEqual(['Agent', 'Second'])
    finish()
    const response = await answered
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ request_id, text: 'Hold on.' })
  } finally {
    registry.close()
  }
})

test('a text send still arriving when the last agent leaves is refused', async () => {
  const { registry, session } = linked_session()
  try {
    const { answered, finish } = slow_send(registry, session)
    const proof = registry.membership_revision(key, session)
    expect(registry.change_members(key, session, null, 'initial', proof)).toEqual({ member: null })
    expect(registry.members(session)).toEqual([])
    finish()
    const response = await answered
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'not_linked' })
  } finally {
    registry.close()
  }
})
