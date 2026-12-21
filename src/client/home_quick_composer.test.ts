// Failed Home quick sends keep any unconfirmed pending request and existing draft for the board.

import { afterEach, beforeEach, expect, test } from 'bun:test'
import { draft_empty, draft_key, draft_load, draft_save, send_prepare } from './chat_delivery'
import { slot_get, slot_release, slot_set } from './composer_slots'
import { quick_send } from './home_quick_composer'

const board = '1111111111111111'

function memory_storage() {
  const values = new Map<string, string>()
  return {
    get length() {
      return values.size
    },
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, String(value)),
    removeItem: (key: string) => void values.delete(key),
    key: (index: number) => [...values.keys()][index] ?? null,
  }
}

const before_window = Object.getOwnPropertyDescriptor(globalThis, 'window')
const before_fetch = globalThis.fetch
let local: ReturnType<typeof memory_storage>
let tab: ReturnType<typeof memory_storage>

beforeEach(() => {
  local = memory_storage()
  tab = memory_storage()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: local, sessionStorage: tab },
  })
  globalThis.fetch = (async () => {
    throw new Error('offline')
  }) as unknown as typeof fetch
})

afterEach(() => {
  const slot = slot_get(board, undefined)
  slot_set(slot, { stored: true, busy: false })
  slot_release(slot)
  globalThis.fetch = before_fetch
  if (before_window) Object.defineProperty(globalThis, 'window', before_window)
  else Reflect.deleteProperty(globalThis, 'window')
})

test('failed Home quick send keeps waiting request, prior words, and attachments', async () => {
  const stores = { local, tab }
  const waiting = send_prepare('Already on its way')
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ' +
    'AAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='
  const crop = { session: board, png, width: 1, height: 1 }
  draft_save(board, stores, { ...draft_empty, text: 'Earlier note', crop, pending: waiting })

  const chosen: string[] = []
  await quick_send(board, 'From Home', (id) => {
    chosen.push(id)
  })

  expect(chosen).toEqual([board])
  const after = draft_load(board, stores)
  expect(after.pending?.request_id).toBe(waiting.request_id)
  expect(after.text).toBe('Earlier note\n\nFrom Home')
  expect(after.crop).toEqual(crop)
})

test('failed Home quick send leaves an unreadable draft intact and opens the board', async () => {
  local.setItem(draft_key(board), '{ not json')

  const chosen: string[] = []
  await quick_send(board, 'From Home', (id) => {
    chosen.push(id)
  })

  expect(chosen).toEqual([board])
  expect(local.getItem(draft_key(board))).toBe('{ not json')
})
