import { expect, test } from 'bun:test'
import type { BoardEvent } from '../shared/whiteboard'
import { AsksAway } from './asks_away'

const [home, away, third] = ['000000000000000a', '000000000000000b', '000000000000000c']

const asked = (n: number, board: string | undefined, state: BoardEvent['state'] = 'queued') =>
  ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    state,
    created_at_ms: n,
    asked: { by: { id: 'm-1', label: 'A' }, to: { id: 'm-2', label: 'B' }, hops: 1, board },
  }) as BoardEvent

test('a board is told only when what its agents asked elsewhere changes', () => {
  const asks = new AsksAway()
  expect(asks.note(away!, [asked(1, undefined)])).toEqual([])
  expect(asks.note(away!, [asked(1, undefined), asked(2, home)])).toEqual([home!])
  expect(asks.note(away!, [asked(2, home), asked(3, undefined)])).toEqual([])
  expect(asks.note(away!, [asked(2, home, 'updated'), asked(4, third)])).toEqual([home!, third!])

  // Let go by the journal it was in, it is gone here.
  expect(asks.note(away!, [])).toEqual([home!, third!])
  expect(asks.of(home!, () => true)).toEqual([])
})

test('questions on several boards are read oldest first, without boards that are gone', () => {
  const asks = new AsksAway()
  asks.note(third!, [asked(5, home)])
  asks.note(away!, [asked(2, home), asked(9, home)])
  const read = (listed: (board: string) => boolean) =>
    asks.of(home!, listed).map(({ board, event }) => [board, event.created_at_ms])
  expect(read(() => true)).toEqual([[away, 2], [third, 5], [away, 9]])
  expect(read((board) => board !== away)).toEqual([[third, 5]])
  expect(read(() => true)).toEqual([[third, 5]])
})
