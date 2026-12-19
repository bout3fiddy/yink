// An answer piped in, when what is piped is more than an answer holds.

import { expect, test } from 'bun:test'
import { reply_size_bytes_max, type Binding } from '../shared/whiteboard'
import { failure } from './output'
import { answer_stream } from './whiteboard_stream'

const binding: Binding = { session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) }
const event = '01234567-89ab-7cde-8000-000000000000'
// No board listens there: an answer that is sent is refused here.
const next = { action: 'ask_human', message: 'Start the board.' } as const
const refused = failure('not_running', 'The board is not answering.', next)

async function piped(chunks: string[]) {
  let read = 0
  const input = (async function* () {
    for (const chunk of chunks) {
      read += 1
      yield chunk
    }
  })()
  return { outcome: await answer_stream(1, binding, event, () => refused, input), read: () => read }
}

test('a pipe is read no further once it is too long to be an answer', async () => {
  const { outcome, read } = await piped(Array(128).fill('x'.repeat(1024)))
  expect(read()).toBe(reply_size_bytes_max / 1024 + 1)
  expect(outcome).toMatchObject({ code: 'usage_error' })
})

test('a pipe of wide letters is read no more than bytes allow', async () => {
  const { outcome, read } = await piped(Array(128).fill('\u20ac'.repeat(1024)))
  expect(read()).toBe(Math.floor(reply_size_bytes_max / 3072) + 1)
  expect(outcome).toMatchObject({ code: 'usage_error' })
})

test('blank lines after a full answer do not make it too long', async () => {
  const { outcome, read } = await piped(['x'.repeat(reply_size_bytes_max), '\n\n', '\n'])
  expect(read()).toBe(3)
  expect(outcome).toBe(refused)
})

test('leading and trailing blank lines around a full answer still fit', async () => {
  const { outcome, read } = await piped(['  \n', 'x'.repeat(reply_size_bytes_max), '\n\n'])
  expect(read()).toBe(3)
  expect(outcome).toBe(refused)
})

test('a pipe of pure padding stops once raw bytes exceed the stream bound', async () => {
  const { outcome, read } = await piped(Array(256).fill(' '.repeat(reply_size_bytes_max)))
  expect(read()).toBe(3)
  expect(outcome).toMatchObject({ code: 'usage_error' })
})

test('excessive padding after a prefix is refused instead of truncating later words', async () => {
  const { outcome, read } = await piped(['hello', ' '.repeat(reply_size_bytes_max * 2), 'world'])
  expect(read()).toBe(2)
  expect(outcome).toMatchObject({ code: 'usage_error' })
})
