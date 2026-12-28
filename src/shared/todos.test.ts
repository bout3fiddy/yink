import { expect, test } from 'bun:test'
import {
  days_left_label,
  due_label,
  due_tone,
  todo_note_clean,
  todo_skip_mute_ms,
  todo_suggest_ttl_ms,
  todo_title_clean,
  todos_add,
  todos_board_mute,
  todos_delete,
  todos_empty,
  todos_keep,
  todos_prune_board,
  todos_prune_expired,
  todos_skip,
  todos_sort_open,
  todos_state_valid,
  todos_suggest,
  todos_update,
} from './todos'

const t0 = Date.UTC(2026, 11, 11, 12, 0, 0)
const b1 = '1111111111111111'
const b2 = '2222222222222222'
const b3 = '3333333333333333'
const b4 = '4444444444444444'
const p1 = 'aaaaaaaaaaaaaaaa'
const id = (group: number, n: number) =>
  `0000000${group}-0000-0000-0000-00000000000${n}`
const ev = (n: number) => `aaaaaaaa-0000-0000-0000-00000000000${n}`

test('anti-flood gate 2a & 2b: enforces 1 per turn and 2 per board with replace', () => {
  let state = todos_empty()
  const s1 = todos_suggest(
    state,
    { id: id(1, 1), title: 'First', board: b1, project: p1, who: 'Sage', event: ev(1) },
    t0,
  )
  expect(s1.ok).toBe(true)
  state = s1.ok ? s1.state : state

  const dup = todos_suggest(
    state,
    { id: id(1, 2), title: 'Same turn', board: b1, project: p1, who: 'Sage', event: ev(1) },
    t0,
  )
  expect(dup.ok).toBe(false)
  if (!dup.ok) expect(dup.code).toBe('turn_limit')

  const s2 = todos_suggest(
    state,
    { id: id(1, 3), title: 'Second', board: b1, project: p1, who: 'Sage', event: ev(2) },
    t0,
  )
  expect(s2.ok).toBe(true)
  state = s2.ok ? s2.state : state

  const full = todos_suggest(
    state,
    { id: id(1, 4), title: 'Third', board: b1, project: p1, who: 'Sage', event: ev(3) },
    t0,
  )
  expect(full.ok).toBe(false)
  if (!full.ok) {
    expect(full.code).toBe('board_slots_full')
    expect(full.existing?.length).toBe(2)
  }

  const swapped = todos_suggest(
    state,
    {
      id: id(1, 4),
      title: 'Swapped in',
      board: b1,
      project: p1,
      who: 'Sage',
      event: ev(3),
      replace: id(1, 1),
    },
    t0,
  )
  expect(swapped.ok).toBe(true)
  expect(todos_state_valid(swapped.ok ? swapped.state : state)).toBe(true)
})

test('anti-flood gate 2c: enforces 6 pending suggestions across Home', () => {
  let state = todos_empty()
  for (const [idx, b] of [
    [1, b1],
    [2, b1],
    [3, b2],
    [4, b2],
    [5, b3],
    [6, b3],
  ] as const) {
    const r = todos_suggest(
      state,
      { id: id(1, idx), title: `Item ${idx}`, board: b, who: 'Flint' },
      t0,
    )
    expect(r.ok).toBe(true)
    if (r.ok) state = r.state
  }
  const full = todos_suggest(
    state,
    { id: id(1, 9), title: 'Seventh', board: b4, who: 'Wren' },
    t0,
  )
  expect(full.ok).toBe(false)
  if (!full.ok) expect(full.code).toBe('home_slots_full')
  expect(todos_state_valid(state)).toBe(true)
})

test('anti-flood gate 3 & 4: dedupe by key, 30-day cool-off on skip, and 7-day auto-clear', () => {
  let state = todos_empty()
  const base = { board: b1, project: p1, who: 'Flint', key: 'flag:follow' }
  const r1 = todos_suggest(state, { id: id(2, 1), title: 'Check follow flag', ...base }, t0)
  expect(r1.ok).toBe(true)
  state = r1.ok ? r1.state : state

  const r2 = todos_suggest(
    state,
    { id: id(2, 2), title: 'Decide on the follow flag', due_date: '2026-12-12', ...base },
    t0 + 1000,
  )
  expect(r2.ok).toBe(true)
  if (r2.ok) {
    expect(r2.deduped).toBe(true)
    expect(r2.state.items.length).toBe(1)
    expect(r2.state.items[0]!.title).toBe('Decide on the follow flag')
    state = r2.state
  }

  const skipped = todos_skip(state, id(2, 1), t0 + 2000)
  expect(skipped.ok).toBe(true)
  state = skipped.ok ? skipped.state : state
  expect(state.items.length).toBe(0)

  const blocked = todos_suggest(state, { id: id(2, 3), title: 'Nag again', ...base }, t0 + 3000)
  expect(blocked.ok).toBe(false)
  if (!blocked.ok) expect(blocked.code).toBe('previously_skipped')

  const after_ms = t0 + todo_skip_mute_ms + 5000
  const after = todos_suggest(state, { id: id(2, 4), title: 'Flag again', ...base }, after_ms)
  expect(after.ok).toBe(true)
  state = after.ok ? after.state : state
  const pruned = todos_prune_expired(state, after_ms + todo_suggest_ttl_ms + 1)
  expect(pruned.changed).toBe(true)
  expect(pruned.state.items.length).toBe(0)
})

test('anti-flood gate 5: 3 skips in a row offers mute, and muting blocks board', () => {
  let state = todos_empty()
  let last_offer = false
  for (let i = 1; i <= 3; i++) {
    const item_id = id(3, i)
    const added = todos_suggest(
      state,
      { id: item_id, title: `Idea ${i}`, board: b1, who: 'Wren' },
      t0 + i,
    )
    expect(added.ok).toBe(true)
    if (added.ok) state = added.state
    const skipped = todos_skip(state, item_id, t0 + i + 10)
    expect(skipped.ok).toBe(true)
    if (skipped.ok) {
      state = skipped.state
      last_offer = skipped.offer_mute === true
    }
  }
  expect(last_offer).toBe(true)

  const muted = todos_board_mute(state, b1, true, t0 + 100)
  state = muted.state
  const refused = todos_suggest(
    state,
    { id: id(3, 9), title: 'Muted idea', board: b1, who: 'Wren' },
    t0 + 200,
  )
  expect(refused.ok).toBe(false)
  if (!refused.ok) expect(refused.code).toBe('board_muted')
})

test('suggesting an already-open topic key dedupes without rewriting the open item', () => {
  let state = todos_empty()
  const added = todos_add(
    state,
    {
      id: id(4, 9),
      title: 'Person task',
      note: 'person note',
      due_date: '2026-12-20',
      key: 'flag:follow',
      project: p1,
    },
    t0,
  )
  expect(added.ok).toBe(true)
  if (added.ok) state = added.state

  const suggested = todos_suggest(
    state,
    {
      id: id(4, 8),
      title: 'Agent rewrite',
      note: 'agent note',
      due_date: '2026-12-30',
      key: 'flag:follow',
      board: b1,
      project: p1,
      who: 'Flint',
    },
    t0 + 100,
  )
  expect(suggested.ok).toBe(true)
  if (suggested.ok) {
    expect(suggested.deduped).toBe(true)
    expect(suggested.changed).toBe(false)
    expect(suggested.state).toBe(state)
    expect(suggested.state.items).toHaveLength(1)
    expect(suggested.item).toMatchObject({
      id: id(4, 9),
      status: 'open',
      title: 'Person task',
      note: 'person note',
      due_date: '2026-12-20',
      updated_at_ms: t0,
    })
  }
})

test('keep, add, update, delete, sorting, and due labels', () => {
  let state = todos_empty()
  const s = todos_suggest(
    state,
    { id: id(4, 1), title: 'Follow flag', board: b1, who: 'Flint', due_date: '2026-12-12' },
    t0,
  )
  if (s.ok) state = s.state

  const kept = todos_keep(state, id(4, 1), t0 + 10)
  expect(kept.ok).toBe(true)
  if (kept.ok) {
    expect(kept.item?.status).toBe('open')
    expect(kept.item?.expires_at_ms).toBeNull()
    state = kept.state
  }

  const personal = todos_add(
    state,
    { id: id(4, 2), title: 'Buy cake', due_date: '2026-12-10' },
    t0 + 20,
  )
  if (personal.ok) state = personal.state

  const undated = todos_add(state, { id: id(4, 3), title: 'Someday' }, t0 + 30)
  if (undated.ok) state = undated.state

  const sorted = todos_sort_open(state.items)
  expect(sorted.map((one) => one.title)).toEqual(['Buy cake', 'Follow flag', 'Someday'])

  const done = todos_update(state, { id: id(4, 2), status: 'done' }, t0 + 40)
  expect(done.ok).toBe(true)
  if (done.ok) {
    expect(done.item?.status).toBe('done')
    expect(done.item?.done_at_ms).toBe(t0 + 40)
    state = done.state
  }

  const deleted = todos_delete(state, id(4, 3), t0 + 50)
  expect(deleted.ok).toBe(true)
  if (deleted.ok) expect(deleted.state.items.length).toBe(2)

  expect(due_label('2026-12-10', '2026-12-11')).toBe('Yesterday')
  expect(due_label('2026-12-11', '2026-12-11')).toBe('Today')
  expect(due_label('2026-12-12', '2026-12-11')).toBe('Tomorrow')
  expect(due_label('2026-12-18', '2026-12-11')).toBe('18 Dec')
  expect(due_tone('2026-12-10', '2026-12-11')).toBe('overdue')
  expect(due_tone('2026-12-12', '2026-12-11')).toBe('soon')
  expect(due_tone('2026-12-18', '2026-12-11')).toBe('later')
  expect(days_left_label(t0 + 5 * 24 * 60 * 60_000, t0)).toBe('5 days left')
})

test('to-do titles and notes reject bidi, tag, control, and lone surrogate marks', () => {
  for (const bad of [
    'Pay alice (not bob\u202e)',
    'Isolate\u2066text',
    'Mark\u200fend',
    'Tag\u{e0041}hidden',
    'Escape\x1b[31m',
    'Null\x00byte',
    'Lone\ud800surrogate',
  ]) {
    expect(todo_title_clean(bad)).toBeNull()
    expect(todo_note_clean(bad)).toBeNull()
  }
  expect(todo_title_clean('Buy\r\nmilk\tnow 👨‍👩‍👧‍👦')).toBe('Buy milk now 👨‍👩‍👧‍👦')
  expect(todo_note_clean('Line 1\r\nLine 2 👨‍👩‍👧‍👦')).toBe('Line 1\nLine 2 👨‍👩‍👧‍👦')
  for (const blank of [
    '\u200b\u200c\u200d',
    ' \ufeff ',
    '\u2060',
    '\u00ad',
    '\u3164',
    '\u2800',
    '\ufffc',
    '\u0301',
    '\ue000',
    '\u{13441}',
    '\u{13442}',
    '\u{1d159}',
  ]) {
    expect(todo_title_clean(blank)).toBeNull()
  }
})

test('one turn cannot suggest again after keep, skip, or expiry; damaged state fails', () => {
  let state = todos_empty()
  const s1 = todos_suggest(
    state,
    { id: id(5, 1), title: 'Kept idea', board: b1, project: p1, who: 'Flint', event: ev(1) },
    t0,
  )
  expect(s1.ok).toBe(true)
  state = s1.ok ? s1.state : state
  const kept = todos_keep(state, id(5, 1), t0 + 10)
  expect(kept.ok).toBe(true)
  state = kept.ok ? kept.state : state
  const after_keep = todos_suggest(
    state,
    { id: id(5, 2), title: 'Second from turn', board: b1, project: p1, who: 'Flint', event: ev(1) },
    t0 + 20,
  )
  expect(after_keep.ok).toBe(false)
  if (!after_keep.ok) expect(after_keep.code).toBe('turn_limit')

  const s2 = todos_suggest(
    state,
    { id: id(5, 3), title: 'Skipped idea', board: b1, project: p1, who: 'Flint', event: ev(2) },
    t0 + 30,
  )
  expect(s2.ok).toBe(true)
  state = s2.ok ? s2.state : state
  const skipped = todos_skip(state, id(5, 3), t0 + 40)
  expect(skipped.ok).toBe(true)
  state = skipped.ok ? skipped.state : state
  const after_skip = todos_suggest(
    state,
    { id: id(5, 4), title: 'Retry skipped', board: b1, project: p1, who: 'Flint', event: ev(2) },
    t0 + 50,
  )
  expect(after_skip.ok).toBe(false)
  if (!after_skip.ok) expect(after_skip.code).toBe('turn_limit')

  const s3 = todos_suggest(
    state,
    { id: id(5, 5), title: 'Expiring', board: b1, project: p1, who: 'Flint', event: ev(3) },
    t0 + 60,
  )
  expect(s3.ok).toBe(true)
  state = s3.ok ? s3.state : state
  const after_expire = todos_suggest(
    state,
    { id: id(5, 6), title: 'After expiry', board: b1, project: p1, who: 'Flint', event: ev(3) },
    t0 + todo_suggest_ttl_ms + 100,
  )
  expect(after_expire.ok).toBe(false)
  if (!after_expire.ok) expect(after_expire.code).toBe('turn_limit')

  const pruned = todos_prune_board(state, b1)
  expect(pruned.changed).toBe(true)
  expect(pruned.state.suggested_events).toEqual([])
  expect(todos_state_valid({ ...todos_empty(), suggested_events: ['no-colon'] })).toBe(false)
  expect(todos_state_valid({ ...todos_empty(), suggested_events: [`${b1}:${ev(1)}:extra`] })).toBe(
    false,
  )
  expect(todos_state_valid({ ...todos_empty(), suggested_events: 'not-array' })).toBe(false)
})

test('one turn adds at most two direct to-dos across completion and deletion', () => {
  let state = todos_empty()
  const base = { board: b1, project: p1, who: 'Flint', event: ev(1) }
  const a1 = todos_add(state, { id: id(6, 1), title: 'First asked', ...base }, t0)
  expect(a1.ok).toBe(true)
  state = a1.ok ? a1.state : state

  // A direct add in the turn does not consume the turn's separate suggestion slot.
  const s1 = todos_suggest(state, { id: id(6, 9), title: 'Turn idea', ...base }, t0 + 5)
  expect(s1.ok).toBe(true)
  state = s1.ok ? s1.state : state
  const kept = todos_keep(state, id(6, 9), t0 + 6)
  expect(kept.ok).toBe(true)
  state = kept.ok ? kept.state : state

  const a2 = todos_add(state, { id: id(6, 2), title: 'Second asked', ...base }, t0 + 10)
  expect(a2.ok).toBe(true)
  state = a2.ok ? a2.state : state

  const done = todos_update(state, { id: id(6, 1), status: 'done' }, t0 + 20)
  expect(done.ok).toBe(true)
  state = done.ok ? done.state : state
  const after_done = todos_add(state, { id: id(6, 3), title: 'After done', ...base }, t0 + 30)
  expect(after_done.ok).toBe(false)
  if (!after_done.ok) expect(after_done.code).toBe('turn_limit')

  const deleted = todos_delete(state, id(6, 2), t0 + 40)
  expect(deleted.ok).toBe(true)
  state = deleted.ok ? deleted.state : state
  const after_del = todos_add(state, { id: id(6, 4), title: 'After delete', ...base }, t0 + 50)
  expect(after_del.ok).toBe(false)
  if (!after_del.ok) expect(after_del.code).toBe('turn_limit')

  const { added_events: _legacy, ...without_added } = state
  const legacy_del = todos_delete(without_added, id(6, 1), t0 + 55)
  expect(legacy_del.ok).toBe(true)
  const after_legacy = todos_add(
    legacy_del.ok ? legacy_del.state : without_added,
    { id: id(6, 5), title: 'Legacy retry', ...base },
    t0 + 60,
  )
  expect(after_legacy.ok).toBe(false)
  if (!after_legacy.ok) expect(after_legacy.code).toBe('turn_limit')

  const pruned = todos_prune_board(state, b1)
  expect(pruned.changed).toBe(true)
  expect(pruned.state.added_events).toEqual({})
  expect(todos_state_valid({ ...todos_empty(), added_events: { 'no-colon': 1 } })).toBe(false)
  expect(todos_state_valid({ ...todos_empty(), added_events: { [`${b1}:${ev(1)}`]: 0 } })).toBe(
    false,
  )
  expect(todos_state_valid({ ...todos_empty(), added_events: [] as never })).toBe(false)
})

test('a used turn cannot suggest again by reusing a topic key', () => {
  let state = todos_empty()
  const base = { board: b1, project: p1, who: 'Flint', key: 'topic:one' }
  const s1 = todos_suggest(state, { id: id(7, 1), title: 'First', event: ev(1), ...base }, t0)
  expect(s1.ok).toBe(true)
  state = s1.ok ? s1.state : state

  const same_pending = todos_suggest(
    state,
    { id: id(7, 2), title: 'Refine same turn', event: ev(1), ...base },
    t0 + 5,
  )
  expect(same_pending.ok).toBe(false)
  if (!same_pending.ok) expect(same_pending.code).toBe('turn_limit')

  // A new turn can still refine the pending topic, and doing so uses that turn's slot.
  const refined = todos_suggest(
    state,
    { id: id(7, 3), title: 'Refined next turn', event: ev(2), ...base },
    t0 + 10,
  )
  expect(refined.ok).toBe(true)
  state = refined.ok ? refined.state : state
  const extra_ev2 = todos_suggest(
    state,
    { id: id(7, 4), title: 'Extra in ev2', board: b1, project: p1, who: 'Flint', event: ev(2) },
    t0 + 15,
  )
  expect(extra_ev2.ok).toBe(false)
  if (!extra_ev2.ok) expect(extra_ev2.code).toBe('turn_limit')

  const kept = todos_keep(state, id(7, 1), t0 + 20)
  expect(kept.ok).toBe(true)
  state = kept.ok ? kept.state : state

  const after_keep_same_key = todos_suggest(
    state,
    { id: id(7, 5), title: 'Repeat after keep', event: ev(1), ...base },
    t0 + 30,
  )
  expect(after_keep_same_key.ok).toBe(false)
  if (!after_keep_same_key.ok) expect(after_keep_same_key.code).toBe('turn_limit')
})

test('a legacy suggestion keeps its spent turn through replacement and update', () => {
  const put = (
    state: ReturnType<typeof todos_empty>,
    n: number,
    title: string,
    event: string,
    key: string,
    now_ms: number,
    replace?: string,
  ) =>
    todos_suggest(
      state,
      { id: id(8, n), title, board: b1, project: p1, who: 'Flint', event, key, replace },
      now_ms,
    )
  const seed_legacy = (count: number) => {
    let state = todos_empty()
    for (let n = 1; n <= count; n++) {
      const result = put(state, n, `Legacy ${n}`, ev(n), `legacy:${n}`, t0 + n)
      expect(result.ok).toBe(true)
      if (!result.ok) return null
      state = result.state
    }
    const { suggested_events: _legacy, ...legacy } = state
    return legacy
  }

  const one = seed_legacy(1)
  expect(one).not.toBeNull()
  if (one === null) return
  const replaced = put(one, 3, 'Replacement', ev(3), 'legacy:three', t0 + 10, id(8, 1))
  expect(replaced.ok).toBe(true)
  if (!replaced.ok) return
  const replay = put(replaced.state, 4, 'Replay replaced', ev(1), 'legacy:three', t0 + 11)
  expect(replay).toMatchObject({ ok: false, code: 'turn_limit' })

  const two = seed_legacy(2)
  expect(two).not.toBeNull()
  if (two === null) return
  const updated = todos_update(two, { id: id(8, 1), status: 'done' }, t0 + 20)
  expect(updated.ok).toBe(true)
  if (!updated.ok) return
  expect(updated.state.suggested_events).toContain(`${b1}:${ev(2)}`)
  const swapped = put(updated.state, 5, 'Swapped', ev(4), 'legacy:five', t0 + 21, id(8, 2))
  expect(swapped.ok).toBe(true)
  if (!swapped.ok) return
  const replay_second = put(swapped.state, 6, 'Replay second', ev(2), 'legacy:five', t0 + 22)
  expect(replay_second).toMatchObject({ ok: false, code: 'turn_limit' })
})

test('a keyed re-add with identical content reports no change', () => {
  const base = { key: 'flag:follow', project: p1, due_date: '2026-12-20' }
  const first = todos_add(
    todos_empty(),
    { id: id(9, 1), title: 'Follow flag', note: 'Check it daily', ...base },
    t0,
  )
  expect(first.ok).toBe(true)
  if (!first.ok) return

  const again = todos_add(
    first.state,
    { id: id(9, 2), title: 'Follow flag', ...base },
    t0 + 1000,
  )
  expect(again.ok).toBe(true)
  if (!again.ok) return
  expect(again.changed).toBe(false)
  expect(again.deduped).toBe(true)
  expect(again.item?.updated_at_ms).toBe(t0)
  expect(again.state).toBe(first.state)
  expect(again.state.version).toBe(first.state.version)
  expect(again.state.items).toHaveLength(1)

  const moved = todos_add(
    first.state,
    { id: id(9, 3), title: 'Follow the flag daily', ...base },
    t0 + 2000,
  )
  expect(moved.ok).toBe(true)
  if (!moved.ok) return
  expect(moved.changed).toBe(true)
  expect(moved.deduped).toBe(true)
  expect(moved.item?.updated_at_ms).toBe(t0 + 2000)
  expect(moved.state.version).toBe(first.state.version + 1)
  expect(moved.state.items[0]?.note).toBe('Check it daily')
})

test('an agent keyed add leaves the person accepted open to-do unchanged', () => {
  const added = todos_add(
    todos_empty(),
    {
      id: id(10, 1),
      title: 'Person task',
      note: 'person note',
      due_date: '2026-12-20',
      key: 'flag:follow',
      project: p1,
    },
    t0,
  )
  expect(added.ok).toBe(true)
  if (!added.ok) return
  const first = todos_add(
    added.state,
    {
      id: id(10, 2),
      title: 'First asked',
      project: p1,
      board: b1,
      who: 'Flint',
      event: ev(1),
    },
    t0 + 100,
  )
  expect(first.ok).toBe(true)
  if (!first.ok) return
  const rewrite = todos_add(
    first.state,
    {
      id: id(10, 3),
      title: 'Agent rewrite',
      note: 'agent note',
      due_date: '2026-12-30',
      key: 'flag:follow',
      project: p1,
      board: b1,
      who: 'Flint',
      event: ev(1),
    },
    t0 + 200,
  )
  expect(rewrite.ok).toBe(true)
  if (!rewrite.ok) return
  expect(rewrite.deduped).toBe(true)
  expect(rewrite.item).toMatchObject({
    id: id(10, 1),
    status: 'open',
    title: 'Person task',
    note: 'person note',
    due_date: '2026-12-20',
  })
  expect(rewrite.state.items).toHaveLength(2)
  expect(rewrite.state.added_events?.[`${b1}:${ev(1)}`]).toBe(1)
  const second = todos_add(
    rewrite.state,
    {
      id: id(10, 4),
      title: 'Second asked',
      project: p1,
      board: b1,
      who: 'Flint',
      event: ev(1),
    },
    t0 + 300,
  )
  expect(second.ok).toBe(true)
})
