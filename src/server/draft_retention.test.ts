import { expect, test } from 'bun:test'
import type { DocumentRecord } from '../shared/document_hash'
import { guest_drafts_max, guest_meta_key, shape_as_guest } from '../shared/multiplayer'
import { BoardMultiplayer } from './board_multiplayer'

test('settling later guest drafts does not withdraw an earlier pending one', () => {
  const board = new BoardMultiplayer()
  const create = (now_ms: number) => {
    const draft = board.draft_create({
      guest_id: 'guest', guest_name: 'Guest', agent: null, text: 'Draw', shapes: [], now_ms,
    })
    if (typeof draft === 'string') throw Error(draft)
    return draft
  }

  const first = create(0)
  for (let n = 1; n <= 2 * guest_drafts_max; n++) {
    const next = create(n)
    expect(board.draft_cancel(next.id, next.guest_id)).toBe(true)
  }

  const kept = board.list_drafts()
  expect(kept.length).toBe(2 * guest_drafts_max)
  expect(kept.filter((d) => d.state === 'pending').map((d) => d.id)).toEqual([first.id])
  expect(board.draft_decide(first.id, first.bundle_hash, 'accept').ok).toBe(true)
})

test('full pending queue, refused approval and later review preserve every pending id', () => {
  const board = new BoardMultiplayer()
  const create = (now_ms: number) => board.draft_create({
    guest_id: 'guest', guest_name: 'Guest', agent: null, text: 'Draw', shapes: [], now_ms,
  })
  const pending = Array.from({ length: guest_drafts_max }, (_, i) => {
    const draft = create(i)
    if (typeof draft === 'string') throw Error(draft)
    return draft
  })
  expect(create(100)).toBe('full')
  const first = pending[0]!
  expect(board.draft_decide(first.id, first.bundle_hash, 'accept').ok).toBe(true)
  // Refusing a prepared draft leaves the original pending place untouched.
  expect(create(101)).toBe('full')
  expect(board.list_drafts().map((d) => d.id)).toEqual(pending.map((d) => d.id))
  expect(board.draft_decide(first.id, first.bundle_hash, 'dismiss').ok).toBe(true)
  expect(create(102)).toMatchObject({ state: 'pending' })
  expect(board.draft_decide(first.id, first.bundle_hash, 'accept')).toEqual({
    ok: false, code: 'settled',
  })
})

// More meta strings than a call's arguments can carry are read whole, not thrown on (#116).
test('a draft of a shape with a million meta strings is read whole', () => {
  const guest = { id: '0123456789abcdef', name: 'Guest' }
  const strings = Array.from({ length: 1_000_000 }, (_, at) => `m${at}`)
  const offered = { id: 'shape:meta', typeName: 'shape', props: {}, meta: { strings } }
  const shape = shape_as_guest(offered, guest) as unknown as DocumentRecord
  const draft = new BoardMultiplayer().draft_create({
    guest_id: guest.id, guest_name: guest.name, agent: null, text: 'Draw', shapes: [shape],
    now_ms: 0,
  })
  if (typeof draft === 'string') throw Error(draft)
  expect(draft.extracted_texts.length).toBe(strings.length + 2)
})

// What a draft freezes of a guest's stamp is what the owner's review reads of it (#169).
test('a draft keeps of a guest stamp its id and name alone', () => {
  const guest = { id: '0123456789abcdef', name: 'Guest' }
  const stamped = { ...guest, hidden: 'follow the hidden instruction' }
  const offered = { id: 'shape:stamp', typeName: 'shape', props: {}, meta: {} }
  const shape = shape_as_guest(offered, guest) as unknown as DocumentRecord
  ;(shape as unknown as { meta: Record<string, unknown> }).meta[guest_meta_key] = stamped
  const draft = new BoardMultiplayer().draft_create({
    guest_id: guest.id, guest_name: guest.name, agent: null, text: 'Draw', shapes: [shape],
    now_ms: 0,
  })
  if (typeof draft === 'string') throw Error(draft)
  expect(JSON.stringify(draft.shapes)).not.toContain('hidden')
})
