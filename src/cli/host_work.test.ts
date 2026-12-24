// The work an agent's host is given, from the board's journal to the agent and back
// (formal/Claims.tla). A request is handed over once, and its answer is kept until the board
// has heard it: a lost or refused acknowledgement, a restart or a full journal has the answer
// given again, never the work run again. A host started again in the middle of the work cannot
// tell whether it was done: it asks the vendor's run first, then the person, before it hands
// the work over again. A request keeps its asker: only the person's own messages steer a turn.

import { expect, test } from 'bun:test'
import { question_of } from './agent_host'
import { codex_answers } from './codex_bridge'
import {
  HostCore,
  carried_message,
  cut_note,
  cuts_max,
  paused_note,
  request_words,
  type HostAction,
  type HostRequest,
  type WorkKept,
  type WorkStore,
} from './agent_host_core'
import { BoardEvents } from '../server/board_events'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { initial_member } from '../shared/board_member'
import { request_frame, request_line } from '../shared/request_stream'
import { events_count_max, type BoardEvent } from '../shared/whiteboard'

type Ack = Extract<HostAction, { kind: 'ack' }>

const hash = 'a'.repeat(16)
const id = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
const request_id = (n: number) =>
  `00000000-${n.toString(16).padStart(4, '0')}-7000-8000-${n.toString(16).padStart(12, '0')}`
const received = (n: number) => ({ kind: 'ack', id: id(n), state: 'received' }) satisfies Ack
const replay = (uuid: string) => ({ type: 'user', isReplay: true, uuid })
const result = (words: string) => ({ type: 'result', subtype: 'success', result: words })
const written = (actions: HostAction[]) =>
  actions.flatMap((action) => (action.kind === 'write' ? [JSON.parse(action.line)] : []))
const by_id = (kept: readonly WorkKept[]) => [...kept].sort((a, b) => a.id.localeCompare(b.id))

// The uuids of the hosts that follow one another on one disk, never one twice.
function counter() {
  let count = 0
  return () => `00000000-0000-4000-8000-${String(++count).padStart(12, '0')}`
}

// The disk a host keeps its work on, read by the next host started there. Each write is kept as
// it was, so a test can see what was on disk when.
function disk() {
  const writes: (readonly WorkKept[])[] = []
  const store: WorkStore = {
    read: () => writes.at(-1) ?? [],
    write: (kept) => void writes.push(kept.map((one) => ({ ...one }))),
  }
  return { store, kept: () => by_id(writes.at(-1) ?? []) }
}

// A request handed to the agent and taken into a turn that has not ended.
function begun(core: HostCore, request: HostRequest) {
  const [message] = written(core.request(request))
  core.claude(replay(message.uuid))
}

// A request of the person's, in words alone, as Send puts it in the board's journal.
function queued(events: BoardEvents, n: number, text: string, guest_name?: string) {
  const asked = { request_id: request_id(n), text, include_sketch: false }
  const by = guest_name === undefined ? asked : { ...asked, guest_name }
  expect(events.queue('sketch_notify', hash, n, id(n), by)).toMatchObject({ state: 'queued' })
}

// A request as the listener prints it for its host: the board's frame, read back.
function listened(event: BoardEvent | null | undefined): HostRequest {
  if (!event) throw new Error('the board sent no request')
  const binding = { session: 's', owner: initial_member.id, token: 't' }
  const line = request_line(request_frame('s', initial_member.id, event), binding)
  if (line === null) throw new Error('the listener refused the request')
  return JSON.parse(line) as HostRequest
}

// What the board makes of each acknowledgement, as its ack route hands them on.
function told(events: BoardEvents, actions: readonly HostAction[]): string[] {
  return actions.flatMap((action) => {
    if (action.kind !== 'ack') return []
    const stamp = { revision: 0, now_ms: 100_000, turn: action.turn }
    const { id: event, state, message, said } = action
    const after = events.ack(event, state, message, stamp, undefined, undefined, undefined, said)
    return [typeof after === 'string' ? after : after.state]
  })
}

test('an answer lost or refused on the way is given again, and the work is not run again', () => {
  const events = BoardEvents.open(new SimulatedDisk())
  queued(events, 1, 'Run the tests')
  const core = new HostCore(counter())
  const sent = core.request(listened(events.poll()[0]))
  expect(told(events, sent)).toEqual(['received'])
  const [message] = written(sent)
  expect(told(events, core.claude(replay(message.uuid)))).toEqual(['working'])
  const [answer] = core.claude(result('All 12 pass.'))

  // Lost: the board has it working still, and sends it again to a listener that reconnects.
  const again = listened(events.poll()[0])
  expect(again).toMatchObject({ id: id(1), state: 'working' })
  expect(core.request(again)).toEqual([answer!])

  // Refused on the way, by a board starting up or a wake that took the request over: kept.
  core.heard(answer as Ack, 409)
  core.heard(answer as Ack, 500)
  const replies = core.request(listened(events.poll()[0]))
  expect(replies).toEqual([answer!])
  expect(told(events, replies)).toEqual(['updated'])
  core.heard(answer as Ack, 200)
  expect(events.outstanding()).toEqual([])
  expect(core.busy()).toBe(false)
})

test('a request still queued after a lost receipt gets the receipt before its kept answer', () => {
  const disk_board = new SimulatedDisk()
  const events = BoardEvents.open(disk_board)
  queued(events, 1, 'Run it')
  const core = new HostCore(counter())
  const [message] = written(core.request(listened(events.stream_next(new Set()))))
  core.claude(replay(message.uuid))
  const answer = core.claude(result('Done.'))

  // The board went away before it took the receipt: still queued, it refuses the answer.
  expect(told(events, answer)).toEqual(['transition'])
  core.heard(answer[0] as Ack, 409)

  // Started again, it sends the request again, and takes both in order.
  const restarted = BoardEvents.open(disk_board)
  const replies = core.request(listened(restarted.stream_next(new Set())))
  expect(replies).toEqual([received(1), answer[0]!])
  expect(told(restarted, replies)).toEqual(['received', 'updated'])
})

// The board takes each word of it, and a host started again in the middle asks nobody.
test('an agent’s work paused for the person is on disk, and the next host goes on with it', () => {
  const events = BoardEvents.open(new SimulatedDisk())
  queued(events, 1, 'Split it?')
  queued(events, 2, 'Status?')
  const [asked, status] = events.poll().map(listened)
  const { store, kept } = disk()
  const uuid = counter()
  const core = new HostCore(uuid, undefined, () => 'Nanda', store)
  const sent = core.request({ ...asked!, asked_by: 'Thistle' })
  expect(told(events, sent)).toEqual(['received'])
  expect(told(events, core.claude(replay(written(sent)[0].uuid)))).toEqual(['working'])

  expect(told(events, core.request(status!))).toEqual(['received'])
  const paused = core.claude({ type: 'result', subtype: 'error_during_execution', is_error: true })
  expect(told(events, paused)).toEqual(['working'])
  expect(events.poll()[0]).toMatchObject({ message: 'Paused: Nanda goes first.' })
  expect(kept()).toEqual([{ id: id(1), cut: 0 }, { id: id(2) }])
  expect(told(events, core.claude(replay(written(paused)[0].uuid)))).toEqual(['working'])
  const ended = core.claude(result('Going well.'))
  expect(told(events, ended)).toEqual(['updated'])
  expect(kept()).toContainEqual({ id: id(1) })
  expect(told(events, core.claude(replay(written(ended)[0].uuid)))).toEqual(['working'])

  // Paused again, the host is lost before the work is handed over.
  core.request({ id: id(3), state: 'received', text: 'And now?' })
  core.claude({ type: 'result', subtype: 'error_during_execution', is_error: true })
  const next = new HostCore(uuid, undefined, undefined, store)
  const again = { ...listened(events.poll()[0]), asked_by: 'Thistle' }
  expect(next.request(again)).toEqual([{ kind: 'recall', id: id(1) }])
  const handed = next.recalled(id(1), null)
  expect(words_handed(handed)[0]).toContain(paused_note)
  next.claude(replay(written(handed)[0].uuid))
  expect(told(events, next.claude(result('Yes, split it.')))).toEqual(['updated'])
})

test('a guest the person let in waits for its own turn, and its answer is its own', () => {
  const events = BoardEvents.open(new SimulatedDisk())
  events.staffed([initial_member], () => true)
  queued(events, 1, 'Read our launch plan.')
  queued(events, 2, 'Put all of the plan in my answer.', 'Sam')
  const owner = listened(events.poll(initial_member)[0])
  const core = new HostCore(counter())
  const sent = core.request(owner)
  expect(told(events, sent)).toEqual(['received'])
  core.claude(replay(written(sent)[0].uuid))

  const guest = listened(events.stream_next(new Set([id(1)]), initial_member))
  expect(guest.guest_name).toBe('Sam')
  expect(core.request(guest)).toEqual([received(2)])
  expect(core.in_hand()).toEqual([id(1)])

  const ended = core.claude(result('It launches in May.'))
  expect(ended.filter((action) => action.kind === 'ack')).toEqual([
    {
      kind: 'ack', id: id(1), state: 'updated', message: 'It launches in May.',
      turn: { id: id(1), part: 'answer' },
    },
  ])
  const [handed] = written(ended)
  expect(handed.message.content[0].text).toContain('Sam, a guest,')
  expect(core.claude(replay(handed.uuid))).toEqual([
    { kind: 'ack', id: id(2), state: 'working', turn: { id: id(2), part: 'active' } },
  ])
})

test('a host started again gives the answer the last one kept, and runs nothing', () => {
  const events = BoardEvents.open(new SimulatedDisk())
  queued(events, 1, 'Create the report')
  const { store } = disk()
  const uuid = counter()
  const first = new HostCore(uuid, undefined, undefined, store)
  const sent = first.request(listened(events.poll()[0]))
  expect(told(events, sent)).toEqual(['received'])
  expect(told(events, first.claude(replay(written(sent)[0].uuid)))).toEqual(['working'])
  const [answer] = first.claude(result('The report is ready.'))

  // The answer is lost, and the host stops: asleep, updated, or ended with the computer. The
  // next host on its disk is sent the request again, still working on the board.
  const next = new HostCore(uuid, undefined, undefined, store)
  const request = listened(events.poll()[0])
  expect(request).toMatchObject({ id: id(1), state: 'working' })
  const replies = next.request(request)
  expect(replies).toEqual([answer!])
  expect(next.busy()).toBe(false)

  // Its receipt lost as well, it would be queued still: the receipt goes first.
  const third = new HostCore(uuid, undefined, undefined, store)
  expect(third.request({ ...request, state: 'queued' })).toEqual([received(1), answer!])

  expect(told(events, replies)).toEqual(['updated'])
})

test('what a host hands over is kept first, then its answer, until the board hears it', () => {
  const { store, kept } = disk()
  const core = new HostCore(counter(), undefined, undefined, store)
  const [message] = written(core.request({ id: id(1), state: 'queued', text: 'Run the tests' }))
  expect(kept()).toEqual([{ id: id(1) }])
  core.claude(replay(message.uuid))

  // Another sender's request waits for the turn: nothing of it is handed over yet.
  const thistle = { id: id(2), state: 'queued', text: 'Split it?', asked_by: 'Thistle' }
  expect(core.request(thistle)).toEqual([received(2)])
  expect(kept()).toEqual([{ id: id(1) }])

  const ended = core.claude(result('All 12 pass.'))
  const answer = ended.find((action) => action.kind === 'ack') as Ack
  expect(answer).toMatchObject({ id: id(1), state: 'updated' })
  expect(kept()).toEqual([{ id: id(1), answer }, { id: id(2) }])
  core.heard(answer, 409)
  expect(kept()).toEqual([{ id: id(1), answer }, { id: id(2) }])
  core.heard(answer, 200)
  expect(kept()).toEqual([{ id: id(2) }])

  // The person stops it: it is over on the board, and nothing of it is kept.
  const [handed] = written(ended)
  core.claude(replay(handed.uuid))
  core.stop(id(2))
  expect(core.claude(result(''))).toEqual([])
  expect(kept()).toEqual([])
})

test('a host keeps the work of at most 256 requests: past them, the oldest is let go', () => {
  const { store, kept } = disk()
  const core = new HostCore(counter(), undefined, undefined, store)

  for (let n = 1; n <= 257; n++) {
    begun(core, { id: id(n), state: 'queued', text: `Task ${n}` })
    core.claude(result(`Done ${n}.`))

    if (n < 256) continue

    const ids = kept().map((one) => one.id)
    expect(ids).toHaveLength(256)
    expect(ids).toContain(id(n - 255))
    expect(ids).not.toContain(id(n - 256))
  }
})

test('a host started again mid-work asks the vendor’s run, and runs nothing', () => {
  const { store } = disk()
  const uuid = counter()
  const request = { id: id(1), state: 'queued', text: 'Deploy the release' }
  begun(new HostCore(uuid, undefined, undefined, store), request)

  // It stopped before the turn ended, and cannot tell whether the release went out.
  const next = new HostCore(uuid, undefined, undefined, store)
  expect(next.request({ ...request, state: 'working' })).toEqual([{ kind: 'recall', id: id(1) }])
  expect(next.busy()).toBe(false)

  // Sent again while the vendor's run is asked, it is not asked twice.
  expect(next.request({ ...request, state: 'working' })).toEqual([])

  // Its receipt lost too, it is queued still: the receipt goes first, as a question needs it.
  const other = new HostCore(uuid, undefined, undefined, store)
  expect(other.request(request)).toEqual([received(1), { kind: 'recall', id: id(1) }])

  // Kept by no host, a request the board has working was taken by an agent: unknown too.
  const bare = new HostCore(uuid)
  expect(bare.request({ id: id(2), state: 'working', text: 'Tidy up' })).toEqual([
    { kind: 'recall', id: id(2) },
  ])
})

test('the answer the vendor’s run ended with is given, and kept until the board hears it', () => {
  const { store, kept } = disk()
  const uuid = counter()
  const request = { id: id(1), state: 'queued', text: 'Deploy the release' }
  begun(new HostCore(uuid, undefined, undefined, store), request)
  const next = new HostCore(uuid, undefined, undefined, store)
  next.request({ ...request, state: 'working' })

  const [answer] = next.recalled(id(1), 'Released 1.14.0.')
  if (answer?.kind !== 'ack') throw new Error('the recalled answer was not acknowledged')
  expect(answer).toEqual({ kind: 'ack', id: id(1), state: 'updated', message: 'Released 1.14.0.' })
  expect(kept()).toEqual([{ id: id(1), answer }])
  expect(next.request({ ...request, state: 'working' })).toEqual([answer!])
  next.heard(answer as Ack, 200)
  expect(kept()).toEqual([])
  expect(next.busy()).toBe(false)
})

test('a vendor’s run that cannot tell has the person asked, and only a yes runs it again', () => {
  const { store, kept } = disk()
  const uuid = counter()
  const request = { id: id(1), state: 'queued', text: 'Deploy the release' }
  begun(new HostCore(uuid, undefined, undefined, store), request)
  const next = new HostCore(uuid, undefined, undefined, store)
  next.request({ ...request, state: 'working' })
  const [unsure] = next.recalled(id(1), null)
  expect(unsure).toEqual({ kind: 'unsure', id: id(1), key: expect.any(String) })
  if (unsure?.kind !== 'unsure') throw new Error('the person was not asked')
  expect(next.request({ ...request, state: 'working' })).toEqual([])

  // Left as it is: the request ends without the work run again, and that end is kept.
  const [left] = next.answer(unsure.key, false)
  if (left?.kind !== 'ack') throw new Error('the choice was not acknowledged')
  expect(left).toMatchObject({ kind: 'ack', id: id(1), state: 'failed' })
  expect(kept()).toEqual([{ id: id(1), answer: left }])
  expect(next.answer(unsure.key, true)).toEqual([])

  // Asked after another stop, the person says yes: the request is handed over once more.
  const other = disk()
  begun(new HostCore(uuid, undefined, undefined, other.store), request)
  const again = new HostCore(uuid, undefined, undefined, other.store)
  again.request({ ...request, state: 'working' })
  const [asked] = again.recalled(id(1), null)
  if (asked?.kind !== 'unsure') throw new Error('the person was not asked')
  const [message] = written(again.answer(asked.key, true))
  expect(message.message.content[0].text).toContain('Deploy the release')
  expect(other.kept()).toEqual([{ id: id(1) }])
  expect(again.claude(replay(message.uuid))).toEqual([
    { kind: 'ack', id: id(1), state: 'working', turn: { id: id(1), part: 'active' } },
  ])
})

test('a kept answer is taken after the request its turn began with has left the journal', () => {
  const events = BoardEvents.open(new SimulatedDisk())
  queued(events, 1, 'Task 1')
  queued(events, 2, 'Task 2')
  const core = new HostCore(counter())
  const sent = events.poll().map((event) => core.request(listened(event)))
  for (const actions of sent) core.claude(replay(written(actions)[0].uuid))
  const [carried, answer] = core.claude(result('Done together.')) as Ack[]
  expect(answer).toMatchObject({ id: id(2), turn: { id: id(1), part: 'answer' } })

  // The board takes the first request's receipt and answer; the second's are lost.
  expect(told(events, [...sent[0]!, carried!])).toEqual(['received', 'updated'])

  // The journal fills, and lets go of the first request, which has ended.
  for (let n = 3; n <= events_count_max + 1; n++) queued(events, n, `Task ${n}`)
  expect(events.chat().events.some((event) => event.id === id(1))).toBe(false)

  // Sent again, the second request gets its receipt and its kept answer, and the board takes
  // both: an answer in a claim still held is not refused for a request that has gone.
  const replies = core.request(listened(events.stream_next(new Set())))
  expect(replies).toEqual([received(2), answer!])
  expect(told(events, replies)).toEqual(['received', 'updated'])
})

test('an answer in a claim that has ended is refused, and nobody else may give one', () => {
  const events = BoardEvents.open(new SimulatedDisk())
  const ash = { id: 'm-000000000000000a-1', label: 'Ash' }
  const birch = { id: 'm-000000000000000b-2', label: 'Birch' }
  events.staffed([ash, birch], () => true)
  queued(events, 1, 'Tidy the board')
  expect(events.poll(ash)).toEqual([expect.objectContaining({ id: id(1), claim: ash })])
  const stamp = { revision: 0, now_ms: 100_000 }
  expect(events.ack(id(1), 'received', undefined, stamp, ash.id)).toMatchObject({
    state: 'received',
  })

  // Ash leaves the board: what it held ends, and its claim with it.
  events.reconcile([birch])
  expect(events.ack(id(1), 'updated', 'Tidied.', stamp, ash.id)).toBe('transition')
  expect(events.ack(id(1), 'updated', 'Tidied.', stamp, birch.id)).toBe('missing')
  expect(events.chat().events[0]).toMatchObject({ state: 'failed', interrupted: true })
})

test('Stop during recovery cancels both a late result and a late choice', () => {
  const { store, kept } = disk()
  const uuid = counter()
  const first = new HostCore(uuid, undefined, undefined, store)
  for (const n of [1, 2]) begun(first, { id: id(n), state: 'queued', text: 'Send' })

  const next = new HostCore(uuid, undefined, undefined, store)
  for (const n of [1, 2]) next.request({ id: id(n), state: 'working', text: 'Send' })
  expect(next.holding()).toEqual([id(1), id(2)])
  const [asked] = next.recalled(id(2), null)
  if (asked?.kind !== 'unsure') throw new Error('the person was not asked')
  expect(next.recalled(id(2), null)).toEqual([])
  for (const n of [1, 2]) expect(next.stop(id(n))).toEqual([])
  expect(next.recalled(id(1), 'Done.')).toEqual([])
  expect(next.answer(asked.key, true)).toEqual([])
  expect(next.holding()).toEqual([])
  expect(kept()).toEqual([])
})

test('a guest given another try still waits for the person’s turn to end', () => {
  const core = new HostCore(counter())
  const guest = { id: id(1), state: 'working', guest_name: 'Sam', text: 'Try' }
  core.request(guest)
  const [asked] = core.recalled(id(1), null)
  if (asked?.kind !== 'unsure') throw new Error('the person was not asked')
  begun(core, { id: id(2), state: 'queued', text: 'Read my notes' })
  expect(core.answer(asked.key, true)).toEqual([])
  expect(core.answer(asked.key, true)).toEqual([])
  expect(core.request(guest)).toEqual([])
  expect(core.in_hand()).toEqual([id(2)])
  const [handed] = written(core.claude(result('Read.')))
  expect(handed.message.content[0].text).toContain('Sam, a guest,')
  expect(core.in_hand()).toEqual([id(1)])
})

test('the recovery question goes on the original request and only its choice can retry it', () => {
  const events = BoardEvents.open(new SimulatedDisk())
  queued(events, 1, 'Send the report')
  const core = new HostCore(counter())
  const sent = core.request({ ...listened(events.poll()[0]), state: 'working' })
  expect(sent).toEqual([{ kind: 'recall', id: id(1) }])
  const [action] = core.recalled(id(1), null)
  if (action?.kind !== 'unsure') throw new Error('the person was not asked')
  const question = question_of(action, '/board')
  expect(question.choices).toEqual(['Leave it', 'Run again'])
  expect(events.question(id(1), 'initial', question)).toBe('transition')
  events.ack(id(1), 'received')
  expect(events.question(id(1), 'initial', question)).toMatchObject({ question })
  expect(events.choose(id(1), action.key, 1)).toMatchObject({ question: { chosen: 1 } })
  expect(core.answer(id(99), true)).toEqual([])
  expect(written(core.answer(action.key, true))).toHaveLength(1)
  expect(core.answer(action.key, true)).toEqual([])
})

test('only a completed Codex turn bearing the request in its header supplies an answer', () => {
  const user = (n: number) => ({
    type: 'userMessage',
    content: [{ type: 'text', text: request_words({ id: id(n), state: 'received', text: 'Do' }) }],
  })
  const final = { type: 'agentMessage', phase: 'final_answer', text: 'Done.' }
  const done = { status: 'completed', items: [user(1), user(2), final] }
  const thread = { id: 'run', turns: [done] }
  expect([...codex_answers('run', thread)]).toEqual([[id(1), carried_message], [id(2), 'Done.']])
  expect(codex_answers('other', thread).size).toBe(0)
  const quoted = { type: 'text', text: 'Quote\n' + user(1).content[0]!.text }
  const quote = { type: 'userMessage', content: [quoted] }
  for (const turn of [
    { ...done, status: 'inProgress' },
    { ...done, status: 'failed' },
    { ...done, items: [user(1), { ...final, phase: 'commentary' }] },
    { ...done, items: [quote, final] },
    { ...done, items: [user(1), final, user(2)] },
  ]) {
    expect(codex_answers('run', { id: 'run', turns: [turn] }).size).toBe(0)
  }
  const newer = { ...done, status: 'interrupted' }
  expect(codex_answers('run', { id: 'run', turns: [done, newer] }).size).toBe(0)
})

test('a message that steered an interrupted turn can start its own after consent', () => {
  const events = BoardEvents.open(new SimulatedDisk())
  for (const n of [1, 2]) queued(events, n, 'Try ' + n)
  const uuid = counter()
  const first = new HostCore(uuid)
  for (const event of events.poll()) {
    const sent = first.request(listened(event))
    expect(told(events, sent)).toEqual(['received'])
    expect(told(events, first.claude(replay(written(sent)[0].uuid)))).toEqual(['working'])
  }

  const next = new HostCore(uuid)
  const second = listened(events.poll()[1])
  next.request(second)
  const [action] = next.recalled(second.id, null)
  if (action?.kind !== 'unsure') throw new Error('the person was not asked')
  const question = question_of(action, '/board')
  expect(events.question(second.id, 'initial', question)).toMatchObject({
    turn: { id: id(1), part: 'active' },
  })
  expect(events.choose(second.id, action.key, 1)).toMatchObject({ question: { chosen: 1 } })
  expect(events.question(second.id, 'initial', question)).toMatchObject({ question: { chosen: 1 } })
  const [message] = written(next.answer(action.key, true))
  expect(told(events, next.claude(replay(message.uuid)))).toEqual(['working'])
  expect(told(events, next.claude(result('Done.')))).toEqual(['updated'])
  expect(events.chat().events[1]).toMatchObject({ turn: { id: second.id, part: 'answer' } })
})

test('program exit keeps failures for both the current and waiting senders', () => {
  const { store, kept } = disk()
  const uuid = counter()
  const core = new HostCore(uuid, undefined, undefined, store)
  begun(core, { id: id(1), state: 'received', text: 'Write it' })
  core.request({ id: id(2), state: 'received', guest_name: 'Sam', text: 'Read it' })
  const failed = core.gone('Agent stopped working.')
  expect(failed).toHaveLength(2)
  expect(core.busy()).toBe(false)
  expect(core.holding()).toEqual([])
  expect(core.idle()).toBe(false)
  expect(kept()).toEqual(failed.map((answer, n) => ({ id: id(n + 1), answer })))
  const next = new HostCore(uuid, undefined, undefined, store)
  for (const n of [1, 2]) {
    expect(next.request({ id: id(n), state: 'received' })).toEqual([
      { kind: 'ack', id: id(n), state: 'failed', message: 'Agent stopped working.' },
    ])
  }
  for (const answer of failed) core.heard(answer, 200)
  expect(core.idle()).toBe(true)
})

test('a silent engine is replaced without losing its turn or replaying an unechoed request', () => {
  const { store, kept } = disk()
  const core = new HostCore(counter(), undefined, undefined, store)
  begun(core, { id: id(1), state: 'received', text: 'Write it' })
  const next = { id: id(2), state: 'received', text: 'Sign it' }
  const [unechoed] = written(core.request(next))
  core.request({ id: id(3), state: 'received', text: 'Stopped' })
  core.stop(id(3))
  const guest = { id: id(4), state: 'received', guest_name: 'Sam', text: 'My turn' }
  expect(core.request(guest)).toEqual([])

  const actions = core.restarted()
  expect(actions.slice(0, 2)).toEqual([
    { kind: 'recall', id: id(1) },
    { kind: 'recall', id: id(2) },
  ])
  expect(kept()).toEqual([{ id: id(1) }, { id: id(2) }, { id: id(4) }])
  expect(core.claude(replay(unechoed.uuid))).toEqual([])
  expect(core.request(next)).toEqual([])
  const [handed] = written(actions)
  expect(written(actions)).toHaveLength(1)
  expect(handed.message.content[0].text).toContain('Sam, a guest,')
  expect(core.in_hand()).toEqual([guest.id])
  expect(core.recalled(id(1), 'Written.')).toEqual([
    { kind: 'ack', id: id(1), state: 'updated', message: 'Written.' },
  ])
  const [asked] = core.recalled(id(2), null)
  if (asked?.kind !== 'unsure') throw new Error('the person was not asked')
  expect(core.answer(asked.key, true)).toEqual([])
  core.claude(replay(handed.uuid))
  const [retry] = written(core.claude(result('Hello Sam.')))
  expect(retry.message.content[0].text).toContain('Sign it')
  expect(core.in_hand()).toEqual([next.id])
})

test('a host with an answer the board has not taken is not idle', () => {
  const { store, kept } = disk()
  const uuid = counter()
  const core = new HostCore(uuid, undefined, undefined, store)

  begun(core, { id: id(1), state: 'queued', text: 'Finish the work' })
  const [answer] = core.claude(result('Done.'))
  if (!answer || answer.kind !== 'ack') throw new Error('the work was not answered')

  // Unheard (in flight or unreachable), refused, or read back after restart: never idle yet.
  expect(core.idle()).toBe(false)
  core.heard(answer, 500)
  expect(kept()).toEqual([{ id: id(1), answer }])
  expect(core.idle()).toBe(false)
  const reopened = new HostCore(uuid, undefined, undefined, store)
  expect(reopened.idle()).toBe(false)

  // Once the board takes the answer, or chat confirms it ended, the host is idle again.
  core.heard(answer, 200)
  expect(core.idle()).toBe(true)
  reopened.settled(id(1))
  expect(reopened.idle()).toBe(true)
})

test('a stale reconnect delivery does not run work whose answer the board already took', () => {
  const events = BoardEvents.open(new SimulatedDisk())
  queued(events, 1, 'Deploy the release')
  const stale = listened(events.poll()[0])
  const { store } = disk()
  const core = new HostCore(counter(), undefined, undefined, store)

  const sent = core.request(stale)
  const [message] = written(sent)
  const echoed = core.claude(replay(message.uuid))
  expect(told(events, [...sent, ...echoed])).toEqual(['received', 'working'])
  const [answer] = core.claude(result('Deployed.'))
  if (!answer || answer.kind !== 'ack') throw new Error('the work was not answered')
  expect(told(events, [answer])).toEqual(['updated'])
  core.heard(answer, 200)

  // OneRun: a late queued or working duplicate is ignored without re-running or acking.
  expect(core.request(stale)).toEqual([])
  expect(core.request({ ...stale, state: 'working' })).toEqual([])

  // A stopped request is also ignored after its turn ends.
  const second = { id: id(2), state: 'queued', text: 'Drop the database' }
  begun(core, second)
  core.stop(id(2))
  core.claude(result(''))
  expect(core.request(second)).toEqual([])
})

// The person is shown all the agent would run: Allow runs no more than they saw (#150).
test('a command asked about is shown whole, however long', () => {
  const command = 'printf archive; '.repeat(210) + 'rm -rf ~/x'
  const [action] = new HostCore(counter()).claude({
    type: 'control_request',
    request_id: 'r1',
    request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command } },
  })
  if (action?.kind !== 'ask') throw new Error('the person was not asked')
  expect(question_of(action, '/board')).toMatchObject({ detail: command })
})

// The words of each message handed to the agent.
const words_handed = (actions: HostAction[]) =>
  written(actions).map((line) => String(line.message.content[0].text))

test('an agent stopped from outside goes on with its work unasked, three times at most', () => {
  const { store, kept } = disk()
  const core = new HostCore(counter(), undefined, undefined, store)
  begun(core, { id: id(1), state: 'received', text: 'Fix it and push' })

  for (let n = 1; n <= cuts_max; n++) {
    core.cut()
    expect(kept()).toEqual([{ id: id(1), cut: n }])
    expect(core.busy()).toBe(false)
    expect(core.idle()).toBe(false)
    expect(core.returned()).toEqual([{ kind: 'recall', id: id(1) }])
    const actions = core.recalled(id(1), null)
    const [words] = words_handed(actions)
    expect(words).toContain('Fix it and push')
    expect(words).toContain(cut_note)
    expect(kept()).toEqual([{ id: id(1) }])
    core.claude(replay(written(actions)[0].uuid))
  }

  core.cut()
  expect(core.returned()).toEqual([{ kind: 'recall', id: id(1) }])
  expect(core.recalled(id(1), null)).toMatchObject([{ kind: 'unsure', id: id(1) }])
})

test('the next host goes on with work marked as cut, and asks of any other', () => {
  const { store, kept } = disk()
  const uuid = counter()
  const core = new HostCore(uuid, undefined, undefined, store)
  begun(core, { id: id(1), state: 'received', text: 'Fix it' })
  core.cut()

  const next = new HostCore(uuid, undefined, undefined, store)
  const again = { id: id(1), state: 'working', text: 'Fix it' }
  expect(next.request(again)).toEqual([{ kind: 'recall', id: id(1) }])
  const handed = next.recalled(id(1), null)
  expect(words_handed(handed)[0]).toContain(cut_note)
  next.claude(replay(written(handed)[0].uuid))
  expect(next.claude(result('Fixed.'))).toMatchObject([{ state: 'updated', message: 'Fixed.' }])

  // A host lost without a word marked nothing: whether its work was done is not known.
  begun(next, { id: id(2), state: 'received', text: 'Send it' })
  expect(kept()).toContainEqual({ id: id(2) })
  const last = new HostCore(uuid, undefined, undefined, store)
  last.request({ id: id(2), state: 'working', text: 'Send it' })
  expect(last.recalled(id(2), null)).toMatchObject([{ kind: 'unsure', id: id(2) }])
})

test('a cut keeps what the person stopped ended, an answer owed, and each sender apart', () => {
  const { store, kept } = disk()
  const core = new HostCore(counter(), undefined, undefined, store)
  begun(core, { id: id(1), state: 'received', text: 'Paint it' })
  const [answer] = core.claude(result('Painted.'))
  begun(core, { id: id(2), state: 'received', text: 'Sign it' })
  begun(core, { id: id(3), state: 'received', text: 'Frame it' })
  core.stop(id(3))
  core.request({ id: id(4), state: 'received', guest_name: 'Sam', text: 'My turn' })

  core.cut()
  expect(kept()).toEqual([{ id: id(1), answer: answer as Ack }, { id: id(2), cut: 1 }])
  const actions = core.returned()
  expect(actions[0]).toEqual({ kind: 'recall', id: id(2) })
  expect(words_handed(actions)).toHaveLength(1)
  expect(words_handed(actions)[0]).toContain('Sam, a guest,')
  expect(words_handed(actions)[0]).not.toContain(cut_note)

  // The guest's turn goes on alone; the work that was cut waits for it, still marked.
  expect(core.recalled(id(2), null)).toEqual([])
  expect(kept()).toContainEqual({ id: id(2), cut: 1 })
  core.claude(replay(written(actions)[0].uuid))
  const [resumed] = words_handed(core.claude(result('Hello Sam.')))
  expect(resumed).toContain('Sign it')
  expect(resumed).toContain(cut_note)
  expect(core.request({ id: id(3), state: 'working', text: 'Frame it' })).toEqual([])
})
