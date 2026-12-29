// A visual's questions as the board, Home and the chat read them, and the reply read back.
// Goal: what is told is exactly what the visual sent, and a message in other words is not one.

import { expect, test } from 'bun:test'
import type { ChatItem } from './board_chat'
import { answer_asks, drawn_asks, drawn_replied, drawn_reply } from './drawn_asks'
import { yes_thread } from '../client/chat_yes'
import { thread_entries } from '../client/chat_thread'

const part = (type: string, props: object) => ({ type, props })
const answer = (elements: object) =>
  `Two ways.\n\n\`\`\`visual\n${JSON.stringify({ root: 'a', elements })}\n\`\`\``
const trip = answer({
  a: part('Send', { ask: 'Which trip?', says: '${/plan}' }),
  b: part('Send', { ask: 'Which trip?', says: 'Neither' }),
})
const push = answer({ a: part('Ask', { ask: 'Push to main?' }) })

test('a visual’s questions are read once each, and none from other code', () => {
  expect(drawn_asks(trip)).toEqual([{ text: 'Which trip?', free: true }])
  expect(drawn_asks(push)).toEqual([{ text: 'Push to main?' }])
  expect(drawn_asks(trip.replace('```visual', '```json'))).toEqual([])
  expect(drawn_asks('```visual\n{"root"')).toEqual([])
  expect(drawn_asks(answer({ a: part('Ask', { ask: '@Fern go?' }), b: null }))).toEqual([])
  expect(answer_asks('Done.\n\nAsks:\n1. Push?')).toEqual([{ text: 'Push?' }])
})

test('a reply is read back as what was said', () => {
  const asks = drawn_asks(trip)
  expect(drawn_replied(asks, drawn_reply('Which trip?', 'Coast,\n3 nights'))).toEqual({
    ask: 'Which trip?',
    said: 'Coast,\n3 nights',
  })
  expect(drawn_replied(asks, 'Neither of them, sorry')).toBe(null)
  expect(drawn_replied(drawn_asks(push), 'Push to main? Not yet')).toBe(null)
  expect(drawn_replied(drawn_asks(push), 'Push to main? No')?.said).toBe('No')
})

const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`
const item = (n: number, change: Partial<ChatItem>): ChatItem => ({
  id: id(n), request_id: `00000000-000${n}-7000-8000-000000000000`, kind: 'sketch_notify',
  include_sketch: false, text: `Message ${n}`, sketch_hash: null, shapes_count: null,
  created_at_ms: n * 1000, state: 'updated', status: null, reply: null, answer_seq: null,
  answered_at_ms: null, canvas_revision: null, prior_answers: n - 1, ...change,
})
const asked = item(1, { reply: trip, answer_seq: 1 })
const read = (items: ChatItem[], builds = true) =>
  yes_thread(thread_entries(items, [], null), [], [], builds)

test('a visual waits until the next message, which answers it or lets it go', () => {
  const key = `${id(1)}:answer`
  expect(read([asked]).open).toMatchObject({ key, drawn: [{ text: 'Which trip?' }] })
  const told = read([asked, item(2, { text: 'Which trip? Coast' })])
  expect(told.open).toBe(null)
  expect(told.told.get(key)?.drawn).toEqual({ ask: 'Which trip?', said: 'Coast' })
  expect(told.rest.get(id(2))).toBe('')
  expect(read([asked, item(2, { text: 'Something else' })])).toMatchObject({ open: null })
  expect(read([asked]).open === null).toBe(false)
  expect(read([asked], false).open).toBe(null)
})

test('a tilde or long fenced visual asks as a backticked one does', () => {
  const part_spec = part('Ask', { ask: 'Shall I deploy?' })
  const spec = JSON.stringify({ root: 'a', elements: { a: part_spec } })
  const tilde = `Done.\n\n~~~visual\n${spec}\n~~~`
  const long = `Done.\n\n\`\`\`\`visual\n${spec}\n\`\`\`\``
  const inner = ['```json', '{}', '```'].join('\n')
  const nested = JSON.stringify({
    root: 'a',
    elements: { a: part('Ask', { ask: 'Shall I deploy?', says: inner }) },
  })
  const shown = `Done.\n\n\`\`\`\`visual\n${nested}\n\`\`\`\``
  expect(drawn_asks(tilde)).toEqual([{ text: 'Shall I deploy?' }])
  expect(drawn_asks(long)).toEqual([{ text: 'Shall I deploy?' }])
  expect(drawn_asks(shown)).toEqual([{ text: 'Shall I deploy?' }])
  expect(answer_asks(`Done.\n\n~~~Visual\n${spec}\n~~~`)).toEqual([{ text: 'Shall I deploy?' }])
})
