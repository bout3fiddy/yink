import { expect, test } from 'bun:test'
import { guest_drafts_max } from '../shared/multiplayer'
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
