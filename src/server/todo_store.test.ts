import { expect, test } from 'bun:test'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { StorageError } from './storage'
import { TodoStore } from './todo_store'

const board = 'default'
const item = { id: '00000000-0000-0000-0000-000000000001', title: 'first', board }

test('a damaged todo file is refused and kept instead of being emptied and replaced', () => {
  const disk = new SimulatedDisk()
  const store = new TodoStore(disk)
  expect(store.suggest({ ...item, who: 'Sage', key: 'lesson' }, 10).ok).toBe(true)
  const saved = disk.read('todos.state')
  expect(saved).not.toBeNull()

  for (const damaged of [
    saved!.slice().map((byte, at) => (at === saved!.length - 1 ? byte ^ 1 : byte)),
    new Uint8Array(),
    saved!.slice(0, saved!.length - 8),
  ]) {
    disk.write_atomic('todos.state', damaged)
    const next = new TodoStore(disk)
    expect(() => next.read(10)).toThrow(StorageError)
    expect(() => next.add(item, 20)).toThrow(StorageError)
    expect(disk.read('todos.state')).toEqual(damaged)
  }
})

test('a saved title or note with a disallowed mark is repaired and kept', async () => {
  const { todo_note_clean, todo_title_clean, todos_state_valid } = await import('../shared/todos')
  const { envelope_decode, envelope_encode } = await import('./storage')
  const milk = '00000000-0000-0000-0000-000000000011'
  const roof = '00000000-0000-0000-0000-000000000012'
  const fresh = '00000000-0000-0000-0000-000000000013'
  const disk = new SimulatedDisk()
  const store = new TodoStore(disk, () => '0123456789abcdef')
  expect(store.add({ id: milk, title: 'Buy milk', board }, 10).ok).toBe(true)
  expect(store.add({ id: roof, title: 'Fix roof', board, note: 'Ask about tiles' }, 20).ok).toBe(
    true,
  )
  const saved = disk.read('todos.state')
  expect(saved).not.toBeNull()
  if (saved === null) return
  const decoded = envelope_decode(saved, 'todos')
  expect(decoded.ok).toBe(true)
  if (!decoded.ok) return
  const parsed = JSON.parse(
    new TextDecoder().decode(decoded.envelope.payload),
  ) as ReturnType<TodoStore['read']>
  const edited = {
    ...parsed,
    items: parsed.items.map((one) =>
      one.id === milk
        ? { ...one, title: 'Buy milk\u{e0067}\u{e007f}' }
        : { ...one, title: '\u200e', note: 'Ask about tiles\u200f' },
    ),
  }
  const payload = new TextEncoder().encode(JSON.stringify(edited))
  disk.write_atomic('todos.state', envelope_encode({ kind: 'todos', label: '-', payload }))
  const resumed = new TodoStore(disk, () => '0123456789abcdef')
  let loaded: ReturnType<TodoStore['read']> | null = null
  try {
    loaded = resumed.read(30)
  } catch {
    loaded = null
  }
  expect(loaded).not.toBeNull()
  if (loaded === null) return
  expect(todos_state_valid(loaded)).toBe(true)
  expect(loaded.items.map((one) => one.id).sort()).toEqual([milk, roof].sort())
  const kept_milk = loaded.items.find((one) => one.id === milk)!
  const kept_roof = loaded.items.find((one) => one.id === roof)!
  expect(kept_milk.title).toBe('Buy milk')
  expect(kept_roof.title.length).toBeGreaterThan(0)
  expect(todo_title_clean(kept_roof.title)).toBe(kept_roof.title)
  expect(kept_roof.note).toBe('Ask about tiles')
  expect(todo_note_clean(kept_roof.note)).toBe(kept_roof.note)
  expect(resumed.add({ id: fresh, title: 'Fresh task', board }, 40).ok).toBe(true)
  const restarted = new TodoStore(disk, () => 'fedcba9876543210')
  const after = restarted.read(50)
  expect(after.items.length).toBe(3)
  expect(after.items.find((one) => one.id === milk)?.title).toBe('Buy milk')
  expect(after.items.find((one) => one.id === roof)?.title).toBe(kept_roof.title)
  const current = disk.read('todos.state')
  expect(current).not.toBeNull()
  if (current === null) return
  const damaged = current.slice()
  damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1
  disk.write_atomic('todos.state', damaged)
  expect(() => new TodoStore(disk).read(60)).toThrow(StorageError)
})

test('a saved suggested to-do with an old agent name is repaired and kept', async () => {
  const { envelope_decode, envelope_encode } = await import('./storage')
  const disk = new SimulatedDisk()
  const store = new TodoStore(disk, () => '0123456789abcdef')
  expect(store.suggest({ ...item, who: 'Birch', key: 'lesson' }, 10).ok).toBe(true)
  const second = { id: '00000000-0000-0000-0000-000000000002', title: 'second', board, who: 'Sage' }
  expect(store.add(second, 15).ok).toBe(true)
  const saved = disk.read('todos.state')
  expect(saved).not.toBeNull()
  if (saved === null) return
  const decoded = envelope_decode(saved, 'todos')
  expect(decoded.ok).toBe(true)
  if (!decoded.ok) return
  const parsed = JSON.parse(
    new TextDecoder().decode(decoded.envelope.payload),
  ) as ReturnType<TodoStore['read']>
  const edited = {
    ...parsed,
    items: parsed.items.map((one) =>
      one.who === 'Birch'
        ? { ...one, who: 'Bir\u200fch' }
        : { ...one, who: 'Sage\u{e0067}\u{e007f}' },
    ),
  }
  const payload = new TextEncoder().encode(JSON.stringify(edited))
  disk.write_atomic('todos.state', envelope_encode({ kind: 'todos', label: '-', payload }))
  const resumed = new TodoStore(disk, () => '0123456789abcdef')
  let loaded: ReturnType<TodoStore['read']> | null = null
  try {
    loaded = resumed.read(20)
  } catch {
    loaded = null
  }
  expect(loaded).not.toBeNull()
  if (loaded === null) return
  expect(loaded.items.map((one) => one.title).sort()).toEqual(['first', 'second'])
  expect(loaded.items.find((one) => one.title === 'first')?.who).toBe('Birch')
  expect(loaded.items.find((one) => one.title === 'second')?.who).toBe('Sage')
  const third = { ...item, id: '00000000-0000-0000-0000-000000000003', title: 'third' }
  expect(resumed.add(third, 30).ok).toBe(true)
  const restarted = new TodoStore(disk, () => 'fedcba9876543210')
  const after = restarted.read(40)
  expect(after.items.map((one) => one.title).sort()).toEqual(['first', 'second', 'third'])
  expect(after.items.find((one) => one.title === 'first')?.who).toBe('Birch')
})

test('an epoch stamp never refuses a to-do file that fits without it', async () => {
  const { todos_empty, todos_state_bytes_max, todos_state_valid } = await import('../shared/todos')
  const { envelope_encode } = await import('./storage')
  const notes = Array.from({ length: 512 }, () => 400)
  const added: Record<string, number> = {}
  for (let i = 0; i < 700; i += 1) {
    added[`${i.toString(16).padStart(16, '0')}:${i.toString(16).padStart(64, '0')}`] = 1000 + i
  }
  const build = () => ({
    ...todos_empty(),
    version: 100,
    items: notes.map((len, i) => ({
      id: `00000000-0000-0000-0000-${i.toString(16).padStart(12, '0')}`,
      status: 'open' as const,
      title: 'T'.repeat(140),
      note: 'n'.repeat(len),
      project: '0123456789abcdef',
      board: '0123456789abcdef',
      who: 'Wren',
      event: i.toString(16).padStart(64, '0'),
      key: ('k' + i.toString(36)).padEnd(64, 'k'),
      due_date: '2026-01-01',
      created_at_ms: 1000,
      updated_at_ms: 1000,
      expires_at_ms: null,
      done_at_ms: null,
    })),
    added_events: added,
  })
  const encode = (state: unknown) =>
    envelope_encode({
      kind: 'todos',
      label: '-',
      payload: new TextEncoder().encode(JSON.stringify(state)),
    })
  const shrink = (missing: number): void => {
    for (let i = 511; i >= 0 && missing > 0; i -= 1) {
      const take = Math.min(notes[i]! - 1, missing)
      notes[i] = notes[i]! - take
      missing -= take
    }
  }
  shrink(encode(build()).byteLength - (todos_state_bytes_max - 5))
  const near = encode(build())
  expect(todos_state_valid(build())).toBe(true)
  expect(near.byteLength).toBeLessThanOrEqual(todos_state_bytes_max)
  expect(near.byteLength).toBeGreaterThan(todos_state_bytes_max - 27)
  const edit = (store: TodoStore, due_date: string): boolean => {
    try {
      return store.update({ id: '00000000-0000-0000-0000-000000000000', due_date }, 2000).ok
    } catch {
      return false
    }
  }
  const disk = new SimulatedDisk()
  disk.write_atomic('todos.state', near)
  expect(edit(new TodoStore(disk, () => '0123456789abcdef'), '2026-01-02')).toBe(true)
  const restarted = new TodoStore(disk).read(3000)
  expect(restarted.epoch).toBeUndefined()
  expect(restarted.items[0]?.due_date).toBe('2026-01-02')
  expect(edit(new TodoStore(disk, () => '0123456789abcdef'), '2026-01-03')).toBe(true)
  shrink(95)
  const stamped_disk = new SimulatedDisk()
  stamped_disk.write_atomic('todos.state', encode(build()))
  expect(edit(new TodoStore(stamped_disk, () => '0123456789abcdef'), '2026-01-02')).toBe(true)
  const stamped = new TodoStore(stamped_disk).read(3000)
  expect(stamped.epoch).toBe('0123456789abcdef')
  expect(stamped.items[0]?.due_date).toBe('2026-01-02')
})

test('a committed to-do mutation returns the epoch it stamped', async () => {
  const { todos_state_bytes_max } = await import('../shared/todos')
  const oversized = new Uint8Array(todos_state_bytes_max + 1)
  for (const kind of ['add', 'mute'] as const) {
    const disk = new SimulatedDisk()
    disk.write_atomic('todos.state', oversized)
    const store = new TodoStore(disk, () => '0123456789abcdef')
    const result = kind === 'add' ? store.add(item, 10) : store.mute_board(board, true, 10)
    const state = 'state' in result ? result.state : null
    expect(state).not.toBeNull()
    expect(state?.epoch).toBe('0123456789abcdef')
    expect(store.read(20).epoch).toBe('0123456789abcdef')
  }
})

test('a saved to-do keeps visible subdivision flags through repair, save and restart', async () => {
  const { envelope_encode } = await import('./storage')
  const england = '🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}'
  const scotland = '🏴\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}'
  const wales = '🏴\u{e0067}\u{e0062}\u{e0077}\u{e006c}\u{e0073}\u{e007f}'
  const kept = '00000000-0000-0000-0000-000000000001'
  const added = '00000000-0000-0000-0000-000000000002'
  const title = `Support ${england}`
  const note = `Watch ${scotland} and ${wales}\u200f`
  const state = {
    version: 7,
    items: [
      {
        id: kept,
        status: 'open',
        title,
        note,
        project: null,
        board: 'default',
        who: null,
        event: null,
        key: null,
        due_date: null,
        created_at_ms: 1000,
        updated_at_ms: 1000,
        expires_at_ms: null,
        done_at_ms: null,
      },
    ],
    muted_boards: [],
    skip_streaks: {},
    skipped_keys: {},
  }
  const disk = new SimulatedDisk()
  const payload = new TextEncoder().encode(JSON.stringify(state))
  disk.write_atomic('todos.state', envelope_encode({ kind: 'todos', label: '-', payload }))
  const store = new TodoStore(disk, () => '0123456789abcdef')
  const loaded = store.read(20)
  expect(loaded.items[0]?.title).toBe(title)
  expect(loaded.items[0]?.note).toBe(`Watch ${scotland} and ${wales}`)
  expect(store.add({ id: added, title: 'Second', board }, 30).ok).toBe(true)
  const restarted = new TodoStore(disk, () => '0123456789abcdef').read(40)
  const saved = restarted.items.find((one) => one.id === kept)
  expect(saved?.title).toBe(title)
  expect(saved?.note).toBe(`Watch ${scotland} and ${wales}`)
})
