// The request an open sheet shows, read while the line to the computer comes back.

import { expect, test } from 'bun:test'
import type { ChatResponse } from '../shared/board_chat'
import { item_follow } from './ask_sheet'

const asked = { board: 'b', id: 'ask-1', by: 'request' as const, state: null }
const item = { id: '1', request_id: 'ask-1', reply: 'Done.', claim: undefined, text: 'Hello' }
const chat = { items: [item], members: [], changes_count: 3 } as unknown as ChatResponse

// Found on an iPhone: an ask opened before the phone's line was back stayed empty for good.
test('a first read that fails is asked again, until the request is there', async () => {
  const answers = [null, 'fails', null, chat]
  const waits: number[] = []
  const shown: [unknown, boolean][] = []
  await item_follow(
    asked,
    new AbortController().signal,
    (one, kept = false) => void shown.push([one?.item ?? null, kept]),
    {
      read: async () => {
        const next = answers.shift()
        if (next === 'fails') throw new TypeError('no line')
        return (next ?? null) as ChatResponse | null
      },
      wait: async (ms) => void waits.push(ms),
    },
  )
  expect(answers).toEqual([])
  expect(waits).toEqual([3000, 3000, 3000])
  // While it fails, what was shown of the request stays.
  expect(shown.slice(0, 3)).toEqual([[null, true], [null, true], [null, true]])
  expect(shown.at(-1)).toEqual([item, false])
})

test('a board with no agent to chat with is asked once, and a sheet put away asks no more', async () => {
  let reads = 0
  const denied = { denied: true as const, startable: [], starting: null }
  const wait = async () => undefined
  const none = { read: async () => (reads++, denied), wait }
  await item_follow(asked, new AbortController().signal, () => undefined, none)
  expect(reads).toBe(1)

  const gone = new AbortController()
  const away = { read: async () => (reads++, null), wait: async () => gone.abort() }
  await item_follow(asked, gone.signal, () => undefined, away)
  expect(reads).toBe(2)
})
