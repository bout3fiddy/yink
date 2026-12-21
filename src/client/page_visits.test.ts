import { describe, expect, test } from 'bun:test'
import { board_home_chosen, board_home_open_on } from './board_home_open'
import { page_key, type PageListed } from './board_pages'
import {
  home_page_visits_read,
  home_page_visits_shown,
  page_visit_keep,
  page_visit_open,
  page_visits_listed,
  page_visits_max,
  page_visits_read,
  page_visits_shown,
} from './page_visits'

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

describe('home_page_visits', () => {
  test('keeps page names and merges cross-board visits newest first for Home', () => {
    const store = memory_storage()
    const storage = () => store
    const board_a = '7592756392000006'
    const board_b = '7592756392000007'

    page_visit_keep(board_a, 'page:1', 1000, storage, 'Home Page')
    page_visit_keep(board_a, 'page:2', 3000, storage)
    page_visit_keep(board_b, 'page:3', 2000, storage, 'Pricing page')
    page_visit_keep(board_a, 'page:1', 4000, storage)

    const visits = home_page_visits_read(
      [{ id: board_a }, { id: board_b }, { id: board_a }],
      home_page_visits_shown,
      storage,
    )
    expect(visits).toEqual([
      { board: board_a, page: 'page:1', name: 'Home Page', at_ms: 4000 },
      { board: board_b, page: 'page:3', name: 'Pricing page', at_ms: 2000 },
    ])
  })

  test('page_visit_open keeps the target page and skips board home', () => {
    const store = memory_storage()
    const chosen: string[] = []
    page_visit_open(
      session,
      'page:target',
      (id) => {
        chosen.push(id)
        board_home_chosen(id)
      },
      () => store,
    )
    expect(store.getItem(page_key(session))).toBe('page:target')
    expect(chosen).toEqual([session])
    expect(board_home_open_on()).toBeNull()
  })
})

describe('home_page_visits order', () => {
  // Clock's OrderScoped (formal/Clock.tla): cross-board visits keep their kept order across
  // backward wall-clock steps, and sequenced visits always sort ahead of legacy unsequenced rows.
  test('a backward clock change does not reorder Home cross-board visited pages', () => {
    const store = memory_storage()
    const storage = () => store
    const first = '0000000000000001'
    const last = '0000000000000002'
    const legacy = '0000000000000003'

    // Pre-upgrade visit with a high epoch timestamp and no sequence number.
    store.setItem(
      `yink-page-visits-${legacy}`,
      JSON.stringify([{ id: 'page:legacy', at_ms: 1_800_000_000_000, name: 'Legacy page' }]),
    )

    page_visit_keep(first, 'page:earlier', 7_200_000, storage, 'Earlier board page')
    page_visit_keep(last, 'page:last', 10_000, storage, 'Last board page')

    const visits = home_page_visits_read(
      [{ id: legacy }, { id: first }, { id: last }],
      home_page_visits_shown,
      storage,
    )
    expect(visits.map((visit) => visit.page)).toEqual([
      'page:last',
      'page:earlier',
      'page:legacy',
    ])

    const chosen: string[] = []
    page_visit_open(
      visits[0]!.board,
      visits[0]!.page,
      (id) => {
        chosen.push(id)
        board_home_chosen(id)
      },
      storage,
    )
    expect(store.getItem(page_key(last))).toBe('page:last')
    expect(chosen).toEqual([last])
  })

  test('damaged visit counter still orders a new visit ahead of prior sequenced visits', () => {
    const store = memory_storage()
    const storage = () => store
    const board = '0000000000000004'

    page_visit_keep(board, 'page:one', 9_000_000, storage, 'First')
    page_visit_keep(board, 'page:two', 9_000_001, storage, 'Second')
    store.setItem('yink-page-visit-order', '{corrupt')
    page_visit_keep(board, 'page:three', 1000, storage, 'Third')

    const visits = home_page_visits_read([{ id: board }], home_page_visits_shown, storage)
    expect(visits.map((visit) => visit.page)).toEqual(['page:three', 'page:two', 'page:one'])
  })
})

test('a damaged or missing counter recovers past stored sequences on other boards', () => {
  const store = memory_storage()
  const storage = () => store
  const older = '0000000000000005'
  const second = '0000000000000006'
  const third = '0000000000000007'
  const fourth = '0000000000000008'

  page_visit_keep(older, 'page:older-1', 2_000, storage, 'Older 1')
  page_visit_keep(older, 'page:older-2', 3_000, storage, 'Older 2')

  // Invalid JSON counter before a brand-new board's first visit.
  store.setItem('yink-page-visit-order', '{damaged')
  page_visit_keep(second, 'page:second', 1_000, storage, 'Second')

  // Valid JSON non-sequence counter before another board's first visit.
  store.setItem('yink-page-visit-order', 'null')
  page_visit_keep(third, 'page:third', 500, storage, 'Third')

  // Deleted counter before another board's first visit.
  store.removeItem('yink-page-visit-order')
  page_visit_keep(fourth, 'page:fourth', 100, storage, 'Fourth')

  const visits = home_page_visits_read(
    [{ id: older }, { id: second }, { id: third }, { id: fourth }],
    home_page_visits_shown,
    storage,
  )
  expect(visits.map((visit) => visit.page)).toEqual([
    'page:fourth',
    'page:third',
    'page:second',
    'page:older-2',
    'page:older-1',
  ])
})

test('a refused visit-order write keeps newest-first order on same and other boards', () => {
  const kept = new Map<string, string>()
  let order_writes = 0
  const store: Storage = {
    get length() {
      return kept.size
    },
    clear: () => kept.clear(),
    getItem: (key: string) => kept.get(key) ?? null,
    key: (index: number) => [...kept.keys()][index] ?? null,
    removeItem: (key: string) => {
      kept.delete(key)
    },
    setItem: (key: string, value: string) => {
      if (key === 'yink-page-visit-order') {
        order_writes += 1
        if (order_writes === 3) throw new Error('The quota has been exceeded.')
      }
      kept.set(key, value)
    },
  }
  const storage = () => store
  const first = '0000000000000009'
  const second = '000000000000000a'

  page_visit_keep(first, 'page:first', 1000, storage, 'First')
  page_visit_keep(first, 'page:second', 2000, storage, 'Second')
  page_visit_keep(first, 'page:third', 3000, storage, 'Third')
  page_visit_keep(second, 'page:fourth', 1500, storage, 'Fourth')
  page_visit_keep(first, 'page:fifth', 1200, storage, 'Fifth')

  const visits = home_page_visits_read(
    [{ id: first }, { id: second }],
    home_page_visits_shown,
    storage,
  )
  expect(visits.map((visit) => visit.page)).toEqual([
    'page:fifth',
    'page:fourth',
    'page:third',
    'page:second',
    'page:first',
  ])
})

test('stored visits at MAX_SAFE_INTEGER - 1 and MAX_SAFE_INTEGER stay behind newer visits', () => {
  const store = memory_storage()
  const storage = () => store
  const older = '000000000000000b'
  const newer = '000000000000000c'
  const newest = '000000000000000d'

  store.setItem(
    `yink-page-visits-${older}`,
    JSON.stringify([{
      id: 'page:older',
      at_ms: 7_200_000,
      name: 'Older at limit',
      seq: Number.MAX_SAFE_INTEGER - 1,
    }]),
  )

  // First cross-board visit recovers past MAX_SAFE_INTEGER - 1 to MAX_SAFE_INTEGER.
  page_visit_keep(newer, 'page:newer', 1_000, storage, 'Newer')
  expect(
    home_page_visits_read([{ id: older }, { id: newer }], home_page_visits_shown, storage)
      .map((visit) => visit.page),
  ).toEqual(['page:newer', 'page:older'])

  // A further visit past MAX_SAFE_INTEGER compacts ranks without losing relative order.
  page_visit_keep(newest, 'page:newest', 500, storage, 'Newest')
  page_visit_keep(older, 'page:same-board', 400, storage, 'Same board')
  expect(
    home_page_visits_read(
      [{ id: older }, { id: newer }, { id: newest }],
      home_page_visits_shown,
      storage,
    ).map((visit) => visit.page),
  ).toEqual(['page:same-board', 'page:newest', 'page:newer', 'page:older'])
})

test('compaction preserves equal sequence ranks across boards and backward clocks', () => {
  const store = memory_storage()
  const storage = () => store
  const current = '000000000000000c'
  const other = '000000000000000b'
  const lower = '000000000000000e'

  // Equal top sequences across two boards keep their visit-time tie-break, and equal lower
  // sequences stay behind them while keeping their own tie-break.
  store.setItem(
    `yink-page-visits-${other}`,
    JSON.stringify([
      { id: 'page:top-older', at_ms: 1_000, name: 'Top older', seq: Number.MAX_SAFE_INTEGER },
      { id: 'page:mid-newer', at_ms: 900, name: 'Mid newer', seq: 10 },
    ]),
  )
  store.setItem(
    `yink-page-visits-${current}`,
    JSON.stringify([
      { id: 'page:top-newer', at_ms: 2_000, name: 'Top newer', seq: Number.MAX_SAFE_INTEGER },
      { id: 'page:mid-older', at_ms: 800, name: 'Mid older', seq: 10 },
    ]),
  )
  store.setItem(
    `yink-page-visits-${lower}`,
    JSON.stringify([
      { id: 'page:bottom', at_ms: 9_000, name: 'Bottom', seq: 5 },
    ]),
  )

  page_visit_keep(current, 'page:new', 3_000, storage, 'New')

  const visits = home_page_visits_read(
    [{ id: other }, { id: current }, { id: lower }],
    home_page_visits_shown,
    storage,
  )
  expect(visits.map((visit) => visit.page)).toEqual([
    'page:new',
    'page:top-newer',
    'page:top-older',
    'page:mid-newer',
    'page:mid-older',
    'page:bottom',
  ])

  // Equal sequences on the same board keep stored newest-first order even when the wall clock
  // stepped backward between them.
  const same_store = memory_storage()
  const same_storage = () => same_store
  same_store.setItem(
    `yink-page-visits-${current}`,
    JSON.stringify([
      { id: 'page:later', at_ms: 1_000, name: 'Later', seq: Number.MAX_SAFE_INTEGER },
      { id: 'page:earlier', at_ms: 5_000, name: 'Earlier', seq: Number.MAX_SAFE_INTEGER },
    ]),
  )
  page_visit_keep(current, 'page:fresh', 500, same_storage, 'Fresh')
  expect(
    home_page_visits_read([{ id: current }], home_page_visits_shown, same_storage).map(
      (visit) => visit.page,
    ),
  ).toEqual(['page:fresh', 'page:later', 'page:earlier'])
})

test('a failed peer compaction rewrite keeps new visits ahead across backward clocks', () => {
  const peer_ok = '000000000000000a'
  const older = '000000000000000b'
  const current = '000000000000000c'
  const older_key = `yink-page-visits-${older}`
  const values = new Map<string, string>([
    [
      `yink-page-visits-${peer_ok}`,
      JSON.stringify([
        { id: 'page:peer-newer', at_ms: 8_000_000, name: 'Peer', seq: Number.MAX_SAFE_INTEGER },
      ]),
    ],
    [
      older_key,
      JSON.stringify([
        { id: 'page:older', at_ms: 7_200_000, name: 'Older', seq: Number.MAX_SAFE_INTEGER },
      ]),
    ],
    [
      `yink-page-visits-${current}`,
      JSON.stringify([
        { id: 'page:mid', at_ms: 5_000_000, name: 'Mid', seq: Number.MAX_SAFE_INTEGER - 10 },
      ]),
    ],
  ])
  const store: Storage = {
    get length() {
      return values.size
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key)
    },
    setItem: (key, value) => {
      if (key === older_key) throw new Error('transient storage write failure')
      values.set(key, value)
    },
  }
  const storage = () => store

  // Two consecutive visits under a backward clock while the peer key refuses compaction.
  page_visit_keep(current, 'page:first-new', 1_000, storage, 'First new')
  page_visit_keep(current, 'page:second-new', 500, storage, 'Second new')

  expect(
    home_page_visits_read(
      [{ id: peer_ok }, { id: older }, { id: current }],
      home_page_visits_shown,
      storage,
    ).map((visit) => visit.page),
  ).toEqual(['page:second-new', 'page:first-new', 'page:peer-newer', 'page:older', 'page:mid'])
})
