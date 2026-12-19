import { describe, expect, test } from 'bun:test'
import {
  page_visit_keep,
  page_visits_listed,
  page_visits_max,
  page_visits_read,
  page_visits_shown,
} from './page_visits'
import type { PageListed } from './board_pages'

function memory_storage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key)
    },
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
  }
}

const session = '7592756392000006'
const listed = (ids: string[]): PageListed[] =>
  ids.map((id, index) => ({ id, name: `Page ${index + 1}`, number: index + 1, started_ms: null }))

describe('page_visits', () => {
  test('keeps most recent visits first without duplicates and caps at page_visits_max', () => {
    const store = memory_storage()
    const storage = () => store

    for (let i = 1; i <= page_visits_max + 3; i += 1) {
      page_visit_keep(session, `page:${i}`, i * 1000, storage)
    }

    const after = page_visit_keep(session, 'page:5', 99_000, storage)
    expect(after).toHaveLength(page_visits_max)
    expect(after[0]).toEqual({ id: 'page:5', at_ms: 99_000 })
    expect(after.filter((one) => one.id === 'page:5')).toHaveLength(1)
    expect(page_visits_read(session, storage)).toEqual(after)
  })

  // Clock's OrderScoped (formal/Clock.tla): a wall clock put back reorders nothing (#191).
  test('the page visited last stays first when the clock is put back', () => {
    const store = memory_storage()
    page_visit_keep(session, 'page:old', 7_200_000, () => store)
    page_visit_keep(session, 'page:now', 10_000, () => store)
    expect(page_visits_read(session, () => store).map((one) => one.id)).toEqual([
      'page:now',
      'page:old',
    ])
  })

  test('ignores corrupt storage and unavailable storage', () => {
    const store = memory_storage()
    store.setItem(`yink-page-visits-${session}`, '{not json')
    expect(page_visits_read(session, () => store)).toEqual([])
    expect(page_visits_read(session, () => null)).toEqual([])
  })

  test('filters out deleted pages and caps shown count', () => {
    const store = memory_storage()
    const storage = () => store
    page_visit_keep(session, 'page:a', 1000, storage)
    page_visit_keep(session, 'page:b', 2000, storage)
    page_visit_keep(session, 'page:c', 3000, storage)
    page_visit_keep(session, 'page:d', 4000, storage)
    page_visit_keep(session, 'page:e', 5000, storage)
    page_visit_keep(session, 'page:gone', 6000, storage)

    const shown = page_visits_listed(
      page_visits_read(session, storage),
      listed(['page:a', 'page:b', 'page:c', 'page:d', 'page:e']),
    )
    expect(shown).toHaveLength(page_visits_shown)
    expect(shown.map((one) => one.id)).toEqual(['page:e', 'page:d', 'page:c', 'page:b'])
  })
})
