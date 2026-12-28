// What a device keeps of a board's chat between visits, and what it sends. A note an earlier
// page kept in the tab moves to the device once, with its unsent request, which carried the
// sketch as every send then did. A request for the retired Interpret is never sent again, and
// the words written with it are kept. Words alone never read the sketch.

import { afterEach, expect, test } from 'bun:test'
import {
  agent_start,
  draft_empty,
  draft_filmed,
  draft_key,
  draft_load,
  draft_chat_load,
  draft_chat_save,
  draft_save,
  event_stop,
  send_prepare,
  SendError,
  type DraftStores,
} from './chat_delivery'

const session = 'abcdabcdabcdabcd'
const request_id = '018f3f2a-0000-7000-8000-000000000001'
const local = new Map<string, string>()
const tab = new Map<string, string>()
const stores: DraftStores = {
  local: {
    getItem: (name) => local.get(name) ?? null,
    setItem: (name, value) => void local.set(name, value),
    removeItem: (name) => void local.delete(name),
  },
  tab: {
    getItem: (name) => tab.get(name) ?? null,
    removeItem: (name) => void tab.delete(name),
  },
}

afterEach(() => {
  local.clear()
  tab.clear()
})

test('a write releases unused replies but reads the reason for a refusal', async () => {
  const before = globalThis.fetch
  let cancelled = 0
  const unread = (status: number) => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.error(new Error('The body need not be downloaded')) },
      cancel() { cancelled++ },
    }, { highWaterMark: 0 })
    return new Response(body, { status })
  }
  let answer = unread(200)
  globalThis.fetch = Object.assign(async () => answer, { preconnect: before.preconnect })
  try {
    expect(await agent_start(session, 'Oak')).toBe(true)
    expect(cancelled).toBe(1)
    answer = unread(409)
    expect(await event_stop(session, request_id)).toBe(false)
    expect(cancelled).toBe(2)
    answer = Response.json({ code: 'unpaired' }, { status: 403 })
    expect(await agent_start(session, 'Oak')).toBe('unpaired')
    answer = new Response(null, { status: 204 })
    expect(await event_stop(session, request_id)).toBe(true)
  } finally {
    globalThis.fetch = before
  }
})

const legacy_pending = (kind: string) => ({
  kind,
  sketch_hash: '0'.repeat(16),
  request_id,
  text: 'Keep the left column.',
})

test('a note an earlier page kept moves to this device once, its request with the sketch', () => {
  const saved = { text: 'And the right one.', pending: legacy_pending('sketch_notify') }
  tab.set('tldraw-sync.notify.abcdabcdabcdabcd', JSON.stringify(saved))
  tab.set('tldraw-sync.inbox.abcdabcdabcdabcd', '[]')
  const draft = draft_load(session, stores)
  expect<unknown>(draft).toEqual({
    text: 'And the right one.',
    include_sketch: false,
    pending: { ...legacy_pending('sketch_notify'), include_sketch: true },
  })

  // Moved, not copied: the tab keeps nothing of it, and the next load reads the device's.
  expect(tab.size).toBe(0)
  expect(JSON.parse(local.get(draft_key(session))!)).toEqual(draft)
  expect(draft_load(session, stores)).toEqual(draft)
})

test('an unsent Interpret from before the upgrade is dropped, and its words are kept', () => {
  const saved = { text: 'Keep it.', interpret: true, pending: legacy_pending('interpret_request') }
  tab.set('tldraw-sync.notify.abcdabcdabcdabcd', JSON.stringify(saved))
  expect(draft_load(session, stores)).toEqual({
    text: 'Keep it.',
    include_sketch: false,
    pending: null,
  })
  expect(draft_load('default', stores)).toEqual({ text: '', include_sketch: false, pending: null })
})

test('a draft this page did not write is refused, never guessed at', () => {
  const pending = { ...legacy_pending('sketch_notify'), include_sketch: true }
  const words = { kind: 'sketch_notify', request_id, include_sketch: false, text: 'Hi' }

  for (const damaged of [
    { text: 5, include_sketch: false, pending: null },
    { text: '', pending: null },
    { text: 'x'.repeat(24577), include_sketch: false, pending: null },
    { text: '', include_sketch: false, pending: { ...pending, kind: 'run_code' } },
    { text: '', include_sketch: false, pending: { ...pending, sketch_hash: 'nope' } },
    { text: '', include_sketch: false, pending: { ...pending, request_id: '1' } },
    { text: '', include_sketch: false, pending: { ...pending, text: '\x00' } },
    { text: '', include_sketch: false, pending: { ...words, text: ' ' } },
    { text: '', include_sketch: false, pending: { ...words, sketch_hash: '0'.repeat(16) } },
  ]) {
    local.set(draft_key(session), JSON.stringify(damaged))
    expect(() => draft_load(session, stores)).toThrow()
  }

  const kept = { text: 'Next', include_sketch: true, pending: words as never }
  draft_save(session, stores, kept)
  expect(draft_load(session, stores)).toEqual({ ...kept, include_sketch: false })
})

test('words alone take no canvas; a board selection alone is a complete request', () => {
  const selection = { session, ids: ['shape:left'], hash: 'a'.repeat(16) }
  const words = send_prepare('Say it times out')
  expect(words).toMatchObject({
    kind: 'sketch_notify',
    include_sketch: false,
    text: 'Say it times out',
  })
  expect(words).not.toHaveProperty('sketch_hash')
  expect(words).not.toHaveProperty('selection')
  expect(() => send_prepare('  ')).toThrow(SendError)
  expect(() => send_prepare('🌱'.repeat(4001), selection)).toThrow(SendError)

  const selected = send_prepare('', selection)
  expect(selected).toMatchObject({ include_sketch: false, selection })
  expect(selected).not.toHaveProperty('text')
  const draft = { text: '', include_sketch: false, selection, pending: selected }
  draft_save(session, stores, draft)
  expect(draft_load(session, stores)).toEqual(draft)
  local.set(draft_key('default'), JSON.stringify(draft))
  expect(() => draft_load('default', stores)).toThrow()
})

test('a video already on the Mac is a complete request, kept in the draft by its hash', () => {
  const video = { session, type: 'video/quicktime' as const, bytes: 9, sha256: 'b'.repeat(64) }
  const filmed = send_prepare('', undefined, undefined, undefined, undefined, video)
  expect(filmed).toMatchObject({ include_sketch: false, video })
  expect(filmed).not.toHaveProperty('text')
  const draft = { text: 'and this', include_sketch: false, video, pending: null }
  draft_save(session, stores, draft)
  expect(draft_load(session, stores)).toEqual(draft)
  draft_save(session, stores, { ...draft, video: undefined, pending: filmed })
  expect(draft_load(session, stores).pending).toEqual(filmed)

  // Another board's video, or one beside shapes, is not this board's draft.
  local.set(draft_key('default'), JSON.stringify(draft))
  expect(() => draft_load('default', stores)).toThrow()
  const selection = { session, ids: ['shape:left'], hash: 'a'.repeat(16) }
  local.set(draft_key(session), JSON.stringify({ ...draft, selection }))
  expect(() => draft_load(session, stores)).toThrow()
})

// A device's storage with room for `quota` characters, as Safari's has for a few million.
function storage_small(quota: number) {
  const held = new Map<string, string>()
  const used = () => [...held].reduce((sum, [name, value]) => sum + name.length + value.length, 0)
  return {
    held,
    get length() {
      return held.size
    },
    key: (index: number) => [...held.keys()][index] ?? null,
    getItem: (name: string) => held.get(name) ?? null,
    removeItem: (name: string) => void held.delete(name),
    setItem: (name: string, value: string) => {
      const before = held.get(name)
      held.set(name, value)

      if (used() <= quota) return

      if (before === undefined) held.delete(name)
      else held.set(name, before)

      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
    },
  }
}

test('a full device lets go of pictures parked on other boards, never of words or requests', () => {
  const small = storage_small(5000)
  const picture = { png: 'p'.repeat(1800) }
  const parked = (text: string) => ({ text, include_sketch: false, crop: picture })
  const other = draft_key('1111111111111111')
  const sending = draft_key('2222222222222222')
  const pending = { ...send_prepare('On its way.'), crop: { png: 'q'.repeat(1800) } }
  small.setItem(other, JSON.stringify({ ...parked('Parked words'), pending: null }))
  small.setItem(sending, JSON.stringify({ text: '', include_sketch: false, pending }))
  small.setItem('unrelated', 'x'.repeat(200))
  const limited: DraftStores = { local: small, tab: stores.tab }
  const draft = { text: 'w'.repeat(1500), include_sketch: false, pending: null }
  draft_save(session, limited, draft)
  expect(JSON.parse(small.getItem(draft_key(session))!)).toEqual(draft)
  expect(JSON.parse(small.getItem(other)!)).toEqual({
    text: 'Parked words',
    include_sketch: false,
    pending: null,
  })
  expect(JSON.parse(small.getItem(sending)!).pending.crop.png).toHaveLength(1800)
  expect(small.getItem('unrelated')).toHaveLength(200)

  // With nothing left to let go, the save fails as it did, and what was stored stays.
  const more = { ...draft, text: 'w'.repeat(4000) }
  expect(() => draft_save(session, limited, more)).toThrow('quota')
  expect(JSON.parse(small.getItem(draft_key(session))!)).toEqual(draft)
})

test('a request made beside the field is remembered as such while it waits, and no longer', () => {
  const pending = send_prepare('Comments on shapes:\n1. [shape:a] Bolder', {
    session,
    ids: ['shape:a'],
    hash: '0'.repeat(16),
  })
  const draft = { text: 'Still typing', include_sketch: false, pending, aside: true as const }
  draft_save(session, stores, draft)
  expect(draft_load(session, stores)).toEqual(draft)
  draft_save(session, stores, { ...draft, pending: null })
  expect(draft_load(session, stores)).toEqual({
    text: 'Still typing',
    include_sketch: false,
    pending: null,
  })
})

test('a request names the page it was sent from only as a page id', () => {
  expect(send_prepare('Here', undefined, undefined, undefined, undefined, undefined, 'page:b'))
    .toMatchObject({ text: 'Here', page: 'page:b' })
  expect(send_prepare('Here')).not.toHaveProperty('page')
  expect(() =>
    send_prepare('Here', undefined, undefined, undefined, undefined, undefined, 'shape:b'),
  ).toThrow()
})

test('each chat of a board keeps its own message and its own request', () => {
  const chat = 'm-0123456789abcdef-1'
  const other = 'm-0123456789abcdef-2'
  const video = { session, type: 'video/webm' as const, bytes: 3, sha256: 'a'.repeat(64) }
  expect(draft_chat_load(session, stores, chat)).toEqual({ ...draft_empty, chat })

  // Kept with its words and its video, it is read again as it was, for its chat alone.
  const message = { ...draft_empty, text: 'For the first', video, chat }
  draft_chat_save(session, stores, message)
  expect(draft_chat_load(session, stores, chat)).toEqual(message)
  expect(draft_chat_load(session, stores, other)).toEqual({ ...draft_empty, chat: other })
  expect(draft_load(session, stores)).toEqual(draft_empty)

  // A request waiting in one chat is that chat's: the others and the board's own are free.
  const pending = send_prepare('@Second on its way')
  draft_chat_save(session, stores, { ...message, pending, aside: true })
  expect(draft_chat_load(session, stores, chat)).toEqual({ ...message, pending, aside: true })
  expect(draft_chat_load(session, stores, other).pending).toBeNull()
  expect(draft_load(session, stores).pending).toBeNull()

  // A request alone is kept; nothing written and nothing waiting leaves nothing behind.
  draft_chat_save(session, stores, { ...draft_empty, chat, pending })
  expect(draft_chat_load(session, stores, chat)).toEqual({ ...draft_empty, chat, pending })
  draft_chat_save(session, stores, { ...draft_empty, chat })
  expect([...local.keys()]).toEqual([])

  // The board's own draft may say which chat its message was written in, as an earlier page
  // kept it.
  draft_save(session, stores, { ...message, pending })
  expect(draft_load(session, stores)).toEqual({ ...message, pending })
  local.set(draft_key(session), JSON.stringify({ ...message, chat: '' }))
  expect(() => draft_load(session, stores)).toThrow()
})

test('a video that arrives takes the place of shapes, and waits while the field sends', () => {
  const video = { session, type: 'video/webm' as const, bytes: 3, sha256: 'b'.repeat(64) }
  const selection = { session, ids: ['shape:a'], hash: 'a'.repeat(16) }
  const shaped = { ...draft_empty, text: 'Look', selection, preview: 'data:image/png;base64,AA' }
  expect(draft_filmed(shaped, video)).toEqual({
    ...draft_empty,
    text: 'Look',
    selection: undefined,
    preview: undefined,
    video,
  })
  const pending = send_prepare('Sending')
  expect(draft_filmed({ ...draft_empty, pending }, video)).toBeNull()
  expect(draft_filmed({ ...draft_empty, pending, aside: true }, video)).toMatchObject({ video })
})

// With the device full, a save gives up pictures parked with nothing waiting. A picture kept
// beside a request another chat has already made is not parked: that chat keeps it whole.
test('a full device gives up a parked picture, never one beside a waiting request', () => {
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ' +
    'AAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='
  const other = draft_key('1111111111111111')
  const chat = 'm-0123456789abcdef-2'
  const here = 'm-0123456789abcdef-1'
  const parked = {
    text: 'Parked words',
    include_sketch: false,
    crop: { png: 'p'.repeat(1800) },
    pending: null,
  }
  const waiting = {
    ...draft_empty,
    chat,
    text: 'Written while it waits',
    crop: { session, png, width: 1, height: 1 },
    pending: send_prepare('On its way, beside this picture'),
    aside: true as const,
  }
  const draft = { ...draft_empty, chat: here, text: 'w'.repeat(1500) }
  const size = (key: string, value: unknown) => key.length + JSON.stringify(value).length

  // One save stays over the room by less than a parked picture frees, so the third save
  // must give up a picture to fit, and the one beside a waiting request is not one of them.
  const quota =
    size(other, parked) +
    size(`${draft_key(session)}.to.${chat}`, waiting) +
    size(`${draft_key(session)}.to.${here}`, draft) -
    600
  const small = storage_small(quota)
  const limited: DraftStores = { local: small, tab: stores.tab }
  small.setItem(other, JSON.stringify(parked))
  draft_chat_save(session, limited, waiting)
  draft_chat_save(session, limited, draft)

  expect(draft_chat_load(session, limited, chat)).toEqual(waiting)
  expect(draft_chat_load(session, limited, here)).toEqual(draft)
  expect(JSON.parse(small.getItem(other)!)).toEqual({
    text: 'Parked words',
    include_sketch: false,
    pending: null,
  })
})

// A picture whose bytes this device will not open still belongs to the draft that holds it,
// with its words and its request: the draft is read back as it was saved, not shut for it.
test('a picture this device will not open is still read back with its draft', () => {
  const chat = 'm-0123456789abcdef-2'
  const draft = {
    ...draft_empty,
    chat,
    text: 'And its words',
    crop: { session, png: 'AA', width: 1, height: 1 },
    pending: send_prepare('With its request'),
    aside: true as const,
  }
  draft_chat_save(session, stores, draft)
  expect(() => draft_chat_load(session, stores, chat)).not.toThrow()
  expect(draft_chat_load(session, stores, chat)).toEqual(draft)
})
