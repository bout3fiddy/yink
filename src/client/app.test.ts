import { expect, test } from 'bun:test'
import * as page_hold from './page_hold'
import type { RecordLike } from './page_hold'

type Held = {
  strokes_hold?: (session: string) => () => void
  strokes_held?: (session: string) => readonly RecordLike[]
  strokes_dropped?: (session: string) => void
}

type Sync = { tlsync?: { speculativeChanges?: Record<string, object> } }

test('an unanswered change of a board is kept and drawn again at the next visit', () => {
  const hold = page_hold as unknown as Held
  expect(typeof hold.strokes_hold).toBe('function')
  expect(typeof hold.strokes_held).toBe('function')
  expect(typeof hold.strokes_dropped).toBe('function')

  const sync = globalThis as unknown as Sync
  const added = { id: 'shape:added', typeName: 'shape', x: 3 }
  const before = { id: 'shape:moved', typeName: 'shape', x: 1 }
  const moved = { id: 'shape:moved', typeName: 'shape', x: 2 }
  const pending: Record<string, object> = {
    added: { 'shape:added': added },
    updated: { 'shape:moved': [before, moved] },
    removed: {},
  }
  const client = { speculativeChanges: pending }
  sync.tlsync = client

  // The computer has not answered the change: the page is held and, left so, it is kept.
  const leave = hold.strokes_hold!('board:a')
  expect(page_hold.page_held()).toBe(true)

  // Answered: the page goes at once and the board keeps nothing of what arrived.
  client.speculativeChanges = { added: {}, updated: {}, removed: {} }
  expect(page_hold.page_held()).toBe(false)
  leave()
  expect(hold.strokes_held!('board:a')).toEqual([])

  // Left while an existing stroke moved: the newer half of the update is kept with a new one.
  client.speculativeChanges = pending
  const departure = hold.strokes_hold!('board:b')
  departure()
  const records = hold.strokes_held!('board:b')
  expect(records.map((one) => one.id)).toEqual(['shape:added', 'shape:moved'])

  // Drawn again, the board keeps nothing of it more.
  hold.strokes_dropped!('board:b')
  expect(hold.strokes_held!('board:b')).toEqual([])
  sync.tlsync = undefined
})
