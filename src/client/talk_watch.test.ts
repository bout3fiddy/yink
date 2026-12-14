import { expect, test } from 'bun:test'
import type { Phrase, TakeView } from '../shared/take'
import { TakeWatch, watched_of } from './talk_watch'

const phrase = (n: number, state: Phrase['state'], ids: string[]): Phrase => ({
  n,
  start_ms: (n - 1) * 1000,
  end_ms: n * 1000,
  ids,
  drawn_ms: ids.map(() => [0, 1] as const),
  state,
})

const view = (phrases: Phrase[], stopped = false): TakeView => ({
  id: '0190f3a2-7c1e-7b0a-9d3e-000000000001',
  page: 'page:page',
  length_ms: phrases.length * 1000,
  stopped,
  hearing: true,
  rev: 1,
  phrases,
})

test('a watched take shows its phrases said, and the shapes of the one being said', () => {
  const said = [phrase(1, 'heard', ['shape:a']), phrase(2, 'closed', [])]
  const watched = watched_of(view([...said, phrase(3, 'open', ['shape:b', 'shape:c'])]))
  expect(watched.said.map((p) => [p.n, p.ids])).toEqual([[1, ['shape:a']], [2, []]])
  expect(watched.pending).toEqual(['shape:b', 'shape:c'])

  // Between phrases nothing is being said yet, and a stopped take shows nothing at all.
  expect(watched_of(view(said))).toMatchObject({ pending: [] })
  expect(watched_of(view(said)).said).toHaveLength(2)
  expect(watched_of(view(said, true))).toEqual({ said: [], pending: [] })
  expect(watched_of(null)).toEqual({ said: [], pending: [] })
})

// A board switch must free the old HTTP connection without interrupting the new board.
// Known failure in the quick-switch benchmark. Remove .failing when the fetch is cancelled.
test.failing('stopping a recording watch cancels only its own pending request', () => {
  const fetch_before = globalThis.fetch
  const signals: (AbortSignal | null | undefined)[] = []
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    signals.push(init?.signal)
    return new Response(null, { status: 503 })
  }) as typeof fetch

  try {
    const leave = new TakeWatch('default').start()
    const close = new TakeWatch('0123456789abcdef').start()
    leave()
    const stopped = signals.map((signal) => signal?.aborted)
    close()
    expect(stopped).toEqual([true, false])
  } finally {
    globalThis.fetch = fetch_before
  }
})
