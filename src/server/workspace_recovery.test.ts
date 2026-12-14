import { expect, test } from 'bun:test'
import { follow_drafts_max } from '../shared/follow_state'
import { SimulatedCrash, SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'
import { FollowStore } from './follow_store'
import { StorageError } from './storage'
import { TodoStore } from './todo_store'

const board = 'default'
const other = 'a'.repeat(16)
const writer = 'tab_first'
const draft = { kind: 'draft', board, text: 'one', writer } as const
const item = { id: '00000000-0000-0000-0000-000000000001', title: 'first', board }
const suggestion = { ...item, who: 'Sage', key: 'lesson' }
const second = '00000000-0000-0000-0000-000000000002'

for (const crash of ['none', 'sessions.registry', 'follow.state', 'todos.state']) {
  test(`deleting before the first read cleans both stores after restart, crash at ${crash}`, () => {
    const env = registry_environment_simulated(new VirtualTime())
    const before = BoardRegistry.open(env)
    before.follow.apply(draft)
    before.follow.apply({ kind: 'place', board, writer, page: 'page:one' })
    before.follow.apply({ kind: 'read', board, writer, all: 2 })
    expect(before.todos.suggest(suggestion, 10).ok).toBe(true)
    expect(before.todos.add({ ...item, id: second }, 20).ok).toBe(true)
    before.todos.mute_board(board, true, 30)
    const cold = BoardRegistry.open(env)
    env.disk.on_write = (name) => {
      if (name === crash) throw new SimulatedCrash()
    }
    if (crash === 'none') expect(cold.remove(board)).toBe('removed')
    else if (crash === 'sessions.registry') {
      expect(() => cold.remove(board)).toThrow('failed registry commit left the old file intact')
    } else expect(() => cold.remove(board)).toThrow(SimulatedCrash)
    env.disk.on_write = () => {}
    for (let i = 0; i < 2; i++) {
      const after = BoardRegistry.open(env)
      expect(after.find(board)).toBeNull()
      const shared = after.follow.read()
      expect(shared.place.board).toBeNull()
      expect(shared.reads).toEqual({})
      expect(shared.drafts).toEqual({})
      const tasks = after.todos.read(40)
      expect(tasks.muted_boards).toEqual([])
      expect(tasks.items.map((todo) => todo.id)).toEqual([second])
    }
  })
}

for (const action of ['draft', 'add', 'mute']) {
  test(`a failed ${action} cannot publish or wake a reader, retry saves once`, () => {
    const disk = new SimulatedDisk()
    const follow = new FollowStore(disk)
    const tasks = new TodoStore(disk)
    let wakes = 0
    follow.watch(() => wakes++)
    tasks.watch(() => wakes++)
    const write = () => {
      if (action === 'draft') return follow.apply(draft)
      if (action === 'add') return tasks.add(item, 10)
      return tasks.mute_board(board, true, 10)
    }
    disk.write_fault_armed = true
    expect(write).toThrow(SimulatedCrash)
    expect(wakes).toBe(0)
    expect(follow.read().version + tasks.read(10).version).toBe(0)
    write()
    expect(wakes).toBe(1)
    expect(new FollowStore(disk).read()).toEqual(follow.read())
    expect(new TodoStore(disk).read(10)).toEqual(tasks.read(10))
  })
}

test('returning to an evicted draft reaches a device that saw its clear', () => {
  const follow = new FollowStore(new SimulatedDisk())
  follow.apply(draft)
  const seen = follow.apply({ ...draft, text: '' }).state.drafts[board]!.seq
  for (let i = 0; i < follow_drafts_max; i++) {
    follow.apply({ ...draft, board: String(i).padStart(16, '0') })
  }
  expect(follow.read().drafts[board]).toBeUndefined()
  const back = follow.apply({ ...draft, text: 'two' }).state
  expect(back.drafts[board]?.text).toBe('two')
  expect(back.drafts[board]!.seq).toBeGreaterThan(seen)
})

for (const action of ['add', 'suggest'] as const) {
  test(`same topic on different loose boards stays separate on ${action}`, () => {
    const tasks = new TodoStore(new SimulatedDisk())
    expect(tasks[action](suggestion, 10).ok).toBe(true)
    const next = { ...suggestion, board: other, id: second, title: 'next' }
    expect(tasks[action](next, 20).ok).toBe(true)
    expect(tasks.read(20).items.map((one) => one.title)).toEqual(['next', 'first'])
    expect(tasks[action]({ ...next, title: 'edited' }, 30)).toMatchObject({ deduped: true })
    expect(tasks.read(30).items.map((one) => one.title)).toEqual(['edited', 'first'])
  })
}

test('overfull shared drafts refuse the write and leave the previous version readable', () => {
  const disk = new SimulatedDisk()
  const follow = new FollowStore(disk)
  const text = '電'.repeat(24000)
  for (let i = 0; i < 3; i++) follow.apply({ ...draft, board: String(i).repeat(16), text })
  expect(() => follow.apply({ ...draft, text })).toThrow(StorageError)
  expect(follow.read()).toEqual(new FollowStore(disk).read())
})

for (const name of ['follow.state', 'todos.state']) {
  test(`an ambiguous ${name} write cannot be overwritten with a stale snapshot`, () => {
    const disk = new SimulatedDisk()
    const follow = new FollowStore(disk)
    const tasks = new TodoStore(disk)
    disk.on_write = () => { throw new SimulatedCrash() }
    const first = () => name === 'follow.state' ? follow.apply(draft) : tasks.add(item, 10)
    expect(first).toThrow(SimulatedCrash)
    disk.on_write = () => {}
    if (name === 'follow.state') {
      follow.apply({ ...draft, board: other })
      expect(new FollowStore(disk).read().drafts[board]?.text).toBe('one')
    } else {
      tasks.add({ ...item, id: second }, 20)
      expect(new TodoStore(disk).read(20).items.map((one) => one.id)).toEqual([second, item.id])
    }
  })
}
