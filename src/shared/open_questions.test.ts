import { expect, test } from 'bun:test'
import { BoardEvents } from '../server/board_events'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { agent_messages_max } from './board_chat'
import { asks_questioned, board_asks } from './board_asks'
import { questions_open } from './open_questions'
import { events_count_max } from './whiteboard'

const hash = 'f'.repeat(16)
const board = '0'.repeat(16)
const wren = { id: 'm-0000000000000001-1', label: 'Wren' }
const fennel = { id: 'm-0000000000000002-1', label: 'Fennel' }
const id = (n: number) => n.toString(16).padStart(36, '0')
const key = (n: number) => `00000000-${n.toString(16).padStart(4, '0')}-7000-8000-000000000000`
const visual = (ask: string) =>
  `Ready.\n\n\`\`\`visual\n${JSON.stringify({
    root: 'q', elements: { q: { type: 'Ask', props: { ask } } },
  })}\n\`\`\``

function journal() {
  const disk = new SimulatedDisk()
  const events = BoardEvents.open(disk)
  const answer = (n: number, message: string) => {
    events.poll(wren)
    events.ack(id(n), 'received', undefined, undefined, wren.id)
    events.ack(id(n), 'updated', message, { revision: 0, now_ms: 1000 + n }, wren.id)
  }
  const asked = { by: fennel, to: wren, board: '1'.repeat(16), hops: 1 }
  const queue = (n: number, text: string, by_agent: boolean) =>
    events.queue(
      'sketch_notify', hash, 1000 + n, id(n), { request_id: key(n), text, include_sketch: false },
      null, by_agent ? asked : undefined,
    )
  const note = (n: number, reply = 'Seen.') => {
    expect(queue(n, 'Main moved. No reply needed.', true)).toMatchObject({ id: id(n) })
    answer(n, reply)
  }
  const person = (n: number, text: string) =>
    expect(queue(n, text, false)).toMatchObject({ id: id(n) })
  const open = () => {
    const chat = BoardEvents.open(disk).chat()
    return questions_open(chat.events, chat.messages, [wren])
  }
  return { events, note, person, answer, open }
}

test('a question said on the board outlasts more agents’ notes than the journal holds', () => {
  const { events, note, person, open } = journal()
  note(1)
  events.say(key(2), visual('Shall I push?'), 1002, wren)
  for (let n = 3; n < events_count_max + 20; n++) note(n)
  expect(open().map((one) => one.asks[0]!.text)).toEqual(['Shall I push?'])

  person(900, '@Wren Shall I push? Yes')
  expect(open()).toEqual([])
})

test('a question that answers the person is not let go of for agents’ notes', () => {
  const { note, person, answer, open } = journal()
  note(1)
  person(2, '@Wren What do you need?')
  answer(2, visual('Shall I push?'))
  for (let n = 3; n < events_count_max + 20; n++) note(n)
  expect(open()).toMatchObject([{ event: { id: id(2) } }])
})

test('a question outlasts all else its agent says unasked', () => {
  const { events, open } = journal()
  events.say(key(1), visual('Shall I push?'), 1001, wren)
  for (let n = 2; n < agent_messages_max + 20; n++) events.say(key(n), `Step ${n}.`, 1000 + n, wren)
  expect(open()).toMatchObject([{ seq: 1 }])
})

test('a question in a reply to an agent waits on Home as the person’s', () => {
  const { events, note } = journal()
  note(1, visual('Shall I push?'))
  note(2)
  const { events: all, messages } = events.chat()
  const asks = board_asks(board, all, [], [wren], 2000, 0)
  expect(asks).toEqual([])
  const listed = asks_questioned(board, asks, questions_open(all, messages, [wren]))
  expect(listed).toMatchObject([{
    id: 'say:1', who: 'Wren', state: 'check', yes: { text: 'Shall I push?', plain: true },
  }])
})

test('words that ask an agent something in a reply to it are not the person’s to answer', () => {
  const { note, open } = journal()
  note(1, 'Done.\n\n**Shall I push?**')
  expect(open()).toEqual([])
})

test('two questions in one chat stay open until the person writes', () => {
  const { events, person, open } = journal()
  person(1, 'Draw one.')
  person(2, 'Draw two.')
  const answer = (n: number, message: string) => {
    events.poll(wren)
    events.ack(id(n), 'received', undefined, undefined, wren.id)
    events.ack(id(n), 'updated', message, { revision: 0, now_ms: 2000 + n }, wren.id)
  }
  answer(1, visual('Shall I push?'))
  answer(2, visual('Shall I merge?'))
  const opened = open()
  expect(opened.map((one) => one.asks[0]!.text).sort()).toEqual([
    'Shall I merge?', 'Shall I push?',
  ])
  const { events: all } = events.chat()
  const asks = asks_questioned(board, board_asks(board, all, [], [wren], 3000, 0), opened)
  expect(asks.find((one) => one.id === id(1))?.yes?.text).toBe('Shall I push?')
  expect(asks.find((one) => one.id === id(2))?.yes?.text).toBe('Shall I merge?')
})
