import { afterEach, beforeEach, expect, test } from 'bun:test'
import { draft_empty, draft_key, send_prepare, type Draft } from './chat_delivery'
import {
  board_draft_split,
  draft_homes,
  draft_remote_apply,
  message_joined,
  request_returned,
  slot_get,
  slot_keep,
  slot_phase,
  slot_release,
  slot_set,
  slot_text_append,
} from './composer_slots'

const session = 'abcdabcdabcdabcd'
const moss = { id: 'm-1fd877e005778aba-1', label: 'Moss' }
const pip = { id: 'm-1fd877e005778aba-2', label: 'Pip' }
const joined = [moss, pip]
const local = new Map<string, string>()
const storage = {
  getItem: (name: string) => local.get(name) ?? null,
  setItem: (name: string, value: string) => void local.set(name, value),
  removeItem: (name: string) => void local.delete(name),
  get length() {
    return local.size
  },
  key: (index: number) => [...local.keys()][index] ?? null,
}
const before = Object.getOwnPropertyDescriptor(globalThis, 'window')

beforeEach(() => {
  const page = { localStorage: storage, sessionStorage: storage }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page })
})

afterEach(() => {
  for (const chat of [undefined, moss.id, pip.id]) slot_release(slot_get(session, chat))
  local.clear()

  if (before) Object.defineProperty(globalThis, 'window', before)
  else Reflect.deleteProperty(globalThis, 'window')
})

const stored = (chat?: string): Partial<Draft> | null => {
  const key = chat === undefined ? draft_key(session) : `${draft_key(session)}.to.${chat}`
  const raw = local.get(key)
  return raw === undefined ? null : JSON.parse(raw)
}

test('a message waiting in one chat leaves every other chat of the board free', () => {
  const waiting = send_prepare('@Pip the video freezes')
  slot_keep(slot_get(session, pip.id), { ...draft_empty, pending: waiting })
  slot_release(slot_get(session, pip.id))

  expect(slot_get(session, pip.id).view.draft.pending).toEqual(waiting)
  const other = slot_get(session, moss.id)
  expect(other.view.draft.pending).toBeNull()
  expect(other.view.readable).toBe(true)
  slot_keep(other, { ...other.view.draft, text: 'Latency on the paired board' })
  expect(stored(moss.id)).toMatchObject({ text: 'Latency on the paired board', pending: null })
  expect(slot_get(session, undefined).view.draft.pending).toBeNull()

  draft_remote_apply(session, moss.id, 'From the iPad')
  expect(slot_get(session, moss.id).view.draft.text).toBe('From the iPad')
  draft_remote_apply(session, pip.id, 'Not over a waiting request')
  expect(slot_get(session, pip.id).view.draft.text).toBe('')
})

test('the board’s one draft from an earlier page goes to the chats it was for', () => {
  const to_pip = send_prepare('@Pip the video freezes')
  const board = { ...draft_empty, text: 'Half a thought', chat: moss.id, pending: to_pip }
  local.set(draft_key(session), JSON.stringify(board))

  expect(draft_homes(board, joined, moss.id)).toEqual({ message: moss.id, request: pip.id })
  board_draft_split(session, joined, moss.id)
  expect(slot_get(session, moss.id).view.draft).toMatchObject({
    text: 'Half a thought',
    pending: null,
  })
  expect(slot_get(session, pip.id).view.draft).toMatchObject({ text: '', pending: to_pip })
  expect(stored()).toEqual({ text: '', include_sketch: false, pending: null })

  const unnamed = { ...draft_empty, text: 'Hello', pending: send_prepare('Sent alone') }
  expect(draft_homes(unnamed, joined, pip.id)).toEqual({ message: moss.id, request: moss.id })
  expect(draft_homes(draft_empty, joined, pip.id)).toEqual({ message: null, request: null })
})

test('a request is never moved over one that already waits, and nothing is lost', () => {
  const first = send_prepare('@Pip first')
  const second = send_prepare('@Pip second')
  slot_keep(slot_get(session, pip.id), { ...draft_empty, pending: first })
  local.set(draft_key(session), JSON.stringify({ ...draft_empty, chat: pip.id, pending: second }))
  board_draft_split(session, joined, moss.id)
  expect(slot_get(session, pip.id).view.draft.pending).toEqual(first)
  expect(stored()?.pending).toEqual(second)

  local.set(draft_key(session), '{ not json')
  slot_release(slot_get(session, undefined))
  board_draft_split(session, joined, moss.id)
  expect(local.get(draft_key(session))).toBe('{ not json')
  expect(slot_get(session, moss.id).view).toMatchObject({ readable: true })
})

test('a message moved into a chat comes after what the chat holds', () => {
  const crop = { session, png: 'AA', width: 1, height: 1 }
  const home = { ...draft_empty, text: 'Mine', chat: moss.id }
  const moved = { ...draft_empty, text: 'Moved', crop }
  expect(message_joined(home, moved)).toMatchObject({ text: 'Mine\n\nMoved', crop })
  expect(message_joined({ ...home, text: 'x'.repeat(24576) }, moved)).toBeNull()
})

test('a request let go hands back its words, without its chat’s name, and what it carried', () => {
  const voice = { session, type: 'audio/mp4' as const, seconds: 3, audio: 'AA', peaks: [1, 2] }
  const waiting = { ...send_prepare('@Moss reply by voice'), voice }
  const field = { ...draft_empty, text: 'typed since', chat: moss.id, pending: waiting }
  const back = request_returned(field, waiting, 'reply by voice')
  expect(back).toMatchObject({ text: 'reply by voice\n\ntyped since', chat: moss.id, voice })
  expect(back.pending).toBeNull()

  const crop = { session, png: 'AA', width: 1, height: 1 }
  const aside = request_returned({ ...field, crop, aside: true }, waiting, 'reply')
  expect(aside).toMatchObject({ crop, voice: undefined })
})

for (const words of ['draw a red triangle', 'triangle', 'red triangle']) {
  test(`new words matching a pending request survive a reload: ${words}`, () => {
    const pending = send_prepare('@Moss draw a red triangle')
    const home = slot_get(session, moss.id)
    slot_keep(home, { ...draft_empty, pending, text: words })
    slot_release(home)
    const back = slot_get(session, moss.id)
    expect(back.view.draft).toMatchObject({ pending, text: words })
  })
}

test('repeating the pending words on a board with one chat preserves both messages', () => {
  const pending = send_prepare('Again')
  const board = slot_get(session, undefined)
  slot_keep(board, { ...draft_empty, pending, text: 'Again' })
  slot_release(board)
  expect(slot_get(session, undefined).view.draft).toMatchObject({ pending, text: 'Again' })
})

for (const refuse of ['both', 'words', 'request', 'locked']) {
  test(`a blocked migration preserves the original and can resume: ${refuse}`, () => {
    const pending = send_prepare('@Pip keep me')
    const board = { ...draft_empty, text: 'My next words', pending, chat: moss.id }
    local.set(draft_key(session), JSON.stringify(board))
    const set = storage.setItem
    const home = slot_get(session, moss.id)
    slot_set(home, { busy: refuse === 'locked' })
    storage.setItem = (key, value) => {
      if (key.includes('.to.') && (refuse === 'both' ||
        (refuse === 'words' && key.endsWith(moss.id)) ||
        (refuse === 'request' && key.endsWith(pip.id)))) throw Error('quota')
      set(key, value)
    }
    try {
      board_draft_split(session, joined, moss.id)
      const words = refuse !== 'request'
      const request = refuse === 'request' || refuse === 'both'
      expect(stored()?.text).toBe(words ? board.text : '')
      expect(stored()?.pending).toEqual(request ? pending : null)
      expect(stored(moss.id)?.text).toBe(words ? undefined : board.text)
      expect(stored(pip.id)?.pending).toEqual(request ? undefined : pending)
    } finally {
      slot_set(home, { busy: false })
      storage.setItem = set
    }
    board_draft_split(session, joined, moss.id)
    expect(stored(moss.id)?.text).toBe(board.text)
    expect(stored(pip.id)?.pending).toEqual(pending)
    expect(stored()).toEqual(draft_empty)
  })
}

test('a failed source cleanup does not append twice when the migration resumes', () => {
  const board = { ...draft_empty, text: 'one', chat: moss.id }
  local.set(draft_key(session), JSON.stringify(board))
  const home = slot_get(session, moss.id)
  slot_keep(home, { ...draft_empty, text: 'already here' })
  const set = storage.setItem
  storage.setItem = (key, value) => {
    if (key === draft_key(session)) throw Error('cannot clear')
    set(key, value)
  }
  try {
    board_draft_split(session, joined, moss.id)
    expect(stored()).toEqual(board)
    expect(home.view.draft.text).toBe('already here')
    expect(stored(moss.id)?.text).toBe('already here')
  } finally {
    storage.setItem = set
  }
  board_draft_split(session, joined, moss.id)
  expect(stored(moss.id)?.text).toBe('already here\n\none')
  expect(stored()).toEqual(draft_empty)
})

test('migration waits when both drafts have something attached', () => {
  const crop = { session, png: 'AA', width: 1, height: 1 }
  const home = { ...draft_empty, text: 'here', crop }
  const moved = { ...draft_empty, text: 'there', crop: { ...crop, png: 'BB' } }
  expect(message_joined(home, moved)).toBeNull()
})

test('a chat stays held through the last notification of settlement', () => {
  const slot = slot_get(session, moss.id)
  expect(slot_phase(slot)).toBe('editing')
  slot_keep(slot, { ...draft_empty, pending: send_prepare('Same words') })
  expect(slot_phase(slot)).toBe('pending')
  slot_set(slot, { busy: true })
  slot_keep(slot, { ...draft_empty, text: 'Same words' })
  draft_remote_apply(session, moss.id, 'Another device')
  expect(slot.view.draft.text).toBe('Same words')
  slot_release(slot)
  expect(slot_phase(slot)).toBe('posting')
  expect(slot_get(session, moss.id)).toBe(slot)
  slot_set(slot, { busy: false })
  slot_release(slot)
  const reopened = slot_get(session, moss.id)
  expect(reopened).not.toBe(slot)
  expect(slot_phase(reopened)).toBe('editing')
  expect(reopened.view.draft.text).toBe('Same words')
  draft_remote_apply(session, moss.id, '', true)
  expect(reopened.view.draft.text).toBe('Same words')
  draft_remote_apply(session, moss.id, 'Another device')
  expect(reopened.view.draft.text).toBe('Another device')
})

test('an unreadable chat cannot be replaced by a remote draft', () => {
  const name = draft_key(session)
  local.set(name, '{')
  expect(slot_phase(slot_get(session, undefined))).toBe('unreadable')
  draft_remote_apply(session, null, 'replacement')
  expect(local.get(name)).toBe('{')
})

test('a storage-full device keeps volatile drafts and still opens another chat', () => {
  const set = storage.setItem
  const created: ReturnType<typeof slot_get>[] = []
  storage.setItem = () => {
    throw new DOMException('Storage is full', 'QuotaExceededError')
  }
  try {
    for (let index = 0; index < 64; index += 1) {
      const slot = slot_get(session, `m-0000000000000000-${index}`)
      created.push(slot)
      slot_keep(slot, { ...draft_empty, text: `unsaved ${index}` })
      expect(slot.view.stored).toBe(false)
    }
    const extra = slot_get(session, 'm-0000000000000000-64')
    created.push(extra)
    expect(extra.view.readable).toBe(true)
    expect(extra.view.draft.text).toBe('')
    expect(slot_get(session, 'm-0000000000000000-0').view.draft.text).toBe('unsaved 0')
  } finally {
    storage.setItem = set
    for (const slot of created) {
      slot_set(slot, { stored: true })
      slot_release(slot)
    }
  }
})

test('slot_text_append keeps waiting requests, words, attachments, and unreadable drafts', () => {
  const waiting = send_prepare('Already waiting')
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ' +
    'AAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='
  const crop = { session, png, width: 1, height: 1 }
  slot_keep(slot_get(session, undefined), { ...draft_empty, crop, pending: waiting })
  slot_release(slot_get(session, undefined))

  slot_text_append(session, undefined, 'From Home')
  expect(stored()).toMatchObject({ text: 'From Home', crop, pending: waiting })

  slot_text_append(session, undefined, 'Second note')
  expect(stored()).toMatchObject({
    text: 'From Home\n\nSecond note',
    crop,
    pending: waiting,
  })

  const name = draft_key(session)
  local.set(name, '{ broken')
  slot_release(slot_get(session, undefined))
  slot_text_append(session, undefined, 'Ignored')
  expect(local.get(name)).toBe('{ broken')
})

test('a board draft given to its chats clears the follow board key', async () => {
  const { follow_apply, follow_draft_key, follow_empty } = await import('../shared/follow_state')
  const { follow_hub, FollowHub } = await import('./follow_client')
  const hub = follow_hub as any
  const held = [hub.state, new Map(hub.applied_draft_seq), hub.applied_place_seq] as const
  const fetch_before = globalThis.fetch
  const page = globalThis.window
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    documentElement: { dataset: {} },
  })
  const window = Object.assign(new EventTarget(), {
    document, localStorage: storage, sessionStorage: storage,
    location: { protocol: 'https:', host: 'board.example' }, setTimeout, clearTimeout,
  })
  let server = follow_empty()
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      server = follow_apply(server, JSON.parse(String(init.body))).state
      return Response.json({ state: server })
    }
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    return new URL(raw, 'https://board.example').search === ''
      ? Response.json(server)
      : new Promise<Response>(() => {})
  }, { preconnect: fetch_before.preconnect }) as typeof fetch
  const until = async (done: () => boolean) => {
    for (let turn = 0; turn < 200 && !done(); turn += 1) await Bun.sleep(2)
  }
  const reload = async (hub: InstanceType<typeof FollowHub>) => {
    hub.on_draft(({ board, chat, text }, initial) => draft_remote_apply(board, chat, text, initial))
    hub.enable(true)
    await until(() => hub.latest() !== null)
    board_draft_split(session, joined, moss.id)
    hub.enable(false)
  }
  try {
    follow_hub.enable(true)
    await until(() => follow_hub.latest() !== null)
    const board = slot_get(session, undefined)
    slot_keep(board, { ...draft_empty, text: 'hello' })
    follow_hub.push_draft(session, null, 'hello')
    await until(() => server.drafts[follow_draft_key(session)]?.text === 'hello')
    board_draft_split(session, joined, moss.id)
    const chat = slot_get(session, moss.id)
    expect(chat.view.draft.text).toBe('hello')
    await until(() => server.drafts[follow_draft_key(session)]?.text === '')
    slot_keep(chat, { ...chat.view.draft, text: '' })
    follow_hub.push_draft(session, moss.id, '')
    slot_release(chat)
    await reload(new FollowHub())
    expect(slot_get(session, moss.id).view.draft.text).toBe('')
    slot_keep(slot_get(session, moss.id), { ...draft_empty, text: 'new words' })
    follow_hub.push_draft(session, moss.id, 'new words')
    await until(() => server.drafts[follow_draft_key(session, moss.id)]?.text === 'new words')
    await reload(new FollowHub())
    expect(slot_get(session, moss.id).view.draft.text).toBe('new words')
  } finally {
    follow_hub.enable(false)
    for (let turn = 0; turn < 200 && hub.writing !== null; turn += 1) await Bun.sleep(2)
    hub.state = held[0]
    hub.applied_draft_seq = held[1]
    hub.applied_place_seq = held[2]
    globalThis.fetch = fetch_before
    Object.defineProperty(globalThis, 'window', { configurable: true, value: page })
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('a second instance keeps a waiting request and a settled one stays gone', async () => {
  const load = (tab: string): Promise<typeof import('./composer_slots')> =>
    import(`./composer_slots.ts?${tab}`)
  const other = await load('second-instance')
  const theirs = other.slot_get(session, moss.id)

  const request = send_prepare('Uncertain words')
  const home = slot_get(session, moss.id)
  slot_keep(home, { ...draft_empty, text: 'from A', pending: request })
  other.slot_keep(theirs, { ...theirs.view.draft, text: 'from B' })

  const reloaded = await load('reloaded-instance')
  expect(reloaded.slot_get(session, moss.id).view.draft.pending).toEqual(request)

  const waiting = send_prepare('Settled words')
  const kept = slot_get(session, pip.id)
  slot_keep(kept, { ...draft_empty, text: 'mine', pending: waiting })
  const stale = other.slot_get(session, pip.id)
  slot_keep(kept, { ...draft_empty, text: 'settled' })
  other.slot_keep(stale, { ...stale.view.draft, text: 'late words' })

  const after = await load('settled-instance')
  const draft = after.slot_get(session, pip.id).view.draft
  expect(draft).toMatchObject({ text: 'late words', pending: null })
})

test('a board migration keeps a chat request another tab has on its way', async () => {
  const load = (tab: string): Promise<typeof import('./composer_slots')> =>
    import(`./composer_slots.ts?${tab}`)
  const splitter = await load('migration-splitter')
  const sender = await load('migration-sender')
  splitter.slot_get(session, moss.id)
  const slot = sender.slot_get(session, moss.id)
  const pending = send_prepare('already on its way')
  sender.slot_store(slot, { ...draft_empty, pending, chat: moss.id })
  local.set(draft_key(session), JSON.stringify({
    ...draft_empty, text: 'older board words', chat: moss.id,
  }))
  splitter.board_draft_split(session, joined, moss.id)
  expect(stored(moss.id)?.pending).toEqual(pending)
  expect(stored()?.text).toBe('older board words')
})

test('a fresh request from a stale tab is saved as itself', async () => {
  const load = (tab: string): Promise<typeof import('./composer_slots')> =>
    import(`./composer_slots.ts?${tab}`)
  const sender = await load('fresh-sender')
  const other = await load('fresh-other')
  const sender_slot = sender.slot_get(session, moss.id)
  const other_slot = other.slot_get(session, moss.id)

  const waiting = send_prepare('Sent by the other tab')
  sender.slot_store(sender_slot, { ...draft_empty, pending: waiting, chat: moss.id })
  sender.slot_set(sender_slot, { draft: { ...draft_empty, pending: waiting, chat: moss.id } })

  const fresh = send_prepare('Sent from this tab')
  other.slot_store(other_slot, { ...draft_empty, pending: fresh, chat: moss.id })
  other.slot_set(other_slot, { draft: { ...draft_empty, pending: fresh, chat: moss.id } })
  expect((await load('fresh-reloaded')).slot_get(session, moss.id).view.draft.pending).toEqual(
    fresh,
  )

  other.slot_keep(other_slot, { ...draft_empty, chat: moss.id }, {}, false)
  expect((await load('fresh-settled')).slot_get(session, moss.id).view.draft.pending).toEqual(
    waiting,
  )
})

test('an aside request from another tab keeps its mark as words are saved', async () => {
  const load = (tab: string): Promise<typeof import('./composer_slots')> =>
    import(`./composer_slots.ts?${tab}`)
  const aside_tab = await load('aside-sender')
  const stale_tab = await load('aside-stale')
  const aside_slot = aside_tab.slot_get(session, moss.id)
  const stale_slot = stale_tab.slot_get(session, moss.id)
  const beside = send_prepare('reply beside the field')

  aside_tab.slot_keep(aside_slot, {
    ...draft_empty,
    text: 'field draft',
    pending: beside,
    aside: true,
  })
  stale_tab.slot_keep(stale_slot, { ...stale_slot.view.draft, text: 'later words' })

  expect(stored(moss.id)?.pending).toEqual(beside)
  expect(stored(moss.id)?.aside).toBe(true)
  expect(stored(moss.id)?.text).toBe('later words')

  const fresh = send_prepare('Sent from the stale tab')
  stale_tab.slot_store(stale_slot, { ...draft_empty, pending: fresh, chat: moss.id })
  stale_tab.slot_set(stale_slot, { draft: { ...draft_empty, pending: fresh, chat: moss.id } })
  stale_tab.slot_keep(stale_slot, { ...draft_empty, chat: moss.id }, {}, false)
  stale_tab.slot_keep(stale_slot, { ...draft_empty, chat: moss.id }, {}, false)
  expect(stored(moss.id)?.pending).toEqual(beside)
  expect(stored(moss.id)?.aside).toBe(true)
})

test('a stale tab save during settlement cannot bring the request back', async () => {
  const load = (tab: string): Promise<typeof import('./composer_slots')> =>
    import(`./composer_slots.ts?${tab}`)
  const settler = await load('settle-race-settler')
  const stale_tab = await load('settle-race-stale')
  const request = send_prepare('settled while another tab types')
  const settled_slot = settler.slot_get(session, moss.id)
  settler.slot_keep(settled_slot, { ...draft_empty, pending: request })
  const stale_slot = stale_tab.slot_get(session, moss.id)
  expect(stale_slot.view.draft.pending).toEqual(request)

  const set = storage.setItem
  const key = `${draft_key(session)}.to.${moss.id}`
  let late = true
  storage.setItem = (name, value) => {
    set(name, value)
    if (late && name === key && value.includes('"pending":null')) {
      late = false
      stale_tab.slot_keep(stale_slot, { ...stale_slot.view.draft, text: 'late words' })
    }
  }
  try {
    settler.slot_keep(settled_slot, { ...draft_empty, text: 'settled' })
  } finally {
    storage.setItem = set
  }

  const after = await load('settle-race-reloaded')
  const reopened = after.slot_get(session, moss.id)
  expect(reopened.view.draft.pending).toBeNull()
  expect(reopened.view.draft.text).toBe('late words')
  after.slot_keep(reopened, { ...reopened.view.draft, text: 'more words' }, {}, false)
  expect(stored(moss.id)?.pending).toBeNull()
})

test('a settlement whose draft cannot be saved keeps the request after reload', async () => {
  const load = (tab: string): Promise<typeof import('./composer_slots')> =>
    import(`./composer_slots.ts?${tab}`)
  const writer = await load('settle-failed-writer')
  const request = send_prepare('words only in the request')
  const slot = writer.slot_get(session, moss.id)
  writer.slot_keep(slot, { ...draft_empty, pending: request }, {}, false)

  const set = storage.setItem
  const key = `${draft_key(session)}.to.${moss.id}`
  storage.setItem = (name, value) => {
    if (name === key && value.includes('"pending":null')) throw Error('quota')
    set(name, value)
  }
  try {
    writer.slot_keep(slot, { ...draft_empty, text: 'settled' }, {}, false)
  } finally {
    storage.setItem = set
  }

  expect(stored(moss.id)?.pending).toEqual(request)
  const reloaded = await load('settle-failed-reloaded')
  const reopened = reloaded.slot_get(session, moss.id)
  expect(reopened.view.draft.pending).toEqual(request)
  expect(reopened.view.draft.text).toBe('')
})

test('migrated chat words reach other devices through follow', async () => {
  const { follow_apply, follow_draft_key, follow_empty } = await import('../shared/follow_state')
  const { follow_hub } = await import('./follow_client')
  const hub = follow_hub as any
  const held = [hub.state, new Map(hub.applied_draft_seq), hub.applied_place_seq] as const
  const fetch_before = globalThis.fetch
  const page = globalThis.window
  const document = Object.assign(new EventTarget(), { hidden: false })
  const window = Object.assign(new EventTarget(), {
    document, localStorage: storage, sessionStorage: storage,
    location: { protocol: 'https:', host: 'board.example' }, setTimeout, clearTimeout,
  })
  let server = follow_empty()
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      server = follow_apply(server, JSON.parse(String(init.body))).state
      return Response.json({ state: server })
    }
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    return new URL(raw, 'https://board.example').search === ''
      ? Response.json(server)
      : new Promise<Response>(() => {})
  }, { preconnect: fetch_before.preconnect }) as typeof fetch
  const until = async (done: () => boolean) => {
    for (let turn = 0; turn < 200 && !done(); turn += 1) await Bun.sleep(2)
  }
  try {
    follow_hub.enable(true)
    await until(() => follow_hub.latest() !== null)
    slot_keep(slot_get(session, undefined), { ...draft_empty, text: 'hello' })
    await until(() => server.drafts[follow_draft_key(session)]?.text === 'hello')
    board_draft_split(session, joined, moss.id)
    await until(() => server.drafts[follow_draft_key(session)]?.text === '')
    expect(server.drafts[follow_draft_key(session)]?.text).toBe('')
    await until(() => server.drafts[follow_draft_key(session, moss.id)]?.text === 'hello')
    expect(server.drafts[follow_draft_key(session, moss.id)]?.text).toBe('hello')
  } finally {
    follow_hub.enable(false)
    for (let turn = 0; turn < 200 && hub.writing !== null; turn += 1) await Bun.sleep(2)
    hub.state = held[0]
    hub.applied_draft_seq = held[1]
    hub.applied_place_seq = held[2]
    globalThis.fetch = fetch_before
    Object.defineProperty(globalThis, 'window', { configurable: true, value: page })
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('a remote draft replacing local typing supersedes its waiting draft', async () => {
  const { follow_apply, follow_draft_key, follow_empty } = await import('../shared/follow_state')
  const { follow_hub } = await import('./follow_client')
  const hub = follow_hub as any
  const held = [hub.state, new Map(hub.applied_draft_seq), hub.applied_place_seq] as const
  const fetch_before = globalThis.fetch
  const page = globalThis.window
  const document = Object.assign(new EventTarget(), { hidden: false })
  const window = Object.assign(new EventTarget(), {
    document, localStorage: storage, sessionStorage: storage,
    location: { protocol: 'https:', host: 'board.example' }, setTimeout, clearTimeout,
  })
  let server = follow_empty()
  let first = true
  let blocked: ReturnType<typeof Promise.withResolvers<Response>> | null = null
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
  globalThis.fetch = Object.assign(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const applied = follow_apply(server, JSON.parse(String(init.body)))
      if (applied.changed) server = applied.state
      return Response.json({ state: server })
    }
    if (first) {
      first = false
      return Response.json(server)
    }
    blocked = Promise.withResolvers<Response>()
    return blocked.promise
  }, { preconnect: fetch_before.preconnect }) as typeof fetch
  const until = async (done: () => boolean) => {
    for (let turn = 0; turn < 200 && !done(); turn += 1) await Bun.sleep(2)
  }
  let stop: (() => void) | null = null
  try {
    stop = follow_hub.on_draft(({ board, chat, text }, initial) => {
      draft_remote_apply(board, chat, text, initial)
    })
    hub.state = null
    hub.applied_draft_seq.clear()
    hub.applied_place_seq = 0
    follow_hub.enable(true)
    await until(() => follow_hub.latest() !== null)
    const slot = slot_get(session, undefined)
    slot_keep(slot, { ...draft_empty, text: 'local words' })
    await until(() => blocked !== null)
    server = follow_apply(server, {
      kind: 'draft', board: session, text: 'remote words', writer: 'tab_other_writer',
    }).state
    blocked!.resolve(Response.json(server))
    await until(() => slot.view.draft.text === 'remote words')
    expect(slot.view.draft.text).toBe('remote words')
    await Bun.sleep(260)
    expect(server.drafts[follow_draft_key(session)]?.text).toBe('remote words')

    slot_keep(slot, { ...slot.view.draft, text: 'typed after' })
    await until(() => server.drafts[follow_draft_key(session)]?.text === 'typed after')
    expect(server.drafts[follow_draft_key(session)]?.text).toBe('typed after')
  } finally {
    stop?.()
    follow_hub.enable(false)
    await until(() => hub.writing === null)
    hub.state = held[0]
    hub.applied_draft_seq = held[1]
    hub.applied_place_seq = held[2]
    globalThis.fetch = fetch_before
    Object.defineProperty(globalThis, 'window', { configurable: true, value: page })
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('a new request from another tab survives an older request settling', async () => {
  const load = (tab: string): Promise<typeof import('./composer_slots')> =>
    import(`./composer_slots.ts?${tab}`)
  const settler = await load('fresh-settle-settler')
  const sender = await load('fresh-settle-sender')
  const old = send_prepare('older request')
  const fresh = send_prepare('new request from the other tab')
  const settled_slot = settler.slot_get(session, moss.id)
  settler.slot_keep(settled_slot, { ...draft_empty, pending: old, chat: moss.id })
  const sender_slot = sender.slot_get(session, moss.id)
  const settled_name = `tldraw-sync.settled.${session}.${moss.id}`
  const get = storage.getItem
  let once = true
  storage.getItem = (name: string) => {
    const value = get(name)
    if (once && name === settled_name) {
      once = false
      sender.slot_store(sender_slot, { ...draft_empty, pending: fresh, chat: moss.id })
      sender.slot_set(sender_slot, { draft: { ...draft_empty, pending: fresh, chat: moss.id } })
    }
    return value
  }
  try {
    settler.slot_keep(settled_slot, { ...draft_empty, text: 'settled', chat: moss.id })
  } finally {
    storage.getItem = get
  }
  const reloaded = await load('fresh-settle-reloaded')
  expect(reloaded.slot_get(session, moss.id).view.draft.pending).toEqual(fresh)
})

test('a video on its way follows the board into its first chat without words', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Window } = await import('happy-dom')
  const { use_film } = await import('./chat_film')
  class FakeXHR {
    responseType = ''
    upload: { onprogress: null | ((event: unknown) => void) } = { onprogress: null }
    open() {}
    setRequestHeader() {}
    send() {}
    abort() {}
  }
  const win = new Window({ url: 'https://example/' })
  Object.assign(win as unknown as object, { setTimeout: () => 0, clearTimeout: () => {} })
  const make = win.document.createElement.bind(win.document)
  win.document.createElement = ((tag: string) => {
    const node = make(tag)
    if (tag === 'video') {
      Object.assign(node, {
        load: () => node.dispatchEvent(new win.Event('error')),
        pause() {},
      })
    }
    return node
  }) as typeof win.document.createElement
  const values: Record<string, unknown> = {
    window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, IS_REACT_ACT_ENVIRONMENT: true,
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const before = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest')
  Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, value: FakeXHR })
  let chat: string | undefined = undefined
  let film: { choose: (file: File) => void } | null = null
  const seen: { arriving: string | null | undefined } = { arriving: null }
  function Host() {
    const shown = use_film(session, chat, () => true, () => {}, () => {})
    film = shown
    seen.arriving = shown.arriving?.state
    return null
  }
  const root = createRoot(win.document.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(Host)))
    const file = new File([new Uint8Array([1, 2, 3])], 'take.mp4', { type: 'video/mp4' })
    await act(async () => film!.choose(file))
    expect(seen.arriving).toBe('arriving')
    await act(async () => {
      board_draft_split(session, joined, moss.id)
      chat = moss.id
      root.render(createElement(Host))
    })
    expect(seen.arriving).toBe('arriving')
  } finally {
    await act(async () => root.unmount())
    if (before) Object.defineProperty(globalThis, 'XMLHttpRequest', before)
    else Reflect.deleteProperty(globalThis, 'XMLHttpRequest')
    for (const [key, prior] of [...saved].reverse()) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
    win.close()
  }
})

test('a video left on its way holds the page until it is let go', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Window } = await import('happy-dom')
  const { page_held } = await import('./page_hold')
  const { use_film } = await import('./chat_film')
  const win = new Window({ url: 'https://example/' })
  const values: Record<string, unknown> = {
    window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, IS_REACT_ACT_ENVIRONMENT: true,
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  let drop: (() => void) | null = null
  function Host() {
    drop = use_film(session, moss.id, () => true, () => {}, () => {}).drop
    return null
  }
  const root = createRoot(win.document.createElement('DIV') as unknown as Element)
  try {
    expect(page_held()).toBe(true)
    await act(async () => root.render(createElement(Host)))
    await act(async () => drop!())
    expect(page_held()).toBe(false)
  } finally {
    await act(async () => root.unmount())
    for (const [key, prior] of [...saved].reverse()) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
    win.close()
  }
})

test('a split keeps unsaved member words when their save once failed', () => {
  local.set(
    `${draft_key(session)}.to.${moss.id}`,
    JSON.stringify({ ...draft_empty, text: 'old', chat: moss.id }),
  )
  const home = slot_get(session, moss.id)
  const set = storage.setItem
  let fail = 8
  storage.setItem = (key, value) => {
    if (fail > 0 && key === `${draft_key(session)}.to.${moss.id}`) {
      fail -= 1
      throw Error('quota')
    }
    set(key, value)
  }
  try {
    slot_keep(home, { ...home.view.draft, text: 'old\n\nxyz' })
    slot_release(home)
    expect(home.view.stored).toBe(false)
  } finally {
    storage.setItem = set
  }
  const board = slot_get(session, undefined)
  slot_keep(board, { ...draft_empty, text: 'hello', pending: send_prepare('hello') })
  slot_release(board)
  board_draft_split(session, joined, moss.id)
  expect(slot_get(session, moss.id).view.draft.text).toContain('xyz')
})

test('a split moves refused send feedback to the shown chat without draft words', () => {
  const board = slot_get(session, undefined)
  const request = send_prepare('take words')
  const returned = { send: request, message: 'The agent queue is full.' }
  slot_set(board, {
    refusal: 'The agent queue is full.',
    doubt: 'Waiting for the agent.',
    returned,
  })
  board_draft_split(session, joined, moss.id)
  expect(slot_get(session, moss.id).view).toMatchObject({
    refusal: 'The agent queue is full.',
    doubt: 'Waiting for the agent.',
    returned,
  })
  expect(slot_get(session, undefined).view).toMatchObject({
    refusal: null,
    doubt: '',
    returned: null,
  })
})

test('a remote draft while sending keeps the saved draft request-only', () => {
  const word = 'Yes\n\nmy note'
  const request = send_prepare(word)
  const slot = slot_get(session, undefined)
  slot_keep(slot, { ...draft_empty, pending: request }, {}, false)
  slot_set(slot, {
    draft: { ...draft_empty, pending: request, text: word, yes_field: 'Yes' },
    busy: true,
  })
  draft_remote_apply(session, null, word)
  expect(stored()).toEqual({ ...draft_empty, pending: request })
})

test('dismissal drops covered pushes but preserves untaken offline reversals', async () => {
  const hold = await import('./page_hold')
  const values = new Map<string, string>()
  const store = () => ({
    get length() { return values.size },
    key: (at: number) => [...values.keys()][at] ?? null,
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
  })
  const board = '0123456789abcdef', name = `strokes.${board}`
  const one = { id: 'shape:one', typeName: 'shape', x: 0 }
  const other = { id: 'shape:other', typeName: 'shape', x: 8 }
  const a = 'a'.repeat(21), b = 'b'.repeat(21), c = 'c'.repeat(21)
  try {
    hold.strokes_write(name, {
      added: [], updated: [], removed: [], store: a,
      pushes: [{ clock: 0, diff: { [one.id]: ['put', one] } }],
    }, store, 'old')
    hold.strokes_write(name, {
      added: [], updated: [[one, { ...one, x: 50 }]], removed: [], store: b,
      times: { [one.id]: 100 },
      pushes: [{ clock: 0, diff: { [one.id]: ['patch', { x: ['put', 50] }] } }],
    }, store, 'new')
    hold.strokes_dismiss(name, hold.strokes_take(board, store), store)
    expect(hold.strokes_take(board, store)).toBeNull()

    values.clear()
    hold.strokes_dropped(board)
    const reversal = [
      { clock: 0, diff: { [one.id]: ['put', one] } },
      { clock: 1, diff: { [one.id]: ['remove'] } },
    ]
    hold.strokes_write(name, {
      added: [other], updated: [], removed: [], store: c,
      times: { [other.id]: 1 }, pushes: reversal,
    }, store, 'reversal')
    hold.strokes_write(name, {
      added: [one], updated: [], removed: [], store: a, times: { [one.id]: 2 },
    }, store, 'records')
    hold.strokes_write(name, {
      added: [], updated: [], removed: [], store: b,
      pushes: [{ clock: 0, diff: { [other.id]: ['patch', { x: ['put', 8] }] } }],
    }, store, 'receipt')
    hold.strokes_dismiss(name, hold.strokes_take(board, store), store)
    expect(hold.strokes_take(board, store)?.pushes).toEqual(reversal)
  } finally {
    hold.strokes_dropped(board)
  }
})

test('Undo refuses a remotely deleted and identically recreated shape', async () => {
  const { Window } = await import('happy-dom')
  const win = new Window({ url: 'https://example/' })
  const names = ['window', 'document', 'navigator', 'HTMLElement', 'Element'] as const
  const saved = names.map((key) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value: win[key] })
    return [key, prior] as const
  })
  const { createTLSchema, createTLStore, HistoryManager } = await import('tldraw')
  const { native_history_install } = await import('./native_history')
  const { segment_points, segments_free } = await import('../shared/ink_points')
  type Editor = import('tldraw').Editor
  type TLRecord = import('tldraw').TLRecord
  type Revert = import('./native_history').Revert
  const store = createTLStore({ schema: createTLSchema() })
  ;(store as unknown as { ensureStoreIsUsable(): void }).ensureStoreIsUsable()
  const history = new HistoryManager<TLRecord>({ store })
  const fake = {
    store, history, complete: () => fake,
    undo: () => (history.undo(), fake), redo: () => (history.redo(), fake),
    getCanUndo: () => history.getNumUndos() > 0, getCanRedo: () => history.getNumRedos() > 0,
  }
  const editor = fake as unknown as Editor
  const notices: string[] = []
  const revert: Revert = async () => ({ kind: 'failed', message: 'unused' })
  const uninstall = native_history_install(editor, revert, (text) => notices.push(text))
  const page = store.allRecords().find((record) => record.typeName === 'page')!
  const id = 'shape:recreated' as TLRecord['id']
  const points = segment_points(segments_free([{ x: 0, y: 0, z: 0.4 }, { x: 9, y: 9, z: 0.5 }])[0]!)
  const drawn = {
    id, typeName: 'shape', type: 'draw', x: 0, y: 0, rotation: 0, isLocked: false,
    opacity: 1, index: 'a1', parentId: page.id, meta: {}, props: {
      color: 'black', fill: 'none', dash: 'draw', size: 'm', segments: segments_free(points),
      isComplete: true, isClosed: false, isPen: true, scale: 1, scaleX: 1, scaleY: 1,
    },
  } as unknown as TLRecord
  try {
    ;(history as unknown as { _mark(id: string): void })._mark('draw')
    store.put([drawn])
    const copy = JSON.parse(JSON.stringify(drawn)) as TLRecord
    store.mergeRemoteChanges(() => {
      store.remove([id])
      store.put([copy])
    })
    editor.undo()
    await Promise.resolve()
    await Promise.resolve()
    expect(store.get(id)).toEqual(copy)
    expect(notices).toEqual(['This edit has changed since. It stays on the board.'])
  } finally {
    uninstall()
    store.dispose()
    for (const [key, prior] of [...saved].reverse()) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
    win.close()
  }
})

test('a reloaded settled Yes clears both its request and returned words', async () => {
  const { draft_save, send_prepare } = await import('./chat_delivery')
  const yes_session = '0123456789abcdee'
  const words = 'Ship it? Yes'
  const pending = { ...send_prepare(words), yes_lines: { at: 0, text: words } }
  draft_save(yes_session, stores_for_test(), {
    text: words, include_sketch: false, pending, aside: true, yes_field: words,
  })
  local.set(`tldraw-sync.settled.${yes_session}.`, JSON.stringify([pending.request_id]))
  const slot = slot_get(yes_session, undefined)
  expect(slot.view.draft.pending).toBeNull()
  expect(slot.view.draft.text).toBe('')
})

function stores_for_test() {
  return { local: storage, tab: storage }
}

test('a refused settings switch uses the last confirmed value', async () => {
  const { Window } = await import('happy-dom')
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const win = new Window({ url: 'https://example/' })
  const names = [
    'window', 'document', 'navigator', 'HTMLElement', 'Element', 'IS_REACT_ACT_ENVIRONMENT',
    'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
  ] as const
  const saved = names.map((key) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    const value = key === 'IS_REACT_ACT_ENVIRONMENT' ? true : win[key]
    Object.defineProperty(globalThis, key, { configurable: true, value })
    return [key, prior] as const
  })
  win.setInterval = (() => 0) as unknown as typeof setInterval
  win.clearInterval = (() => {}) as typeof clearInterval
  let keep = false, offline = false, posts = 0
  const before = globalThis.fetch, resize = globalThis.ResizeObserver
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (offline) throw new TypeError('offline')
    if (!init || init.method !== 'POST') {
      if (url.includes('/api/features')) return Response.json({ features: { multiplayer: false } })
      if (url.includes('/api/settings'))
        return Response.json({ prompt: '', agents: [], version: '1.0.0',
          voice: { hear: null, keep }, link: null })
      if (url.includes('/api/devices')) return Response.json({ devices: [] })
      return Response.json({})
    }
    if (url.includes('/api/settings/voice-keep')) {
      posts += 1
      keep = (JSON.parse(String(init.body)) as { keep: boolean }).keep
      offline = true
      return Response.json({ status: 'success', code: 'voice_keep_kept' })
    }
    return Response.json({})
  }) as typeof fetch
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const { SettingsPage } = await import('./settings_page')
  const container = win.document.body.appendChild(win.document.createElement('DIV'))
  const root = createRoot(container as unknown as Element)
  const toggle = () => [...win.document.querySelectorAll('button')].find((node) =>
    node.getAttribute('aria-label') === 'Keep voice messages')!
  const props = (node: object) => {
    const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))!
    return (node as never as Record<string, Record<string, () => void>>)[key]!
  }
  const settle = () => act(async () => Bun.sleep(0))
  try {
    await act(async () => root.render(createElement(SettingsPage, { entry: 0, onHome() {} })))
    await settle()
    await act(async () => props(toggle()).onClick?.())
    await act(async () => props(toggle()).onClick?.())
    await settle()
    await settle()
    expect(posts).toBe(1)
    expect(keep).toBe(true)
    expect(toggle().getAttribute('aria-checked')).toBe('true')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    globalThis.ResizeObserver = resize
    for (const [key, prior] of [...saved].reverse()) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
    win.close()
  }
})

test('stale board splits preserve newer sends and every displaced request', async () => {
  const load = (tab: string): Promise<typeof import('./composer_slots')> =>
    import(`./composer_slots.ts?${tab}`)
  const splitter = await load('regression-stale-splitter')
  const sender = await load('regression-stale-sender')
  splitter.slot_keep(splitter.slot_get(session, undefined), {
    ...draft_empty, text: 'older words',
  })
  const request = send_prepare('@Moss new message')
  const other = sender.slot_get(session, undefined)
  sender.slot_store(other, { ...draft_empty, pending: request })
  sender.slot_set(other, { draft: { ...draft_empty, pending: request }, stored: true })
  splitter.board_draft_split(session, joined, moss.id)
  const moved = await load('regression-stale-reloaded')
  expect(moved.slot_get(session, moss.id).view.draft).toMatchObject({
    text: 'older words', pending: request,
  })

  local.clear()
  const first = send_prepare('@Pip first outstanding message')
  const second = send_prepare('@Moss second outstanding message')
  const third = send_prepare('@Moss third message settled before split')
  for (const [tab, pending] of [['one', first], ['two', second], ['three', third]] as const) {
    const writer = await load(`regression-displaced-${tab}`)
    const slot = writer.slot_get(session, undefined)
    writer.slot_store(slot, { ...draft_empty, pending })
    writer.slot_set(slot, { draft: { ...draft_empty, pending }, stored: true })
  }
  const settler = await load('regression-displaced-three')
  settler.slot_store(settler.slot_get(session, undefined), draft_empty)
  const divided = await load('regression-displaced-splitter')
  divided.board_draft_split(session, joined, moss.id)
  expect(divided.slot_get(session, moss.id).view.draft.pending).toEqual(second)
  divided.slot_store(divided.slot_get(session, moss.id), { ...draft_empty, chat: moss.id })
  const restored = await load('regression-displaced-reloaded')
  expect(restored.slot_get(session, moss.id).view.draft.pending).toBeNull()
  expect(restored.slot_get(session, pip.id).view.draft.pending).toEqual(first)
})
