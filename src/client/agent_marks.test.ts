// The agent's marks, read from the chat a page holds: the comments of its newest pinning
// answer, less those resolved on this device, and the shapes of the request in hand.

import { expect, test } from 'bun:test'
import type { AgentMessage, ChatItem } from '../shared/board_chat'
import { comments_text } from '../shared/shape_comments'
import { AgentMarks, kept_parse, marks_none, marks_read } from './agent_marks'

const hash = 'a'.repeat(64)
const item = (n: number, fields: Partial<ChatItem>): ChatItem => ({
  id: `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`,
  request_id: null,
  kind: 'sketch_notify',
  include_sketch: false,
  text: 'words',
  sketch_hash: null,
  shapes_count: null,
  created_at_ms: n,
  state: 'queued',
  status: null,
  reply: null,
  answer_seq: null,
  answered_at_ms: null,
  canvas_revision: null,
  ...fields,
})
const pins = (...texts: string[]) =>
  comments_text(texts.map((text, n) => ({ ids: [`shape:s${n}`], text })))
const said = (seq: number, text: string): AgentMessage => ({
  text,
  answer_seq: seq,
  created_at_ms: seq,
})

test('the newest answer that pins comments is the one on the canvas', () => {
  const items = [
    item(1, { state: 'updated', reply: `Look.\n\n${pins('Old')}`, answer_seq: 1 }),
    item(2, { state: 'updated', reply: 'Plain words', answer_seq: 4 }),
    item(3, { state: 'working', status: `Soon.\n\n${pins('Not an answer')}` }),
  ]
  expect(marks_read(items, [], [])).toEqual({
    seq: 1,
    notes: [{ key: '1:1', n: 1, of: 1, ids: ['shape:s0'], text: 'Old' }],
    focus: null,
    by: null,
    focus_by: null,
    agents: [],
  })
  const marks = marks_read(items, [said(3, pins('First', 'Second')), said(2, pins('Older'))], [1])
  expect(marks.seq).toBe(3)
  expect(marks.notes).toEqual([{ key: '3:2', n: 2, of: 2, ids: ['shape:s1'], text: 'Second' }])
  expect(marks_read([], [], [])).toEqual(marks_none)
  expect(hash).toHaveLength(64)
})

test('a note and work in hand are from the agent that said them, among the board\'s agents', () => {
  const code = { id: 'm-0000000000000001-1', label: 'Code' }
  const agents = ['Main', 'Code']
  const pinned = { ...said(2, pins('Here')), author: code }
  const working = item(3, { state: 'working', status: 'Redrawing [shape:a]', claim: code })
  const marks = marks_read([working], [pinned], [], agents)
  expect(marks).toMatchObject({ by: 'Code', focus_by: 'Code', agents })
  const answered = item(1, { state: 'updated', reply: pins('Mine'), answer_seq: 5, claim: code })
  expect(marks_read([answered], [], [], agents).by).toBe('Code')
  expect(marks_read([], [said(1, pins('Unsigned'))], []).by).toBeNull()
})

test('the shapes in hand are those of the request being worked on, while it is', () => {
  const working = item(2, { state: 'working', status: 'Redrawing [shape:a shape:b]' })
  const received = item(3, { state: 'received', status: 'Reading [shape:c]' })
  expect(marks_read([received], [], []).focus).toEqual({ text: 'Reading', ids: ['shape:c'] })
  expect(marks_read([working, received], [], []).focus).toEqual({
    text: 'Redrawing',
    ids: ['shape:a', 'shape:b'],
  })
  expect(marks_read([{ ...working, status: 'Redrawing' }], [], []).focus).toBeNull()
  const ended = { ...working, state: 'updated' as const, status: null, reply: 'Done [shape:a]' }
  expect(marks_read([{ ...ended, answer_seq: 1 }], [], []).focus).toBeNull()
})

test('a resolved comment stays resolved on this device until the agent pins again', () => {
  const held = new Map<string, string>()
  const storage = () => ({
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
  })
  const marks = new AgentMarks('board', storage)
  marks.read([], [said(1, pins('First', 'Second'))])
  expect(marks.visibility('1:1')).toBe('visible')
  marks.toggle('1:1')
  expect(marks.visibility('1:1')).toBe('viewing')
  marks.resolve(marks.marks.get().notes[0]!)
  expect(marks.marks.get().notes.map((note) => note.text)).toEqual(['Second'])
  expect(marks.open.get()).toBeNull()
  expect(marks.visibility('1:1')).toBe('hidden')
  marks.toggle('1:1')
  expect(marks.open.get()).toBeNull()

  // A reload reads what was resolved. Another board's page does not.
  const reloaded = new AgentMarks('board', storage)
  reloaded.read([], [said(1, pins('First', 'Second'))])
  expect(reloaded.marks.get().notes.map((note) => note.text)).toEqual(['Second'])
  const other = new AgentMarks('other', storage)
  other.read([], [said(1, pins('First', 'Second'))])
  expect(other.marks.get().notes).toHaveLength(2)
  reloaded.read([], [said(1, pins('First', 'Second')), said(2, pins('Fresh'))])
  expect(reloaded.marks.get().notes.map((note) => note.key)).toEqual(['2:1'])

  // A device that cannot store still resolves, for as long as the page is open.
  const sealed = new AgentMarks('board', () => {
    throw new Error('storage is withheld')
  })
  sealed.read([], [said(1, pins('First', 'Second'))])
  sealed.resolve(sealed.marks.get().notes[0]!)
  sealed.resolve(sealed.marks.get().notes[0]!)
  expect(sealed.marks.get().notes).toHaveLength(0)
})

test('resolving comments across two tabs merges storage and preserves newer answers', () => {
  const held = new Map<string, string>()
  const storage = () => ({
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
  })
  const first = said(1, pins('One', 'Two'))
  const tab_a = new AgentMarks('board', storage)
  const tab_b = new AgentMarks('board', storage)
  tab_a.read([], [first])
  tab_b.read([], [first])

  tab_a.resolve(tab_a.marks.get().notes[0]!)
  tab_b.resolve(tab_b.marks.get().notes[1]!)

  const reloaded = new AgentMarks('board', storage)
  reloaded.read([], [first])
  expect(reloaded.marks.get().notes).toEqual([])

  // A stale tab resolving an older answer never clobbers resolutions saved for a newer answer.
  const second = said(2, pins('Old'))
  const third = said(3, pins('Fresh', 'Next'))
  const stale = new AgentMarks('board', storage)
  stale.read([], [first, second])
  tab_b.read([], [first, second, third])
  tab_b.resolve(tab_b.marks.get().notes[0]!)
  stale.resolve(stale.marks.get().notes[0]!)

  const after = new AgentMarks('board', storage)
  after.read([], [first, second, third])
  expect(after.marks.get().notes.map((note) => note.key)).toEqual(['3:2'])
})

test('resolving a comment stays stored after a newer pinning message retires', () => {
  const held = new Map<string, string>()
  const storage = () => ({
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
  })
  const older = item(1, { state: 'updated', reply: pins('One', 'Two'), answer_seq: 1 })
  const newer = said(2, pins('New'))
  const marks = new AgentMarks('board', storage)
  marks.read([older], [newer])
  marks.resolve(marks.marks.get().notes[0]!)

  // Once the newer message ages out of the log, resolving the older answer must still persist.
  marks.read([older], [])
  expect(marks.marks.get().notes.map((note) => note.key)).toEqual(['1:1', '1:2'])
  marks.resolve(marks.marks.get().notes[0]!)
  expect(marks.marks.get().notes.map((note) => note.key)).toEqual(['1:2'])

  const reloaded = new AgentMarks('board', storage)
  reloaded.read([older], [])
  expect(reloaded.marks.get().notes.map((note) => note.key)).toEqual(['1:2'])

  // Resolving a second comment from another tab merges with the persisted older sequence,
  // while keeping the higher sequence intact for any tab still reading it.
  const second_tab = new AgentMarks('board', storage)
  second_tab.read([older], [])
  second_tab.resolve(second_tab.marks.get().notes[0]!)
  const after = new AgentMarks('board', storage)
  after.read([older], [])
  expect(after.marks.get().notes).toEqual([])
  after.read([older], [newer])
  expect(after.marks.get().notes).toEqual([])

  // Even after more than 7 newer sequences are stored, resolving an aged-back answer keeps it
  // bounded and ignores malformed older entries in storage.
  for (let seq = 3; seq <= 12; seq += 1) {
    const fresh = said(seq, pins('Later'))
    after.read([older], [fresh])
    after.resolve(after.marks.get().notes[0]!)
  }
  const older_two = item(2, { state: 'updated', reply: pins('A', 'B'), answer_seq: 1 })
  held.set(
    'tldraw-sync.agent-notes.board',
    JSON.stringify({ seq: 12, resolved: [1], older: ['bad', { seq: -1, resolved: [1] }] }),
  )
  const fresh_tab = new AgentMarks('board', storage)
  fresh_tab.read([older_two], [])
  fresh_tab.resolve(fresh_tab.marks.get().notes[0]!)
  const reloaded_two = new AgentMarks('board', storage)
  reloaded_two.read([older_two], [])
  expect(reloaded_two.marks.get().notes.map((note) => note.key)).toEqual(['1:2'])
})

test('live older resolutions survive many newer answers while storage stays bounded', () => {
  const held = new Map<string, string>()
  const storage = () => ({
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
  })
  const older = item(1, { state: 'updated', reply: pins('One', 'Two'), answer_seq: 1 })
  const marks = new AgentMarks('board', storage)

  // Resolve a newer answer, then the older answer after the newer retires, then 150 more newer
  // pinning answers (past both 7 and the 128-entry live chat bound) while older stays in items.
  marks.read([older], [said(2, pins('New'))])
  marks.resolve(marks.marks.get().notes[0]!)
  marks.read([older], [])
  marks.resolve(marks.marks.get().notes[0]!)
  expect(marks.marks.get().notes.map((note) => note.key)).toEqual(['1:2'])

  for (let seq = 3; seq <= 152; seq += 1) {
    marks.read([older], [said(seq, pins(`Later ${seq}`))])
    marks.resolve(marks.marks.get().notes[0]!)
  }

  // Retired messages are pruned so storage holds only live answers, never unbounded history.
  const raw = JSON.parse(held.get('tldraw-sync.agent-notes.board') ?? 'null') as {
    seq: number
    older?: { seq: number; resolved: number[] }[]
  }
  expect(raw.seq).toBe(152)
  expect(raw.older).toEqual([{ seq: 1, resolved: [1] }])

  // Once the newer answers age out of chat, the older resolution stays gone, also after reload.
  marks.read([older], [])
  expect(marks.marks.get().notes.map((note) => note.key)).toEqual(['1:2'])

  const reloaded = new AgentMarks('board', storage)
  reloaded.read([older], [])
  expect(reloaded.marks.get().notes.map((note) => note.key)).toEqual(['1:2'])
})

test('a full 64-item and 64-message chat keeps every live resolution within the bound', () => {
  const held = new Map<string, string>()
  const storage = () => ({
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
  })
  const marks = new AgentMarks('full', storage)
  const items_64 = Array.from({ length: 64 }, (_, i) =>
    item(i + 1, { state: 'updated', reply: pins(`I${i + 1}`, 'Keep'), answer_seq: i + 1 }),
  )
  for (let i = 0; i < 64; i += 1) {
    marks.read(items_64.slice(0, i + 1), [])
    marks.resolve(marks.marks.get().notes[0]!)
  }
  const stale = new AgentMarks('full', storage)
  stale.read(items_64, [said(65, pins('Early'))])

  const window: AgentMessage[] = []
  for (let seq = 65; seq <= 192; seq += 1) {
    if (window.length === 64) window.shift()
    window.push(said(seq, pins(`M${seq}`)))
    marks.read(items_64, window)
    marks.resolve(marks.marks.get().notes[0]!)
  }
  // A stale tab resolving a retired message preserves all 128 live answers within 1 + 128 entries.
  stale.resolve(stale.marks.get().notes[0]!)
  const packed = JSON.parse(held.get('tldraw-sync.agent-notes.full') ?? 'null') as {
    seq: number
    older?: { seq: number }[]
  }
  expect(packed.seq).toBe(192)
  expect(packed.older?.length).toBe(128)

  const check = new AgentMarks('full', storage)
  check.read([items_64[0]!], [])
  expect(check.marks.get().notes.map((note) => note.key)).toEqual(['1:2'])
})

test('live older resolutions survive stale multi-tab churn and legacy storage', () => {
  const held = new Map<string, string>()
  const storage = () => ({
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
  })

  // Three tabs across 129 newer answers: a stale tab resolving an older answer still persists.
  const ahead = new AgentMarks('three', storage)
  ahead.read([], [said(200, pins('Far'))])
  ahead.resolve(ahead.marks.get().notes[0]!)
  const items_mid = Array.from({ length: 64 }, (_, i) =>
    item(i + 1, { state: 'updated', reply: pins(`I${i + 1}`, 'Keep'), answer_seq: 51 + i }),
  )
  const msgs_mid = Array.from({ length: 64 }, (_, i) => said(115 + i, pins(`M${i + 1}`, 'Keep')))
  const full = new AgentMarks('three', storage)
  for (let i = 0; i < 64; i += 1) {
    full.read(items_mid.slice(0, i + 1), [])
    full.resolve(full.marks.get().notes[0]!)
  }
  for (let i = 0; i < 64; i += 1) {
    full.read(items_mid, msgs_mid.slice(0, i + 1))
    full.resolve(full.marks.get().notes[0]!)
  }
  const older = item(1, { state: 'updated', reply: pins('Old', 'Keep'), answer_seq: 40 })
  const tab = new AgentMarks('three', storage)
  tab.read([older], [])
  tab.resolve(tab.marks.get().notes[0]!)
  const reloaded = new AgentMarks('three', storage)
  reloaded.read([older], [])
  expect(reloaded.marks.get().notes.map((note) => note.key)).toEqual(['40:2'])

  // A stale tab whose in-memory cache still holds 64 retired messages cannot evict live items
  // or live newer messages when resolving another note on a retired message.
  const items_64 = Array.from({ length: 64 }, (_, i) =>
    item(i + 1, { state: 'updated', reply: pins(`E${i + 1}`, 'Keep'), answer_seq: i + 1 }),
  )
  const msgs_old = Array.from({ length: 64 }, (_, i) =>
    said(65 + i, pins(`O${i + 1}`, 'Second')),
  )
  const msgs_new = Array.from({ length: 64 }, (_, i) =>
    said(129 + i, pins(`N${i + 1}`, 'Keep')),
  )
  const stale = new AgentMarks('stale-mem', storage)
  for (let i = 0; i < 64; i += 1) {
    stale.read(items_64.slice(0, i + 1), [])
    stale.resolve(stale.marks.get().notes[0]!)
  }
  for (let i = 0; i < 64; i += 1) {
    stale.read(items_64, msgs_old.slice(0, i + 1))
    stale.resolve(stale.marks.get().notes[0]!)
  }
  const fresh = new AgentMarks('stale-mem', storage)
  for (let i = 0; i < 64; i += 1) {
    fresh.read(items_64, msgs_new.slice(0, i + 1))
    fresh.resolve(fresh.marks.get().notes[0]!)
  }
  stale.resolve(stale.marks.get().notes[0]!)
  const check_item = new AgentMarks('stale-mem', storage)
  check_item.read([items_64[0]!], [])
  expect(check_item.marks.get().notes.map((note) => note.key)).toEqual(['1:2'])
  const check_msg = new AgentMarks('stale-mem', storage)
  check_msg.read([], [msgs_new[0]!])
  expect(check_msg.marks.get().notes.map((note) => note.key)).toEqual(['129:2'])
})

test('legacy storage without a live snapshot still keeps the newly resolved answer', () => {
  const held = new Map<string, string>()
  const storage = () => ({
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
  })
  const older_128 = Array.from({ length: 128 }, (_, i) => ({ seq: 178 - i, resolved: [1] }))
  held.set(
    'tldraw-sync.agent-notes.legacy',
    JSON.stringify({ seq: 200, resolved: [1], older: older_128 }),
  )
  const older = item(1, { state: 'updated', reply: pins('Old', 'Keep'), answer_seq: 40 })
  const tab = new AgentMarks('legacy', storage)
  tab.read([older], [])
  tab.resolve(tab.marks.get().notes[0]!)
  const reloaded = new AgentMarks('legacy', storage)
  reloaded.read([older], [])
  expect(reloaded.marks.get().notes.map((note) => note.key)).toEqual(['40:2'])
})

test('what storage holds is read back, and anything else is nothing resolved', () => {
  expect(kept_parse('{"seq":3,"resolved":[1,16]}')).toEqual({ seq: 3, resolved: [1, 16] })

  for (const raw of [
    null,
    '',
    '{',
    'null',
    '[]',
    '{"seq":"3","resolved":[]}',
    '{"seq":3,"resolved":[0]}',
    '{"seq":3,"resolved":[17]}',
    '{"seq":3,"resolved":"1"}',
  ]) {
    expect(kept_parse(raw)).toEqual({ seq: 0, resolved: [] })
  }
})

test('a place on another board has no pin here, and the others keep their numbers', () => {
  const [here, there] = ['0123456789abcdef', 'fedcba9876543210']
  const text = `[One](board:${there} shape:a), [two](shape:b) and [three](board:${here} shape:c).`
  const { notes } = marks_read([], [said(1, text)], [], [], here)
  expect(notes.map(({ n, ids }) => ({ n, ids }))).toEqual([
    { n: 2, ids: ['shape:b'] },
    { n: 3, ids: ['shape:c'] },
  ])
})
