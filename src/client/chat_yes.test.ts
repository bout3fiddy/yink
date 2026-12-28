// The thumbs as the chat reads them back. Goal: an answer waits until the person's next message,
// what that message picked shows on the answer and nothing else does, and a message that carried
// more than thumbs, or is in trouble, is still shown. Method: build threads from board items.

import { expect, test } from 'bun:test'
import type { ChatItem } from '../shared/board_chat'
import { yes_picks_all, yes_reply } from '../shared/answer_yes'
import { thread_entries, type Mine } from './chat_thread'
import { yes_only, yes_thread } from './chat_yes'

const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`
const reply = 'Drawn.\n\nAsks:\n1. Push to main?\n2. Wide tables? [Swipe | Smaller text]'
const item = (n: number, change: Partial<ChatItem>): ChatItem => ({
  id: id(n), request_id: `00000000-000${n}-7000-8000-000000000000`, kind: 'sketch_notify',
  include_sketch: false, text: `Message ${n}`, sketch_hash: null, shapes_count: null,
  created_at_ms: n * 1000, state: 'updated', status: null, reply: null, answer_seq: null,
  answered_at_ms: null, canvas_revision: null, prior_answers: n - 1, ...change,
})
const answered = item(1, { reply, answer_seq: 1 })
const read = (items: ChatItem[], names: string[] = []) =>
  yes_thread(thread_entries(items, [], null), names, names)
const asks = read([answered]).open!.asks

test('an answer’s questions wait until the person’s next message', () => {
  const alone = read([answered])
  expect(alone.open?.key).toBe(`${id(1)}:answer`)
  expect(alone.told.size).toBe(0)

  // Typed in other words, the message picks nothing, and the questions are let go.
  const typed = read([answered, item(2, { text: 'yes, go ahead', state: 'received' })])
  expect(typed).toEqual({ open: null, told: new Map(), rest: new Map() })
})

test('thumbs alone are read on the answer; words with them stay a message', () => {
  const whole = yes_reply(asks, yes_picks_all(asks))
  const thumbs = read([answered, item(2, { text: `@Fern ${whole}`, state: 'working' })], ['Fern'])
  const told = thumbs.told.get(`${id(1)}:answer`)!
  expect(told.picks).toEqual([0, 0])
  expect(yes_only(told.by, thumbs.rest.get(id(2)))).toBe(true)

  const mixed = read([answered, item(2, { text: `${yes_reply(asks, [null, 1])}\n\nNot yet.` })])
  expect(mixed.told.get(`${id(1)}:answer`)!.picks).toEqual([null, 1])
  expect(mixed.rest.get(id(2))).toBe('Not yet.')
})

test('a reply in trouble, or that carried more, is never hidden', () => {
  const text = yes_reply(asks, yes_picks_all(asks))
  const by = (change: Partial<ChatItem>) => {
    const thread = read([answered, item(2, { text, ...change })])
    const mine = thread.told.get(`${id(1)}:answer`)!.by
    return yes_only(mine, thread.rest.get(id(2)))
  }
  expect(by({ state: 'queued' })).toBe(true)
  expect(by({ state: 'failed', status: 'Stopped.' })).toBe(false)
  expect(by({ cropped: true })).toBe(false)
  expect(by({ voiced: 3 })).toBe(false)
  const unsure = { ...(thread_entries([item(2, { text })], [], null)[0] as Mine) }
  expect(yes_only({ ...unsure, state: 'unconfirmed' }, '')).toBe(false)
})

test('an answer that asks nothing leaves the questions waiting; a new one takes over', () => {
  const said = { text: 'Still here.', answer_seq: 2, created_at_ms: 5000 }
  const later = yes_thread(thread_entries([answered], [], null, [said]), [], [])
  expect(later.open?.key).toBe(`${id(1)}:answer`)
  const asked = { ...said, text: 'Asks:\n1. Shall I stop?' }
  const newer = yes_thread(thread_entries([answered], [], null, [asked]), [], [])
  expect(newer.open?.key).toBe('agent:2')
})

test('an agent-sent request does not answer for the person', () => {
  const text = yes_reply(asks, yes_picks_all(asks))
  const items = [answered, item(2, { text, agent_sent: true })]
  const thread = read(items)
  const sent = thread_entries(items, [], null).at(-1) as Mine
  expect(thread.told.has(`${id(1)}:answer`)).toBe(false)
  expect(thread.open?.key).toBe(`${id(1)}:answer`)
  expect(yes_only(sent, thread.rest.get(id(2)))).toBe(false)
})

test('each tab keeps the thumbs that every other tab held', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const values = new Map<string, string>()
  const localStorage = {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage } })
  try {
    // One board open in two tabs, each holding thumbs for another of its answers, then reopened.
    const load = (tab: string): Promise<typeof import('./chat_yes')> =>
      import(`./chat_yes.ts?${tab}`)
    const one = await load('tab-one')
    const two = await load('tab-two')
    const again = await load('tab-again')
    const mine = { key: 'answer:mine', asks: [{ text: 'Ship it?' }, { text: 'Tell the team?' }] }
    const theirs = { key: 'answer:theirs', asks: [{ text: 'Use the cache?' }, { text: 'Retry?' }] }
    two.yes_held('held-together', theirs)
    one.yes_hold('held-together', mine, [0, null])
    two.yes_hold('held-together', theirs, [1, null])
    expect(one.yes_held('held-together', theirs)).toEqual([1, null])
    expect(again.yes_held('held-together', mine)).toEqual([0, null])
    expect(again.yes_held('held-together', theirs)).toEqual([1, null])
  } finally {
    if (prior) Object.defineProperty(globalThis, 'window', prior)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
