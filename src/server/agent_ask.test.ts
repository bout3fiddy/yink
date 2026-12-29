// One agent asking another agent of the same board. The request goes through the same queue as
// the person's, to the agent named and no other; its answer is read back by the asker alone; the
// person's chat leaves it out; and a chain of agents asking agents stops at `asked_hops_max`.
// Method: the journal on a simulated disk, and `whiteboard_route` on a simulated registry.

import { expect, test } from 'bun:test'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { initial_member, type BoardMember } from '../shared/board_member'
import { asked_hops_max, whiteboard_protocol } from '../shared/whiteboard'
import { asked_item_valid } from '../shared/board_chat'
import { request_frame, request_line } from '../shared/request_stream'
import { BoardEvents } from './board_events'
import { BoardRegistry } from './board_registry'
import { whiteboard_route } from './http_whiteboard'

const key = '3'.repeat(64)
const hash = 'a'.repeat(16)
const words = (n: number) => ({
  request_id: request_id(n),
  text: `Question ${n}`,
  include_sketch: false,
})
const request_id = (n: number) =>
  `00000000-${n.toString(16).padStart(4, '0')}-7aaa-8000-00000000000${n % 10}`
const id = (n: number) => n.toString(16).padStart(36, '0')
const second: BoardMember = { id: 'm-bbbbbbbbbbbbbbbb-1', label: 'Second' }

test('an agent’s request reaches only the agent it names, even a busy one', () => {
  const log = BoardEvents.open(new SimulatedDisk())
  log.staffed([initial_member, second], () => true)

  // Second already holds the person's request; the one asked of it is still its own at once.
  log.queue('sketch_notify', hash, 1, id(1), { request_id: request_id(1), text: 'Draw a tree' })
  expect(log.poll(second).map((e) => e.id)).toEqual([id(1)])
  const asked = log.ask({ by: initial_member, to: second }, hash, 2, id(2), words(2))
  expect(asked).toMatchObject({ asked: { by: initial_member, to: second, hops: 1 } })

  // The asker, idle and listening, is never handed it.
  expect(log.poll(initial_member)).toEqual([])
  expect(log.stream_next(new Set(), initial_member)).toBeNull()
  expect(log.poll(second).map((e) => e.id)).toEqual([id(1), id(2)])

  // A retry is the same request; the same key with other words is refused.
  expect(log.ask({ by: initial_member, to: second }, hash, 3, id(3), words(2))).toMatchObject({
    id: id(2),
  })
  const changed = { ...words(2), text: 'Something else' }
  expect(log.ask({ by: initial_member, to: second }, hash, 3, id(3), changed)).toBe('conflict')

  // Only the asker reads it back, with the answer once there is one; and so after a restart.
  expect(log.asked_by(id(2), second.id)).toBeNull()
  log.ack(id(2), 'received', undefined, undefined, second.id)
  log.ack(id(2), 'updated', 'Forty-eight.', undefined, second.id)
  expect(log.asked_by(id(2), initial_member.id)).toMatchObject({
    state: 'updated',
    message: 'Forty-eight.',
  })
})

test('a chain of agents asking agents stops after the most in a row', () => {
  const disk = new SimulatedDisk()
  let log = BoardEvents.open(disk)
  log.staffed([initial_member, second], () => true)
  const agents = [initial_member, second] as const
  let n = 1

  // Each takes the request it was asked, and asks the other while holding it.
  for (let hops = 1; hops <= asked_hops_max; hops++) {
    const by = agents[(hops - 1) % 2]!
    const to = agents[hops % 2]!
    const asked = log.ask({ by, to }, hash, n, id(n), words(n))
    expect(asked).toMatchObject({ asked: { hops } })
    expect(log.poll(to).map((e) => e.id)).toContain(id(n))
    n++
  }

  const last = agents[asked_hops_max % 2]!
  const other = agents[(asked_hops_max + 1) % 2]!
  expect(log.ask({ by: last, to: other }, hash, n, id(n), words(n))).toBe('too_deep')

  // The journal reads back as written, and the limit holds after a restart.
  log = BoardEvents.open(disk)
  log.staffed([initial_member, second], () => true)
  expect(log.ask({ by: last, to: other }, hash, n, id(n), words(n))).toBe('too_deep')

  // Answered, the deepest request no longer counts: the asker is as deep as the one it holds.
  log.ack(id(asked_hops_max), 'received', undefined, undefined, last.id)
  log.ack(id(asked_hops_max), 'updated', 'Done.', undefined, last.id)
  expect(log.ask({ by: last, to: other }, hash, n, id(n), words(n))).toMatchObject({
    asked: { hops: asked_hops_max - 1 },
  })
})

test('a listener is told who asked, and a forged name is refused', () => {
  const log = BoardEvents.open(new SimulatedDisk())
  log.staffed([initial_member, second], () => true)
  log.ask({ by: initial_member, to: second }, hash, 1, id(1), words(1))
  const [event] = log.poll(second)
  const frame = request_frame('s', second.id, event!)
  const binding = { session: 's', owner: second.id, token: 't' }
  expect(JSON.parse(request_line(frame, binding)!)).toMatchObject({ asked_by: 'Agent' })
  const forged = JSON.stringify({ ...JSON.parse(frame), asked_by: 'not\na name' })
  expect(request_line(forged, binding)).toBeNull()
})

test('a listener is told when a guest wrote a request, and by what name', () => {
  const log = BoardEvents.open(new SimulatedDisk())
  log.staffed([initial_member], () => true)
  log.queue('sketch_notify', hash, 1, id(1), { ...words(1), guest_name: 'Sam' })
  const [event] = log.poll(initial_member)
  const frame = request_frame('s', initial_member.id, event!)
  const binding = { session: 's', owner: initial_member.id, token: 't' }
  expect(JSON.parse(request_line(frame, binding)!)).toMatchObject({ guest_name: 'Sam' })
})

test('a request asked of an agent that leaves ends and says so', () => {
  const log = BoardEvents.open(new SimulatedDisk())
  log.staffed([initial_member, second], () => true)
  log.ask({ by: initial_member, to: second }, hash, 1, id(1), words(1))
  log.reconcile([initial_member])
  expect(log.asked_by(id(1), initial_member.id)).toMatchObject({
    state: 'failed',
    message: 'Second left the board.',
  })
  expect(log.outstanding()).toEqual([])
})

type Headers = Record<string, string>

function request(action: string, token: string | null, data?: object, headers: Headers = {}) {
  const body = data ? JSON.stringify(data) : undefined
  return new Request(`http://mac.local/api/whiteboard/${action}`, {
    method: data ? 'POST' : 'GET',
    body,
    headers: {
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...(body
        ? { 'content-type': 'application/json', 'content-length': `${Buffer.byteLength(body)}` }
        : {}),
      ...headers,
    },
  })
}

test('at the routes: asked, answered, read back by the asker, and not in the chat', async () => {
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  const protocol = whiteboard_protocol
  const linked = request('link', key, { owner: 'first', protocol })
  const binding = await (await whiteboard_route(linked, registry, 'default', key, true)).json()
  const session = binding.session as string
  const joined = registry.change_members(key, session, 'Second')

  if (typeof joined === 'string' || !joined.member) throw Error('the second agent did not join')

  const member = joined.member
  const as = (owner: string, token: string) => async (action: string, data?: object) => {
    const sent = request(action, token, data, { 'x-board-owner': owner })
    const answer = await whiteboard_route(sent, registry, session, key, true)
    return { status: answer.status, body: (await answer.json()) as any }
  }
  const first = as('first', binding.token)
  const other = as(member.id, registry.credential(key, session, member.id))
  const ask = (data: object) => first(`ask?session=${session}`, data)
  const question = { key: request_id(1), to: 'Second', message: 'Is the gap 48 or 64?' }

  // Nobody else, and not itself.
  expect((await ask({ ...question, to: 'Nobody' })).body.code).toBe('unknown_agent')
  expect((await ask({ ...question, to: 'Agent' })).body.code).toBe('unknown_agent')

  const sent = await ask(question)
  expect(sent).toMatchObject({ status: 200, body: { to: 'Second', state: 'queued' } })
  const event = sent.body.event as string
  const polled = (await other(`poll?protocol=${protocol}`)).body.events
  expect(polled).toMatchObject([{ id: event, asked_by: 'Agent', text: question.message }])
  expect((await first(`poll?protocol=${protocol}`)).body.events).toEqual([])

  // The chat holds none of it among the person's requests, only apart, for the asker's lane.
  const read = async () => {
    const url = `http://mac.local/api/whiteboard/chat?session=${session}`
    const answer = await whiteboard_route(new Request(url), registry, session, key, false)
    return (await answer.json()) as any
  }
  const chat = await read()
  expect(chat.items).toEqual([])
  expect(chat.asked).toMatchObject([{ id: event, by: 'Agent', to: 'Second', reply: null }])
  expect(chat.asked.every(asked_item_valid)).toBe(true)

  // Answered by the agent asked; read back by the asker only.
  await other(`ack?session=${session}`, { event, state: 'received' })
  await other(`ack?session=${session}`, { event, state: 'updated', message: '48 on a phone.' })
  const back = await first(`ask?session=${session}&event=${event}`)
  expect(back).toMatchObject({ status: 200, body: { state: 'updated', answer: '48 on a phone.' } })
  expect((await other(`ask?session=${session}&event=${event}`)).status).toBe(404)
  expect((await read()).asked).toMatchObject([{ state: 'updated', reply: '48 on a phone.' }])
  registry.close()
})

test('at the routes: an agent asked by another answers it before asking it back', async () => {
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  const protocol = whiteboard_protocol
  const linked = request('link', key, { owner: 'first', protocol })
  const binding = await (await whiteboard_route(linked, registry, 'default', key, true)).json()
  const session = binding.session as string
  const joined = registry.change_members(key, session, 'Second')

  if (typeof joined === 'string' || !joined.member) throw Error('the second agent did not join')

  const member = joined.member
  const as = (owner: string, token: string) => async (action: string, data?: object) => {
    const sent = request(action, token, data, { 'x-board-owner': owner })
    const answer = await whiteboard_route(sent, registry, session, key, true)
    return { status: answer.status, body: (await answer.json()) as any }
  }
  const first = as('first', binding.token)
  const other = as(member.id, registry.credential(key, session, member.id))
  const lookup = registry.board(session)

  if (lookup.kind !== 'board') throw Error('the board is not open')

  // The first agent works on the person's request and asks Second, which takes the question.
  const person = { request_id: request_id(9), text: 'Plan the launch' }
  lookup.board.events.queue('sketch_notify', hash, 1, id(9), person)
  expect((await first(`poll?protocol=${protocol}`)).body.events).toMatchObject([{ id: id(9) }])
  const question = { key: request_id(1), to: 'Second', message: 'Which day?' }
  const sent = await first(`ask?session=${session}`, question)
  expect(sent.status).toBe(200)
  const event = sent.body.event as string

  // Second cannot ask it back while it waits, before its listener has taken the question too:
  // each would hold the other's question.
  const back = { key: request_id(2), to: 'Agent', message: 'Which launch?' }
  const early = await other(`ask?session=${session}`, back)
  expect(early).toMatchObject({ status: 409, body: { code: 'waiting_on_you' } })
  expect((await other(`poll?protocol=${protocol}`)).body.events).toMatchObject([{ id: event }])
  const refused = await other(`ask?session=${session}`, back)
  expect(refused).toMatchObject({ status: 409, body: { code: 'waiting_on_you' } })
  expect(refused.body.message).toContain('Agent is waiting on your answer')

  // The first agent's retry still finds its question.
  expect((await first(`ask?session=${session}`, question)).body.event).toBe(event)

  // Answered, Second may ask.
  await other(`ack?session=${session}`, { event, state: 'received' })
  await other(`ack?session=${session}`, { event, state: 'updated', message: 'Tuesday.' })
  expect((await other(`ask?session=${session}`, back)).status).toBe(200)
  registry.close()
})

// A board filed in a project, or in none, with one agent of its own that asks and reads as itself.
function board_with_agent(
  registry: BoardRegistry,
  name: string,
  filed: string | null,
  label: string,
) {
  const made = registry.create(name, undefined, filed)

  if (made.kind !== 'created') throw Error('the board was not made')

  const session = made.session.id
  const joined = registry.change_members(key, session, label)

  if (typeof joined === 'string' || !joined.member) throw Error('the agent did not join')

  const member = joined.member
  const token = registry.credential(key, session, member.id)
  const as = async (action: string, data?: object) => {
    const sent = request(action, token, data, { 'x-board-owner': member.id })
    const answer = await whiteboard_route(sent, registry, session, key, true)
    return { status: answer.status, body: (await answer.json()) as any }
  }
  const chat = async () => {
    const url = `http://mac.local/api/whiteboard/chat?session=${session}`
    const answer = await whiteboard_route(new Request(url), registry, session, key, false)
    return (await answer.json()) as any
  }
  return { session, as, chat }
}

function project_made(registry: BoardRegistry, name: string) {
  const made = registry.project_create(name)

  if (made.kind !== 'project') throw Error('the project was not made')

  return made.project.id
}

test('any board is asked, in any project or none, by its id or its name', async () => {
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  const work = project_made(registry, 'Work')
  const rowing = project_made(registry, 'Rowing')
  const mechanics = board_with_agent(registry, 'Mechanics', work, 'Sprocket')
  const oars = board_with_agent(registry, 'Erg', rowing, 'Oar')
  const loose = board_with_agent(registry, 'Loose', null, 'Loner')
  const near = board_with_agent(registry, 'Branding', work, 'Brand')
  board_with_agent(registry, 'Branding', rowing, 'Brand')
  let asked = 0
  const ask = (from: typeof mechanics, to: string, board: string) => {
    asked += 1
    const words = { key: request_id(asked), to, message: `Question ${asked}`, board }
    return from.as(`ask?session=${from.session}`, words)
  }

  for (const named of [oars.session, 'Erg']) {
    expect(await ask(mechanics, 'Oar', named)).toMatchObject({
      status: 200,
      body: { session: mechanics.session, board: oars.session, to: 'Oar', state: 'queued' },
    })
  }

  expect((await ask(loose, 'Oar', oars.session)).body.board).toBe(oars.session)
  expect((await ask(mechanics, 'Loner', 'Loose')).body.board).toBe(loose.session)
  expect((await ask(mechanics, 'Oar', 'Nowhere')).body.code).toBe('unknown_board')
  expect((await ask(mechanics, 'Oar', '00000000000000ff')).body.code).toBe('unknown_board')

  // Of boards that share a name, the one of the asker's project; else the id has to say which.
  expect((await ask(mechanics, 'Brand', 'Branding')).body.board).toBe(near.session)
  expect((await ask(loose, 'Brand', 'Branding')).body.code).toBe('board_ambiguous')
  registry.close()
})

test('across boards, a question waits on the board of the agent asked', async () => {
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  const work = project_made(registry, 'Work')
  const rowing = project_made(registry, 'Rowing')
  const board = (name: string, filed: string | null, label: string) =>
    board_with_agent(registry, name, filed, label)
  const mechanics = board('Mechanics', work, 'Sprocket')
  const ux = board('Board UX', work, 'Sorrel')
  const oars = board('Erg', rowing, 'Oar')
  const protocol = whiteboard_protocol
  const ask = (from: typeof mechanics, to: string, n: number, there?: string) =>
    from.as(`ask?session=${from.session}`, {
      key: request_id(n),
      to,
      message: `Question ${n}`,
      ...(there !== undefined && { board: there }),
    })

  expect((await ask(mechanics, 'Sprocket', 1, 'Board UX')).body.code).toBe('unknown_agent')
  expect((await ask(mechanics, 'Sorrel', 1)).body.code).toBe('unknown_agent')

  // Named by the board's name, it waits on that board, for that agent, and says who asked from
  // where; the asker's own board hands it to nobody.
  const sent = await ask(mechanics, 'Sorrel', 1, 'Board UX')
  expect(sent).toMatchObject({
    status: 200,
    body: { session: mechanics.session, board: ux.session, to: 'Sorrel', state: 'queued' },
  })
  const event = sent.body.event as string
  const polled = (await ux.as(`poll?protocol=${protocol}`)).body.events
  const from = { asked_by: 'Sprocket', asked_from: mechanics.session }
  expect(polled).toMatchObject([{ id: event, ...from }])
  expect((await mechanics.as(`poll?protocol=${protocol}`)).body.events).toEqual([])

  // The person sees it on the board of the agent asked, named with the asker's board.
  const shown = (await ux.chat()).asked
  expect(shown).toMatchObject([{ id: event, by: 'Sprocket', to: 'Sorrel', from: 'Mechanics' }])
  expect(shown.every(asked_item_valid)).toBe(true)
  const at_home = await mechanics.chat()
  expect(at_home.asked).toBeUndefined()
  expect(at_home.asked_away).toMatchObject([
    { id: event, by: 'Sprocket', to: 'Sorrel', at: 'Board UX', state: 'queued', reply: null },
  ])
  expect(at_home.asked_away.every(asked_item_valid)).toBe(true)
  expect((await ux.chat()).asked_away).toBeUndefined()

  // Answered there, it is read back by the asker with the board, and by nobody else.
  await ux.as(`ack?session=${ux.session}`, { event, state: 'received' })
  await ux.as(`ack?session=${ux.session}`, { event, state: 'updated', message: 'Forty-eight.' })
  const read = (who: typeof mechanics, there?: string) =>
    who.as(`ask?session=${who.session}&event=${event}${there ? `&board=${there}` : ''}`)
  expect(await read(mechanics, ux.session)).toMatchObject({
    status: 200,
    body: { board: ux.session, state: 'updated', answer: 'Forty-eight.' },
  })
  const after = await mechanics.chat()
  expect(after.asked_away).toMatchObject([{ state: 'updated', reply: 'Forty-eight.' }])
  expect(after.away).not.toBe(at_home.away)
  expect(after.changes_count).toBe(at_home.changes_count)
  expect((await read(mechanics)).status).toBe(404)
  expect((await read(ux)).status).toBe(404)
  expect((await read(oars, ux.session)).body.code).toBe('unknown_event')
  registry.close()
})

test('after a restart, the asker’s chat still shows what it asked on another board', async () => {
  const environment = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(environment)
  environment.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const home = board_with_agent(registry, 'Mechanics', null, 'Sprocket')
  const away = board_with_agent(registry, 'Erg', null, 'Oar')
  const words = { key: request_id(1), to: 'Oar', message: 'How far?', board: away.session }
  expect((await home.as(`ask?session=${home.session}`, words)).status).toBe(200)
  const before = await home.chat()
  registry.close()

  const again = BoardRegistry.open(environment)
  const url = `http://mac.local/api/whiteboard/chat?session=${home.session}`
  const answer = await whiteboard_route(new Request(url), again, home.session, key, false)
  const after = (await answer.json()) as any
  expect(after.asked_away).toEqual(before.asked_away)
  expect(after.asked_away).toMatchObject([{ by: 'Sprocket', to: 'Oar', at: 'Erg' }])
  expect(after.away).toBe(before.away)
  again.close()
})

test('across boards, a chain of agents asking agents still stops after the most in a row', () => {
  const a = BoardEvents.open(new SimulatedDisk())
  const b = BoardEvents.open(new SimulatedDisk())
  const sorrel: BoardMember = { id: 'm-cccccccccccccccc-1', label: 'Sorrel' }
  a.staffed([initial_member], () => true)
  b.staffed([sorrel], () => true)
  const board_a = '0000000000000001'
  const board_b = '0000000000000002'

  // A's agent asks B's; B's, holding it, asks A's back; and so on, each hop counted from what the
  // asker holds on its own board.
  const first = b.ask({ by: initial_member, to: sorrel, board: board_a }, hash, 1, id(1), words(1))
  expect(first).toMatchObject({ asked: { hops: 1, board: board_a } })
  b.poll(sorrel)
  const back = { by: sorrel, to: initial_member, board: board_b }
  expect(a.ask(back, hash, 2, id(2), words(2), b.held_hops(sorrel.id))).toMatchObject({
    asked: { hops: 2 },
  })
  a.poll(initial_member)
  const again = { by: initial_member, to: sorrel, board: board_a }
  const held = a.held_hops(initial_member.id)
  expect(b.ask(again, hash, 3, id(3), words(3), held)).toMatchObject({ asked: { hops: 3 } })
  b.poll(sorrel)
  expect(a.ask(back, hash, 4, id(4), words(4), b.held_hops(sorrel.id))).toBe('too_deep')

  // The same id on another board is another agent: B's own first agent reads back nothing of it.
  expect(b.asked_by(id(1), initial_member.id)).toBeNull()
  expect(b.asked_by(id(1), initial_member.id, board_a)).toMatchObject({ id: id(1) })
})
