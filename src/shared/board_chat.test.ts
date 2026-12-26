import { expect, test } from 'bun:test'
import { BoardEvents } from '../server/board_events'
import { asks_kept_add } from '../server/board_asks_kept'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { board_asks } from './board_asks'
import { yes_only, yes_thread } from '../client/chat_yes'
import { thread_entries, type Mine } from '../client/chat_thread'
import { chat_item } from './board_chat'

test("an approved guest message never answers the person's pending question", () => {
  const events = BoardEvents.open(new SimulatedDisk())
  const request_id = (n: number) => `00000000-000${n}-7000-8000-000000000000`
  const event_id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
  const asked = events.queue('sketch_notify', 'a'.repeat(16), 1000, event_id(1), {
    request_id: request_id(1),
    text: 'Draw',
  })
  if (typeof asked === 'string') throw new Error(asked)
  events.poll()
  events.ack(asked.id, 'received')
  events.ack(asked.id, 'updated', 'Drawn.\n\nAsks:\n1. Push to main?', {
    revision: 0,
    now_ms: 2000,
  })
  const guest = events.queue(
    'sketch_notify',
    'a'.repeat(16),
    3000,
    event_id(2),
    {
      request_id: request_id(2),
      text: '@Birch Push to main? Yes',
      guest_name: 'Sam',
      include_sketch: false,
    },
    {
      shared: false,
      revision_sent: 0,
      approval: {
        draft: '00000000-0000-4000-8000-00000000000a',
        digest: 'b'.repeat(64),
      },
    },
  )
  if (typeof guest === 'string') throw new Error(guest)

  const items = events.chat().events.map((event) => chat_item(event))
  const mine = thread_entries(items, [], null).at(-1) as Mine
  const thread = yes_thread(thread_entries(items, [], null), ['Birch'], ['Birch'])
  expect(items.at(-1)?.guest_name).toBe('Sam')
  expect(mine.guest_name).toBe('Sam')
  expect(thread.told.has(`${asked.id}:answer`)).toBe(false)
  expect(thread.open?.key).toBe(`${asked.id}:answer`)
  expect(yes_only(mine, '')).toBe(false)

  const home = board_asks('a'.repeat(16), events.chat().events, [], [], 4000, 0)
  expect(home.map((ask) => ask.id)).toEqual([asked.id])
  expect(home[0]?.state).toBe('check')
  const ended = { ...guest, state: 'updated', message: 'Done.', answered_at_ms: 4000 } as const
  expect(asks_kept_add([], ended)).toEqual([])
})
